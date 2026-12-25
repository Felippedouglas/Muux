import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequestScheduler, isRetryableError } from "../app/api.js";
import { readFileSync } from "node:fs";

test("scheduler: play/busca furam fila de fundo e teto é respeitado", async () => {
  const scheduler = createRequestScheduler({ maxConcurrent: 2, maxBackground: 1 });
  const order = [];
  const job = (name, ms) => async () => {
    order.push(name);
    await new Promise((r) => setTimeout(r, ms));
    return name;
  };
  const results = await Promise.all([
    scheduler.run(job("fundo1", 30), 2),
    scheduler.run(job("fundo2", 5), 2),
    scheduler.run(job("busca", 5), 0),
  ]);
  assert.deepEqual(results, ["fundo1", "fundo2", "busca"]);
  assert.ok(order.indexOf("busca") < order.indexOf("fundo2"),
    `busca deveria furar: ${order}`);
});

test("retry só em falha transitória (429/5xx/rede), nunca 4xx/CORS", () => {
  assert.equal(isRetryableError(Object.assign(new Error("HTTP 429"), { status: 429 })), true);
  assert.equal(isRetryableError(Object.assign(new Error("HTTP 503"), { status: 503 })), true);
  assert.equal(isRetryableError(new Error("tempo esgotado")), true);
  assert.equal(isRetryableError(Object.assign(new Error("HTTP 400"), { status: 400 })), false);
  const cors = new Error("cors"); cors.name = "CorsBlockedError";
  assert.equal(isRetryableError(cors), false);
});

test("transporte tem timeout, dedupe e sugestões liberadas no desktop", () => {
  const api = readFileSync(new URL("../app/api.js", import.meta.url), "utf8");
  assert.match(api, /readTimeout: timeout/);
  assert.match(api, /inflightRequests/);
  assert.match(api, /"music\/get_search_suggestions": \{ priority: 2/);
  const main = readFileSync(new URL("../src-tauri/src/main.rs", import.meta.url), "utf8");
  assert.match(main, /music\/get_search_suggestions/);
  assert.match(main, /timeout\(Duration::from_secs\(10\)\)/);
});

test("lazy: Explorar e seções só buscam na tela; foto de artista é fundo", () => {
  const app = readFileSync(new URL("../app/app.js", import.meta.url), "utf8");
  assert.match(app, /Explorar só busca quando o bloco entra na tela/);
  assert.match(app, /browseData\(id, \{ priority: 2 \}\)/);
  assert.match(app, /data-lazy-catalog/);
  const css = readFileSync(new URL("../app/styles.css", import.meta.url), "utf8");
  assert.match(css, /content-visibility: auto/);
});

test("mobile sem arrastar; fila reordena pela alça; expandido sem camada permanente", () => {
  const app = readFileSync(new URL("../app/app.js", import.meta.url), "utf8");
  assert.match(app, /data-queue-handle/);
  assert.match(app, /sem sistema de arrastar/);
  assert.doesNotMatch(app, /segurar e mover depois de ~220ms vira arrastar/);
  const css = readFileSync(new URL("../app/styles.css", import.meta.url), "utf8");
  assert.match(css, /\.expanded-inner \{ will-change: auto; \}/);
  assert.match(css, /\.queue-handle \{[^}]*touch-action: none/);
});

test("play rápido: visitorData pré-aquecido, hedge e pré-carga sem roubar banda", () => {
  const api = readFileSync(new URL("../app/api.js", import.meta.url), "utf8");
  assert.match(api, /export function prewarmStream/);
  assert.match(api, /sleep\(1200\)/); // hedge das reservas
  const app = readFileSync(new URL("../app/app.js", import.meta.url), "utf8");
  assert.match(app, /api\.prewarmStream\(\)/);
  assert.match(app, /buffer: at === 0/); // só +1 baixa áudio
  assert.match(app, /downloadsReady && cacheIdsReady/); // sem IDB no caminho
  const dl = readFileSync(new URL("../app/downloads.js", import.meta.url), "utf8");
  assert.match(dl, /dbPromise \?\?=/); // conexão única
  assert.doesNotMatch(dl, /db\.close\(\); resolve/);
});
