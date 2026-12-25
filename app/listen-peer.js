// Ouvir junto em qualquer rede, sem servidor próprio: WebRTC
// ponto a ponto (canal de dados só para sincronização; cada
// aparelho toca o próprio stream, nenhum áudio trafega aqui).
//
// A sinalização (troca de offer/answer/candidatos ICE) usa o
// broker público gratuito do PeerJS — sem conta e sem servidor do
// usuário. O anfitrião registra o id derivado do código de 4
// dígitos; se o código já estiver em uso, o broker responde
// ID-TAKEN e o app gera outro código. STUN público ajuda os
// aparelhos a se acharem; o TURN gratuito do Open Relay é a
// reserva para redes difíceis (4G com CGNAT, por exemplo) — é um
// serviço público com limites, então em redes muito fechadas a
// conexão pode falhar mesmo assim, e o app avisa em vez de fingir.
//
// O transporte expõe a mesma interface do ListenClient com
// `pubsub: true`: mensagens vão embrulhadas com o id de quem
// mandou e o anfitrião faz o papel de relay entre convidados
// (estrela: cada convidado conecta só no anfitrião).

export const PEER_BROKER_URL = "wss://0.peerjs.com/peerjs";
export const PEER_BROKER_KEY = "peerjs";

export const ICE_SERVERS = Object.freeze([
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun1.l.google.com:19302" },
  // TURN gratuito (Open Relay Project) — reserva para NAT difícil.
  {
    urls: [
      "turn:openrelay.metered.ca:80",
      "turn:openrelay.metered.ca:443",
      "turn:openrelay.metered.ca:443?transport=tcp",
    ],
    username: "openrelayproject",
    credential: "openrelayproject",
  },
]);

export const normalizeDigits = (code) =>
  String(code || "").replace(/\D/g, "").slice(0, 4);

export function newRoomDigits(randomBytes) {
  const bytes = randomBytes ||
    crypto.getRandomValues(new Uint8Array(2));
  const value = ((bytes[0] << 8) | bytes[1]) % 10000;
  return String(value).padStart(4, "0");
}

export const hostPeerId = (code) => `muux-sala-${normalizeDigits(code)}`;
export const guestPeerId = (rand = Math.random) =>
  `muux-conv-${Math.floor(rand() * 1e9).toString(36)}${Date.now().toString(36)}`;

const token = () =>
  Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);

// Conexão com o broker de sinalização. Resolve em OPEN; rejeita
// com `code: "id-taken"` quando o id já está registrado (colisão
// de código de sala) e com erro comum nos outros casos.
export function connectBroker(id, {
  socketFactory = (url) => new WebSocket(url),
  brokerUrl = PEER_BROKER_URL,
  timeoutMs = 10000,
} = {}) {
  const url = `${brokerUrl}?key=${PEER_BROKER_KEY}` +
    `&id=${encodeURIComponent(id)}&token=${token()}&version=1.5.5`;
  const ws = socketFactory(url);
  const handlers = { message: () => {}, close: () => {} };
  let heartbeat = null;
  let opened = false;
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      try { ws.close(); } catch { /* já fechado */ }
      reject(new Error("sinalização não respondeu"));
    }, timeoutMs);
    ws.addEventListener("message", (event) => {
      let msg;
      try { msg = JSON.parse(event.data); } catch { return; }
      if (msg.type === "OPEN") {
        opened = true;
        clearTimeout(timer);
        heartbeat = setInterval(() => {
          try { ws.send(JSON.stringify({ type: "HEARTBEAT" })); }
          catch { /* caiu */ }
        }, 5000);
        resolve();
        return;
      }
      if (msg.type === "ID-TAKEN") {
        clearTimeout(timer);
        const error = new Error("código de sala já em uso");
        error.code = "id-taken";
        try { ws.close(); } catch { /* já fechado */ }
        reject(error);
        return;
      }
      if (msg.type === "ERROR" || msg.type === "INVALID-KEY") {
        clearTimeout(timer);
        reject(new Error(msg.payload?.msg || "sinalização recusou"));
        return;
      }
      handlers.message(msg);
    });
    ws.addEventListener("error", () => {
      if (!opened) {
        clearTimeout(timer);
        reject(new Error("sinalização inacessível"));
      }
    });
    ws.addEventListener("close", () => {
      clearInterval(heartbeat);
      if (!opened) {
        clearTimeout(timer);
        reject(new Error("sinalização fechou a conexão"));
      } else handlers.close();
    });
  });
  return {
    id,
    ready,
    send(msg) {
      if (ws.readyState === 1) ws.send(JSON.stringify(msg));
    },
    onMessage(fn) { handlers.message = fn; },
    onClose(fn) { handlers.close = fn; },
    close() {
      clearInterval(heartbeat);
      try { ws.close(); } catch { /* já fechado */ }
    },
  };
}

