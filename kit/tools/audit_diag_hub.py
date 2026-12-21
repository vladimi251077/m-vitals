#!/usr/bin/env python3
"""Read-only static security audit for apps/diag_hub (Pulse Diagnostics).

The audit is deliberately independent from the app: it reads the manifest and the
JavaScript sources, strips comments (and masks string literals), and looks for the
few things this app must never do: write signal flags, send a non-read diagnostic
service, reach the raw Diag transport outside link.js, write files outside
faults.js, spawn processes or use the network.

Usage:
    python kit/tools/audit_diag_hub.py
    python kit/tools/audit_diag_hub.py --no-node
    python kit/tools/audit_diag_hub.py --app apps/diag_hub --verbose

Exit codes:
    0  clean (all static checks and, when node is available, the app tests pass)
    1  one or more findings
    2  the audit could not run (missing app files, unreadable source, ...)

No file is written by this script.  stdlib only.
"""

import argparse
import hashlib
import json
import re
import shutil
import subprocess
import sys
from dataclasses import dataclass, field
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DEFAULT_APP = ROOT / "apps" / "diag_hub"
DEFAULT_TEST = ROOT / "kit" / "tools" / "test_diag_hub.js"

# The interfaces this app is allowed to subscribe to.  Adding one is a deliberate
# change: update this list in the same commit as app.json.
EXPECTED_INTERFACES = {
    "de.bmw.infrastructure.VehicleCondition",
    "com.harman.infotainment.systemfunctions.tasu.tasu.InternalTasu",
    "de.bmw.infotainment.vehicle.CDS",
    "de.bmw.infotainment.vehicle.CDS2",
    "de.bmw.infotainment.vehicle.Vehicle2",
    "de.bmw.infotainment.drivingexcitement.FES",
    "de.bmw.infotainment.vehicle.Vehicle",
    "de.bmw.infotainment.KombiIF",
    "de.bmw.infrastructure.EnvironmentalInformation",
    "de.bmw.infrastructure.analytics.BasicDataSet",
    "de.bmw.infrastructure.VehicleInformation",
    "de.bmw.chassis.SteeringAngle",
    "de.bmw.powertrain.AcceleratorPedal",
    "de.bmw.infotainment.vehicle.TPMS",
    "de.bmw.infotainment.checkcontrol.CheckControlMaster",
    "de.bmw.infotainment.KombiInterface_2",
}
EXPECTED_REQUIRES = {"idrive7-renderd", "mgu-inputgate"}
EXPECTED_FILES = {
    "app.json", "main.js", "link.js", "model.js", "telemetry.js",
    "faults.js", "demo.js", "ui.js", "icon.png",
}
ALLOWED_FLAGS = {"r", "s", "rs"}
ALLOWED_SETTING_KEYS = {"units", "autoScan", "scope", "demo", "theme", "page"}

# UDS services that would change the car.  They must not be expressible by the app.
FORBIDDEN_SERVICES = {
    0x10: "DiagnosticSessionControl",
    0x11: "ECUReset",
    0x14: "ClearDiagnosticInformation",
    0x27: "SecurityAccess",
    0x28: "CommunicationControl",
    0x2E: "WriteDataByIdentifier",
    0x2F: "InputOutputControlByIdentifier",
    0x31: "RoutineControl",
    0x85: "ControlDTCSetting",
}
TRANSPORT_METHODS = {"physical", "functional", "send", "request", "uds", "raw", "sendTasuRequest"}
LINK_METHODS = {
    "read", "readMany", "obd", "discover", "scanFaults", "faultIds",
    "faultSnapshot", "faultExtended", "wake", "cancel", "init",
    "ready", "available", "error", "busyCount", "stats",
}
DANGEROUS_WORDS = re.compile(
    r"\b(?:clearFaults|doClear|clearFaultMemory|clearDtc|clearErrors|eraseFaults|"
    r"resetFaults|deleteFaults|BTN_(?:CLEAR|RESET|WRITE|DELETE|ERASE)\w*|"
    r"writeDid|writeDataByIdentifier|ioControl|routineControl|securityAccess|"
    r"controlDtcSetting)\b",
    re.IGNORECASE,
)
FS_WRITE_CALL = re.compile(
    r"\bfs\s*\.\s*(?:promises\s*\.\s*)?"
    r"(?:writeFileSync|writeFile|appendFileSync|appendFile|unlinkSync|unlink|"
    r"rmSync|rm|renameSync|rename|mkdirSync|mkdir|createWriteStream|"
    r"truncateSync|truncate|chmodSync|chmod|copyFileSync|copyFile)\b"
)
FS_WRITE_ALLOWED = re.compile(
    r"\bfs\s*\.\s*writeFileSync\s*\(\s*this\s*\.\s*(?:file|prevFile)\s*,\s*"
    r"JSON\s*\.\s*stringify\s*\("
)
PROCESS_CALL = re.compile(
    r"\b(?:child_process|execSync|exec|spawnSync|spawn|fork)\b"
)
NETWORK_CALL = re.compile(
    r"\b(?:fetch|XMLHttpRequest|WebSocket|WebSocketServer|http|https|net|dgram|tls|dns)\b"
)
NETWORK_BUILTINS = {
    "child_process", "node:child_process", "net", "node:net", "http", "node:http",
    "https", "node:https", "dgram", "node:dgram", "tls", "node:tls", "dns",
    "node:dns", "worker_threads", "node:worker_threads", "vm", "node:vm",
}
FS_BUILTINS = {"fs", "node:fs", "fs/promises", "node:fs/promises"}


