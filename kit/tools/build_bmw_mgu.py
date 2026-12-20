#!/usr/bin/env python3
"""Build the Russian BMW-MGU entries registered in this Store source."""

import argparse
import os

import build
import localize


def release_version(version, _language):
    """Keep package versions identical to the Store catalog's x.y.z versions."""
    return version


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("app", choices=("bmw_mgu", "bmw_mgu_redline", "bmw_mgu_live_data"))
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--no-sdk", action="store_true", help="Build an offline package without the donor SDK")
    mode.add_argument("--preview-only", action="store_true", help="Stage files for the offline UI preview")
    args = parser.parse_args()

    build.APPS = os.path.join(build.ROOT, "bmw-mgu", "apps")
    localize.package_version = release_version
    build.build(args.app, language="ru", preview_only=args.preview_only, no_sdk=args.no_sdk)


if __name__ == "__main__":
    main()
