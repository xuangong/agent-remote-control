#!/bin/sh
# Narrow offline checks. Never run the signed release steps or open the assistant.
set -eu
cd "$(dirname "$0")/../.."
tmp=$(mktemp -d /private/tmp/arc-owner-preflight.XXXXXXXX)
trap 'rm -rf "$tmp"' EXIT
mkdir "$tmp/home" "$tmp/temp"
export HOME="$tmp/home" TMPDIR="$tmp/temp"
timeout 45 xcrun swiftc -swift-version 6 distribution/Policy.swift tests/distribution/main.swift -o "$tmp/test"
timeout 10 "$tmp/test"
timeout 60 sh build.sh "$tmp"
reject() {
  if timeout 90 sh distribute.sh "$@" > "$tmp/result" 2>&1; then
    echo "Unexpected acceptance" >&2
    exit 1
  fi
  grep -F 'Distribution blocked.' "$tmp/result"
}
app="$tmp/ARC Owner Setup.app"
reject preflight ABCDE12345 FGHIJ12345 "$app"
grep -q 'Developer ID Application' "$tmp/result"
reject package ABCDE12345 FGHIJ12345 "$app" "$tmp/new.zip"
grep -q 'Developer ID Application' "$tmp/result"
test ! -e "$tmp/new.zip"
reject package ABCDE12345 FGHIJ12345 "$app" "$app/Contents/inside.zip"
grep -q 'outside the app' "$tmp/result"
printf 'retain' > "$tmp/existing.zip"
reject package ABCDE12345 FGHIJ12345 "$app" "$tmp/existing.zip"
test "$(cat "$tmp/existing.zip")" = retain
reject prepare 'wrong' FGHIJ12345 "$tmp/missing" "$tmp/stage"
test ! -e "$tmp/stage"
ln -s Info.plist "$app/Contents/embedded.provisionprofile"
reject preflight ABCDE12345 FGHIJ12345 "$app"
grep -q 'non-link' "$tmp/result"
