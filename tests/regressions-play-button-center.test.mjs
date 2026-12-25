import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../app/styles.css", import.meta.url), "utf8");

test("play/pause do destaque sempre no centro vertical, sem pular no hover", () => {
  // Regra final do destaque: top 50% + translateY(-50%), sem bottom.
  assert.match(css, /\.highlight-play \{\s*top: 50%; bottom: auto; right: 6px; width: 36px; height: 36px;\s*transform: translateY\(-50%\) scale\(0\.9\);/);
  assert.match(css, /\.highlight-tile:hover \.highlight-play,\s*\.highlight-tile:focus-within \.highlight-play \{ transform: translateY\(-50%\) scale\(1\); \}/);
  // Botão ativo (pause) centrado em repouso e no hover: mesmo transform.
  assert.match(css, /\.highlight-play\.is-current-play-btn \{\s*opacity: 1; transform: translateY\(-50%\);\s*\}/);
  assert.match(css, /\.highlight-tile:hover \.highlight-play\.is-current-play-btn,\s*\.highlight-tile:focus-within \.highlight-play\.is-current-play-btn \{\s*opacity: 1; transform: translateY\(-50%\);\s*\}/);
  // Nada de ancorar o destaque embaixo.
  assert.doesNotMatch(css, /\.highlight-play \{[^}]*bottom: 6px/);
});

test("botão ativo de card/biblioteca sem deslocamento no hover", () => {
  assert.match(css, /\.card-play\.is-current-play-btn, \.library-play\.is-current-play-btn \{\s*opacity: 1; transform: none;\s*\}/);
  assert.match(css, /\.card:hover \.card-play\.is-current-play-btn,/);
  assert.match(css, /\.library-row:hover \.library-play\.is-current-play-btn,/);
});
