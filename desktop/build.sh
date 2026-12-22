#!/bin/sh
set -eu
contents=dist/Orvyn.app/Contents
mkdir -p "$contents/MacOS" "$contents/Resources"
cp desktop/Info.plist "$contents/"
cp desktop/Orvyn.icns "$contents/Resources/"
swiftc -parse-as-library -module-cache-path "${TMPDIR:-/tmp}/orvyn-swift-cache" desktop/main.swift -o "$contents/MacOS/Orvyn"
codesign --force --sign - dist/Orvyn.app
