#!/usr/bin/env python3
"""MGU Store packaging for this repository (robertnisipeanu/mgu-store).

The repository is a Store source in the "repo tree" layout: `mgu-repo.json` lists the apps
and tools, and the head unit builds the app from source. This script checks that source and
also builds the "catalog" layout: a schema 2 `catalog.json` plus the packages it names, for
an HTTPS/folder/USB source or a GitHub `catalog` release.

    python3 kit/tools/store_publish.py check
    python3 kit/tools/store_publish.py publish --out dist/store

`publish`:
  - builds every app with `kit/tools/build.py --no-sdk` (no BMW SDK is put in the package;
    the Store generates oap-sdk from a donor on the head unit);
  - packs every tool (`component.json`, `files/`, `units/`, `dropins/`) as a tool kit;
  - copies the app icon beside the catalog and writes `catalog.json` with size and sha256.

It needs only Python 3.6+ and Node.js (Node is used by build.py for an app without an
icon.png; car_vitals ships its own icon). No network and no BMW SDK are needed.
"""
import argparse
import copy
import glob
import gzip
import hashlib
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tarfile

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
APPS_DIR = os.path.join(ROOT, 'apps')
DIST = os.path.join(ROOT, 'dist')
SEMVER = re.compile(r'^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$')
ID_RE = re.compile(r'^[a-z0-9][a-z0-9_-]{0,63}$')
CAP_RE = re.compile(r'^[a-z0-9][a-z0-9-]{0,31}$')
HMI = ('ID7', 'ID8')
ALLOWED_SHARED = {'oap-sdk'}


def read_json(path):
    with open(path, encoding='utf-8') as fh:
        return json.load(fh)


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, 'rb') as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b''):
            h.update(chunk)
    return h.hexdigest()


def sha256_bytes(data):
    return hashlib.sha256(data).hexdigest()


def version_tuple(v):
    if not isinstance(v, str) or not SEMVER.match(v):
        raise ValueError('not a x.y.z version: %r' % (v,))
    return tuple(int(x) for x in v.split('.'))


def at_least(have, want):
    return version_tuple(have) >= version_tuple(want)


def safe_rel(path, where):
    if not isinstance(path, str) or not path or os.path.isabs(path):
        raise ValueError('%s: path must be a relative file name' % where)
    parts = path.replace('\\', '/').split('/')
    if any(p in ('', '.', '..') for p in parts):
        raise ValueError('%s: unsafe path %r' % (where, path))
    return '/'.join(parts)


def mode_of(value, default=0o644):
    if value is None:
        return default
    if isinstance(value, int):
        return value
    try:
        return int(str(value), 8)
    except ValueError:
        raise ValueError('bad file mode %r' % (value,))


def hmi_list(value, where):
    if not isinstance(value, list) or not value or len(value) != len(set(value)) or any(h not in HMI for h in value):
        raise ValueError('%s: mguHmi must list "ID7" and/or "ID8"' % where)
    return sorted(value)


def clean_texts(value, where, errors):
    if value is None:
        return None
    if not isinstance(value, dict):
        errors.append('%s: texts must be an object of language -> {title, description}' % where)
        return None
    out = {}
    for code, entry in value.items():
        if not isinstance(entry, dict):
            errors.append('%s: texts.%s must be an object' % (where, code))
            continue
        item = {}
        if isinstance(entry.get('title'), str) and entry['title'].strip():
            item['title'] = entry['title'].strip()
        if isinstance(entry.get('description'), str) and entry['description'].strip():
            item['description'] = entry['description'].strip()
        if item:
            out[code] = item
    return out or None


def clean_requires(value, where, errors):
    if value is None:
        return {}
    if not isinstance(value, dict):
        errors.append('%s: requires must map component ids to x.y.z versions' % where)
        return {}
    out = {}
    for dep, ver in value.items():
        if not ID_RE.match(dep):
            errors.append('%s: bad required component id %r' % (where, dep))
        elif not isinstance(ver, str) or not SEMVER.match(ver):
            errors.append('%s: required %s must name a x.y.z version, got %r' % (where, dep, ver))
        else:
            out[dep] = ver
    return out


def text_ok(value):
    return isinstance(value, str) and bool(value.strip())


# --------------------------------------------------------------------------- tools

