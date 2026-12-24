#!/bin/bash
# Builds the example app without Gradle: example/android/build/Corner.apk
set -euo pipefail
cd "$(dirname "$0")"
sdk="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
tools="$sdk/build-tools/$(ls "$sdk/build-tools" | sort -V | tail -1)"
platform="$sdk/platforms/$(ls "$sdk/platforms" | grep -E '^android-[0-9]+$' | sort -V | tail -1)/android.jar"
rm -rf build && mkdir -p build/classes
"$tools/aapt2" link -o build/raw.apk --manifest AndroidManifest.xml -I "$platform"
javac -nowarn -Xlint:none -source 11 -target 11 -classpath "$platform" -d build/classes $(find src -name '*.java')
"$tools/d8" --release --min-api 24 --lib "$platform" --output build $(find build/classes -name '*.class')
(cd build && zip -q raw.apk classes.dex)
"$tools/zipalign" -f 4 build/raw.apk build/Corner.apk
keytool -genkeypair -keystore build/debug.keystore -storepass android -keypass android -alias debug -dname CN=debug -keyalg RSA -validity 10000 2>/dev/null
"$tools/apksigner" sign --ks build/debug.keystore --ks-pass pass:android build/Corner.apk
echo "$PWD/build/Corner.apk"
