import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const app = readFileSync(new URL("../app/app.js", import.meta.url), "utf8");
const css = readFileSync(new URL("../app/styles.css", import.meta.url), "utf8");

test("Ouvir junto é modal centralizado no PC, folha só no celular", () => {
  // Celular: folha inferior com alça (base).
  assert.match(css, /#listen-sheet-backdrop \{[\s\S]*?align-items: flex-end/);
  assert.match(css, /@keyframes listen-sheet-in/);
  // PC: backdrop centra, modal com cantos todos arredondados, sem alça.
  const pc = css.slice(css.indexOf("/* PC: modal centralizado"));
  assert.match(pc, /@media \(min-width: 1024px\)/);
  assert.match(pc, /#listen-sheet-backdrop \{ align-items: center; padding: 16px; \}/);
  assert.match(pc, /border-radius: var\(--radius-xl\);/);
  assert.match(pc, /\.listen-sheet-handle \{ display: none; \}/);
  assert.match(pc, /\.listen-sheet-head \{ cursor: default; touch-action: auto; \}/);
  // Arrastar para fechar só no celular.
  assert.match(app,
    /attachSheetDrag\(\$\("#listen-sheet"\), \{\s*\n\s*\/\/ Arrastar para fechar só no celular[^\n]*\n\s*enabled: \(\) => isMobileLayout\(\) && !\$\("#listen-sheet-backdrop"\)\.hidden,/);
});

test("conteúdo da sala centrado, botões sem quebrar linha", () => {
  assert.match(css,
    /#listen-sheet-body \.listen-room-main,\s*\n#listen-sheet-body \.listen-room-side \{\s*\n\s*width: 100%; align-items: center; text-align: center;/);
  assert.match(css, /#listen-sheet-body \.listen-room-code \{ margin-inline: auto; \}/);
  assert.match(css, /#listen-sheet-body \.listen-qr-wrap \{ margin-inline: auto; \}/);
  // Compartilhar/Copiar código em colunas iguais, texto numa linha só.
  assert.match(css,
    /#listen-sheet-body \.listen-room-actions \{\s*\n\s*display: grid; grid-template-columns: 1fr 1fr;/);
  assert.match(css,
    /#listen-sheet-body \.listen-room-actions > button \{[^}]*white-space: nowrap;/);
  assert.match(css, /#listen-sheet-body \.listen-members-title \{ text-align: center; \}/);
  assert.match(css, /#listen-sheet-body \.listen-members \{ width: 100%; \}/);
});
