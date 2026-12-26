import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");

test("botão de download na barra superior, só na web", () => {
  const html = read("app/index.html");
  // Nasce oculto e ao lado do ícone de usuário, nas duas barras.
  assert.match(html, /id="top-download"[^>]*hidden>[\s\S]*?id="top-user"/);
  assert.match(html, /id="mobile-download"[^>]*hidden>[\s\S]*?id="mobile-user"/);
  assert.match(html, /href="https:\/\/github\.com\/Felippedouglas\/Muux\/releases"/);
  const app = read("app/app.js");
  assert.match(app, /if \(!window\.muuxDesktop && !window\.Capacitor\) \{[\s\S]*?top-download[\s\S]*?mobile-download/);
});

test("versão atual em tudo, com notas da release", () => {
  const version = JSON.parse(read("package.json")).version;
  const escaped = version.replaceAll(".", "\\.");
  assert.match(read("app/version.js"), new RegExp(`MUUX_VERSION = "${escaped}"`));
  assert.match(read("app/sw.js"), new RegExp(`muux-${escaped}`));
  assert.match(read("src-tauri/Cargo.toml"), new RegExp(`version = "${escaped}"`));
  assert.match(read("src-tauri/tauri.conf.json"), new RegExp(`"version":"${escaped}"`));
  assert.equal(JSON.parse(read("plugins/muux-login/package.json")).version, version);
  assert.match(read(`docs/NOTAS-${version}.md`), /download/i);
});

test("download web aparece mesmo com HTML antigo em cache", () => {
  const app = read("app/app.js");
  assert.match(app, /document\.createElement\("a"\)/);
  assert.match(app, /\$\(userId\)\?\.before\(el\)/);
});

test("Atualizações oculto na web", () => {
  const app = read("app/app.js");
  assert.match(app, /platform === "web" \? \[\] :/);
  assert.match(app, /section === "updates" && !globalThis\.muuxDesktop && !globalThis\.Capacitor/);
  assert.match(app, /if \(updatePlatform\(\) === "web"\) return;/);
});

test("download colado no usuário também na nav de PC", () => {
  const css = read("app/styles.css");
  assert.match(css, /body\.is-web #topnav \.nav-download \{ margin-left: auto; \}/);
  assert.match(css, /body\.is-web #topnav \.nav-settings \{ margin-left: 0; \}/);
});

test("modal Baixar app: plataforma detectada e download direto", () => {
  const app = read("app/app.js");
  assert.match(app, /Baixar app/);
  assert.match(app, /function detectedDownloadPlatform\(\)/);
  assert.match(app, /Baixar para \$\{esc\(detectedInfo\.label\)\}/);
  assert.match(app, /updater\.pickAsset\(release, p\.key\)/);
  assert.match(app, /Ver todas as versões no GitHub/);
  assert.match(app, /Outras plataformas/);
  const html = read("app/index.html");
  assert.match(html, /<span>Baixar app<\/span>/);
});

test("instaladores com os nomes reais da release são reconhecidos", async () => {
  const { pickAsset } = await import("../app/updater.js");
  const asset = (name) => ({
    name,
    browser_download_url:
      `https://github.com/Felippedouglas/Muux/releases/download/v1.0.1/${name}`,
    size: 123,
  });
  const release = { tag_name: "v1.0.1", assets: [
    asset("Muux-1.0.1-android.apk"),
    asset("Muux_1.0.1_amd64.AppImage"),
    asset("Muux_1.0.1_amd64.deb"),
    asset("Muux_1.0.1_x64-setup.exe"),
  ] };
  assert.equal(pickAsset(release, "windows")?.name, "Muux_1.0.1_x64-setup.exe");
  assert.equal(pickAsset(release, "android")?.name, "Muux-1.0.1-android.apk");
  assert.equal(pickAsset(release, "linux-appimage")?.name, "Muux_1.0.1_amd64.AppImage");
  assert.equal(pickAsset(release, "linux-deb")?.name, "Muux_1.0.1_amd64.deb");
});

test("modal: outras plataformas com ícone do sistema (p.key, não p.id)", () => {
  const app = read("app/app.js");
  assert.match(app, /osIcon\(p\.key, 18\)/);
  assert.doesNotMatch(app, /osIcon\(p\.id/);
  assert.match(app, /osIcon\(detected, 20\)/);
});