function peerConnection(factory) {
  return factory
    ? factory({ iceServers: ICE_SERVERS })
    : new RTCPeerConnection({ iceServers: ICE_SERVERS });
}

// Transporte do anfitrião: estrela de canais de dados, um por
// convidado. `send` transmite para todos; mensagens recebidas são
// entregues embrulhadas com o id do convidado.
export async function createPeerHostTransport(code, {
  socketFactory, pcFactory, brokerUrl,
  relayTimeoutMs = 45000, relayPruneMs = 10000,
} = {}) {
  const id = hostPeerId(code);
  const broker = connectBroker(id, { socketFactory, brokerUrl });
  await broker.ready; // ID-TAKEN sobe para quem chamou gerar outro código

  const peers = new Map(); // guestId -> { pc, channel }
  const relayGuests = new Set(); // convidados pela reserva do broker
  const relayLastSeen = new Map(); // guestId -> último sinal na reserva
  const reassembler = createReassembler((from, msg) =>
    onMessage({ from, msg }));
  let onMessage = () => {};
  let onClose = () => {};
  let closed = false;
  let relayPruneTimer = null;

  const transport = {
    pubsub: true,
    direct: true,
    clientId: id,
    code: normalizeDigits(code),
    send(msg) {
      const payload = JSON.stringify({ from: id, msg });
      for (const { channel } of peers.values()) {
        if (channel?.readyState === "open") {
          try { channel.send(payload); } catch { /* convidado caiu */ }
        }
      }
      for (const guestId of relayGuests) {
        for (const part of chunkMessage(msg)) {
          broker.send({ type: "CANDIDATE", dst: guestId, payload: part });
        }
      }
    },
    onMessage(fn) { onMessage = fn; },
    onClose(fn) { onClose = fn; },
    close(announce = true) {
      closed = true;
      clearInterval(relayPruneTimer);
      // Avisa os convidados antes de derrubar os canais: quem
      // estiver na sala assume com o mesmo código (sucessão).
      // announce=false é troca interna de anfitrião (criador
      // voltando), já avisada por host-changing.
      if (announce) transport.send({ type: "closed", reason: "host-left" });
      for (const { pc, channel } of peers.values()) {
        try { channel?.close(); } catch { /* já fechado */ }
        try { pc.close(); } catch { /* já fechado */ }
      }
      peers.clear();
      broker.close();
    },
    guestCount: () => peers.size + relayGuests.size,
  };

  // Fantasma da reserva: caiu sem LEAVE e sem ping — sai da
  // lista (leave sintético) e para de receber transmissão.
  relayPruneTimer = setInterval(() => {
    const now = Date.now();
    for (const guestId of [...relayGuests]) {
      if (now - (relayLastSeen.get(guestId) || 0) > relayTimeoutMs) {
        relayGuests.delete(guestId);
        relayLastSeen.delete(guestId);
        onMessage({ from: guestId, msg: { type: "leave" } });
      }
    }
  }, relayPruneMs);
  relayPruneTimer.unref?.();

  broker.onClose(() => { if (!closed) onClose(); });
  broker.onMessage(async (msg) => {
    const guestId = msg.src;
    if (!guestId) return;
    if (msg.type === "OFFER") {
      const pc = peerConnection(pcFactory);
      const entry = { pc, channel: null };
      peers.set(guestId, entry);
      pc.addEventListener("datachannel", (event) => {
        entry.channel = event.channel;
        event.channel.addEventListener("message", (e) => {
          try { onMessage(JSON.parse(e.data)); } catch { /* ignora */ }
        });
        event.channel.addEventListener("close", () => {
          if (peers.get(guestId) === entry) {
            peers.delete(guestId);
            // Saída sem aviso vira "leave" para a lista atualizar.
            onMessage({ from: guestId, msg: { type: "leave" } });
          }
        });
      });
      pc.addEventListener("icecandidate", (event) => {
        if (event.candidate) {
          broker.send({
            type: "CANDIDATE", dst: guestId,
            payload: {
              candidate: event.candidate.toJSON
                ? event.candidate.toJSON() : event.candidate,
              type: "data", connectionId: msg.payload?.connectionId,
            },
          });
        }
      });
      try {
        await pc.setRemoteDescription(msg.payload.sdp);
        await pc.setLocalDescription(await pc.createAnswer());
        broker.send({
          type: "ANSWER", dst: guestId,
          payload: {
            sdp: { type: pc.localDescription.type, sdp: pc.localDescription.sdp },
            type: "data", connectionId: msg.payload?.connectionId,
          },
        });
      } catch {
        peers.delete(guestId);
        try { pc.close(); } catch { /* já fechado */ }
      }
    } else if (msg.type === "CANDIDATE" && msg.payload?.muux) {
      // Reserva: rede do convidado bloqueou o direto; a
      // coordenação passa pelo broker de sinalização.
      relayGuests.add(guestId);
      relayLastSeen.set(guestId, Date.now());
      reassembler(guestId, msg.payload.muux);
    } else if (msg.type === "CANDIDATE") {
      const entry = peers.get(guestId);
      if (entry && msg.payload?.candidate) {
        try { await entry.pc.addIceCandidate(msg.payload.candidate); }
        catch { /* candidato tardio */ }
      }
    } else if (msg.type === "LEAVE") {
      relayLastSeen.delete(guestId);
      if (relayGuests.delete(guestId)) {
        onMessage({ from: guestId, msg: { type: "leave" } });
      }
      const entry = peers.get(guestId);
      if (entry) {
        peers.delete(guestId);
        try { entry.channel?.close(); } catch { /* já fechado */ }
        try { entry.pc.close(); } catch { /* já fechado */ }
        onMessage({ from: guestId, msg: { type: "leave" } });
      }
    }
  });

  return transport;
}

