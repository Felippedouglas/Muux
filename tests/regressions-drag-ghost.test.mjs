import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const app = readFileSync(new URL("../app/app.js", import.meta.url), "utf8");

test("nenhum fantasma de arrastar sobrevive ao fim do gesto", () => {
  // Limpeza apaga todos os fantasmas do DOM, não só um.
  assert.match(app, /function clearDragGhosts\(\) \{\s*\$\$\("\.drag-ghost"\)\.forEach\(\(el\) => el\.remove\(\)\);/);
  // Criar um fantasma novo apaga órfãos anteriores (não acumula).
  assert.match(app, /function makeDragGhost\(payload\) \{\s*clearDragGhosts\(\);/);
  // Todos os desfechos limpam: drop, dragend, pointerup/cancel,
  // Esc e perda de foco da janela.
  assert.match(app, /if \(!dragPayload\) \{ endDragState\(\); return; \}/);
  assert.match(app, /document\.addEventListener\("pointercancel", endDragState\)/);
  assert.match(app, /window\.addEventListener\("blur", endDragState\)/);
  assert.match(app, /ev\.key === "Escape"\) endDragState\(\)/);
  const pointerUp = app.indexOf('document.addEventListener("pointerup", () => {');
  assert.ok(pointerUp > app.indexOf("ghost.remove(); ghost = null;"),
    "limpeza do pointerup roda depois do drop da prateleira");
});

import {
  addTrackToPlaylist, createPlaylist, dragPayloadForItem,
  dropVerdict, emptyLibrary,
} from "../app/library.js";

test("arrastar inteiro — playlist adiciona, Baixadas baixa, fora não adiciona", () => {
  const lib = emptyLibrary();
  const playlist = createPlaylist(lib, "Favoritas");
  const faixa = dragPayloadForItem({
    type: "track", videoId: "v9", title: "Música", artists: [],
  });
  // Soltar exatamente sobre a playlist: adiciona uma vez só.
  assert.equal(dropVerdict(faixa, "playlist").action, "add-to-playlist");
  assert.equal(addTrackToPlaylist(lib, playlist.id, faixa.item), "added");
  assert.equal(addTrackToPlaylist(lib, playlist.id, faixa.item), "duplicate");
  assert.equal(playlist.tracks.length, 1);
  // Soltar sobre Baixadas: baixa.
  assert.equal(dropVerdict(faixa, "downloads").action, "download");
  // Soltar fora de destino válido: não adiciona a nada (nem curtidas).
  assert.equal(dropVerdict(faixa, "library").ok, false);
  assert.equal(lib.liked.length, 0);
  // O finish da prateleira não desiste com fantasma na tela.
  assert.match(app, /if \(!ghost && \(!shelf \|\| ev\.pointerId !== pointerId\)\) return;/);
});