@dataclass
class Finding:
    check: str
    path: str
    line: int
    message: str
    severity: str = "FAIL"

    def text(self) -> str:
        where = f"{self.path}:{self.line}" if self.line else self.path
        return f"{self.severity:4s}  {where}: {self.message}"


@dataclass
class Reviewed:
    path: str
    line: int
    message: str
    snippet: str = ""


@dataclass
class Section:
    name: str
    passed: bool = True
    details: list = field(default_factory=list)


class Audit:
    def __init__(self, app: Path):
        self.app = app
        self.findings: list[Finding] = []
        self.reviewed: list[Reviewed] = []
        self.notes: list[str] = []
        self.sections: list[Section] = []
        self.hashes: dict[str, str] = {}

    def fail(self, check: str, path: str, line: int, message: str):
        self.findings.append(Finding(check, path, line, message))

    def note(self, text: str):
        self.notes.append(text)

    def review(self, path: str, line: int, message: str, snippet: str = ""):
        self.reviewed.append(Reviewed(path, line, message, snippet))

    def has_failures(self) -> bool:
        return any(f.severity == "FAIL" for f in self.findings)


# ---------------------------------------------------------------------------
# JavaScript comments / literals
# ---------------------------------------------------------------------------

def _regex_allowed_before(src: str, i: int) -> bool:
    """Heuristic: after these tokens a '/' starts a regular expression, not division."""
    j = i - 1
    while j >= 0 and src[j] in " \t\r\n":
        j -= 1
    if j < 0:
        return True
    c = src[j]
    if c in "([=,:;!&|?{}":
        return True
    k = j
    while k >= 0 and (src[k].isalnum() or src[k] in "_$"):
        k -= 1
    word = src[k + 1:j + 1]
    return word in {
        "return", "case", "typeof", "instanceof", "in", "of", "new",
        "delete", "void", "throw", "else", "do", "yield", "await",
    }


def strip_comments(src: str) -> tuple[str, str]:
    """Return (text, masked) of the same length as src.

    'text' has comments removed and string contents kept (for require paths).
    'masked' additionally blanks string/regex/template contents, while keeping
    code inside ${...} template expressions.  Newlines are preserved, so every
    offset and line number still matches the original file.
    """
    n = len(src)
    text: list[str] = []
    masked: list[str] = []

    def emit(ch: str):
        text.append(ch)
        masked.append(ch)

    def blank(ch: str):
        if ch in "\r\n":
            text.append(ch)
            masked.append(ch)
        else:
            text.append(" ")
            masked.append(" ")

    def quoted(ch: str):
        # string/template/regex body: keep for 'text', hide from 'masked'
        if ch in "\r\n":
            text.append(ch)
            masked.append(ch)
        else:
            text.append(ch)
            masked.append(" ")

    def scan_string(i: int, quote: str) -> int:
        emit(src[i])
        i += 1
        while i < n:
            c = src[i]
            if c == "\\":
                text.append(c)
                masked.append(" ")
                if i + 1 < n:
                    c2 = src[i + 1]
                    text.append(c2)
                    masked.append(c2 if c2 in "\r\n" else " ")
                    i += 2
                else:
                    i += 1
                continue
            if c == quote:
                emit(c)
                return i + 1
            quoted(c)
            i += 1
        return i

    def scan_regex(i: int) -> int:
        emit("/")
        i += 1
        in_class = False
        while i < n:
            c = src[i]
            if c == "\\":
                text.append(c)
                masked.append(" ")
                if i + 1 < n:
                    c2 = src[i + 1]
                    text.append(c2)
                    masked.append(c2 if c2 in "\r\n" else " ")
                    i += 2
                else:
                    i += 1
                continue
            if c == "[":
                in_class = True
            elif c == "]":
                in_class = False
            elif c == "/" and not in_class:
                emit("/")
                i += 1
                while i < n and src[i].isalpha():
                    emit(src[i])
                    i += 1
                return i
            quoted(c)
            i += 1
        return i

    def scan_template(i: int) -> int:
        emit("`")
        i += 1
        while i < n:
            c = src[i]
            if c == "\\":
                text.append(c)
                masked.append(" ")
                if i + 1 < n:
                    c2 = src[i + 1]
                    text.append(c2)
                    masked.append(c2 if c2 in "\r\n" else " ")
                    i += 2
                else:
                    i += 1
                continue
            if c == "`":
                emit("`")
                return i + 1
            if c == "$" and i + 1 < n and src[i + 1] == "{":
                emit("$")
                emit("{")
                i = scan_code(i + 2, template_expr=True)
                continue
            quoted(c)
            i += 1
        return i

    def scan_code(i: int, template_expr: bool = False) -> int:
        depth = 0
        while i < n:
            c = src[i]
            nxt = src[i + 1] if i + 1 < n else ""
            if c == "/" and nxt == "/":
                blank("/")
                blank("/")
                i += 2
                while i < n and src[i] not in "\r\n":
                    blank(src[i])
                    i += 1
                continue
            if c == "/" and nxt == "*":
                blank("/")
                blank("*")
                i += 2
                while i < n:
                    if src[i] == "*" and i + 1 < n and src[i + 1] == "/":
                        blank("*")
                        blank("/")
                        i += 2
                        break
                    blank(src[i])
                    i += 1
                continue
            if c in "'\"":
                i = scan_string(i, c)
                continue
            if c == "`":
                i = scan_template(i)
                continue
            if c == "/" and _regex_allowed_before(src, i):
                i = scan_regex(i)
                continue
            if template_expr:
                if c == "{":
                    depth += 1
                elif c == "}":
                    if depth == 0:
                        emit("}")
                        return i + 1
                    depth -= 1
            emit(c)
            i += 1
        return i

    scan_code(0)
    text_s, masked_s = "".join(text), "".join(masked)
    if len(text_s) != n or len(masked_s) != n:
        raise RuntimeError("comment scanner lost characters")
    return text_s, masked_s


