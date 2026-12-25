# Gera o instalador Windows (NSIS) do Muux via Tauri.
# Pré-requisitos (uma vez): Rust (rustup), Visual Studio Build Tools
# com "Desenvolvimento para desktop com C++" e Node.js.
# O WebView2 já vem no Windows 10/11 atualizado; o instalador baixa
# o runtime se faltar (downloadBootstrapper no tauri.conf.json).
$ErrorActionPreference = "Stop"
Set-Location (Join-Path $PSScriptRoot "..")
npm install
npx tauri build --bundles nsis
Write-Host "Instalador em src-tauri\target\release\bundle\nsis\"
