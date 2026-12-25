import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { prefVisibleOn } from "../app/settings.js";
const read = (rel) => fs.readFileSync(new URL(rel, import.meta.url), "utf8");

test("opção de mobile não aparece no PC (e vice-versa)", () => {
  for (const pref of ["lyricsPreview", "keepScreenOn"]) {
    assert.equal(prefVisibleOn(pref, "mobile"), true);
    assert.equal(prefVisibleOn(pref, "desktop"), false);
    assert.equal(prefVisibleOn(pref, "web"), true);
  }
  // Opção comum aparece nos dois.
  assert.equal(prefVisibleOn("skipExplicit", "desktop"), true);
  assert.equal(prefVisibleOn("skipExplicit", "mobile"), true);
  const app = read("../app/app.js");
  assert.match(app, /onPlatform\("lyricsPreview"\)/);
  assert.match(app, /onPlatform\("keepScreenOn"\)/);
  // Indisponível não fica mais só com opacity nas Preferências.
  assert.doesNotMatch(app, /pref-unavailable[^"]*">\s*\$\{toggle\("pref-/);
});

test("explícita bloqueada no incorporado toca pelo download direto", () => {
  const app = read("../app/app.js");
  assert.match(app, /function playDirectBlob/);
  // Erro 101/150 tenta o Blob antes de pular para a próxima.
  const embed = app.slice(app.indexOf("function onEmbedError"),
    app.indexOf("function ensureTrackDetails"));
  assert.match(embed, /playDirectBlob/);
  assert.ok(embed.indexOf("playDirectBlob") < embed.indexOf("consecutiveErrors += 1"));
  // Pular explícitas continua desligado por padrão: só pula se o
  // usuário ligar a preferência.
  assert.match(read("../app/settings.js"), /skipExplicit: false/);
});
