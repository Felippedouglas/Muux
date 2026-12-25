import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  ListenClient, isSameListenTrack, planListenSync,
} from "../app/listen.js";

const track = (videoId, extra = {}) =>
  ({ videoId, title: `Faixa ${videoId}`, ...extra });

test("sincronia: convidado em outra faixa carrega a do anfitrião na posição dele", () => {
  const now = 100000;
  const plan = planListenSync(
    { track: track("host1"), queue: [track("host1"), track("next")],
      queueIndex: 0, position: 42, playing: true, at: now - 2000 },
    track("outra"), { now, localPosition: 5 });
  assert.equal(plan.action, "load");
  assert.equal(plan.position, 44);
  assert.equal(plan.playing, true);
  assert.equal(plan.queueIndex, 0);
});

test("sincronia: versão áudio da mesma música não remonta a fila", () => {
  // Anfitrião publica o id do vídeo; convidado já trocou para a
  // versão áudio (sourceVideoId guarda o original).
  const current = track("audio1", { sourceVideoId: "video1" });
  assert.equal(isSameListenTrack(current, track("video1")), true);
  assert.equal(isSameListenTrack(track("video1"), current), true);
  const now = 100000;
  const plan = planListenSync(
    { track: track("video1"), queue: [track("video1")], queueIndex: 0,
      position: 30, playing: true, at: now },
    current, { now, localPosition: 10 });
  assert.equal(plan.action, "sync");
  assert.equal(plan.seekTo, 30);
});

test("sincronia: mesma faixa corrige desvio e play/pause; sem faixa pausa", () => {
  const now = 50000;
  const paused = planListenSync(
    { track: track("v1"), queue: [track("v1")], position: 12,
      playing: false, at: now },
    track("v1"), { now, localPosition: 12.5 });
  assert.equal(paused.action, "sync");
  assert.equal(paused.playing, false);
  assert.equal(paused.seekTo, null);
  assert.equal(planListenSync({ track: null }, track("v1")).action, "pause");
  assert.equal(planListenSync(null, track("v1")).action, "none");
});

// Transporte falso pub/sub (anfitrião faz o papel do relay).
function fakePair() {
  const make = (clientId) => {
    const transport = {
      pubsub: true, direct: true, clientId, peer: null,
      send(msg) {
        transport.peer?._onMessage?.({ from: clientId, msg });
      },
      onMessage(fn) { transport._onMessage = fn; },
      onClose(fn) { transport._onClose = fn; },
      close() {},
    };
    return transport;
  };
  const hostT = make("host-1");
  const guestT = make("guest-1");
  hostT.peer = guestT;
  guestT.peer = hostT;
  return { hostT, guestT };
}

test("estado: convidado recebe ao entrar, pede de novo e ignora estado velho", () => {
  const { hostT, guestT } = fakePair();
  const host = new ListenClient(hostT, { name: "Anfitrião" });
  host.create("0835");
  host.publish({ track: track("v1"), queue: [track("v1")],
    position: 42, playing: true });

  const events = [];
  const guest = new ListenClient(guestT, {
    name: "Convidado", onEvent: (msg) => events.push(msg.type),
  });
  guest.join("0835");
  assert.equal(guest.state?.track?.videoId, "v1");
  assert.equal(guest.state?.position, 42);

  host.publish({ track: track("v2"), queue: [track("v2")],
    position: 7, playing: false });
  assert.equal(guest.state?.track?.videoId, "v2");

  // Estado velho reordenado não volta a faixa para trás.
  const staleAt = guest.state.at - 10000;
  guest.handle({ type: "state", state: {
    track: track("v1"), position: 1, playing: true, at: staleAt } });
  assert.equal(guest.state?.track?.videoId, "v2");

  // Pedido de estado: anfitrião republica o atual na hora.
  events.length = 0;
  assert.equal(guest.requestState(), true);
  assert.ok(events.includes("state"));
  assert.equal(guest.state?.track?.videoId, "v2");
});

test("sugestão: qualquer faixa buscada chega ao anfitrião uma vez só", () => {
  const { hostT, guestT } = fakePair();
  const host = new ListenClient(hostT, { name: "Anfitrião" });
  host.create("0835");
  const guest = new ListenClient(guestT, { name: "Convidado" });
  guest.join("0835");

  assert.equal(guest.suggest(track("buscada")), true);
  assert.equal(host.suggestions.length, 1);
  assert.equal(host.suggestions[0].track.videoId, "buscada");
  assert.equal(host.suggestions[0].from, "Convidado");
  assert.ok(host.suggestions[0].id);

  // Reentrega da mesma sugestão não duplica.
  host.handle({ type: "suggest", suggestion: host.suggestions[0] });
  assert.equal(host.suggestions.length, 1);
  assert.equal(guest.suggest(null), false);
});

test("interface: sala sem seção de busca de música", () => {
  const app = readFileSync(new URL("../app/app.js", import.meta.url), "utf8");
  assert.doesNotMatch(app, /Tocar uma música/);
  assert.doesNotMatch(app, /data-listen-suggest-input/);
  assert.doesNotMatch(app, /data-listen-play-track/);
  assert.doesNotMatch(app, /data-listen-queue-track/);
  assert.match(app, /planListenSync/);
  assert.match(app, /requestState\(\)/);
});