// Transporte do convidado: um canal direto com o anfitrião.
// Rejeita com `code: "not-found"` se a sala não existir (EXPIRE do
// broker) e com erro comum se a conexão direta não fechar.
export async function createPeerGuestTransport(code, {
  socketFactory, pcFactory, brokerUrl, timeoutMs = 20000,
} = {}) {
  const id = guestPeerId();
  const hostId = hostPeerId(code);
  const broker = connectBroker(id, { socketFactory, brokerUrl });
  await broker.ready;

  const pc = peerConnection(pcFactory);
  const channel = pc.createDataChannel("muux-listen", { ordered: true });
  const connectionId = `muux-${Math.random().toString(36).slice(2, 10)}`;
  let onMessage = () => {};
  let onClose = () => {};
  let closed = false;
  const queue = [];

  const transport = {
    pubsub: true,
    direct: true,
    clientId: id,
    code: normalizeDigits(code),
    send(msg) {
      const payload = JSON.stringify({ from: id, msg });
      if (channel.readyState === "open") channel.send(payload);
      else queue.push(payload);
    },
    onMessage(fn) { onMessage = fn; },
    onClose(fn) { onClose = fn; },
    close(announce = true) {
      closed = true;
      if (announce) broker.send({ type: "LEAVE", dst: hostId });
      try { channel.close(); } catch { /* já fechado */ }
      try { pc.close(); } catch { /* já fechado */ }
      broker.close();
    },
  };

  const opened = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      const error = new Error("não foi possível conectar direto ao anfitrião");
      error.code = "connect-timeout";
      reject(error);
    }, timeoutMs);
    channel.addEventListener("open", () => {
      clearTimeout(timer);
      for (const payload of queue.splice(0)) channel.send(payload);
      resolve(transport);
    });
    broker.onMessage(async (msg) => {
      if (msg.src !== hostId && msg.type !== "EXPIRE") return;
      if (msg.type === "ANSWER") {
        try { await pc.setRemoteDescription(msg.payload.sdp); }
        catch { /* resposta inválida */ }
      } else if (msg.type === "CANDIDATE" && msg.payload?.candidate) {
        try { await pc.addIceCandidate(msg.payload.candidate); }
        catch { /* candidato tardio */ }
      } else if (msg.type === "EXPIRE") {
        clearTimeout(timer);
        const error = new Error("sala não encontrada");
        error.code = "not-found";
        reject(error);
      } else if (msg.type === "LEAVE") {
        if (!closed) onClose();
      }
    });
  });

  channel.addEventListener("message", (event) => {
    try { onMessage(JSON.parse(event.data)); } catch { /* ignora */ }
  });
  channel.addEventListener("close", () => { if (!closed) onClose(); });
  pc.addEventListener("icecandidate", (event) => {
    if (event.candidate) {
      broker.send({
        type: "CANDIDATE", dst: hostId,
        payload: {
          candidate: event.candidate.toJSON
            ? event.candidate.toJSON() : event.candidate,
          type: "data", connectionId,
        },
      });
    }
  });
  broker.onClose(() => { if (!closed) onClose(); });

  await pc.setLocalDescription(await pc.createOffer());
  broker.send({
    type: "OFFER", dst: hostId,
    payload: {
      sdp: { type: pc.localDescription.type, sdp: pc.localDescription.sdp },
      type: "data", connectionId, label: "muux-listen",
      reliable: true, serialization: "json",
    },
  });

  try {
    return await opened;
  } catch (error) {
    transport.close();
    throw error;
  }
}


