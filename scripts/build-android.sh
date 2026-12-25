#!/usr/bin/env bash
# APK Android: continua Capacitor (já é leve, usa o WebView do
# aparelho). Roda a partir da raiz do repositório, sem tocar em app/.
# Pré-requisitos: JDK 21, Android SDK e Node.js.
set -euo pipefail
cd "$(dirname "$0")/.."
npm install
[ -d android ] || npx cap add android
npx cap sync android
cd android
./gradlew assembleDebug
echo "APK em android/app/build/outputs/apk/debug/"
