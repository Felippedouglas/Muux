import test from "node:test";
import assert from "node:assert/strict";
import { ListenSession, hashCreatorSecret } from "../app/listen.js";

// Broker falso com a mesma interface dos transportes reais:
// anfitrião registra o código, convidados conectam nele (estrela).
function fakeNetwork() {
  const hosts = new Map(); // code -> hostTransport
  let seq = 0;
  function hostTransport(code) {
    const actual = code || "4993";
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
        if (announce) {
          transport.send({ type: "closed", reason: "host-left" });
        }
        for (const guest of [...guests]) guest.hostGone();
        guests.clear();
      },
      kill() { // app fechou/reiniciou: sem aviso, canais caem
        if (hosts.get(actual) === transport) hosts.delete(actual);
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

function makeSession(net, name, memberId, secrets, events) {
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

test("sucessão: anfitrião cai, mais antigo assume, código vale, criador volta e reassume", async () => {
  const net = fakeNetwork();
  const creatorSecrets = new Map();
  const creator = makeSession(net, "Criador", "criador-1", creatorSecrets, []);
  const code = await creator.createRoom();
  assert.equal(code, "4993");
  assert.equal(creator.isHost, true);

  const ana = makeSession(net, "Ana", "ana-1", new Map(), []);
  await ana.joinRoom(code);
  await waitFor(() => ana.members.length === 2, "Ana na sala");
  const bia = makeSession(net, "Bia", "bia-1", new Map(), []);
  await bia.joinRoom(code);
  await waitFor(() => bia.members.length === 3, "Bia na sala");

  creator.publish({ track: { videoId: "v1", title: "Faixa" },
    queue: [{ videoId: "v1", title: "Faixa" }], position: 42, playing: true });
  await waitFor(() => ana.state?.position === 42, "estado na Ana");

  // App do criador fecha/reinicia: transporte morre sem aviso.
  creator.client.transport.kill();
  creator.generation += 1; // sessão antiga não reage mais
  creator.client = null;

  // Ana (mais antiga) assume com o mesmo código; Bia reconecta.
  await waitFor(() => ana.isHost, "Ana assume");
  await waitFor(() => bia.members.some((m) =>
    m.memberId === "ana-1" && m.isHost), "Bia vê Ana anfitriã");
  assert.equal(ana.room, code);
  assert.equal(ana.state?.track?.videoId, "v1", "música segue");

  // Terceiro entra pelo mesmo código, já com a Ana de anfitriã.
  const caio = makeSession(net, "Caio", "caio-1", new Map(), []);
  await caio.joinRoom(code);
  await waitFor(() => caio.members.length >= 3, "Caio na sala");
  await waitFor(() => ana.members.some((m) => m.memberId === "caio-1"),
    "Ana vê Caio");

  // Criador volta (mesmo aparelho: mesmo id e segredo) e reassume.
  const creatorBack = makeSession(net, "Criador", "criador-1",
    creatorSecrets, []);
  await creatorBack.joinRoom(code);
  await waitFor(() => creatorBack.isHost, "criador reassume");
  assert.equal(creatorBack.room, code);
  await waitFor(() => ana.members.some((m) =>
    m.memberId === "criador-1" && m.isHost), "Ana volta a convidada");
  assert.equal(ana.isHost, false);
  await waitFor(() => bia.members.some((m) =>
    m.memberId === "criador-1" && m.isHost), "Bia segue na sala");
  await waitFor(() => caio.members.some((m) =>
    m.memberId === "criador-1" && m.isHost), "Caio segue na sala");
});

test("sucessão: anfitrião sai de propósito e a sala continua", async () => {
  const net = fakeNetwork();
  const host = makeSession(net, "Host", "host-1", new Map(), []);
  const code = await host.createRoom();
  const guest = makeSession(net, "Ana", "ana-1", new Map(), []);
  await guest.joinRoom(code);
  await waitFor(() => guest.members.length === 2, "Ana na sala");
  host.leave();
  await waitFor(() => guest.isHost, "Ana assume ao host sair");
  assert.equal(guest.room, code);
});

test("prova de criador: resumo confere só com o segredo certo", () => {
  assert.equal(hashCreatorSecret("segredo"), hashCreatorSecret("segredo"));
  assert.notEqual(hashCreatorSecret("segredo"), hashCreatorSecret("outro"));
});
