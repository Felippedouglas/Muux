// Ouvir junto sem configurar nada: relay público padrão.
//
// Criar sala é um clique — ninguém precisa hospedar servidor nem
// colar endereço. O transporte padrão é pub/sub público gratuito:
// primeiro brokers MQTT públicos (WebSocket seguro), com ntfy.sh
// como reserva. Só trafega coordenação (faixa, posição, fila) num
// tópico derivado do código da sala; nenhum áudio passa por aqui e
// não há conta. Quem quiser pode continuar usando relay próprio
// nas opções avançadas.
//
// O transporte expõe a mesma interface do ListenClient
// (send/onMessage/onClose/close) com `pubsub: true`: nesse modo o
// anfitrião faz o papel do relay (ver listen.js) e cada mensagem
// vai embrulhada com o id de quem mandou, para ignorar o próprio
// eco. `ready` resolve quando a conexão está de pé (ou rejeita se
// todos os relays padrão falharem — erro honesto, sem fingir sala).

export const DEFAULT_BROKERS = Object.freeze([
  "wss://broker.emqx.io:8084/mqtt",
  "wss://broker.hivemq.com:8884/mqtt",
  "wss://test.mosquitto.org:8081/mqtt",
]);
export const NTFY_BASE = "https://ntfy.sh";

export const roomTopic = (code) =>
  `muux/listen/v1/${String(code || "").toUpperCase().replace(/[^A-Z0-9]/g, "")}`;
export const ntfyTopic = (code) =>
  `muux-listen-v1-${String(code || "").toUpperCase().replace(/[^A-Z0-9]/g, "")}`;

const enc = new TextEncoder();
const dec = new TextDecoder();

// ---------- MQTT 3.1.1 mínimo sobre WebSocket ----------
// Só o necessário: CONNECT, SUBSCRIBE, PUBLISH QoS 0, PINGREQ.
// Codificação pura e testável; o socket é injetável.

export function mqttRemainingLength(length) {
  const bytes = [];
  let value = length;
  do {
    let byte = value % 128;
    value = Math.floor(value / 128);
    if (value > 0) byte |= 0x80;
    bytes.push(byte);
  } while (value > 0);
  return bytes;
}

function mqttString(text) {
  const bytes = enc.encode(text);
  return [bytes.length >> 8, bytes.length & 0xff, ...bytes];
}

export function mqttPacket(type, body) {
  return new Uint8Array([type, ...mqttRemainingLength(body.length), ...body]);
}

export const mqttConnectPacket = (clientId) => mqttPacket(0x10, [
  ...mqttString("MQTT"), 4, 0x02, 0, 60, ...mqttString(clientId),
]);
export const mqttSubscribePacket = (topic, packetId = 1) => mqttPacket(0x82, [
  packetId >> 8, packetId & 0xff, ...mqttString(topic), 0,
]);
export const mqttPublishPacket = (topic, payload) => mqttPacket(0x30, [
  ...mqttString(topic), ...enc.encode(payload),
]);
export const mqttPingPacket = () => new Uint8Array([0xc0, 0x00]);

// Decodifica pacotes completos de um buffer (podem vir partidos ou
// vários num frame só). Devolve { packets, remainder }.
export function mqttDecode(buffer) {
  const packets = [];
  let offset = 0;
  for (;;) {
    if (buffer.length - offset < 2) break;
    let length = 0, multiplier = 1, pos = offset + 1, complete = false;
    while (pos < buffer.length && pos - offset <= 5) {
      const byte = buffer[pos++];
      length += (byte & 0x7f) * multiplier;
      multiplier *= 128;
      if (!(byte & 0x80)) { complete = true; break; }
    }
    if (!complete || buffer.length - pos < length) break;
    packets.push({ type: buffer[offset] >> 4, body: buffer.subarray(pos, pos + length) });
    offset = pos + length;
  }
  return { packets, remainder: buffer.subarray(offset) };
}

export function mqttPublishPayload(body) {
  if (!body || body.length < 2) return null;
  const topicLength = (body[0] << 8) | body[1];
  if (body.length < 2 + topicLength) return null;
  return dec.decode(body.subarray(2 + topicLength));
}

