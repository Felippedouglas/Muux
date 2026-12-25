import test from "node:test";
import assert from "node:assert/strict";
import { ListenSession } from "../app/listen.js";

// Mesmo broker falso da sucessão/host-actions.
function fakeNetwork() {
  const hosts = new Map();
  let seq = 0;
  function hostTransport(code) {
    const actual = code || "0835";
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

function makeSession(net, name, memberId, opts = {}) {
  return new ListenSession({
    name, memberId,
    hostTransport: async (code) => net.hostTransport(code),
    guestTransport: async (code) => net.guestTransport(code),
    getCreatorSecret: () => null,
    setCreatorSecret: () => {},
    retryMs: 20, electionMs: 300, pruneMs: 600, heartbeatMs: 50,
    ...opts,
  });
}

// Caiu sem LEAVE (reserva): some do transporte, sessão morta,
// mas continua na lista do anfitrião como fantasma.
function killSilently(session) {
  session.generation += 1;
  clearInterval(session.heartbeatTimer);
  session.client.transport.close(false);
  session.client = null;
}

test("transferência para fantasma: prazo finito, sala não fica sem anfitrião", async () => {
  const net = fakeNetwork();
  const host = makeSession(net, "Ana", "host-1");
  const code = await host.createRoom();
  const ana = makeSession(net, "Ana", "ana-1");
  await ana.joinRoom(code);
  const bia = makeSession(net, "Bia", "bia-1");
  await bia.joinRoom(code);
  await waitFor(() => host.members.length === 3, "três na sala");
  host.publish({ track: { videoId: "v1", title: "Faixa" },
    queue: [{ videoId: "v1", title: "Faixa" }], position: 7, playing: true });

  // Ana cai sem LEAVE e vira fantasma; o anfitrião passa para ela
  // ainda dentro da janela de presença (bug ao vivo, sala 0835).
  killSilently(ana);
  assert.equal(host.transferHost("ana-1"), true);

  // Antes: electionRank=0 => Infinity, ninguém assumia nunca.
  // Agora o prazo é finito e escalonado por antiguidade: o
  // anfitrião anterior (mais antigo) retoma com o mesmo código
  // e a Bia reconecta nele.
  await waitFor(() => host.isHost && host.room === code,
    "anfitrião retoma após prazo finito");
  await waitFor(() => bia.members.some((m) =>
    m.memberId === "host-1" && m.isHost), "Bia reconecta no anfitrião");
  assert.equal(bia.state?.track?.videoId, "v1", "música segue");

  // E o fantasma é podado da lista (sem heartbeat/LEAVE).
  await waitFor(() => !host.members.some((m) => m.memberId === "ana-1"),
    "fantasma podado da lista do anfitrião");
  await waitFor(() => !bia.members.some((m) => m.memberId === "ana-1"),
    "fantasma podado da lista da Bia");
  assert.ok(bia.members.some((m) => m.memberId === "bia-1"),
    "quem manda ping continua na sala");
});

test("fantasma sem heartbeat é podado e não recebe anfitrião", async () => {
  const net = fakeNetwork();
  // heartbeat longo: a poda automática não roda, só a recusa da
  // transferência pode podar — prova o memberPresent.
  const host = makeSession(net, "Ana", "host-1",
    { pruneMs: 200, heartbeatMs: 60000 });
  const code = await host.createRoom();
  const ghost = makeSession(net, "Fantasma", "ghost-1",
    { pruneMs: 200, heartbeatMs: 60000 });
  await ghost.joinRoom(code);
  await waitFor(() => host.members.length === 2, "fantasma na sala");

  killSilently(ghost);
  await new Promise((r) => setTimeout(r, 300)); // além do limite

  assert.equal(host.transferHost("ghost-1"), false,
    "fantasma não recebe anfitrião");
  assert.equal(host.isHost, true, "anfitrião continua");
  assert.deepEqual(host.members.map((m) => m.memberId), ["host-1"],
    "fantasma podado da lista");
});
