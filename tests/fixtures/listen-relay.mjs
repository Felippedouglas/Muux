// Relay "Ouvir junto" do Muux: WebSocket leve, sem dependências.
// Só coordena sala/faixa/posição/fila — nenhum áudio passa aqui,
// cada aparelho toca o próprio stream. Sem conta: código da sala +
// nome de exibição.
//
// Uso: node tests/fixtures/listen-relay.mjs [porta]  (padrão 8787)
// Para aparelhos em redes diferentes, hospede atrás de HTTPS/WSS
// (proxy reverso) e configure o endereço no app.
import http from "node:http";
import crypto from "node:crypto";

const port = Number(process.argv[2]) || 8787;
const rooms = new Map(); // code -> { host, members:Set, state }
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

function newCode() {
  let code;
  do {
    code = [...crypto.randomBytes(6)]
      .map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join("");
  } while (rooms.has(code));
  return code;
}

function send(socket, obj) {
  const payload = Buffer.from(JSON.stringify(obj));
  let header;
  if (payload.length < 126) header = Buffer.from([0x81, payload.length]);
  else if (payload.length <= 0xffff) {
    header = Buffer.from([0x81, 126, payload.length >> 8, payload.length & 0xff]);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81; header[1] = 127;
    header.writeBigUInt64BE(BigInt(payload.length), 2);
  }
  socket.write(Buffer.concat([header, payload]));
}

function broadcast(room, obj, except = null) {
  for (const member of room.members) {
    if (member !== except) send(member.socket, obj);
  }
}

const membersList = (room) =>
  [...room.members].map((m) => ({ name: m.name, isHost: m === room.host }));

function handleMessage(member, msg) {
  if (msg.type === "create") {
    const code = newCode();
    const room = { host: member, members: new Set([member]), state: null };
    rooms.set(code, room);
    member.room = room; member.code = code;
    member.name = String(msg.name || "Anfitrião").slice(0, 40);
    send(member.socket, {
      type: "room", code, isHost: true, members: membersList(room), state: null });
  } else if (msg.type === "join") {
    const code = String(msg.code || "").toUpperCase();
    const room = rooms.get(code);
    if (!room) return send(member.socket, { type: "error", message: "Sala não encontrada." });
    member.room = room; member.code = code;
    member.name = String(msg.name || "Convidado").slice(0, 40);
    room.members.add(member);
    send(member.socket, {
      type: "room", code, isHost: false,
      members: membersList(room), state: room.state });
    broadcast(room, { type: "members", members: membersList(room) }, member);
  } else if (msg.type === "state" && member.room?.host === member) {
    member.room.state = msg.state;
    broadcast(member.room, { type: "state", state: msg.state }, member);
  } else if (msg.type === "control" && member.room) {
    send(member.room.host.socket, { type: "control", control: msg.control });
  } else if (msg.type === "suggest" && member.room) {
    send(member.room.host.socket, { type: "suggest", suggestion: msg.suggestion });
  } else if (msg.type === "leave") {
    leaveRoom(member);
  }
}

function leaveRoom(member) {
  const room = member.room;
  if (!room) return;
  room.members.delete(member);
  member.room = null;
  if (room.members.size === 0) {
    rooms.delete(member.code);
    return;
  }
  if (room.host === member) room.host = [...room.members][0];
  broadcast(room, { type: "members", members: membersList(room) });
}

const server = http.createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "text/plain" });
  res.end("Muux — relay Ouvir junto\n");
});

server.on("upgrade", (req, socket) => {
  const key = req.headers["sec-websocket-key"];
  if (!key) return socket.destroy();
  const accept = crypto.createHash("sha1")
    .update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
  socket.write(
    "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n" +
    `Connection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  const member = { socket, name: "Convidado", room: null, code: null };
  let buffer = Buffer.alloc(0);
  socket.on("data", (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      if (buffer.length < 2) return;
      const opcode = buffer[0] & 0x0f;
      const masked = buffer[1] & 0x80;
      let length = buffer[1] & 0x7f;
      let offset = 2;
      if (length === 126) {
        if (buffer.length < 4) return;
        length = buffer.readUInt16BE(2); offset = 4;
      } else if (length === 127) {
        if (buffer.length < 10) return;
        length = Number(buffer.readBigUInt64BE(2)); offset = 10;
      }
      const maskBytes = masked ? 4 : 0;
      if (buffer.length < offset + maskBytes + length) return;
      let payload = buffer.subarray(offset + maskBytes, offset + maskBytes + length);
      if (masked) {
        const mask = buffer.subarray(offset, offset + 4);
        payload = Buffer.from(payload.map((b, i) => b ^ mask[i % 4]));
      }
      buffer = buffer.subarray(offset + maskBytes + length);
      if (opcode === 0x8) { socket.end(); return; }
      if (opcode === 0x9) { // ping -> pong
        socket.write(Buffer.from([0x8a, 0]));
        continue;
      }
      if (opcode !== 0x1) continue;
      try { handleMessage(member, JSON.parse(payload.toString())); }
      catch { /* mensagem inválida ignorada */ }
    }
  });
  socket.on("close", () => leaveRoom(member));
  socket.on("error", () => leaveRoom(member));
});

server.listen(port, () => {
  console.log(`Relay Ouvir junto em ws://localhost:${port}`);
});
