import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { isSameTrackAsCurrent } from "../app/player-helpers.js";

const read = (rel) => fs.readFileSync(new URL(rel, import.meta.url), "utf8");
const app = read("../app/app.js");

// Fila tocando a versão áudio: videoId trocado, original guardado.
const current = { videoId: "audioWhisper1", sourceVideoId: "videoWhisper1" };
const map = { videoWhisper1: { videoId: "audioWhisper1" } };

test("mesma música pelo id, pelo original e pelo mapa", () => {
  assert.equal(isSameTrackAsCurrent(current, { videoId: "audioWhisper1" }, map), true);
  // Clicou na versão vídeo da lista enquanto toca a versão áudio.
  assert.equal(isSameTrackAsCurrent(current, { videoId: "videoWhisper1" }, map), true);
  // Tocando a versão vídeo, clicou na versão áudio da busca.
  const playingVideo = { videoId: "videoWhisper1" };
  assert.equal(isSameTrackAsCurrent(playingVideo, { videoId: "audioWhisper1" }, map), true);
  assert.equal(isSameTrackAsCurrent(current, { videoId: "outraMusica01" }, map), false);
  assert.equal(isSameTrackAsCurrent(null, { videoId: "audioWhisper1" }, map), false);
  assert.equal(isSameTrackAsCurrent(current, null, map), false);
  assert.equal(isSameTrackAsCurrent(current, { videoId: "videoWhisper1" }), true);
});

test("playQueue absorve clique na faixa atual", () => {
  assert.match(app, /function keepCurrentPlaying\(item\)/);
  // Tocando ou carregando: nada acontece.
  assert.match(app, /if \(isPlaying\(\) \|\| playLoading\) return true;/);
  // Pausada: só retoma, sem remontar fila nem zerar posição.
  assert.match(app, /audioEl\.src && !audioEl\.ended\) \{\s*enginePlay\(\);/);
  // Guarda no playQueue antes de remontar a fila.
  const guard = app.indexOf("if (keepCurrentPlaying(target)) return;");
  const remount = app.indexOf("store.queue = queue;", guard);
  assert.ok(guard > 0 && remount > guard);
  // Rádio e sincronia são as intenções forçadas.
  assert.equal((app.match(/null, \{ force: true \}\)/g) || []).length, 1);
  assert.match(app, /force: true, startPosition: plan\.position/);
  // Linha atual da fila não pausa mais via toggle.
  assert.match(app, /index === store\.queueIndex\) \{ keepCurrentPlaying\(store\.queue\[index\]\);/);
  assert.doesNotMatch(app, /index === store\.queueIndex\) \{ togglePlay\(\)/);
});