def load_tool(entry, errors):
    """Read and check one mgu-repo.json "tools" entry; return its dict or None."""
    if not isinstance(entry, dict) or not isinstance(entry.get('id'), str) or not ID_RE.match(entry['id']):
        errors.append('mgu-repo.json tools: an entry needs a valid id')
        return None
    tid = entry['id']
    where = 'tool %s' % tid
    rel = entry.get('path')
    if not isinstance(rel, str) or not rel:
        errors.append('%s: missing path' % where)
        return None
    tdir = os.path.join(ROOT, rel)
    cfile = os.path.join(tdir, 'component.json')
    if not os.path.isfile(cfile):
        errors.append('%s: %s/component.json is missing' % (where, rel))
        return None
    try:
        comp = read_json(cfile)
    except Exception as exc:
        errors.append('%s: cannot read component.json: %s' % (where, exc))
        return None
    cid = comp.get('id')
    if cid != tid:
        errors.append('%s: component.json id is %r' % (where, cid))
    if comp.get('kind') != 'tool':
        errors.append('%s: component.json kind must be "tool"' % where)
    ver = comp.get('version')
    try:
        version_tuple(ver)
    except ValueError as exc:
        errors.append('%s: component.json %s' % (where, exc))
    if entry.get('version') is not None and entry.get('version') != ver:
        errors.append('%s: mgu-repo.json version %r != component.json version %r' % (where, entry.get('version'), ver))
    if not text_ok(comp.get('title')):
        errors.append('%s: component.json lacks a title' % where)
    if not isinstance(comp.get('description'), str):
        errors.append('%s: component.json lacks a description' % where)
    try:
        hmis = hmi_list(comp.get('mguHmi', entry.get('mguHmi')), where)
    except ValueError as exc:
        errors.append(str(exc))
        hmis = None
    if entry.get('mguHmi') is not None:
        try:
            if hmi_list(entry['mguHmi'], where) != hmis:
                errors.append('%s: mgu-repo.json and component.json mguHmi differ' % where)
        except ValueError as exc:
            errors.append(str(exc))

    files = comp.get('files')
    units = comp.get('units', [])
    dropins = comp.get('dropins', [])
    if not isinstance(files, list) or not files:
        errors.append('%s: component.json files[] is empty' % where)
        files = []
    if not isinstance(units, list) or not isinstance(dropins, list):
        errors.append('%s: component.json units/dropins must be arrays' % where)
        units, dropins = [], []

    file_rows = []
    seen_paths = set()
    for i, f in enumerate(files):
        if not isinstance(f, dict):
            errors.append('%s: files[%d] must be an object' % (where, i))
            continue
        try:
            path = safe_rel(f.get('path'), '%s files[%d]' % (where, i))
            src_rel = safe_rel(f.get('from') or path, '%s files[%d].from' % (where, i))
            m = mode_of(f.get('mode'))
        except ValueError as exc:
            errors.append(str(exc))
            continue
        if path in seen_paths:
            errors.append('%s: duplicate file path %r' % (where, path))
            continue
        seen_paths.add(path)
        src = os.path.join(tdir, src_rel)
        if not os.path.isfile(src):
            errors.append('%s: file %s is missing' % (where, src_rel))
            continue
        digest = sha256_file(src)
        if f.get('sha256') is not None and f.get('sha256') != digest:
            errors.append('%s: file %s sha256 does not match component.json' % (where, path))
        file_rows.append({'path': path, 'src': src, 'mode': m, 'sha256': digest})

    unit_rows = []
    seen_units = set()
    for i, u in enumerate(units):
        if not isinstance(u, dict) or not isinstance(u.get('name'), str):
            errors.append('%s: units[%d] must be an object with a name' % (where, i))
            continue
        try:
            name = safe_rel(u['name'], '%s units[%d]' % (where, i))
            src_rel = safe_rel(u.get('from') or name, '%s units[%d].from' % (where, i))
        except ValueError as exc:
            errors.append(str(exc))
            continue
        if name in seen_units:
            errors.append('%s: duplicate unit %r' % (where, name))
            continue
        seen_units.add(name)
        src = os.path.join(tdir, src_rel)
        if not os.path.isfile(src):
            errors.append('%s: unit %s is missing' % (where, src_rel))
            continue
        unit_rows.append({'name': name, 'src': src, 'runsInSafeMode': bool(u.get('runsInSafeMode'))})

    drop_rows = []
    for i, d in enumerate(dropins):
        if not isinstance(d, dict) or not isinstance(d.get('unit'), str) or not isinstance(d.get('name'), str):
            errors.append('%s: dropins[%d] needs unit and name' % (where, i))
            continue
        try:
            unit = safe_rel(d['unit'], '%s dropins[%d]' % (where, i))
            name = safe_rel(d['name'], '%s dropins[%d]' % (where, i))
            src_rel = safe_rel(d.get('from') or name, '%s dropins[%d].from' % (where, i))
        except ValueError as exc:
            errors.append(str(exc))
            continue
        if '/' in unit or '/' in name:
            errors.append('%s: drop-in unit/name must be plain names (%s, %s)' % (where, unit, name))
            continue
        src = os.path.join(tdir, src_rel)
        if not os.path.isfile(src):
            errors.append('%s: drop-in %s is missing' % (where, src_rel))
            continue
        drop_rows.append({'unit': unit, 'name': name, 'src': src})

    provides = comp.get('mguProvides')
    if provides is not None and (not isinstance(provides, str) or not CAP_RE.match(provides)):
        errors.append('%s: mguProvides must be a lower-case capability name' % where)
        provides = None
    if entry.get('provides') is not None and entry.get('provides') != provides:
        errors.append('%s: mgu-repo.json provides %r != component.json mguProvides %r' % (where, entry.get('provides'), provides))
    needs = entry.get('needs', comp.get('mguNeeds', []))
    if needs is None:
        needs = []
    if not isinstance(needs, list) or any(not isinstance(n, str) or not CAP_RE.match(n) for n in needs):
        errors.append('%s: needs must list lower-case capability names' % where)
        needs = []

    for key in ('optional', 'uninstallable'):
        if key in comp and not isinstance(comp[key], bool):
            errors.append('%s: component.json %s must be true or false' % (where, key))
        if key in entry and not isinstance(entry[key], bool):
            errors.append('%s: mgu-repo.json %s must be true or false' % (where, key))
    optional = bool(entry.get('optional', comp.get('optional', False)))
    uninstallable = bool(entry.get('uninstallable', comp.get('uninstallable', False)))
    requires = clean_requires(comp.get('requires', entry.get('requires')), where, errors)
    texts = clean_texts(entry.get('texts', comp.get('texts')), where, errors)

    return {
        'entry': entry, 'dir': tdir, 'component': comp, 'id': tid, 'version': ver,
        'title': comp.get('title'), 'description': comp.get('description', ''),
        'mguHmi': hmis, 'provides': provides, 'needs': needs, 'requires': requires,
        'optional': optional, 'uninstallable': uninstallable, 'texts': texts,
        'files': file_rows, 'units': unit_rows, 'dropins': drop_rows,
        'errors': len(errors),
    }


