#!/usr/bin/env bash
# Gera AppImage e .deb do Muux via Tauri.
# Pré-requisitos (Debian/Ubuntu, uma vez):
#   sudo apt install libwebkit2gtk-4.1-dev libgtk-3-dev \
#     libayatana-appindicator3-dev librsvg2-dev patchelf
#   Rust via rustup e Node.js.
set -euo pipefail
cd "$(dirname "$0")/.."
npm install
npx tauri build --bundles appimage,deb
echo "Pacotes em src-tauri/target/release/bundle/"
