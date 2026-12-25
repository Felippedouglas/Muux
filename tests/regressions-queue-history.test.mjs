import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { trimQueueHistory } from "../app/player-helpers.js";

test("fila guarda só as 5 últimas anteriores", () => {
  const queue = Array.from({ length: 60 }, (_, i) => ({ videoId: `v${i}` }));
  // 52 anteriores + atual + a seguir: ficam 5 anteriores.
  const trimmed = trimQueueHistory(queue, 52);
  assert.equal(trimmed.queueIndex, 5);
  assert.equal(trimmed.queue[5].videoId, "v52");
  assert.equal(trimmed.queue[0].videoId, "v47");
  assert.equal(trimmed.queue.length, 13);
  // Poucas anteriores: nada sai.
  assert.equal(trimQueueHistory(queue, 5).queue.length, 60);
  assert.equal(trimQueueHistory(queue, 0).queueIndex, 0);
  assert.equal(trimQueueHistory([], -1).queueIndex, -1);
  // Entrada não é mutada.
  assert.equal(queue.length, 60);
});

test("limite vale ao abrir e ao avançar de faixa", () => {
  const app = readFileSync(new URL("../app/app.js", import.meta.url), "utf8");
  assert.match(app, /trimQueueHistory\(merged\.queue, merged\.queueIndex\)/);
  assert.ok((app.match(/applyQueueHistoryLimit\(\)/g) || []).length >= 4);
});

test("páginas internas de Configurações têm botão voltar só no PC", () => {
  const app = readFileSync(new URL("../app/app.js", import.meta.url), "utf8");
  assert.match(app, /if \(section !== "main" && section !== "listen" &&\s*\n\s*platform === "desktop"\) \{[^}]*back\.className = "settings-back"/s);
  assert.match(app, /renderSettingsPage\("main", \{ push: true \}\)/);
});
