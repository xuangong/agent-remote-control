#!/bin/sh
# Distribution operators sign and notarize separately. No signing or upload commands run here.
set -eu
cd "$(dirname "$0")"
tmp=$(mktemp -d /private/tmp/arc-owner-distribution.XXXXXXXX)
trap 'rm -rf "$tmp"' EXIT
/usr/bin/xcrun swiftc -swift-version 6 distribution/Policy.swift distribution/main.swift -o "$tmp/distribute"
"$tmp/distribute" "$tmp" "$@"
