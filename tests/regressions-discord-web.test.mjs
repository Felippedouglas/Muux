import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");
const app = read("app/app.js");

test("discord: só no aplicativo de PC, sem ponte web", () => {
  assert.doesNotMatch(app, /discord-web\.js/);
  assert.doesNotMatch(app, /createDiscordWebBridge/);
  assert.match(app,
    /const discordBridge = \(\) => window\.muuxDesktop\?\.discordConnect \? window\.muuxDesktop : null;/);
});

test("discord: mensagem específica para site e para mobile", () => {
  // No site o usuário pode estar no PC, mas mesmo assim não
  // funciona: tem que ser no aplicativo. No mobile, é no PC.
  assert.match(app, /window\.Capacitor\s*\n?\s*\? "Disponível apenas no PC\."\s*\n?\s*: "Disponível apenas no app para PC\."/);
  assert.match(app, /discordBlocked \? discordUnavailableText\(\)/);
});

test("versão atual em tudo, com notas da release", () => {
  const version = JSON.parse(read("package.json")).version;
  const escaped = version.replaceAll(".", "\\.");
  assert.match(read("app/version.js"), new RegExp(`MUUX_VERSION = "${escaped}"`));
  assert.match(read("app/sw.js"), new RegExp(`muux-${escaped}`));
  assert.doesNotMatch(read("app/sw.js"), /discord-web\.js/);
  assert.match(read("src-tauri/Cargo.toml"), new RegExp(`version = "${escaped}"`));
  assert.match(read("src-tauri/tauri.conf.json"), new RegExp(`"version":"${escaped}"`));
  assert.equal(JSON.parse(read("plugins/muux-login/package.json")).version, version);
  assert.match(read(`docs/NOTAS-${version}.md`), /Muux/);
});