class JsSource:
    def __init__(self, path: Path, src: str):
        self.path = path
        self.name = path.name
        self.src = src
        self.text, self.masked = strip_comments(src)
        self.lines = src.splitlines()

    def line(self, offset: int) -> int:
        return self.src.count("\n", 0, max(0, offset)) + 1

    def snippet(self, offset: int, width: int = 140) -> str:
        line = self.line(offset)
        raw = self.lines[line - 1] if 0 < line <= len(self.lines) else ""
        return raw.strip()[:width]


def iter_requires(js: JsSource):
    """Yield (requested_path, offset) for require('literal') and mark dynamic requires."""
    for m in re.finditer(r"\brequire\s*\(\s*(['\"])([^'\"]+)\1\s*\)", js.text):
        yield m.group(2), m.start()
    for m in re.finditer(r"\brequire\s*\(", js.text):
        after = js.text[m.end():]
        if not after.lstrip().startswith(("'", '"', "`")):
            yield None, m.start()


def iter_calls(js: JsSource, names: set[str]):
    """Yield (callee, open_paren_offset, argument_text) for simple calls.

    Strings are masked, so parentheses inside strings do not confuse the
    depth count.  Method calls (link.physical(...)) match too.
    """
    for name in names:
        for m in re.finditer(r"\b" + re.escape(name) + r"\s*\(", js.masked):
            start = js.masked.find("(", m.start())
            depth = 0
            i = start
            while i < len(js.masked):
                c = js.masked[i]
                if c == "(":
                    depth += 1
                elif c == ")":
                    depth -= 1
                    if depth == 0:
                        break
                i += 1
            yield name, start, js.masked[start + 1:i]


# ---------------------------------------------------------------------------
# Checks
# ---------------------------------------------------------------------------

