import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const app = readFileSync(new URL("../app/app.js", import.meta.url), "utf8");
const css = readFileSync(new URL("../app/styles.css", import.meta.url), "utf8");

test("Ouvir junto ocupa a largura toda, sem coluna centrada", () => {
  assert.match(css, /\.settings-page:has\(\.listen-page\) \{ max-width: none; \}/);
  assert.match(css, /\.listen-page \{\s*\n\s*width: 100%;/);
  assert.doesNotMatch(css, /\.listen-page \{\s*\n\s*max-width: 560px/);
  assert.match(css, /@media \(min-width: 900px\) \{[\s\S]*?\.listen-setup-cols \{/);
  assert.match(css, /\.listen-room-card \{\s*\n\s*display: grid; grid-template-columns:/);
  assert.match(app, /listen-setup-cols/);
  assert.match(app, /listen-room-main/);
  assert.match(app, /listen-room-side/);
});

test("descrição curta, sem detalhe técnico", () => {
  assert.match(app, /Crie uma sala, compartilhe o código e ouçam a mesma/);
  assert.doesNotMatch(app, /com quem estiver em qualquer rede — Wi-Fi ou 4G/);
  assert.doesNotMatch(app, /Sem conta: só o código de 4 dígitos/);
});
