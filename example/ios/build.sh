#!/bin/bash
# Builds the example app for the simulator, without an Xcode project: example/ios/build/Corner.app
set -euo pipefail
cd "$(dirname "$0")"
app=build/Corner.app
rm -rf build && mkdir -p "$app"
cp Info.plist "$app/"
xcrun --sdk iphonesimulator swiftc Corner.swift -o "$app/Corner" -parse-as-library -O \
  -target "$(uname -m)-apple-ios17.0-simulator" \
  -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __entitlements -Xlinker Corner.entitlements
codesign --force --sign - "$app"
echo "$PWD/$app"
