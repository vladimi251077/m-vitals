#!/usr/bin/env python3
"""Build the read-only, experimental Webasto monitor using the Store donor SDK."""
import argparse
import os
import build
import localize
from build_bmw_mgu import release_version


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('app', choices=('bmw_mgu_heater_monitor',))
    p.add_argument('--no-sdk', action='store_true', help='Offline package check only')
    args = p.parse_args()
    build.APPS = os.path.join(build.ROOT, 'bmw-mgu', 'apps')
    localize.package_version = release_version
    build.build(args.app, language='ru', no_sdk=args.no_sdk)


if __name__ == '__main__':
    main()
