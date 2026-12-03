#!/usr/bin/env bash
# Builds the signed KOVO Android app on the VPS (the only place with the signing key) and downloads it
# to android/dist/. With --publish it also puts it at https://kovo.1zayd1.tech/download/kovo.apk.
#   bash sites/kovo/android/scripts/build-release.sh <version code> <version name> [--publish]
#   e.g. bash sites/kovo/android/scripts/build-release.sh 1 1.0.0 --publish
# Firebase (ringing while closed): put firebase.properties (appId, apiKey, projectId, senderId)
# in /home/builder/kovo-android/ on the VPS; it is never in git.
set -euo pipefail
CODE="${1:?version code, higher than the last published one}"
NAME="${2:?version name, like 1.0.0}"
PUBLISH="${3:-}"
VPS=root@45.9.190.236
cd "$(dirname "$0")/.."
BUNDLE="$(mktemp -d)/kovo-android.tgz"
tar -czf "$BUNDLE" --exclude=build --exclude=.gradle --exclude=dist --exclude=firebase.properties .
scp -q -o BatchMode=yes "$BUNDLE" "$VPS:/tmp/kovo-android.tgz"
ssh -o BatchMode=yes "$VPS" "chmod 644 /tmp/kovo-android.tgz; su - builder -s /bin/bash -c '
  set -e
  mkdir -p ~/kovo-android && cd ~/kovo-android
  tar -xzf /tmp/kovo-android.tgz
  export KOVO_VERSION_CODE=$CODE KOVO_VERSION_NAME=$NAME
  export KOVO_KEYSTORE=\$HOME/keys/kovo.p12 KOVO_KEYSTORE_PASSWORD=\$(cat \$HOME/keys/kovo-pass)
  export ANDROID_HOME=\${ANDROID_HOME:-/opt/android-sdk}
  echo sdk.dir=\$ANDROID_HOME > local.properties
  for f in ~/.profile ~/.bashrc; do [ -f \$f ] && . \$f || true; done
  G=\$(ls ./gradlew 2>/dev/null || command -v gradle || find \$HOME /opt /usr/local -type f -path \"*/bin/gradle\" 2>/dev/null | sort | tail -1)
  [ -n \"\$G\" ] || { echo \"Gradle was not found on the VPS\"; exit 1; }
  [ -f firebase.properties ] && echo \"Firebase: on\" || echo \"Firebase: OFF (no firebase.properties) - the app will not ring while closed\"
  \$G :app:assembleRelease --no-daemon -q
  APK=\$(ls -t app/build/outputs/apk/release/*.apk | head -1)
  /opt/android-sdk/build-tools/35.0.0/apksigner verify --print-certs \"\$APK\" | grep -m1 \"SHA-256\"
  cp \"\$APK\" /tmp/KOVO-$NAME.apk
'"
mkdir -p dist
scp -q -o BatchMode=yes "$VPS:/tmp/KOVO-$NAME.apk" "dist/KOVO-$NAME.apk"
ls -la "dist/KOVO-$NAME.apk"
if [ "$PUBLISH" = "--publish" ]; then
  ssh -o BatchMode=yes "$VPS" "install -d -o kovo -g kovo -m 755 /var/lib/kovo/downloads && install -o kovo -g kovo -m 644 /tmp/KOVO-$NAME.apk /var/lib/kovo/downloads/KOVO.apk && echo $NAME > /var/lib/kovo/downloads/KOVO.version && chown kovo:kovo /var/lib/kovo/downloads/KOVO.version && echo Published"
fi