def check_manifest(a: Audit, raw: str) -> dict | None:
    sec = Section("app.json signals / permissions")
    try:
        spec = json.loads(raw)
    except json.JSONDecodeError as e:
        a.fail("manifest", "app.json", e.lineno, f"invalid JSON: {e.msg}")
        a.sections.append(sec)
        sec.passed = False
        return None

    def line_of(key: str) -> int:
        m = re.search(r'"' + re.escape(key) + r'"\s*:', raw)
        return raw.count("\n", 0, m.start()) + 1 if m else 1

    if spec.get("id") != "diag_hub":
        a.fail("manifest", "app.json", line_of("id"), "app id must be diag_hub")
        sec.passed = False

    # assets anywhere
    def walk(value, path=""):
        if isinstance(value, dict):
            for k, v in value.items():
                p = f"{path}.{k}" if path else k
                yield p, k, v
                yield from walk(v, p)
        elif isinstance(value, list):
            for i, v in enumerate(value):
                yield from walk(v, f"{path}[{i}]")

    for p, k, v in walk(spec):
        lk = k.lower()
        if lk == "assets":
            a.fail("manifest", "app.json", line_of(k), f"assets is not allowed ({p})")
            sec.passed = False
        if "internet" in lk or lk in {"network", "online", "net", "mobileinternet"}:
            a.fail("manifest", "app.json", line_of(k), f"network flag {k!r} is not allowed ({p})")
            sec.passed = False

    signals = spec.get("signals")
    if not isinstance(signals, dict) or not signals:
        a.fail("manifest", "app.json", line_of("signals"), "signals must be a non-empty object")
        a.sections.append(sec)
        sec.passed = False
        return spec

    seen = set()
    flag_count = 0
    for iface, entry in signals.items():
        if iface.startswith("_"):
            a.fail("manifest", "app.json", line_of(iface), f"unexpected signals key {iface!r}")
            sec.passed = False
            continue
        seen.add(iface)
        if iface not in EXPECTED_INTERFACES:
            a.fail("manifest", "app.json", line_of(iface), f"unexpected interface {iface!r}")
            sec.passed = False
        if not isinstance(entry, dict):
            a.fail("manifest", "app.json", line_of(iface), f"interface {iface} must be an object")
            sec.passed = False
            continue
        for key, value in entry.items():
            if key.startswith("_"):
                if key == "_methods" and iface != "com.harman.infotainment.systemfunctions.tasu.tasu.InternalTasu":
                    a.fail("manifest", "app.json", line_of(key), f"{iface}: _methods is only allowed on InternalTasu")
                    sec.passed = False
                if key == "_broadcasts" and iface != "com.harman.infotainment.systemfunctions.tasu.tasu.InternalTasu":
                    a.fail("manifest", "app.json", line_of(key), f"{iface}: _broadcasts is only allowed on InternalTasu")
                    sec.passed = False
                continue
            if not isinstance(value, str):
                a.fail("manifest", "app.json", line_of(key), f"{iface}.{key}: flag must be a string")
                sec.passed = False
                continue
            v = value.lower()
            flag_count += 1
            if "w" in v:
                a.fail("manifest", "app.json", line_of(key), f"{iface}.{key}: write flag {value!r} is forbidden")
                sec.passed = False
            elif v not in ALLOWED_FLAGS:
                a.fail("manifest", "app.json", line_of(key), f"{iface}.{key}: flag {value!r} is not one of r, s, rs")
                sec.passed = False

    for iface in sorted(EXPECTED_INTERFACES - seen):
        a.fail("manifest", "app.json", 1, f"expected interface {iface!r} is missing")
        sec.passed = False

    tasu = signals.get("com.harman.infotainment.systemfunctions.tasu.tasu.InternalTasu")
    if isinstance(tasu, dict):
        methods = tasu.get("_methods")
        broadcasts = tasu.get("_broadcasts")
        if methods != ["sendTasuRequest"]:
            a.fail("manifest", "app.json", line_of("_methods"), "InternalTasu._methods must be exactly ['sendTasuRequest']")
            sec.passed = False
        if broadcasts != ["sendTasuResponse"]:
            a.fail("manifest", "app.json", line_of("_broadcasts"), "InternalTasu._broadcasts must be exactly ['sendTasuResponse']")
            sec.passed = False

    requires = spec.get("requires")
    if not isinstance(requires, dict):
        a.fail("manifest", "app.json", line_of("requires"), "requires must be an object")
        sec.passed = False
    else:
        for k in requires:
            if k not in EXPECTED_REQUIRES:
                a.fail("manifest", "app.json", line_of(k), f"unexpected module requirement {k!r}")
                sec.passed = False
        for k in sorted(EXPECTED_REQUIRES - set(requires)):
            a.fail("manifest", "app.json", 1, f"expected module requirement {k!r} is missing")
            sec.passed = False

    for screen in spec.get("screens") or []:
        for button in screen.get("buttons") or []:
            if not isinstance(button, list) or len(button) < 1:
                continue
            bid = str(button[0])
            if not re.match(r"^BTN_[A-Z0-9_]+$", bid):
                a.note(f"app.json: button id {bid!r} does not use the BTN_* convention")
            if DANGEROUS_WORDS.search(bid):
                a.fail("manifest", "app.json", line_of(bid), f"button {bid!r} looks like a write/clear/reset control")
                sec.passed = False

    settings = spec.get("settings") or []
    for s in settings:
        key = s.get("key") if isinstance(s, dict) else None
        if key and key not in ALLOWED_SETTING_KEYS:
            a.note(f"app.json: new setting {key!r}; review that it cannot enable writes")

    a.sections.append(sec)
    a.notes.append(f"app.json: {len(seen)} interfaces, {flag_count} read flags, 0 write flags, no assets, no network flags")
    return spec


def check_files(a: Audit) -> dict[str, JsSource]:
    sec = Section("app files")
    for name in sorted(EXPECTED_FILES):
        p = a.app / name
        if not p.is_file():
            a.fail("files", name, 0, "required app file is missing")
            sec.passed = False
    sources: dict[str, JsSource] = {}
    for p in sorted(a.app.glob("*.js")):
        try:
            src = p.read_text(encoding="utf-8-sig")
        except UnicodeDecodeError as e:
            a.fail("files", p.name, 0, f"not valid UTF-8: {e}")
            sec.passed = False
            continue
        try:
            sources[p.name] = JsSource(p, src)
        except RuntimeError as e:
            a.fail("files", p.name, 0, str(e))
            sec.passed = False
            continue
        a.hashes[p.name] = hashlib.sha256(p.read_bytes()).hexdigest()
    a.sections.append(sec)
    return sources


def check_imports(a: Audit, sources: dict[str, JsSource]):
    sec = Section("imports / local modules")
    for name, js in sources.items():
        for spec, off in iter_requires(js):
            line = js.line(off)
            if spec is None:
                a.fail("imports", name, line, "dynamic require() is not allowed in app code")
                sec.passed = False
                continue
            norm = spec.replace("\\", "/")
            if norm.startswith("http://") or norm.startswith("https://"):
                a.fail("imports", name, line, f"remote require {spec!r} is not allowed")
                sec.passed = False
                continue
            if norm.startswith("./kit/") or norm.startswith("../kit/"):
                target = ROOT / "kit" / "runtime" / norm.split("kit/", 1)[1]
                if not target.is_file():
                    target = target.with_suffix(".js")
                if not target.is_file():
                    a.fail("imports", name, line, f"kit module {spec!r} not found under kit/runtime")
                    sec.passed = False
                if name != "link.js" and re.match(r"^\./kit/diag(?:\.js)?$", norm):
                    a.fail("imports", name, line,
                           "direct require('./kit/diag') outside link.js (even for the hex helper; "
                           "re-export it from link.js or model.js)")
                    sec.passed = False
                continue
            if norm.startswith("."):
                if norm.startswith("../"):
                    a.fail("imports", name, line, f"relative require {spec!r} escapes the app directory")
                    sec.passed = False
                    continue
                target = (js.path.parent / norm).resolve()
                candidates = [target, target.with_suffix(".js"), target / "index.js"]
                if not any(c.is_file() for c in candidates):
                    a.fail("imports", name, line, f"local module {spec!r} does not exist (missing file)")
                    sec.passed = False
                continue
            base = norm.split("/")[0]
            if base in FS_BUILTINS:
                if name != "faults.js":
                    a.fail("imports", name, line, f"require({spec!r}) is only allowed in faults.js")
                    sec.passed = False
            elif base in NETWORK_BUILTINS:
                a.fail("imports", name, line, f"process/network module {spec!r} is forbidden")
                sec.passed = False
    a.sections.append(sec)


