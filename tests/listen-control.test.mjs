import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  ListenClient, expectedPosition, listenTogglePlan, planListenSync,
} from "../app/listen.js";

const track = (videoId) => ({ videoId, title: `Faixa ${videoId}` });
const app = readFileSync(new URL("../app/app.js", import.meta.url), "utf8");

// Transporte falso pub/sub (anfitrião faz o papel do relay).
function fakePair() {
  const make = (clientId) => {
    const transport = {
      pubsub: true, direct: true, clientId, peer: null,
      send(msg) { transport.peer?._onMessage?.({ from: clientId, msg }); },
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

function room() {
  const { hostT, guestT } = fakePair();
  const hostEvents = [];
  const guestEvents = [];
  const host = new ListenClient(hostT, {
    name: "Anfitrião", onEvent: (m) => hostEvents.push(m),
  });
  host.create("7572");
  const guest = new ListenClient(guestT, {
    name: "Convidado", onEvent: (m) => guestEvents.push(m),
  });
  guest.join("7572");
  return { host, guest, hostEvents, guestEvents };
}

test("controle compartilhado: convidado despausa sala parada e troca de música", () => {
  const { host, guest, hostEvents } = room();
  host.publish({ track: track("v1"), queue: [track("v1"), track("v2")],
    queueIndex: 0, position: 63, playing: false });
  assert.equal(guest.state.playing, false);

  // Despausar com a sala parada vale para todos.
  assert.equal(guest.control("play"), true);
  assert.equal(guest.control("next"), true);
  assert.equal(guest.control("prev"), true);
  assert.equal(guest.control("seek", { position: 30 }), true);
  assert.equal(guest.control("play-queue",
    { queue: [track("nova")], queueIndex: 0 }), true);
  assert.equal(guest.control("queue-add",
    { track: track("fila"), where: "end" }), true);

  const controls = hostEvents.filter((m) => m.type === "control")
    .map((m) => m.control);
  assert.deepEqual(controls.map((c) => c.action),
    ["play", "next", "prev", "seek", "play-queue", "queue-add"]);
  assert.equal(controls[3].position, 30);
  assert.equal(controls[4].queue[0].videoId, "nova");
  assert.equal(controls[0].from, "Convidado");
  assert.ok(controls.every((c) => c.id));

  // Anfitrião aplicando e publicando: convidado sincroniza.
  host.publish({ track: track("nova"), queue: [track("nova")],
    queueIndex: 0, position: 0, playing: true });
  assert.equal(guest.state.track.videoId, "nova");
  assert.equal(guest.state.playing, true);
});

test("controle: sem eco — reentrega não duplica, convidado ignora, anfitrião não manda", () => {
  const { host, guest, hostEvents, guestEvents } = room();
  guest.control("next");
  const delivered = hostEvents.find((m) => m.type === "control");
  host.handle({ type: "control", control: delivered.control });
  assert.equal(
    hostEvents.filter((m) => m.type === "control").length, 1);

  // Outro convidado recebendo o comando não aplica nem repassa:
  // quem aplica é o anfitrião, o resto recebe o estado novo.
  guestEvents.length = 0;
  guest.handle({ type: "control",
    control: { id: "ctl-x", action: "next", fromMemberId: "outro" } });
  assert.equal(guestEvents.length, 0);

  assert.equal(host.control("next"), false);
  assert.equal(guest.control("pausar-todos"), false);
  assert.equal(guest.control("kick"), false);
});

test("controle: removido da sala não controla mais", () => {
  const { host, guest, hostEvents } = room();
  host.kickMember(guest.memberId);
  hostEvents.length = 0;
  guest.control("next");
  assert.equal(
    hostEvents.filter((m) => m.type === "control").length, 0);
});

test("pause individual nos dois sentidos: pausar é local, play ressincroniza", () => {
  // Mesma regra para convidado e anfitrião (o plano não depende
  // do papel): sala tocando -> pausa só aqui; pausado só aqui ->
  // play volta para a sala; sala parada -> play para todos.
  for (const papel of ["convidado", "anfitrião"]) {
    assert.equal(listenTogglePlan(
      { inRoom: true, localPaused: false, roomPlaying: true }),
      "local-pause", papel);
    assert.equal(listenTogglePlan(
      { inRoom: true, localPaused: true, roomPlaying: true }),
      "local-resume", papel);
    assert.equal(listenTogglePlan(
      { inRoom: true, localPaused: false, roomPlaying: false }),
      "shared-play", papel);
    assert.equal(listenTogglePlan(
      { inRoom: true, localPaused: true, roomPlaying: false }),
      "shared-play", papel);
  }
  assert.equal(listenTogglePlan({ inRoom: false }), "toggle");

  // Ressincronia do convidado: pausou em 42s, a sala andou 10s;
  // ao dar play pula para 52s, onde os outros estão.
  const now = 200000;
  const state = { track: track("v1"), queue: [track("v1")],
    queueIndex: 0, position: 42, playing: true, at: now - 10000 };
  const plan = planListenSync(state, track("v1"),
    { now, localPosition: 42 });
  assert.equal(plan.action, "sync");
  assert.equal(plan.seekTo, 52);
  assert.equal(plan.playing, true);

  // Trocaram de música enquanto ele estava pausado: ao voltar,
  // carrega a faixa atual da sala já na posição dela.
  const trocou = planListenSync(
    { ...state, track: track("v2"), queue: [track("v2")] },
    track("v1"), { now, localPosition: 42 });
  assert.equal(trocou.action, "load");
  assert.equal(trocou.position, 52);

  // Ressincronia do anfitrião: relógio virtual da sala avançou
  // sem tocar no aparelho dele; ao dar play, entra em 35s.
  assert.equal(expectedPosition(
    { position: 30, at: now - 5000, playing: true }, now), 35);
  assert.equal(expectedPosition(
    { position: 30, at: now - 5000, playing: false }, now), 30);
});

test("interface: pause local não manda comando; resto é compartilhado", () => {
  const pauseBody = app.slice(app.indexOf("function pauseListenLocally()"),
    app.indexOf("function resumeListenLocally()"));
  assert.doesNotMatch(pauseBody, /sendListenControl|\.control\(/);
  assert.match(pauseBody, /listenRoomClock = \{ position: engineTime\(\)/);
  assert.match(pauseBody, /Pausado só aqui\. A sala continua\./);

  const resumeBody = app.slice(app.indexOf("function resumeListenLocally()"),
    app.indexOf("function userPlay()"));
  assert.match(resumeBody, /applyListenState\(listenClient\.state\)/);
  assert.match(resumeBody, /requestState\(\)/);
  assert.match(resumeBody, /expectedPosition\(listenRoomClock\)/);

  // Anfitrião pausado aqui publica a sala tocando (relógio virtual).
  assert.match(app, /virtual \? Boolean\(listenRoomClock\.playing\)/);
  assert.match(app, /expectedPosition\(listenRoomClock\) : engineTime\(\)/);
  // Troca de faixa da sala não toca em aparelho pausado só aqui.
  assert.match(app,
    /if \(autoplay && listenInRoom\(\) && listenLocalPaused\) autoplay = false;/);
  // Pausado aqui, estado da sala não mexe no aparelho.
  assert.match(app, /if \(listenLocalPaused\) return;/);

  // Compartilhado: próxima/anterior/busca/trocar/fila.
  assert.match(app, /sendListenControl\("next"\)/);
  assert.match(app, /sendListenControl\("prev"\)/);
  assert.match(app, /sendListenControl\("seek", listenSeekTarget\)/);
  assert.match(app, /sendListenControl\("play-queue"/);
  assert.match(app, /sendListenControl\("queue-add"/);
  assert.match(app, /sendListenControl\("queue-remove"/);
  assert.match(app, /function applyListenControl\(control\)/);
  assert.match(app, /msg\.type === "control"/);

  // Sem "Pausar só aqui" nem busca na sala: o play/pause do player
  // faz o pause individual e trocar/adicionar é pelo app mesmo.
  assert.doesNotMatch(app, /data-listen-local-pause/);
  assert.doesNotMatch(app, /data-listen-suggestion-play/);
  assert.doesNotMatch(app, /Tocar uma música/);
  assert.doesNotMatch(app, /data-listen-play-track/);
  assert.doesNotMatch(app, /data-listen-queue-track/);
  assert.match(app, /listenTogglePlan\(\{/);
});
