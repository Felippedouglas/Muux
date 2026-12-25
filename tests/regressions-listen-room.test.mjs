import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  chunkMessage, createReassembler, hostPeerId, newRoomDigits,
  normalizeDigits,
} from "../app/listen-peer.js";
import { qrMatrix, qrSvg } from "../app/qr.js";

const app = readFileSync(new URL("../app/app.js", import.meta.url), "utf8");

test("código da sala tem 4 dígitos e id derivado com prefixo", () => {
  assert.match(newRoomDigits(new Uint8Array([0, 7])), /^0007$/);
  assert.match(newRoomDigits(new Uint8Array([255, 255])), /^\d{4}$/);
  assert.equal(hostPeerId("1234"), "muux-sala-1234");
  assert.equal(normalizeDigits("12a34b5"), "1234");
});

test("reserva pelo broker parte e remonta mensagens grandes", () => {
  const big = { type: "state", queue: Array.from({ length: 400 },
    (_, i) => ({ videoId: `v${i}`, title: `Faixa ${i}` })) };
  const parts = chunkMessage(big);
  assert.ok(parts.length > 1);
  for (const part of parts) {
    assert.ok(part.candidate, "broker exige campo candidate");
    assert.ok(part.muux);
  }
  let delivered = null;
  const reassemble = createReassembler((from, msg) => { delivered = msg; });
  for (const part of [...parts].reverse()) reassemble("convidado", part.muux);
  assert.deepEqual(delivered, big);
  const [whole] = chunkMessage({ type: "join", name: "Ana" });
  let small = null;
  createReassembler((from, msg) => { small = msg; })("x", whole.muux);
  assert.deepEqual(small, { type: "join", name: "Ana" });
});

test("QR gerado no aparelho, matriz válida e SVG", () => {
  const matrix = qrMatrix("Muux sala 1234");
  assert.equal(matrix.length, 21);
  // Olhos do QR nos três cantos.
  assert.equal(matrix[0][0], true);
  assert.equal(matrix[0][20], true);
  assert.equal(matrix[20][0], true);
  assert.match(qrSvg("Muux sala 1234"), /<svg class="listen-qr"/);
});

test("página Ouvir junto desbloqueada e recriada", () => {
  assert.doesNotMatch(app, /BLOCKED_SECTIONS = new Set\(\["listen"/);
  assert.match(app, /\["users", "Ouvir junto", \(\) => \{ closeMenu\(\); openListenSheet\(\); \}/);
  assert.match(app, /class="listen-hero"/);
  assert.match(app, /class="listen-room-code"/);
  assert.match(app, /qrSvg\(`Muux sala \$\{listenClient\.room\}`\)/);
  assert.match(app, /data-listen-share/);
  assert.match(app, /createPeerRoom\(\)/);
  assert.match(app, /createPeerRelayGuestTransport\(roomCode\)/);
});