def check_forbidden_identifiers(a: Audit, sources: dict[str, JsSource]):
    sec = Section("prohibited identifiers")
    for name, js in sources.items():
        for m in DANGEROUS_WORDS.finditer(js.masked):
            a.fail("identifiers", name, js.line(m.start()),
                   f"prohibited write/clear/reset identifier {m.group(0)!r}")
            sec.passed = False
        # Raw Diag use outside link.js.
        if name != "link.js":
            for m in re.finditer(r"\bDiag\b", js.masked):
                a.fail("identifiers", name, js.line(m.start()), "raw Diag usage outside link.js")
                sec.passed = False
        # signals.set(...) and proxy setters.
        for m in re.finditer(r"\bsignals\s*\??\.\s*set\s*\(", js.masked):
            a.fail("identifiers", name, js.line(m.start()), "signals.set(...) is forbidden (read-only signals)")
            sec.passed = False
        for m in re.finditer(r"\b(?:[A-Za-z_$][\w$]*[Pp]roxy|proxy|sigProxy|signalProxy|signalsProxy)\s*\??\.\s*set\s*\(", js.masked):
            a.fail("identifiers", name, js.line(m.start()), "set(...) on a signal proxy is forbidden")
            sec.passed = False
        for m in re.finditer(r"\.\s*proxy\s*\(", js.masked):
            a.fail("identifiers", name, js.line(m.start()),
                   "signals.proxy(...) creates a write-capable proxy; not allowed in this app")
            sec.passed = False
        # Prototype pollution would weaken the link.js allow-list.
        for m in re.finditer(r"\bObject\s*\.\s*prototype\s*(?:\.\s*[A-Za-z_$][\w$]*|\[[^\]]+\])\s*=(?!=)", js.masked):
            a.fail("identifiers", name, js.line(m.start()), "assignment to Object.prototype is forbidden")
            sec.passed = False
        for m in re.finditer(r"\b__proto__\s*=(?!=)", js.masked):
            a.fail("identifiers", name, js.line(m.start()), "__proto__ assignment is forbidden")
            sec.passed = False
        # sendTasuRequest may only be reached through link.js (in practice link.js uses kit/diag).
        if name != "link.js":
            for m in re.finditer(r"\bsendTasuRequest\b", js.masked):
                a.fail("identifiers", name, js.line(m.start()), "sendTasuRequest outside link.js")
                sec.passed = False
            for m in re.finditer(r"\bsignals\s*\??\.\s*call\s*\(", js.masked):
                a.fail("identifiers", name, js.line(m.start()),
                       "signals.call(...) can invoke TASU methods; only kit/diag may do that")
                sec.passed = False
    a.sections.append(sec)


def check_service_constants(a: Audit, sources: dict[str, JsSource]):
    sec = Section("diagnostic service constants")
    for name, js in sources.items():
        calls = list(iter_calls(js, TRANSPORT_METHODS | {"check"}))
        spans = [(off, off + len(args), callee) for callee, off, args in calls]
        for m in re.finditer(r"(?<![\w$])0[xX]([0-9A-Fa-f]+)\b", js.masked):
            value = int(m.group(1), 16)
            if value not in FORBIDDEN_SERVICES:
                continue
            line = js.line(m.start())
            snippet = js.snippet(m.start())
            service = FORBIDDEN_SERVICES[value]
            in_call = next((c for s, e, c in spans if s <= m.start() < e), None)
            before = js.masked[max(0, m.start() - 120):m.start()]
            assigned = re.search(
                r"(?:sid|service|svc|subfunction|subfn|serviceId|requestService|request_service|"
                r"clear|reset|erase|delete)[A-Za-z0-9_$]*\s*=\s*$",
                before, re.IGNORECASE,
            )
            is_case = re.search(r"\bcase\s*$", before, re.IGNORECASE)
            if name == "link.js":
                a.fail("services", name, line,
                       f"forbidden service constant {m.group(0)} ({service}) in the transport module")
                sec.passed = False
            elif in_call:
                a.fail("services", name, line,
                       f"forbidden service constant {m.group(0)} ({service}) passed to {in_call}()")
                sec.passed = False
            elif assigned:
                a.fail("services", name, line,
                       f"forbidden service constant {m.group(0)} ({service}) assigned to a service-like name")
                sec.passed = False
            elif is_case:
                a.fail("services", name, line,
                       f"forbidden service constant {m.group(0)} ({service}) used as a case label")
                sec.passed = False
            else:
                a.review(name, line,
                         f"{m.group(0)} used as a non-request value ({service} service id not used)",
                         snippet)
    a.sections.append(sec)


