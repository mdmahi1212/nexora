#!/usr/bin/env bash
# Rebuild release/android/NEXORA.apk after changing gateway/app or the frontend (Git Bash, from nexora/).
# Needs the toolchain in %USERPROFILE%\nexora-tools (JDK 17, Android SDK 34, Gradle 8.7).
set -e
cd "$(dirname "$0")/.."
PY=android/app/app/src/main/python
SP=gateway/.venv/Lib/site-packages
rm -rf "${PY:?}/app" android/app/app/src/main/assets/web
cp -r gateway/app "$PY/app"
cp -r android/shims/pydantic android/shims/pydantic_settings android/shims/fastapi "$PY/"
cp -r "$SP/websockets" "$PY/" && find "$PY/websockets" -name "*.pyd" -delete
find "$PY" -name __pycache__ -prune -exec rm -rf {} +
cp -r gateway/build/frontend_dist android/app/app/src/main/assets/web
rm -rf android/app/app/src/main/assets/web/downloads  # installers are for the website only
T="$USERPROFILE/nexora-tools"
export JAVA_HOME="$(cygpath -w "$T/jdk/$(ls "$T/jdk" | head -1)")" ANDROID_HOME="$(cygpath -w "$T/android-sdk")"
(cd android/app && "$T/gradle-8.7/bin/gradle.bat" --no-daemon -q assembleRelease)
cp android/app/app/build/outputs/apk/release/app-release.apk release/android/NEXORA.apk
echo "built release/android/NEXORA.apk"