function mqttTransport(url, topic, clientId, socketFactory) {
  const queue = [];
  let onMessage = () => {};
  let onClose = () => {};
  let buffer = new Uint8Array(0);
  let connected = false;
  let pingTimer = null;
  const ws = socketFactory(url, ["mqtt"]);
  ws.binaryType = "arraybuffer";
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("tempo esgotado")), 8000);
    ws.addEventListener("open", () => ws.send(mqttConnectPacket(clientId)));
    ws.addEventListener("message", (event) => {
      const chunk = new Uint8Array(event.data);
      const merged = new Uint8Array(buffer.length + chunk.length);
      merged.set(buffer); merged.set(chunk, buffer.length);
      const decoded = mqttDecode(merged);
      buffer = Uint8Array.from(decoded.remainder);
      for (const packet of decoded.packets) {
        if (packet.type === 2) { // CONNACK
          if (packet.body[1] !== 0) {
            clearTimeout(timer);
            reject(new Error(`broker recusou (${packet.body[1]})`));
            try { ws.close(); } catch { /* já fechado */ }
            return;
          }
          connected = true;
          ws.send(mqttSubscribePacket(topic));
          for (const payload of queue.splice(0)) {
            ws.send(mqttPublishPacket(topic, payload));
          }
          pingTimer = setInterval(() => {
            try { ws.send(mqttPingPacket()); } catch { /* caiu */ }
          }, 30000);
          clearTimeout(timer);
          resolve();
        } else if (packet.type === 3) { // PUBLISH
          const payload = mqttPublishPayload(packet.body);
          if (payload) {
            try { onMessage(JSON.parse(payload)); } catch { /* ignora */ }
          }
        }
      }
    });
    ws.addEventListener("error", () => {
      clearTimeout(timer);
      if (!connected) reject(new Error("broker inacessível"));
      else onClose();
    });
    ws.addEventListener("close", () => {
      clearInterval(pingTimer);
      clearTimeout(timer);
      if (!connected) reject(new Error("broker fechou a conexão"));
      else onClose();
    });
  });
  return {
    pubsub: true,
    ready,
    send(msg) {
      const payload = JSON.stringify({ from: clientId, msg });
      if (connected && ws.readyState === 1) ws.send(mqttPublishPacket(topic, payload));
      else queue.push(payload);
    },
    onMessage(fn) { onMessage = fn; },
    onClose(fn) { onClose = fn; },
    close() { clearInterval(pingTimer); try { ws.close(); } catch { /* já fechado */ } },
  };
}

// ---------- ntfy.sh (reserva) ----------
// Publica por POST e assina por WebSocket. O tópico é o código da
// sala; mensagens recentes podem ser relidas com ?since= para o
// convidado achar o anfitrião mesmo entrando depois.
function ntfyTransport(code, clientId, { socketFactory, fetchFn }) {
  let onMessage = () => {};
  let onClose = () => {};
  let closed = false;
  const topic = ntfyTopic(code);
  const ws = socketFactory(`wss://ntfy.sh/${topic}/ws`);
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("tempo esgotado")), 8000);
    ws.addEventListener("open", () => { clearTimeout(timer); resolve(); });
    ws.addEventListener("error", () => {
      clearTimeout(timer);
      reject(new Error("ntfy inacessível"));
      if (!closed) onClose();
    });
    ws.addEventListener("message", (event) => {
      try {
        const envelope = JSON.parse(event.data);
        if (envelope.event === "message" && envelope.message) {
          onMessage(JSON.parse(envelope.message));
        }
      } catch { /* ignora */ }
    });
    ws.addEventListener("close", () => { if (!closed) onClose(); });
  });
  return {
    pubsub: true,
    ready,
    send(msg) {
      fetchFn(`${NTFY_BASE}/${topic}`, {
        method: "POST",
        body: JSON.stringify({ from: clientId, msg }),
      }).catch(() => onClose());
    },
    onMessage(fn) { onMessage = fn; },
    onClose(fn) { onClose = fn; },
    close() { closed = true; try { ws.close(); } catch { /* já fechado */ } },
  };
}

// Transporte padrão da sala: tenta os brokers MQTT públicos em
// ordem e cai para o ntfy. `code` é o código da sala (criado pelo
// anfitrião ou digitado pelo convidado). Resolve com o transporte
// pronto; rejeita com o motivo se nenhum relay responder.
export async function defaultListenTransport(code, {
  socketFactory = (url, protocols) => new WebSocket(url, protocols),
  fetchFn = (...args) => fetch(...args),
  brokers = DEFAULT_BROKERS,
} = {}) {
  const clientId = `muux-${Math.random().toString(36).slice(2, 10)}`;
  const topic = roomTopic(code);
  const errors = [];
  for (const url of brokers) {
    const transport = mqttTransport(url, topic, clientId, socketFactory);
    try {
      await transport.ready;
      transport.clientId = clientId;
      return transport;
    } catch (error) {
      errors.push(error?.message || String(error));
      transport.close();
    }
  }
  const fallback = ntfyTransport(code, clientId, { socketFactory, fetchFn });
  try {
    await fallback.ready;
    fallback.clientId = clientId;
    return fallback;
  } catch (error) {
    errors.push(error?.message || String(error));
    fallback.close();
    throw new Error(`Nenhum relay padrão respondeu (${errors.join("; ")}).`);
  }
}

export function newRoomCode(random = Math.random) {
  const alphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  return [...crypto.getRandomValues(new Uint8Array(6))]
    .map((b) => alphabet[b % alphabet.length]).join("") ||
    alphabet[Math.floor(random() * alphabet.length)];
}