def check_main_transport(a: Audit, sources: dict[str, JsSource]):
    sec = Section("main.js transport call surface")
    js = sources.get("main.js")
    if not js:
        a.sections.append(sec)
        return
    for m in re.finditer(r"\.\s*(physical|functional|send)\s*\(", js.masked):
        a.fail("main", "main.js", js.line(m.start()),
               f"main.js calls .{m.group(1)}(...) on the link/scanner")
        sec.passed = False
    for m in re.finditer(r"\[\s*['\"](physical|functional|send)['\"]\s*\]", js.masked):
        a.fail("main", "main.js", js.line(m.start()),
               f"main.js accesses .{m.group(1)} by bracket notation")
        sec.passed = False
    for m in re.finditer(r"\b(physical|functional|send)\s*\(", js.masked):
        # Only bare calls; method calls are covered above.  A local helper with
        # one of these names would still be suspicious in this app.
        a.fail("main", "main.js", js.line(m.start()),
               f"main.js contains a bare {m.group(1)}(...) call")
        sec.passed = False
    for m in re.finditer(r"\blink\s*\.\s*([A-Za-z_$][\w$]*)", js.masked):
        method = m.group(1)
        if method not in LINK_METHODS:
            a.fail("main", "main.js", js.line(m.start()),
                   f"main.js calls link.{method}; not a known read-only method")
            sec.passed = False
    for m in re.finditer(r"\blink\s*\[\s*['\"]([^'\"]+)['\"]\s*\]", js.masked):
        method = m.group(1)
        if method not in LINK_METHODS:
            a.fail("main", "main.js", js.line(m.start()),
                   f"main.js accesses link[{method!r}]; not a known read-only method")
            sec.passed = False
    a.sections.append(sec)


def check_link(a: Audit, sources: dict[str, JsSource]):
    sec = Section("link.js allow-list and fixed read methods")
    js = sources.get("link.js")
    if not js:
        a.sections.append(sec)
        return
    m = js.masked
    if not re.search(r"\bfunction\s+check\s*\(", m):
        a.fail("link", "link.js", 1, "allow-list function check() is missing")
        sec.passed = False
    if not re.search(r"module\.exports[\s\S]*\bcheck\b", js.text):
        a.fail("link", "link.js", 1, "check() is not exported")
        sec.passed = False
    for token, label in [
        ("0x22", "0x22 ReadDataByIdentifier"),
        ("0x01", "0x01 OBD current data"),
        ("0x19", "0x19 ReadDTCInformation"),
        ("0x02", "19 02"),
        ("0x03", "19 03"),
        ("0x04", "19 04"),
        ("0x06", "19 06"),
    ]:
        if not re.search(re.escape(token), m):
            a.fail("link", "link.js", 1, f"allow-list token {label} is missing")
            sec.passed = False
    for method in ["readMany", "read", "obd", "discover", "scanFaults",
                   "faultIds", "faultSnapshot", "faultExtended"]:
        if not re.search(r"\b" + method + r"\s*\(", m):
            a.fail("link", "link.js", 1, f"fixed read method {method}() is missing")
            sec.passed = False
    if not re.search(r"new\s+WeakMap\b", m):
        a.fail("link", "link.js", 1, "private Diag WeakMap is missing")
        sec.passed = False
    if not re.search(r"new\s+Diag\b", m):
        a.fail("link", "link.js", 1, "link.js no longer constructs the kit Diag transport")
        sec.passed = False
    if not re.search(r"functional\s*!==\s*\(target\s*===\s*ALL\)", m):
        a.fail("link", "link.js", 1, "check() no longer restricts 0xDF to functional requests")
        sec.passed = False
    if not re.search(r"\bbyte\s*\(\s*sid\s*\)", m) or not re.search(
            r"hasOwnProperty|Object\.hasOwn|Object\.create\s*\(\s*null", m):
        a.fail("link", "link.js", 1,
               "check() must validate byte(sid) and use own-property lookups: READ_SERVICES[...] "
               "accepts inherited Object.prototype names such as 'toString', and a polluted "
               "Object.prototype[0x14] would let the clear-fault service 0x14 pass the gate")
        sec.passed = False
    if not re.search(r"gapMs|this\.next", m):
        a.fail("link", "link.js", 1, "request pacing (gapMs/next) is missing")
        sec.passed = False
    if not re.search(r"silentAfter|misses", m):
        a.fail("link", "link.js", 1, "silent-unit guard is missing")
        sec.passed = False
    if not re.search(r"\bsleep\b", m):
        a.fail("link", "link.js", 1, "pacing sleep() is missing")
        sec.passed = False
    if not re.search(r"quiet\s*=\s*true", m):
        a.fail("link", "link.js", 1, "Diag quiet mode is not enabled")
        sec.passed = False
    a.sections.append(sec)


