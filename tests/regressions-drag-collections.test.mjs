import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  canDrop, dragPayloadForItem, dropVerdict, emptyLibrary, isPlaylistSaved,
  libraryItems, normalizeLibrary, removeSavedPlaylist, savePlaylist,
} from "../app/library.js";

const app = readFileSync(new URL("../app/app.js", import.meta.url), "utf8");
const css = readFileSync(new URL("../app/styles.css", import.meta.url), "utf8");

test("arrastar álbum/playlist apaga destinos inválidos", () => {
  // Regras: álbum/playlist não entram em playlist nem em Baixadas.
  assert.equal(canDrop("album", "playlist").ok, false);
  assert.equal(canDrop("playlist", "playlist").ok, false);
  assert.equal(canDrop("album", "downloads").ok, false);
  assert.equal(canDrop("playlist", "downloads").ok, false);
  assert.equal(canDrop("track", "saved-playlist").ok, false);
  // UI: destino inválido esmaece durante o arrastar e limpa no fim.
  assert.match(app, /function markInvalidDropTargets\(payload\)/);
  assert.match(app, /el\.classList\.add\("is-drop-invalid"\)/);
  assert.match(app, /function endDragState\(\) \{\s*clearDragGhosts\(\);\s*clearDropMarks\(\);\s*clearInvalidDropTargets\(\);/);
  assert.match(css, /\.is-drop-invalid \{ opacity: 0\.6; \}/);
});

test("playlist do catálogo solta na Biblioteca vira atalho salvo", () => {
  const lib = emptyLibrary();
  const payload = dragPayloadForItem({
    type: "playlist", browseId: "PL123", title: "Treino pesado", thumbnail: "capa.jpg",
  });
  assert.equal(dropVerdict(payload, "library").action, "save-playlist");
  assert.equal(savePlaylist(lib, payload.item, 1000), "saved");
  // Não duplica — nem com o prefixo VL da página da playlist.
  assert.equal(savePlaylist(lib, { ...payload.item, browseId: "VLPL123" }), "duplicate");
  assert.equal(isPlaylistSaved(lib, "VLPL123"), true);
  // Aparece na Biblioteca (filtro Playlists) como atalho.
  const items = libraryItems(lib, "playlists");
  assert.deepEqual(items.map((i) => i.kind), ["liked", "saved-playlist"]);
  assert.equal(items[1].title, "Treino pesado");
  // Sobrevive à normalização (backup/reabrir) e remove pelo menu.
  const restored = normalizeLibrary(JSON.parse(JSON.stringify(lib)));
  assert.equal(restored.savedPlaylists.length, 1);
  assert.equal(removeSavedPlaylist(restored, "PL123"), true);
  assert.equal(restored.savedPlaylists.length, 0);
  // Playlist local arrastada para a Biblioteca não duplica atalho.
  const local = dragPayloadForItem({ type: "playlist", id: "pl-1", title: "Minha", local: true });
  assert.equal(dropVerdict(local, "library").ok, false);
  // Soltar aplica a ação nova.
  assert.match(app, /verdict\.action === "save-playlist"/);
  assert.match(app, /lib\.savePlaylist\(library\(\), payload\.item\)/);
});

test("cartão de arrastar aparece também saindo da prateleira", () => {
  // Item de prateleira entra no gesto por ponteiro (antes caía no
  // drag nativo intermitente e às vezes o cartão nem aparecia);
  // horizontal continua rolagem da prateleira.
  assert.doesNotMatch(app, /closest\?\.\("\.shelf, \[data-queue-handle\]/);
  assert.match(app, /inShelf: Boolean\(ev\.target\.closest\?\.\("\.shelf"\)\)/);
  assert.match(app, /candidate\.inShelf && Math\.abs\(dx\) > 6 && Math\.abs\(dx\) > Math\.abs\(dy\)/);
  // Item sem identificação avisa em vez de sumir em silêncio.
  assert.match(app, /"Não dá para arrastar este item\."/);
});

test("cabeçalho de artista/álbum/música/playlist mais baixo", () => {
  // Mobile: foto do artista 58dvh -> 42dvh; capa 74vw/320 -> 58vw/240.
  assert.match(css, /\.page-head\.is-artist \.page-head-hero \{ min-height: 42dvh; \}/);
  assert.match(css, /width: min\(58vw, 240px\)/);
  assert.doesNotMatch(css, /58dvh/);
  // PC: herói do artista e da capa menores, título/botões intactos.
  assert.match(css, /min-height: clamp\(300px, 36vh, 380px\)/);
  assert.match(css, /\.page-head\.is-cover \.page-head-hero \{ min-height: 248px; \}/);
});

test("título e artista sem fundo cinza, só sublinhado", () => {
  assert.match(css, /#mini-title:hover, #mini-title:active/);
  assert.match(css, /#now-title:hover, #now-title:active/);
  assert.match(css, /#now-panel-title:hover, #now-panel-title:active/);
  assert.match(css, /\.artist-link:hover, \.artist-link:active/);
  assert.match(css, /background: transparent;\s*text-decoration: underline; text-underline-offset: 3px;/);
});

test("Sobre o artista com o mesmo cartão da Letra", () => {
  assert.match(css, /#expanded-sections #section-lyrics-preview,\s*#expanded-sections #section-artist \{/);
  assert.match(css, /#section-artist \{\s*background: var\(--surface-section\);\s*border: 1px solid var\(--border-section\);\s*border-radius: var\(--radius-l\);/);
});

test("reprodução por ranges/MSE, sem URL direta como rota principal", () => {
  const app = readFileSync(new URL("../app/app.js", import.meta.url), "utf8");
  const full = readFileSync(new URL("../app/full-audio.js", import.meta.url), "utf8");
  // Range aberto no <audio> dá 403 em qualquer cliente (provado
  // ): toca baixando ranges de 256 KiB via MediaSource.
  assert.match(app, /async function playRangeStreaming/);
  assert.match(app, /via: "direto-mse"/);
  assert.match(full, /onChunk/);
  const load = app.slice(app.indexOf("async function loadCurrent"));
  assert.ok(load.indexOf("playRangeStreaming") < load.indexOf("api.fetchStreamUrl(track.videoId"),
    "ranges antes da URL direta de reserva");
  // Pré-carga da próxima baixa o Blob, não standby com URL direta.
  assert.match(app, /cacheBlob\(track\.videoId, entry\)/);
});

test("toast existe e erro de interface não trava a reprodução", () => {
  const app = readFileSync(new URL("../app/app.js", import.meta.url), "utf8");
  const html = readFileSync(new URL("../app/index.html", import.meta.url), "utf8");
  assert.match(html, /id="toast"/);
  assert.match(app, /if \(!el\) return; \/\/ aviso é cosmético/);
  assert.doesNotMatch(app, /video-fs/);
});
