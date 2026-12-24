#!/bin/sh
set -eu
cd "$(dirname "$0")/../../../.."
tmp=$(mktemp -d /private/tmp/arc-owner-build-XXXXXXXX)
trap 'rm -rf "$tmp"' EXIT
export TEST_ARCHIVES=${1:?Directory with published 66.tgz and 67.tgz}
export TEST_WIZARD="$tmp/verify"
timeout 60 swiftc -swift-version 6 -target "$(uname -m)-apple-macos13.0" native/mac-owner/Enrollment.swift native/mac-owner/Controller.swift native/mac-owner/tests/live/main.swift -o "$TEST_WIZARD"
timeout 210 node --test --test-timeout=100000 native/mac-owner/tests/live/check.mjs
