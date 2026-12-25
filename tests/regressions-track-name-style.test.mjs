import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../app/styles.css", import.meta.url), "utf8");

test("nome da música sem fundo cinza ao clicar/arrastar", () => {
  assert.match(css, /button\.track-title:active \{\s*text-decoration: underline/);
  assert.match(css, /button\.track-title, button\.track-title:hover,\s*button\.track-title:active, button\.track-title:focus-visible \{\s*background: transparent;/);
  const dropOk = css.match(/\.is-drop-ok \{([^}]*)\}/)?.[1] || "";
  assert.ok(!dropOk.includes("background"), "alvo de soltar sem fundo");
  assert.match(css, /body\.is-dragging \.library-row:hover/);
});
