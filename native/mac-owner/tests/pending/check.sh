#!/bin/sh
set -eu
cd "$(dirname "$0")/../../../.."
tmp=$(mktemp -d /private/tmp/arc-legacy-build.XXXXXXXX)
trap 'rm -rf "$tmp"' EXIT
export TEST_ARCHIVES=${1:?Supply absolute path to the reviewed releases}
export TEST_REVIEW="$tmp/review"
export HOME="$tmp" TMPDIR="$tmp"
timeout 75 /usr/bin/xcrun swiftc -swift-version 6 -target "$(uname -m)-apple-macos13.0" \
  native/mac-owner/Enrollment.swift native/mac-owner/Controller.swift native/mac-owner/LegacyReview.swift \
  native/mac-owner/tests/pending/main.swift -o "$TEST_REVIEW"
timeout 170 node --test --test-timeout=60000 native/mac-owner/tests/pending/check.mjs
