#!/usr/bin/env bash
# Usage: source ci/install-java.sh   -- puts a Temurin JRE 21 on PATH. node:22 (Debian 12) has no openjdk-21 package,
# and the Firebase Firestore/Storage emulators need Java 21+.
set -euo pipefail
dir="${JAVA_DIR:-/workspace/java}"
if [ ! -x "$dir/bin/java" ]; then
  mkdir -p "$dir"
  curl -fsSL --retry 3 "https://api.adoptium.net/v3/binary/latest/21/ga/linux/x64/jre/hotspot/normal/adoptium" | tar xz -C "$dir" --strip-components=1
fi
export PATH="$dir/bin:$PATH"
java -version
