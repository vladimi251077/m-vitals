#!/usr/bin/env python3
"""Build the BMW-MGU HUD, Service and Winter entries in the Branch catalog."""

import argparse
from pathlib import Path
import shutil
from tempfile import TemporaryDirectory

import build
from build_bmw_mgu import release_version
import localize


MODELS = {
    "bmw_mgu_hud_pro": "hud-fixtures.js",
    "bmw_mgu_service_log": "service-records.js",
    "bmw_mgu_winter_health": "winter-fields.js",
}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("app", choices=MODELS)
    parser.add_argument("--no-sdk", action="store_true", help="Build a package for an offline check")
    args = parser.parse_args()
    root = Path(build.ROOT) / "bmw-mgu"
    localize.package_version = release_version

    # Keep generated inputs in the build output area, away from the source checkout.
    dist = Path(build.DIST)
    dist.mkdir(exist_ok=True)
    with TemporaryDirectory(prefix="id7-source-", dir=dist) as temp:
        apps = Path(temp)
        app = apps / args.app
        shutil.copytree(root / "apps" / args.app, app)
        for name in ("surface.js", MODELS[args.app]):
            shutil.copyfile(root / "id7-shared" / name, app / name)
        build.APPS = str(apps)
        build.build(args.app, language="ru", no_sdk=args.no_sdk)


if __name__ == "__main__":
    main()