def pack_tool(tool, out_dir, base_url=None):
    """Write <id>@<version>.tgz in the Store tool-kit layout; return its artifact dict."""
    comp = copy.deepcopy(tool['component'])
    comp.pop('build', None)
    comp['files'] = [{'path': f['path'], 'mode': '%04o' % f['mode'], 'sha256': f['sha256']} for f in tool['files']]
    comp['units'] = [dict([('name', u['name'])] + ([('runsInSafeMode', True)] if u['runsInSafeMode'] else [])) for u in tool['units']]
    comp['dropins'] = [{'unit': d['unit'], 'name': d['name']} for d in tool['dropins']]

    members = []
    members.append(('component.json', (json.dumps(comp, ensure_ascii=False, indent=2) + '\n').encode('utf-8'), 0o644))
    for d in sorted(tool['dropins'], key=lambda x: (x['unit'], x['name'])):
        with open(d['src'], 'rb') as fh:
            members.append(('dropins/%s.d/%s' % (d['unit'], d['name']), fh.read(), 0o644))
    for f in sorted(tool['files'], key=lambda x: x['path']):
        with open(f['src'], 'rb') as fh:
            members.append(('files/' + f['path'], fh.read(), f['mode']))
    for u in sorted(tool['units'], key=lambda x: x['name']):
        with open(u['src'], 'rb') as fh:
            members.append(('units/' + u['name'], fh.read(), 0o644))

    name = '%s@%s.tgz' % (tool['id'], tool['version'])
    dest = os.path.join(out_dir, name)
    with open(dest, 'wb') as raw:
        with gzip.GzipFile(filename='', mode='wb', fileobj=raw, mtime=0) as gz:
            with tarfile.open(fileobj=gz, mode='w', format=tarfile.USTAR_FORMAT) as tf:
                for arcname, data, mode in members:
                    info = tarfile.TarInfo(arcname)
                    info.size = len(data)
                    info.mtime = 0
                    info.mode = mode
                    info.uid = 0
                    info.gid = 0
                    info.uname = 'root'
                    info.gname = 'root'
                    tf.addfile(info, io.BytesIO(data))
    return {'name': name, 'size': os.path.getsize(dest), 'sha256': sha256_file(dest), 'url': artifact_url(name, base_url)}


