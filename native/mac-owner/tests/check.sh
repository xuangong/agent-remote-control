#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
tmp=$(cd "$tmp" && pwd -P)
mkdir -m 700 "$tmp/state"
swiftc Enrollment.swift Controller.swift LaunchAgent.swift tests/main.swift -o "$tmp/check"
# macOS alarm bounds this single native scenario and each reader.
bounded() { perl -e 'alarm 10; exec @ARGV or die $!' "$@"; }
fingerprint=$(bounded "$tmp/check" "$tmp/state")
for version in 0.3.66 0.3.67; do
  git show "controller-v$version:packages/agent-controller/src/local-owner-key.ts" > "$tmp/reader.mts"
  bounded node --input-type=module - "$tmp" "$fingerprint" <<'JS'
import assert from 'node:assert/strict';
import { stat } from 'node:fs/promises';
const [, , root, fingerprint] = process.argv;
const { ownerKeyAtStartup } = await import(root + '/reader.mts');
const owner = await ownerKeyAtStartup(root + '/state');
assert.match(fingerprint, /^[a-f0-9]{64}$/);
assert.equal(owner.fingerprint, fingerprint);
assert.equal((await stat(root + '/state/owner-public-key.spki')).mode & 0o777, 0o600);
await owner.check();
JS
  echo "Controller $version accepted the temporary owner file and fingerprint"
done