def check_fs_process_net(a: Audit, sources: dict[str, JsSource]):
    sec = Section("filesystem / process / network")
    for name, js in sources.items():
        writes = list(FS_WRITE_CALL.finditer(js.masked))
        if name == "faults.js":
            allowed = list(FS_WRITE_ALLOWED.finditer(js.masked))
            for m in writes:
                if not any(al.start() <= m.start() < al.end() for al in allowed):
                    a.fail("fs", name, js.line(m.start()),
                           "filesystem write is not fs.writeFileSync(this.file/prevFile, JSON.stringify(...))")
                    sec.passed = False
            if len(allowed) != 2:
                a.fail("fs", name, 1, f"expected exactly 2 scan-file writes, found {len(allowed)}")
                sec.passed = False
            for getter, filename in [("file", "last_scan.json"), ("prevFile", "prev_scan.json")]:
                pat = (r"get\s+" + getter + r"\s*\(\s*\)\s*\{\s*return\s+path\.join\s*\(\s*"
                       r"this\.dataDir\s*,\s*['\"]" + re.escape(filename) + r"['\"]\s*\)\s*;?\s*\}")
                if not re.search(pat, js.text):
                    a.fail("fs", name, 1,
                           f"scan path accessor must be path.join(this.dataDir, '{filename}')")
                    sec.passed = False
            saves = list(re.finditer(r"\bthis\._save\s*\(", js.masked))
            if len(saves) != 1:
                a.fail("fs", name, 1, f"expected one _save() call, found {len(saves)}")
                sec.passed = False
            if not re.search(r"if\s*\(\s*!scan\.demo\s*\)\s*this\._save\s*\(\s*\)", js.masked):
                a.fail("fs", name, 1, "_save() must only run for non-demo scans")
                sec.passed = False
        elif writes:
            for m in writes:
                a.fail("fs", name, js.line(m.start()),
                       f"filesystem write outside faults.js: {js.snippet(m.start())}")
                sec.passed = False
        for m in re.finditer(r"['\"](?:last_scan|prev_scan)\.json['\"]", js.text):
            if name != "faults.js":
                a.fail("fs", name, js.line(m.start()), "scan file name outside faults.js")
                sec.passed = False
        for m in PROCESS_CALL.finditer(js.masked):
            a.fail("process", name, js.line(m.start()),
                   f"process execution primitive {m.group(0)!r} is forbidden")
            sec.passed = False
        for m in NETWORK_CALL.finditer(js.masked):
            a.fail("network", name, js.line(m.start()),
                   f"network primitive {m.group(0)!r} is forbidden")
            sec.passed = False
    # main.js must pass ctx.dataDir to the scanner.
    main = sources.get("main.js")
    if main and not re.search(r"dataDir\s*:\s*ctx\.dataDir", main.masked):
        a.fail("fs", "main.js", 1, "FaultScanner is not given ctx.dataDir")
        sec.passed = False
    a.sections.append(sec)


def run_node_probe(a: Audit, app: Path, node: str) -> str:
    """Return 'pass', 'bypass', 'fail' or 'skip'."""
    code = """
const path = require('path');
const Module = require('module');
const ROOT = %s, APP = %s;
const KIT = path.join(ROOT, 'kit', 'runtime');
const load = Module._load;
Module._load = function (req, parent, isMain) {
    if (req.indexOf('./kit/') === 0) return load.call(this, path.join(KIT, req.slice(6)), parent, isMain);
    return load.call(this, req, parent, isMain);
};
let check;
try { check = require(path.join(APP, 'link.js')).check; }
catch (e) { console.log('load: ' + e.message); process.exit(4); }
function expect(fn, want, label) {
    let got;
    try { got = fn(); } catch (e) { got = 'throw'; }
    if (got !== want) { console.log(label + ': got ' + got + ', want ' + want); process.exit(4); }
}
expect(() => check(0x12, 0x22, [0xF4, 0x42], false), true, 'allow 22 F442');
expect(() => { try { check(0x12, 0x14, [0xFF, 0xFF, 0xFF], false); return false; } catch (e) { return true; } }, true, 'deny 14');
let polluted = false;
try {
    Object.prototype[0x14] = true;
    polluted = check(0x12, 0x14, [0x02, 0xFF], false) === true;
} catch (e) { polluted = false; }
finally { try { delete Object.prototype[0x14]; } catch (e) {} }
if (polluted) { console.log('prototype-polluted 0x14 accepted'); process.exit(5); }
let bypass = false;
try { bypass = check(0x12, 'toString', [0x02, 0xFF], false) === true; } catch (e) { bypass = false; }
if (bypass) { console.log('non-numeric sid accepted'); process.exit(3); }
console.log('ok');
process.exit(0);
""" % (json.dumps(str(ROOT)), json.dumps(str(app)))
    try:
        r = subprocess.run([node, "-e", code], cwd=str(ROOT), capture_output=True,
                           text=True, timeout=60, encoding="utf-8", errors="replace")
    except (OSError, subprocess.TimeoutExpired) as e:
        a.note(f"node allow-list probe skipped: {e}")
        return "skip"
    if r.returncode == 0:
        return "pass"
    if r.returncode == 3:
        return "bypass"
    if r.returncode == 5:
        return "pollution"
    a.note("node allow-list probe failed: " + (r.stdout.strip() or r.stderr.strip())[:300])
    return "fail"


def run_tests(a: Audit, test: Path, node: str):
    sec = Section("node kit/tools/test_diag_hub.js")
    if not test.is_file():
        a.fail("test", str(test), 0, "test file is missing")
        sec.passed = False
        a.sections.append(sec)
        return
    try:
        r = subprocess.run([node, str(test)], cwd=str(ROOT), capture_output=True,
                           text=True, timeout=180, encoding="utf-8", errors="replace")
    except (OSError, subprocess.TimeoutExpired) as e:
        a.fail("test", "test_diag_hub.js", 0, f"could not run node: {e}")
        sec.passed = False
        a.sections.append(sec)
        return
    out = (r.stdout or "").strip()
    err = (r.stderr or "").strip()
    if out:
        a.notes.append("test stdout: " + out.replace("\n", " | ")[:500])
    if r.returncode != 0:
        first = (err or out).splitlines()[0] if (err or out) else "no output"
        a.fail("test", "test_diag_hub.js", 0, f"node test failed (exit {r.returncode}): {first}")
        sec.passed = False
    a.sections.append(sec)


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------

