#!/bin/sh
set -eu
contents=dist/Orvyn.app/Contents
mkdir -p "$contents/MacOS"
cp desktop/Info.plist "$contents/"
swiftc -parse-as-library -module-cache-path "${TMPDIR:-/tmp}/orvyn-swift-cache" desktop/main.swift -o "$contents/MacOS/Orvyn"
codesign --force --sign - dist/Orvyn.app