def artifact_url(name, base_url):
    if base_url:
        return base_url.rstrip('/') + '/' + name
    return name


# --------------------------------------------------------------------------- apps

def load_apps(repo, errors):
    cfg = repo.get('apps')
    if cfg is None:
        return [], None
    if not isinstance(cfg, dict):
        errors.append('mgu-repo.json apps must be an object')
        return [], None
    pattern = cfg.get('path', 'apps/*')
    manifest = cfg.get('manifest', 'app.json')
    apps = []
    for adir in sorted(p for p in glob.glob(os.path.join(ROOT, pattern)) if os.path.isdir(p)):
        folder = os.path.basename(adir)
        mfile = os.path.join(adir, manifest)
        if not os.path.isfile(mfile):
            continue
        where = 'app %s' % folder
        try:
            spec = read_json(mfile)
        except Exception as exc:
            errors.append('%s: cannot read %s: %s' % (where, manifest, exc))
            continue
        app_id = spec.get('id')
        if app_id != folder:
            errors.append('%s: app.json id %r must equal its folder name (the Store uses the folder name as the id for apps/*)' % (where, app_id))
        ver = spec.get('version')
        try:
            version_tuple(ver)
        except ValueError as exc:
            errors.append('%s: app.json %s' % (where, exc))
        if not text_ok(spec.get('title')):
            errors.append('%s: app.json lacks a title' % where)
        if not isinstance(spec.get('description'), str):
            errors.append('%s: app.json lacks a description' % where)
        try:
            hmis = hmi_list(spec.get('mguHmi'), where)
        except ValueError as exc:
            errors.append(str(exc))
            hmis = None
        requires = clean_requires(spec.get('requires'), where, errors)
        texts = clean_texts(spec.get('texts'), where, errors)
        icon_name = cfg.get('icon', 'icon.png')
        icon = os.path.join(adir, icon_name)
        icon_bytes = None
        if not os.path.isfile(icon):
            errors.append('%s: %s is missing (the Store shows it while the app is not installed)' % (where, icon_name))
        else:
            with open(icon, 'rb') as fh:
                icon_bytes = fh.read()
            if not icon_bytes.startswith(b'\x89PNG\r\n\x1a\n'):
                errors.append('%s: %s is not a PNG' % (where, icon_name))
                icon_bytes = None
            elif len(icon_bytes) > 128 * 1024:
                errors.append('%s: %s is larger than 128 KiB' % (where, icon_name))
                icon_bytes = None
        apps.append({'dir': adir, 'folder': folder, 'spec': spec, 'id': app_id, 'version': ver,
                     'title': spec.get('title'), 'description': spec.get('description', ''),
                     'mguHmi': hmis, 'requires': requires, 'texts': texts,
                     'icon_name': icon_name, 'icon': icon, 'icon_bytes': icon_bytes})

    build = cfg.get('build')
    if not isinstance(build, dict):
        errors.append('mgu-repo.json apps.build must be an object')
        return apps, None
    script_rel = build.get('python') or build.get('node')
    if not isinstance(script_rel, str) or not os.path.isfile(os.path.join(ROOT, script_rel)):
        errors.append('mgu-repo.json apps.build script %r is missing' % (script_rel,))
    if 'python' not in build and 'node' not in build:
        errors.append('mgu-repo.json apps.build needs "python" or "node"')
    args = build.get('args', [])
    if not isinstance(args, list) or any(not isinstance(a, str) for a in args):
        errors.append('mgu-repo.json apps.build args must be a list of strings')
    output = build.get('output')
    if not isinstance(output, str) or '{id}' not in output or '{version}' not in output:
        errors.append('mgu-repo.json apps.build output must name dist/{id}@{version}.tgz')
    sdk = build.get('sdk')
    if sdk is not None and (not isinstance(sdk, str) or not sdk):
        errors.append('mgu-repo.json apps.build sdk must be a folder name')
    shared = build.get('shared', [])
    if not isinstance(shared, list) or any(not isinstance(x, str) for x in shared):
        errors.append('mgu-repo.json apps.build shared must be a list of paths')
        shared = []
    for rel in shared:
        if rel in ALLOWED_SHARED:
            continue
        if not os.path.exists(os.path.join(ROOT, rel)):
            errors.append('mgu-repo.json apps.build shared path %r is missing' % rel)
    return apps, {'raw': build, 'python': build.get('python'), 'node': build.get('node'),
                  'args': args, 'output': output, 'sdk': sdk, 'shared': shared}


