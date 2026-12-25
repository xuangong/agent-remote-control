#!/bin/sh
# Build only. Signing and notarization belong to the distribution operator.
set -eu
cd "$(dirname "$0")"
destination=${1:?Supply an absolute output directory}
case "$destination" in /*) ;; *) exit 2;; esac
app="$destination/ARC Owner Setup.app"
mkdir "$app"
mkdir -p "$app/Contents/MacOS"
cat >"$app/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>org.orchardworks.arc.owner</string>
<key>CFBundleName</key><string>ARC Owner Setup</string>
<key>CFBundleExecutable</key><string>OwnerSetup</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>3</string>
<key>CFBundleShortVersionString</key><string>1.2</string>
<key>LSMinimumSystemVersion</key><string>13.0</string>
</dict></plist>
PLIST
xcrun swiftc -swift-version 6 -target "$(uname -m)-apple-macos13.0" -O Enrollment.swift Controller.swift LaunchAgent.swift LegacyReview.swift Keychain.swift main.swift -o "$app/Contents/MacOS/OwnerSetup"
plutil -lint "$app/Contents/Info.plist"
