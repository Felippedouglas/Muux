import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const app = readFileSync(new URL("../app/app.js", import.meta.url), "utf8");
const css = readFileSync(new URL("../app/styles.css", import.meta.url), "utf8");

test("descrição do Ouvir junto só na página, não no modal/folha", () => {
  // Uma única ocorrência: a do hero da página.
  const hits = app.match(/Crie uma sala, compartilhe o código/g) || [];
  assert.equal(hits.length, 1);
  const page = app.slice(app.indexOf("function listenCardHtml"),
    app.indexOf("function listenSheetHtml"));
  assert.match(page, /Crie uma sala, compartilhe o código e ouçam a mesma/);
  const sheet = app.slice(app.indexOf("function listenSheetHtml"));
  assert.doesNotMatch(sheet, /Crie uma sala, compartilhe o código/);
  assert.doesNotMatch(app, /listen-sheet-desc/);
  assert.doesNotMatch(css, /listen-sheet-desc/);
  // Descrição da página sem o trecho final.
  assert.doesNotMatch(app, /onde cada um estiver/);
  assert.match(page, /música, juntos\.<\/p>/);
});