def build_app(app, build_cfg, out_dir, base_url, skip_build):
    """Build (or reuse) the app package, check it is a Store-safe OAP package, copy it."""
    spec = app['spec']
    aid, ver = app['id'], app['version']
    out_name = '%s@%s.tgz' % (aid, ver)
    rel_out = (build_cfg['output'] or '').replace('{id}', aid).replace('{version}', ver).replace('{dir}', app['folder'])
    built = os.path.join(ROOT, rel_out)
    if not skip_build:
        script = build_cfg.get('python')
        if not script or os.path.basename(script) != 'build.py':
            raise SystemExit('store_publish.py: this repository builds apps with kit/tools/build.py; unexpected build script %r' % script)
        cmd = [sys.executable, os.path.join(ROOT, script), '--no-sdk'] + [
            a.replace('{id}', app['folder']).replace('{version}', ver).replace('{dir}', app['folder']) for a in build_cfg['args']]
        print('  build %s: %s' % (app['folder'], ' '.join(os.path.basename(x) if i == 0 else x for i, x in enumerate(cmd))))
        proc = subprocess.run(cmd, cwd=ROOT, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        if proc.returncode:
            sys.stdout.write(proc.stdout)
            raise SystemExit('store_publish.py: build of %s failed (exit %d)' % (app['folder'], proc.returncode))
    if not os.path.isfile(built):
        raise SystemExit('store_publish.py: %s was not built (%s is missing); run without --skip-build' % (out_name, os.path.relpath(built, ROOT)))
    if os.path.basename(built) != out_name:
        raise SystemExit('store_publish.py: build output %s must be named %s' % (os.path.basename(built), out_name))

    with tarfile.open(built, 'r:gz') as tf:
        names = tf.getnames()
        sdk_files = [n for n in names if n == 'node_modules/oap-sdk' or n == 'package/node_modules/oap-sdk' or
                     '/node_modules/oap-sdk/' in ('/' + n)]
        if sdk_files:
            raise SystemExit('store_publish.py: %s contains BMW oap-sdk files (%s); rebuild with --no-sdk or run without --skip-build'
                             % (out_name, ', '.join(sdk_files[:3])))
        pkg_member = next((n for n in names if n in ('package/package.json', 'package.json')), None)
        if not pkg_member:
            raise SystemExit('store_publish.py: %s has no package.json' % out_name)
        pkg = json.loads(tf.extractfile(pkg_member).read().decode('utf-8'))
        if pkg.get('name') != aid or pkg.get('version') != ver:
            raise SystemExit('store_publish.py: %s package.json is %s@%s, expected %s@%s' % (out_name, pkg.get('name'), pkg.get('version'), aid, ver))
        if app['mguHmi'] and pkg.get('mguHmi') != app['mguHmi']:
            raise SystemExit('store_publish.py: %s package.json mguHmi is %r, expected %r' % (out_name, pkg.get('mguHmi'), app['mguHmi']))
        if app['requires'] and pkg.get('requires') != app['requires']:
            raise SystemExit('store_publish.py: %s package.json requires is %r, expected %r' % (out_name, pkg.get('requires'), app['requires']))
        prefix = 'package/' if 'package/package.json' in names else ''
        if prefix + 'rhmiData/application.json' not in names:
            raise SystemExit('store_publish.py: %s has no rhmiData/application.json' % out_name)

    dest = os.path.join(out_dir, out_name)
    shutil.copyfile(built, dest)
    return {'name': out_name, 'size': os.path.getsize(dest), 'sha256': sha256_file(dest), 'url': artifact_url(out_name, base_url)}


def app_entry(app, app_build, out_dir, base_url, skip_build):
    artifact = build_app(app, app_build, out_dir, base_url, skip_build)
    entry = {
        'id': app['id'], 'kind': 'app', 'title': app['title'], 'description': app['description'],
        'version': app['version'], 'artifact': artifact, 'highest': app['version'],
    }
    if app['requires']:
        entry['requires'] = app['requires']
    if app['mguHmi']:
        entry['mguHmi'] = app['mguHmi']
    if app['texts']:
        entry['texts'] = app['texts']
    if app['icon_bytes'] is not None:
        icon_dest = '%s.png' % app['id']
        with open(os.path.join(out_dir, icon_dest), 'wb') as fh:
            fh.write(app['icon_bytes'])
        entry['icon'] = artifact_url(icon_dest, base_url)
        entry['iconSha256'] = sha256_bytes(app['icon_bytes'])
    return entry


# --------------------------------------------------------------------------- checks

def check_repository(repo):
    errors, notes = [], []
    tools_raw = repo.get('tools', [])
    if not isinstance(tools_raw, list):
        errors.append('mgu-repo.json tools must be a list')
        tools_raw = []
    tools = []
    for entry in tools_raw:
        before = len(errors)
        t = load_tool(entry, errors)
        if t is not None:
            tools.append(t)
    apps, app_build = load_apps(repo, errors)

    ids = {}
    for t in tools:
        for key in ('id',):
            if t[key] in ids:
                errors.append('duplicate component id %r (tool and %s)' % (t[key], ids[t[key]]))
            ids[t[key]] = 'tool'
    for a in apps:
        if a['id'] in ids:
            errors.append('duplicate component id %r (app and %s)' % (a['id'], ids[a['id']]))
        ids[a['id']] = 'app'

    by_id = {t['id']: t for t in tools}
    providers = {}
    for t in tools:
        if t['provides']:
            providers.setdefault(t['provides'], []).append(t['id'])

    # dependency graph: local requirements must be met by this source
    for t in tools:
        for dep, want in t['requires'].items():
            if dep in by_id:
                if not at_least(by_id[dep]['version'], want):
                    errors.append('tool %s requires %s %s, but this source has %s' % (t['id'], dep, want, by_id[dep]['version']))
            else:
                notes.append('tool %s requires %s %s (from another Store source)' % (t['id'], dep, want))
        for need in t['needs']:
            if need not in providers:
                notes.append('tool %s needs capability %r (provided by another Store source)' % (t['id'], need))
    for a in apps:
        for dep, want in a['requires'].items():
            if dep in by_id:
                if not at_least(by_id[dep]['version'], want):
                    errors.append('app %s requires %s %s, but this source has %s' % (a['id'], dep, want, by_id[dep]['version']))
            else:
                notes.append('app %s requires %s %s (from another Store source)' % (a['id'], dep, want))

    sdk_index = os.path.join(ROOT, 'oap-sdk', 'index.js')
    if os.path.isfile(sdk_index):
        errors.append('oap-sdk/index.js is present in the repository: the Store takes the SDK from the head unit; keep it out of the source')
    if app_build is not None:
        if not app_build['args']:
            notes.append('mgu-repo.json apps.build has no args')
        if not app_build['shared']:
            notes.append('mgu-repo.json apps.build has no shared list: the Store would download the whole repository')
    return errors, notes, apps, tools, app_build


def print_check(repo):
    errors, notes, apps, tools, app_build = check_repository(repo)
    print('MGU Store source check for %s' % ROOT)
    for t in tools:
        extra = []
        if t['provides']:
            extra.append('provides %s' % t['provides'])
        if t['needs']:
            extra.append('needs %s' % ', '.join(t['needs']))
        if t['requires']:
            extra.append('requires %s' % ', '.join('%s>=%s' % (k, v) for k, v in sorted(t['requires'].items())))
        for u in t['units']:
            if u['runsInSafeMode']:
                extra.append('runsInSafeMode')
        print('  tool %-18s %-8s %s' % (t['id'], t['version'], '; '.join(extra) or '-'))
    for a in apps:
        req = ', '.join('%s>=%s' % (k, v) for k, v in sorted(a['requires'].items())) or '-'
        print('  app  %-18s %-8s requires %s' % (a['id'], a['version'], req))
    for n in notes:
        print('  note: %s' % n)
    if errors:
        for e in errors:
            print('  ERROR: %s' % e)
        print('not a valid Store source: %d problem(s)' % len(errors))
        return 1
    print('OK: %d tool(s), %d app(s)' % (len(tools), len(apps)))
    return 0


# --------------------------------------------------------------------------- CLI

def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest='cmd')
    sub.add_parser('check', help='check mgu-repo.json, app.json and every component.json for the Store')
    pub = sub.add_parser('publish', help='build the app and tools and write catalog.json + packages')
    pub.add_argument('--out', default=os.path.join(DIST, 'store'), help='output folder (default: dist/store)')
    pub.add_argument('--base-url', default=None, help='prefix for artifact and icon URLs in catalog.json (default: relative names)')
    pub.add_argument('--skip-build', action='store_true', help='reuse dist/<id>@<version>.tgz built earlier (must not contain oap-sdk)')
    pack = sub.add_parser('pack-tool', help='pack one tool folder with component.json')
    pack.add_argument('dir', help='tool folder (contains component.json)')
    pack.add_argument('--out', default=os.path.join(DIST, 'store'))
    args = parser.parse_args(argv)

    repo_file = os.path.join(ROOT, 'mgu-repo.json')
    if not os.path.isfile(repo_file):
        print('store_publish.py: %s is missing' % repo_file, file=sys.stderr)
        return 1
    repo = read_json(repo_file)
    if args.cmd == 'pack-tool':
        errors = []
        entry = {'id': '__pack__', 'path': args.dir}
        tdir = os.path.abspath(args.dir)
        # reuse load_tool on a synthetic entry: component id must match its folder entry id
        try:
            comp = read_json(os.path.join(tdir, 'component.json'))
            entry['id'] = comp.get('id')
            before = len(errors)
            t = load_tool(entry, errors)
        except Exception as exc:
            errors.append(str(exc))
            t = None
        if errors or t is None:
            for e in errors:
                print('  ERROR: %s' % e)
            return 1
        os.makedirs(args.out, exist_ok=True)
        art = pack_tool(t, args.out)
        print('tool artifact: %s (%d bytes)' % (os.path.join(args.out, art['name']), art['size']))
        return 0
    if args.cmd in (None, 'check'):
        return print_check(repo)
    if args.cmd != 'publish':
        parser.print_help()
        return 2

    errors, notes, apps, tools, app_build = check_repository(repo)
    if errors:
        for e in errors:
            print('  ERROR: %s' % e)
        print('nothing published: fix the source check first (%s check)' % os.path.basename(__file__))
        return 1
    if not apps and not tools:
        print('nothing to publish: mgu-repo.json lists no apps or tools')
        return 1
    out_dir = os.path.abspath(args.out)
    os.makedirs(out_dir, exist_ok=True)
    entries = []
    print('publishing %d component(s) to %s' % (len(tools) + len(apps), out_dir))
    for t in sorted(tools, key=lambda x: x['id']):
        artifact = pack_tool(t, out_dir, args.base_url)
        entry = {
            'id': t['id'], 'kind': 'tool', 'title': t['title'], 'description': t['description'],
            'version': t['version'], 'artifact': artifact, 'highest': t['version'],
        }
        if t['requires']:
            entry['requires'] = t['requires']
        if t['optional']:
            entry['optional'] = True
        if t['uninstallable']:
            entry['uninstallable'] = True
        if t['mguHmi']:
            entry['mguHmi'] = t['mguHmi']
        if t['provides']:
            entry['mguProvides'] = t['provides']
        if t['needs']:
            entry['mguNeeds'] = t['needs']
        if t['texts']:
            entry['texts'] = t['texts']
        entries.append(entry)
        print('  tool  %-18s %-8s %s %d bytes' % (t['id'], t['version'], artifact['sha256'][:12], artifact['size']))
    for a in sorted(apps, key=lambda x: x['id']):
        entry = app_entry(a, app_build, out_dir, args.base_url, args.skip_build)
        entries.append(entry)
        print('  app   %-18s %-8s %s %d bytes' % (a['id'], a['version'], entry['artifact']['sha256'][:12], entry['artifact']['size']))
    catalog = {'schema': 2, 'components': entries}
    catalog_file = os.path.join(out_dir, 'catalog.json')
    with open(catalog_file, 'w', encoding='utf-8', newline='\n') as fh:
        json.dump(catalog, fh, ensure_ascii=False, indent=2)
        fh.write('\n')
    for n in notes:
        print('  note: %s' % n)
    print('catalog: %s (%d component(s))' % (catalog_file, len(entries)))
    return 0


if __name__ == '__main__':
    sys.exit(main())
