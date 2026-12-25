import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { icon } from "../app/icons.js";

const css = readFileSync(new URL("../app/styles.css", import.meta.url), "utf8");
const app = readFileSync(new URL("../app/app.js", import.meta.url), "utf8");

test("loading do play é arco fino com degradê, sem preenchimento", () => {
  const svg = icon("loader-circle", 24, "play-spinner");
  // Nenhum círculo (era o que virava disco cheio com fill dos botões).
  assert.doesNotMatch(svg, /<circle/);
  // Trechos de arco, todos sem preenchimento, opacidade caindo.
  const opacities = [...svg.matchAll(/<path fill="none"[^>]*opacity="([\d.]+)"/g)]
    .map((m) => Number(m[1]));
  assert.ok(opacities.length >= 12, "arco em trechos");
  assert.equal(opacities[0], 1);
  for (let i = 1; i < opacities.length; i++) {
    assert.ok(opacities[i] < opacities[i - 1], "degradê desvanece");
  }
  assert.ok(opacities.at(-1) < 0.1, "cauda quase some");
  // CSS também trava o fill, em qualquer botão.
  assert.match(css, /\.play-spinner \{[^}]*fill: none !important;/);
  assert.match(css, /\.play-spinner path \{ fill: none !important; \}/);
  assert.match(css, /\.play-spinner \{ animation: play-spin/);
});

test("mesmo spinner em cards/linhas/biblioteca/player/mini/heróis", () => {
  // Ícone único via playBtnIconHtml (cards, linhas, biblioteca, heróis, fila).
  assert.match(app, /icon\(name, size, name === "loader-circle" \? "play-spinner" : ""\)/);
  // Player/miniplayer/barra do PC/letra.
  assert.match(app, /icon\("loader-circle", 24, "play-spinner"\)/);
});