// Mensagens grandes (fila inteira) vão em pedaços pelo broker.
const CHUNK_SIZE = 6000;
export function chunkMessage(msg) {
  const text = JSON.stringify(msg);
  // O broker só encaminha CANDIDATE com campo candidate; o
  // conteúdo da sala vai no campo muux, ignorado por ele.
  const envelope = (muux) => ({
    candidate: {
      candidate: "candidate:1 1 udp 1 127.0.0.1 9 typ host",
      sdpMid: "0", sdpMLineIndex: 0,
    },
    type: "data", connectionId: "muux-reserva", muux,
  });
  if (text.length <= CHUNK_SIZE) return [envelope({ whole: text })];
  const id = Math.random().toString(36).slice(2, 10);
  const parts = [];
  const total = Math.ceil(text.length / CHUNK_SIZE);
  for (let i = 0; i < total; i += 1) {
    parts.push(envelope({
      part: id, index: i, total,
      data: text.slice(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE),
    }));
  }
  return parts;
}

export function createReassembler(deliver) {
  const pending = new Map();
  return (from, piece) => {
    if (!piece) return;
    if (piece.whole) {
      try { deliver(from, JSON.parse(piece.whole)); } catch { /* ignora */ }
      return;
    }
    const key = `${from}:${piece.part}`;
    if (!pending.has(key)) pending.set(key, new Array(piece.total));
    const parts = pending.get(key);
    parts[piece.index] = piece.data;
    if (parts.filter((part) => part !== undefined).length === piece.total) {
      pending.delete(key);
      try { deliver(from, JSON.parse(parts.join(""))); } catch { /* ignora */ }
    }
  };
}

// Reserva do convidado quando a rede bloqueia a conexão direta:
// a coordenação (faixa/posição/fila) passa pelo broker público de
// sinalização, no mesmo código. Nenhum áudio trafega aqui.
export async function createPeerRelayGuestTransport(code, {
  socketFactory, brokerUrl,
} = {}) {
  const id = guestPeerId();
  const hostId = hostPeerId(code);
  const broker = connectBroker(id, { socketFactory, brokerUrl });
  await broker.ready;
  let onMessage = () => {};
  let onClose = () => {};
  let closed = false;
  const reassembler = createReassembler((from, msg) =>
    onMessage({ from, msg }));
  broker.onMessage((msg) => {
    if (msg.type === "CANDIDATE" && msg.src === hostId && msg.payload?.muux) {
      reassembler(hostId, msg.payload.muux);
    } else if (msg.type === "LEAVE" && msg.src === hostId) {
      if (!closed) onClose();
    }
  });
  broker.onClose(() => { if (!closed) onClose(); });
  return {
    pubsub: true,
    direct: false,
    relay: true,
    clientId: id,
    code: normalizeDigits(code),
    send(msg) {
      for (const part of chunkMessage(msg)) {
        broker.send({ type: "CANDIDATE", dst: hostId, payload: part });
      }
    },
    onMessage(fn) { onMessage = fn; },
    onClose(fn) { onClose = fn; },
    close(announce = true) {
      closed = true;
      if (announce) broker.send({ type: "LEAVE", dst: hostId });
      broker.close();
    },
  };
}

// Cria a sala tentando códigos até um livre (colisão tratada).
export async function createPeerRoom(options = {}) {
  let lastError = null;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const code = newRoomDigits();
    try {
      const transport = await createPeerHostTransport(code, options);
      return { code, transport };
    } catch (error) {
      lastError = error;
      if (error.code !== "id-taken") throw error;
    }
  }
  throw lastError || new Error("não foi possível criar a sala");
}


// Anfitrião num código específico (sucessão: mesmo código da sala).
export async function createPeerHostForCode(code, options = {}) {
  const transport = await createPeerHostTransport(code, options);
  return { code: normalizeDigits(code), transport };
}
