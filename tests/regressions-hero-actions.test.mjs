import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const app = readFileSync(new URL("../app/app.js", import.meta.url), "utf8");
const css = readFileSync(new URL("../app/styles.css", import.meta.url), "utf8");

test("ações do herói no mobile na ordem do PC, numa linha só", () => {
  const block = css.slice(css.indexOf("/* linha de ações"));
  assert.match(block, /\.page-head \.actions \{\s*flex-wrap: nowrap;/);
  const orderOf = (action) => {
    const m = block.match(new RegExp(`\\[data-action="${action}"\\][^{]*\\{ order: (\\d+)`));
    return m ? Number(m[1]) : null;
  };
  // Mesma ordem do PC: play, Seguir/Salvar, Sobre, aleatório,
  // rádio, compartilhar por último.
  assert.deepEqual(
    ["play-all", "save-page", "about-page", "shuffle-all", "radio-first", "share-page"].map(orderOf),
    [0, 1, 2, 3, 4, 5]);
  // Botões acompanham a largura da tela para caber sem quebrar.
  assert.match(block, /\.page-head \.hero-play \{\s*width: clamp\(44px, 13\.3vw, 56px\)/);
  assert.match(block, /\.page-head \.hero-icon-btn \{\s*width: clamp\(32px, 9\.4vw, 40px\)/);
  assert.match(block, /\.page-head \.hero-pill \{[^}]*white-space: nowrap;/);
});

test("lista numerada mostra capa ao lado do número", () => {
  // Número + capa sempre juntos na linha numerada (Top músicas,
  // álbum/playlist e Estatísticas, mesmo padrão).
  assert.match(app, /<\/button>\$\{coverBtn\}`/);
  assert.doesNotMatch(app, /showCover \? coverBtn/);
});
