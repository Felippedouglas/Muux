import test from "node:test";
import assert from "node:assert/strict";
import { ListenSession } from "../app/listen.js";

// Mesmo broker falso da sucessão: anfitrião registra o código,
// convidados conectam nele (estrela).
function fakeNetwork() {
  const hosts = new Map();
  let seq = 0;
  function hostTransport(code) {
    const actual = code || "9399";
    if (hosts.has(actual)) {
      const error = new Error("código em uso");
      error.code = "id-taken";
      throw error;
    }
    const guests = new Set();
    const transport = {
      pubsub: true, direct: true, clientId: `host-${actual}-${++seq}`,
      guests,
      send(msg) {
        for (const guest of [...guests]) {
          guest.deliver({ from: transport.clientId, msg });
        }
      },
      onMessage(fn) { transport._onMessage = fn; },
      onClose(fn) { transport._onClose = fn; },
      close(announce = true) {
        if (hosts.get(actual) === transport) hosts.delete(actual);
        if (announce) transport.send({ type: "closed", reason: "host-left" });
        for (const guest of [...guests]) guest.hostGone();
        guests.clear();
      },
    };
    hosts.set(actual, transport);
    return { code: actual, transport };
  }
  function guestTransport(code) {
    const host = hosts.get(code);
    if (!host) {
      const error = new Error("sala não encontrada");
      error.code = "not-found";
      throw error;
    }
    const transport = {
      pubsub: true, direct: true, clientId: `guest-${++seq}`,
      send(msg) { host._onMessage?.({ from: transport.clientId, msg }); },
      onMessage(fn) { transport._onMessage = fn; },
      onClose(fn) { transport._onClose = fn; },
      deliver(envelope) { transport._onMessage?.(envelope); },
      hostGone() { transport._onClose?.(); },
      close(announce = true) {
        host.guests.delete(transport);
        if (announce) {
          host._onMessage?.({ from: transport.clientId,
            msg: { type: "leave" } });
        }
      },
    };
    host.guests.add(transport);
    return transport;
  }
  return { hosts, hostTransport, guestTransport };
}

const waitFor = async (fn, label) => {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`tempo esgotado: ${label}`);
};

function makeSession(net, name, memberId, secrets = new Map(), events = []) {
  return new ListenSession({
    name, memberId,
    hostTransport: async (code) => net.hostTransport(code),
    guestTransport: async (code) => net.guestTransport(code),
    getCreatorSecret: (code) => secrets.get(code) || null,
    setCreatorSecret: (code, secret) => secrets.set(code, secret),
    onEvent: (msg) => events.push(msg.type),
    retryMs: 20, electionMs: 300, pruneMs: 60000,
  });
}

test("remover: anfitrião tira a pessoa, ela sai e não volta com o código", async () => {
  const net = fakeNetwork();
  const host = makeSession(net, "Host", "host-1");
  const code = await host.createRoom();
  const anaEvents = [];
  const ana = makeSession(net, "Ana", "ana-1", new Map(), anaEvents);
  await ana.joinRoom(code);
  const bia = makeSession(net, "Bia", "bia-1");
  await bia.joinRoom(code);
  await waitFor(() => host.members.length === 3, "três na sala");

  // Convidado não remove ninguém; anfitrião não se remove.
  assert.equal(ana.kickMember("bia-1"), false);
  assert.equal(host.kickMember("host-1"), false);

  assert.equal(host.kickMember("ana-1"), true);
  await waitFor(() => anaEvents.includes("kicked"), "Ana avisada");
  assert.equal(ana.room, null, "Ana saiu da sala");
  await waitFor(() => host.members.length === 2, "host vê 2");
  await waitFor(() => !bia.members.some((m) => m.memberId === "ana-1"),
    "Bia vê Ana fora");

  // Mesmo código não readmite quem foi removido.
  const anaBackEvents = [];
  const anaBack = makeSession(net, "Ana", "ana-1", new Map(), anaBackEvents);
  await anaBack.joinRoom(code);
  await waitFor(() => anaBackEvents.includes("kicked"), "Ana barrada");
  assert.equal(anaBack.room, null);
  assert.equal(host.members.length, 2, "sala segue sem a Ana");
});

test("passar anfitrião: novo anfitrião assume, código vale, antigo vira convidado", async () => {
  const net = fakeNetwork();
  const creatorSecrets = new Map();
  const host = makeSession(net, "Criador", "criador-1", creatorSecrets);
  const code = await host.createRoom();
  const ana = makeSession(net, "Ana", "ana-1");
  await ana.joinRoom(code);
  const bia = makeSession(net, "Bia", "bia-1");
  await bia.joinRoom(code);
  await waitFor(() => host.members.length === 3, "três na sala");
  host.publish({ track: { videoId: "v1", title: "Faixa" },
    queue: [{ videoId: "v1", title: "Faixa" }], position: 10, playing: true });
  await waitFor(() => ana.state?.position === 10, "estado na Ana");

  assert.equal(ana.transferHost("bia-1"), false, "convidado não transfere");
  assert.equal(host.transferHost("ana-1"), true);

  await waitFor(() => ana.isHost, "Ana assume");
  assert.equal(ana.room, code, "mesmo código");
  assert.equal(ana.state?.track?.videoId, "v1", "música segue");
  await waitFor(() => host.members.some((m) =>
    m.memberId === "ana-1" && m.isHost), "criador vira convidado");
  assert.equal(host.isHost, false);
  await waitFor(() => bia.members.some((m) =>
    m.memberId === "ana-1" && m.isHost), "Bia segue na sala");

  // Terceiro entra pelo mesmo código, já com a Ana de anfitriã.
  const caio = makeSession(net, "Caio", "caio-1");
  await caio.joinRoom(code);
  await waitFor(() => ana.members.some((m) => m.memberId === "caio-1"),
    "Caio na sala");

  // Criador sai e volta: como passou de propósito, NÃO reassume.
  host.leave();
  await waitFor(() => !ana.members.some((m) => m.memberId === "criador-1"),
    "criador saiu");
  const creatorBack = makeSession(net, "Criador", "criador-1", creatorSecrets);
  await creatorBack.joinRoom(code);
  await waitFor(() => creatorBack.members.length >= 3, "criador voltou");
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(creatorBack.isHost, false, "não reassume após passar");
  assert.equal(ana.isHost, true, "Ana continua anfitriã");
});
