import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const app = readFileSync(new URL("../app/app.js", import.meta.url), "utf8");
const css = readFileSync(new URL("../app/styles.css", import.meta.url), "utf8");

test("botão da biblioteca/card ativo centrado, sem subir no hover", () => {
  // Repouso (tocando): sem deslocamento.
  assert.match(css, /\.card-play\.is-current-play-btn, \.library-play\.is-current-play-btn \{\s*opacity: 1; transform: none;\s*\}/);
  // Hover/foco de card e biblioteca: também sem deslocamento.
  // Antes a regra era junta com o destaque e aplicava
  // translateY(-50%), empurrando o botão para cima.
  assert.match(css, /\.card:hover \.card-play\.is-current-play-btn,\s*\.card:focus-within \.card-play\.is-current-play-btn,\s*\.library-row:hover \.library-play\.is-current-play-btn,\s*\.library-row:focus-within \.library-play\.is-current-play-btn \{\s*opacity: 1; transform: none;\s*\}/);
  // Só o destaque (top: 50%) mantém o translateY(-50%).
  assert.match(css, /\.highlight-tile:hover \.highlight-play\.is-current-play-btn,\s*\.highlight-tile:focus-within \.highlight-play\.is-current-play-btn \{\s*opacity: 1; transform: translateY\(-50%\);\s*\}/);
  // Biblioteca: linha centra no flex e o botão se centra nela.
  assert.match(css, /\.library-row \{\s*display: flex; align-items: center;/);
  assert.match(css, /\.library-play \{\s*flex: none; align-self: center;/);
});

test("subtítulo de Baixadas sem tamanho em MB", () => {
  const paint = app.slice(app.indexOf("function paintDownloadsRows"),
    app.indexOf("refreshDownloads();", app.indexOf("function paintDownloadsRows")));
  assert.match(paint, /Playlist · \$\{count\} \$\{count === 1 \? "música" : "músicas"\}`/);
  assert.doesNotMatch(paint, /formatBytes|totalBytes/);
});
