#!/usr/bin/env python3
"""Build the BMW-MGU navigation demonstration from its Store entry."""

import argparse
import os

import build
from build_bmw_mgu import release_version
import localize


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("app", choices=("bmw_mgu_navigation",))
    parser.add_argument("--no-sdk", action="store_true", help="Build a package for an offline check")
    args = parser.parse_args()
    build.APPS = os.path.join(build.ROOT, "bmw-mgu", "apps")
    localize.package_version = release_version
    build.build(args.app, language="ru", no_sdk=args.no_sdk)


if __name__ == "__main__":
    main()
