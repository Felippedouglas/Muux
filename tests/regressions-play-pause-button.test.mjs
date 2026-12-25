import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { playButtonIcon, queueSourceKey } from "../app/player-helpers.js";

const read = (rel) => fs.readFileSync(new URL(rel, import.meta.url), "utf8");
const app = read("../app/app.js");
const css = read("../app/styles.css");

test("tocando vira pause, pausada volta a play, carregando spinner", () => {
  assert.equal(playButtonIcon({ isCurrent: true, playing: true }), "pause");
  assert.equal(playButtonIcon({ isCurrent: true, playing: false }), "play");
  assert.equal(playButtonIcon({ isCurrent: true, playing: false, loading: true }), "loader-circle");
  // Buffer no meio tocando continua pause, igual ao player.
  assert.equal(playButtonIcon({ isCurrent: true, playing: true, loading: true }), "pause");
  // Outra faixa/coleção nunca vira pause.
  assert.equal(playButtonIcon({ isCurrent: false, playing: true }), "play");
  assert.equal(playButtonIcon(), "play");
});

test("chave da origem da fila casa com o botão da coleção", () => {
  assert.equal(queueSourceKey({ kind: "album", browseId: "MPRE1" }), "album:MPRE1");
  assert.equal(queueSourceKey({ kind: "playlist", browseId: "VLPL1" }), "playlist:VLPL1");
  assert.equal(queueSourceKey({ kind: "artist", browseId: "UC1" }), "artist:UC1");
  assert.equal(queueSourceKey({ kind: "local-playlist", playlistId: "p1" }), "local-playlist:p1");
  assert.equal(queueSourceKey({ kind: "liked" }), "liked");
  assert.equal(queueSourceKey({ kind: "downloads" }), "downloads");
  assert.equal(queueSourceKey(null), "");
  assert.equal(queueSourceKey({ kind: "album" }), "");
});

test("botão pause em todas as superfícies da faixa atual", () => {
  // Linha (capa + número), card, linha da busca, destaque, biblioteca.
  assert.match(app, /class="row-cover\$\{playBtnClass\(isCurrent\)\}"[^>]*playBtnAttrs\(trackPlayKey\(item\), 20, item\.title\)/);
  assert.match(app, /class="row-number\$\{playBtnClass\(isCurrent\)\}"[^>]*playBtnAttrs\(trackPlayKey\(item\), 20, item\.title\)/);
  assert.match(app, /class="card-play\$\{playBtnClass\(isActive\)\}"[^>]*playBtnAttrs\(playKey, 22, item\.title\)/);
  assert.match(app, /class="icon-btn item-row-play\$\{playBtnClass\(isActive\)\}"[^>]*playBtnAttrs\(playKey, 22, item\.title\)/);
  assert.match(app, /class="highlight-play\$\{playBtnClass\(isActive\)\}"[^>]*playBtnAttrs\(playKey, 20, item\.title\)/);
  assert.match(app, /class="library-play\$\{playBtnClass\(isActive\)\}"[^>]*playBtnAttrs\(playKey, 20, entry\.title\)/);
  // Herói da página, página da música e coleções locais.
  assert.match(app, /heroPlayBtnHtml\(browseId \? `\$\{kind\}:\$\{browseId\}` : "", title\)/);
  assert.match(app, /heroPlayBtnHtml\(trackPlayKey\(track\), track\.title, "track-play", trackIdx\)/);
  assert.match(app, /heroPlayBtnHtml\(`local-playlist:\$\{playlist\.id\}`, playlist\.name\)/);
  assert.match(app, /heroPlayBtnHtml\("liked", "Músicas curtidas"\)/);
  assert.match(app, /heroPlayBtnHtml\("downloads", "Baixadas"\)/);
  // Fila: capa da atual é botão pause/play.
  assert.match(app, /class="queue-cover queue-cover-btn is-current-play-btn"\$\{playBtnAttrs\(trackPlayKey\(t\), 20, t\.title\)\}/);
  // Menu da faixa/coleção atual vira Pausar/Retomar.
  assert.match(app, /function playMenuOption\(key, label, fn\)/);
  assert.match(app, /uiPlaying \? "pause" : "play", uiPlaying \? "Pausar" : "Retomar"/);
});

test("clicar no botão ativo pausa/retoma; linha não reinicia", () => {
  // Interceptação antes das ações de tocar: ativo alterna play/pause.
  const intercept = app.indexOf("if (el.dataset.playToggle && isActivePlayKey(el.dataset.playToggle))");
  const playCase = app.indexOf('case "play": openItem(item); break;');
  assert.ok(intercept > 0 && playCase > intercept);
  assert.match(app, /isActivePlayKey\(el\.dataset\.playToggle\)\) \{\s*togglePlay\(\);\s*return;/);
  // Fila: botão da capa alterna; resto da linha atual não reinicia.
  assert.match(app, /ev\.target\.closest\("\[data-play-toggle\]"\)\) \{ togglePlay\(\); return; \}/);
  assert.match(app, /index === store\.queueIndex\) \{ keepCurrentPlaying\(store\.queue\[index\]\);/);
  // Guarda da faixa atual intacta.
  assert.match(app, /if \(keepCurrentPlaying\(target\)\) return;/);
});

test("ícone acompanha o estado ao vivo, sem recarregar", () => {
  assert.match(app, /function refreshPlayButtons\(\)/);
  assert.match(app, /\$\$\("\[data-play-toggle\]"\)\.forEach/);
  // updatePlayerUi e updatePlayingRows sincronizam e atualizam.
  assert.match(app, /uiPlaying = playing;\s*uiPlayLoading = loading;\s*refreshPlayButtons\(\);/);
  assert.match(app, /uiPlaying = isPlaying\(\);\s*uiPlayLoading = playLoading && !uiPlaying && Boolean\(cur\);/);
  // Botão ativo visível sem hover.
  assert.match(css, /\.row-cover\.is-current-play-btn \.row-cover-overlay \{ opacity: 1; \}/);
  assert.match(css, /\.card-play\.is-current-play-btn, \.library-play\.is-current-play-btn \{\s*opacity: 1; transform: none;/);
  assert.match(css, /\.highlight-play\.is-current-play-btn \{\s*opacity: 1; transform: translateY\(-50%\);/);
  assert.match(css, /\.queue-cover-overlay \{/);
});
