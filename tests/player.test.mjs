// transição api->direct do incorporado, diagnóstico que
// acumula sem sobrescrever e montagem do Blob por fatias (proxy
// Lógica pura de app/embed.js e app/stream.js.
import test from "node:test";
import assert from "node:assert/strict";
import {
  EMBED_API_READY_TIMEOUT_MS,
  createDiagLog,
  describeAudioError,
  planEmbedTransition,
  streamHostOf,
} from "../app/embed.js";
import { playbackErrorReason } from "../app/player-helpers.js";
import {
  AUDIO_CHUNK_BYTES,
  assembleAudioParts,
  chunkOffsets,
  decodeBase64Chunk,
  nextChunkOffset,
  validateAudioChunk,
} from "../app/stream.js";

test("api sem onReady vira direct no timeout", () => {
  assert.equal(EMBED_API_READY_TIMEOUT_MS, 4000);
  const plan = planEmbedTransition(
    { mode: "api", ready: false }, "api-ready-timeout");
  assert.deepEqual(plan, {
    mode: "direct", ready: true, action: "start-direct", destroyApi: true,
  });
  // Timeout do script também destrava quem já estava em api.
  assert.equal(
    planEmbedTransition({ mode: "api", ready: false }, "script-timeout").action,
    "start-direct");
  // Sem modo ainda (script falhou antes): direct sem destruir nada.
  assert.deepEqual(
    planEmbedTransition({ mode: null, ready: false }, "script-error"),
    { mode: "direct", ready: true, action: "start-direct", destroyApi: false });
});

test("api pronta não é derrubada e direct é terminal", () => {
  assert.equal(
    planEmbedTransition({ mode: "api", ready: true }, "api-ready-timeout").action,
    "none");
  assert.deepEqual(
    planEmbedTransition({ mode: "api", ready: false }, "api-ready"),
    { mode: "api", ready: true, action: "flush", destroyApi: false });
  // Depois do plano B, onReady tardio do player destruído não volta.
  for (const event of ["api-ready", "api-ready-timeout", "script-error"]) {
    assert.deepEqual(
      planEmbedTransition({ mode: "direct", ready: true }, event),
      { mode: "direct", ready: true, action: "none", destroyApi: false });
  }
});

test("api pronta mas muda/recusada também vira direct, uma vez", () => {
  for (const event of ["api-not-playing", "api-error-153"]) {
    assert.deepEqual(
      planEmbedTransition({ mode: "api", ready: true }, event),
      { mode: "direct", ready: true, action: "start-direct", destroyApi: true });
  }
});

test("diagnóstico acumula com horário e mantém só as últimas 8", () => {
  const log = createDiagLog(8);
  const at = new Date(2026, 11, 22, 2, 3, 4);
  log.push("play “Faixa”", at);
  log.push("stream: ANDROID_VR 1.65.10: OK", at);
  log.push("motor final: próprio (proxy)", at);
  assert.deepEqual(log.lines(), [
    "02:03:04 play “Faixa”",
    "02:03:04 stream: ANDROID_VR 1.65.10: OK",
    "02:03:04 motor final: próprio (proxy)",
  ]);
  for (let i = 0; i < 10; i += 1) log.push(`linha ${i}`, at);
  assert.equal(log.lines().length, 8);
  assert.ok(log.lines()[0].endsWith("linha 2"));
  assert.ok(log.text().endsWith("linha 9"));
});

test("erro do <audio> enxuto, sem URL/token", () => {
  const line = describeAudioError({
    code: 4, message: "Failed to load", networkState: 3, readyState: 0,
    host: "rr1---sn.googlevideo.com", itag: 251,
    mime: 'audio/webm; codecs="opus"', via: "direto",
  });
  assert.equal(
    line,
    "code 4 · “Failed to load” · network 3 · ready 0 · via direto · " +
    "host rr1---sn.googlevideo.com · itag 251 · audio/webm");
  assert.equal(
    streamHostOf("https://rr1---sn.googlevideo.com/videoplayback?ip=1.2.3.4&sig=segredo"),
    "rr1---sn.googlevideo.com");
  assert.equal(streamHostOf("blob:https://exemplo/123"), "—");
  assert.equal(streamHostOf("não é url"), "—");
});

test("fatias: offsets, próximo offset e validação", () => {
  assert.ok(AUDIO_CHUNK_BYTES >= 384 * 1024 && AUDIO_CHUNK_BYTES <= 512 * 1024);
  assert.deepEqual(chunkOffsets(1000, 400), [0, 400, 800]);
  assert.deepEqual(chunkOffsets(0), []);
  assert.deepEqual(chunkOffsets(64 * 1024 * 1024), []); // acima do teto
  assert.equal(nextChunkOffset(0, 1000), 0);
  assert.equal(nextChunkOffset(400, 1000), 400);
  assert.equal(nextChunkOffset(1000, 1000), null);

  const ok = { offset: 0, total: 1000, mime: "audio/webm", byteLength: 400 };
  assert.deepEqual(validateAudioChunk(ok, 0, 400), { ok: true });
  assert.equal(validateAudioChunk({ ...ok, offset: 400 }, 0, 400).ok, false);
  assert.equal(validateAudioChunk({ ...ok, mime: "video/mp4" }, 0, 400).ok, false);
  assert.equal(validateAudioChunk({ ...ok, byteLength: 401 }, 0, 400).ok, false);
  // Fatia curta no meio é buraco; na última posição é o resto.
  assert.equal(validateAudioChunk({ ...ok, byteLength: 200 }, 0, 400).ok, false);
  assert.deepEqual(
    validateAudioChunk(
      { offset: 800, total: 1000, mime: "audio/mp4", byteLength: 200 }, 800, 400),
    { ok: true });
  assert.equal(
    validateAudioChunk(
      { offset: 800, total: 1000, mime: "audio/mp4", byteLength: 300 }, 800, 400).ok,
    false);
});

test("montagem do Blob: base64 + junção contígua, buraco lança", () => {
  const part = (offset, text) => ({
    offset,
    bytes: decodeBase64Chunk(Buffer.from(text).toString("base64")),
  });
  const merged = assembleAudioParts(
    [part(4, "ef"), part(0, "abcd")], 6); // fora de ordem, junta certo
  assert.equal(Buffer.from(merged).toString(), "abcdef");
  assert.throws(() => assembleAudioParts([part(0, "ab"), part(4, "ef")], 6));
  assert.throws(() => assembleAudioParts([part(0, "ab")], 6));
  assert.throws(() => assembleAudioParts([part(0, "abcdefg")], 6));
  assert.throws(() => decodeBase64Chunk(""));
});

test("motivo enxuto da falha de reprodução", () => {
  assert.equal(playbackErrorReason({ code: 101 }),
    "reprodução bloqueada pelo dono da faixa");
  assert.equal(playbackErrorReason({ code: 153 }),
    "origem recusada neste ambiente");
  assert.equal(playbackErrorReason({ status: "LOGIN_REQUIRED" }),
    "login exigido para esta faixa");
  assert.equal(playbackErrorReason({ offline: true }), "sem conexão");
  assert.equal(playbackErrorReason({ code: 999 }), null);
  assert.equal(playbackErrorReason(), null);
});