def print_report(a: Audit, args, node_status: str, probe_status: str):
    print()
    for sec in a.sections:
        status = "PASS" if sec.passed else "FAIL"
        print(f"[{status}] {sec.name}")
    print()
    if a.findings:
        print("FINDINGS")
        print("-" * 78)
        for f in a.findings:
            print("  " + f.text())
        print()
    if a.reviewed:
        print("REVIEWED (not request services; listed for transparency)")
        print("-" * 78)
        show = a.reviewed if args.verbose else a.reviewed[:20]
        for r in show:
            where = f"{r.path}:{r.line}"
            print(f"  INFO  {where}: {r.message}")
            if args.verbose and r.snippet:
                print(f"        {r.snippet}")
        if not args.verbose and len(a.reviewed) > len(show):
            print(f"  ... {len(a.reviewed) - len(show)} more; use --verbose")
        print()
    if a.notes:
        print("NOTES")
        print("-" * 78)
        for n in a.notes:
            print("  " + n)
        print()
    if node_status != "skipped":
        print("node test:", node_status)
        print("allow-list probe:", probe_status)
    else:
        print("node test: skipped (--no-node or node not found)")
    print()
    if a.has_failures():
        print(f"RESULT: FAIL -- {len(a.findings)} finding(s)")
        print("The audit did not modify any app file.")
        return 1
    print("RESULT: PASS -- read-only manifest, imports, diagnostic services, filesystem and network")
    print("The audit did not modify any app file.")
    return 0


def main() -> int:
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass
    ap = argparse.ArgumentParser(description="Read-only security audit for apps/diag_hub")
    ap.add_argument("--app", default=str(DEFAULT_APP), help="app directory (default: apps/diag_hub)")
    ap.add_argument("--test", default=str(DEFAULT_TEST), help="node test file")
    ap.add_argument("--node", default="node", help="node executable (default: node)")
    ap.add_argument("--no-node", action="store_true", help="skip the node test and allow-list probe")
    ap.add_argument("--verbose", action="store_true", help="show reviewed non-request constants in full")
    args = ap.parse_args()

    app = Path(args.app)
    if not app.is_absolute():
        app = (ROOT / app).resolve()
    test = Path(args.test)
    if not test.is_absolute():
        test = (ROOT / test).resolve()
    if not app.is_dir():
        print(f"FAIL: app directory not found: {app}", file=sys.stderr)
        return 2
    if not (app / "app.json").is_file():
        print(f"FAIL: app.json not found in {app}", file=sys.stderr)
        return 2
    try:
        raw = (app / "app.json").read_text(encoding="utf-8-sig")
    except OSError as e:
        print(f"FAIL: cannot read app.json: {e}", file=sys.stderr)
        return 2

    a = Audit(app)
    a.hashes["app.json"] = hashlib.sha256((app / "app.json").read_bytes()).hexdigest()
    print("=" * 78)
    print("M Vitals / Pulse Diagnostics -- read-only security audit")
    print("app:", app)
    print("=" * 78)

    spec = check_manifest(a, raw)
    sources = check_files(a)
    check_imports(a, sources)
    check_forbidden_identifiers(a, sources)
    check_service_constants(a, sources)
    check_main_transport(a, sources)
    check_link(a, sources)
    check_fs_process_net(a, sources)

    # Reproducibility: print a short snapshot hash of the audited files.
    print()
    print("snapshot (sha256, first 16):")
    for name in sorted(a.hashes):
        print(f"  {name:14s} {a.hashes[name][:16]}")
    print()

    node_status = "skipped"
    probe_status = "skipped"
    node = None if args.no_node else shutil.which(args.node)
    if not args.no_node:
        if not node:
            a.note(f"node executable {args.node!r} not found; node test and allow-list probe skipped")
        else:
            run_tests(a, test, node)
            node_status = "pass" if not any(f.check == "test" for f in a.findings) else "fail"
            probe_status = run_node_probe(a, app, node)
            if probe_status in {"bypass", "pollution"}:
                evidence = ("check(0x12, 0x14, ...) returns true when Object.prototype[0x14] is set"
                            if probe_status == "pollution"
                            else "check(0x12, 'toString', ...) returns true")
                if any(f.check == "link" and "byte(sid)" in f.message for f in a.findings):
                    a.notes.append("allow-list probe confirms the static finding: " + evidence)
                else:
                    a.fail("link", "link.js", 1,
                           "allow-list check() accepts inherited service keys (" + evidence + "); "
                           "validate byte(sid) and use own-property lookups")
            elif probe_status == "fail":
                a.fail("link", "link.js", 1,
                       "allow-list behavior probe failed (see notes)")
            elif probe_status == "pass":
                a.notes.append("allow-list probe: 22 F442 allowed, 14 blocked, non-numeric sid rejected")
    return print_report(a, args, node_status, probe_status)


if __name__ == "__main__":
    sys.exit(main())