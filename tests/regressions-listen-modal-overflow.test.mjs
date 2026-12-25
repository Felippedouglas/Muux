import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../app/styles.css", import.meta.url), "utf8");
const section = css.slice(css.indexOf("modal/folha sem estourar"));

test("campos nome/código não estouram a largura do modal", () => {
  // Causa da barra horizontal: largura intrínseca do input de código.
  assert.match(css, /\.listen-name-field, \.listen-code-field \{[^}]*width: 100%; min-width: 0;/);
  assert.match(css, /\.listen-name-field input \{\s*width: 100%; min-width: 0; max-width: 100%;/);
  assert.match(css, /\.listen-code-field input \{\s*width: 100%; min-width: 0; max-width: 100%;/);
});

test("corpo do modal/folha sem rolagem horizontal", () => {
  assert.ok(section.length > 0, "seção do modal existe");
  assert.match(section, /#listen-sheet \{ overflow: hidden; \}/);
  assert.match(section, /#listen-sheet-body \{[^}]*width: 100%; min-width: 0; overflow-x: hidden;/);
  assert.match(section, /#listen-sheet-body > \* \{ min-width: 0; max-width: 100%; \}/);
});

test("estado em sala cabe na largura (código, QR, ações, membros)", () => {
  assert.match(section, /#listen-sheet-body \.listen-room-card \{[^}]*width: 100%; min-width: 0;/);
  assert.match(section, /#listen-sheet-body \.listen-room-code \{[^}]*clamp\(40px, 13vw, 52px\)/);
  assert.match(section, /#listen-sheet-body \.listen-qr-wrap svg \{[^}]*max-width: 100%;/);
  assert.match(section, /grid-template-columns: minmax\(0, 1fr\) minmax\(0, 1fr\)/);
});
