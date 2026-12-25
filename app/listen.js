// Ouvir junto: sala com código, sem conta. O relay só coordena
// faixa, posição e fila — cada aparelho toca o próprio stream.
//
// Protocolo (JSON): create/join/leave/state/control/ping,
// kicked (anfitrião removeu) e host-changing (sucessão, volta do
// criador ou transferência deliberada do anfitrião).
// O host manda "state" (faixa, fila, posição, tocando, relógio do
// host); convidados corrigem o drift buscando a posição quando a
// diferença passa do limiar.
//
// Controle compartilhado: qualquer pessoa na sala troca
// de música, avança/volta, busca posição e mexe na fila — o
// convidado manda "control", o anfitrião aplica e publica o
// estado novo para todos. Pausar é individual: quem pausa para
// só no próprio aparelho (não manda nada) e, ao dar play de
// novo, ressincroniza na posição atual da sala. Vale para o
// anfitrião também: pausado, ele publica o relógio virtual da
// sala (tocando, posição avançando) sem tocar no aparelho dele.
// "suggest" continua aceito só por compatibilidade com versões
// anteriores; a interface atual toca/adiciona direto.

export const DRIFT_THRESHOLD_SECONDS = 1.5;
// Presença na sala: convidado manda ping neste ritmo; quem ficar
// sem sinal além do limite é fantasma (caiu sem LEAVE, ex. pela
// reserva) e sai da lista — não recebe anfitrião nem fica visível.
export const MEMBER_HEARTBEAT_MS = 10000;
export const MEMBER_TIMEOUT_MS = 45000;

export function expectedPosition(state, now = Date.now()) {
  if (!state) return 0;
  const elapsed = state.playing ? Math.max(0, (now - state.at) / 1000) : 0;
  return Math.max(0, (state.position || 0) + elapsed);
}

// Devolve a posição para buscar, ou null se já está sincronizado.
// O que o botão play/pause faz dentro da sala:
// - "local-pause": sala tocando -> pausa só neste aparelho.
// - "local-resume": pausado só aqui -> volta e ressincroniza na
//   posição atual da sala (pula para onde os outros estão).
// - "shared-play": sala parada -> play vale para todos.
// Fora da sala devolve "toggle" (comportamento normal).
export function listenTogglePlan({
  inRoom = false, localPaused = false, roomPlaying = false,
} = {}) {
  if (!inRoom) return "toggle";
  if (localPaused && roomPlaying) return "local-resume";
  if (roomPlaying) return "local-pause";
  return "shared-play";
}

export const LISTEN_CONTROL_ACTIONS = new Set([
  "play", "next", "prev", "seek", "play-queue", "queue-add",
  "queue-remove", "queue-reorder", "queue-clear",
]);

export function driftCorrection(state, localPosition, now = Date.now()) {
  const expected = expectedPosition(state, now);
  return Math.abs(expected - localPosition) > DRIFT_THRESHOLD_SECONDS
    ? expected : null;
}

// Mesma música mesmo quando um aparelho trocou para a versão
// áudio: o id muda, mas sourceVideoId guarda o original.
// Sem isso o convidado achava que era outra faixa a cada estado
// (2s) e remontava a fila do zero — nunca sincronizava.
export function isSameListenTrack(current, track, audioVersions = {}) {
  if (!current?.videoId || !track?.videoId) return false;
  if (current.videoId === track.videoId) return true;
  if (current.sourceVideoId && current.sourceVideoId === track.videoId) {
    return true;
  }
  if (track.sourceVideoId && track.sourceVideoId === current.videoId) {
    return true;
  }
  if (audioVersions?.[track.videoId]?.videoId === current.videoId) {
    return true;
  }
  const currentSource = current.sourceVideoId || current.videoId;
  return audioVersions?.[currentSource]?.videoId === track.videoId;
}

// Plano de sincronia do convidado a partir do estado do
// anfitrião: "load" troca de faixa já na posição certa, "sync"
// corrige desvio/play-pause na mesma faixa, "pause" quando o
// anfitrião não tem faixa, "none" sem estado aproveitável.
export function planListenSync(state, current, {
  now = Date.now(), localPosition = 0, audioVersions = {},
} = {}) {
  if (!state) return { action: "none" };
  if (!state.track?.videoId) return { action: "pause" };
  const position = expectedPosition(state, now);
  const queue = Array.isArray(state.queue) && state.queue.length
    ? state.queue : [state.track];
  let queueIndex = Number.isInteger(state.queueIndex) &&
      queue[state.queueIndex] &&
      isSameListenTrack(queue[state.queueIndex], state.track, audioVersions)
    ? state.queueIndex
    : queue.findIndex((t) =>
      isSameListenTrack(t, state.track, audioVersions));
  if (queueIndex < 0) queueIndex = 0;
  if (!isSameListenTrack(current, state.track, audioVersions)) {
    return { action: "load", queue, queueIndex, position,
      playing: Boolean(state.playing) };
  }
  return { action: "sync", queue, queueIndex, position,
    playing: Boolean(state.playing),
    seekTo: driftCorrection(state, localPosition, now) };
}

export const normalizeRoomCode = (code) =>
  String(code || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8);

// Prova de criador da sala: o segredo fica só no aparelho de quem
// criou; a sala conhece só o resumo. Ao voltar e entrar com o
// código, quem criou reassume como anfitrião.
export function hashCreatorSecret(secret) {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  const text = String(secret || "");
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, "0") +
    (h1 >>> 0).toString(16).padStart(8, "0");
}

export const newListenId = (prefix = "m") =>
  `${prefix}-${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`;

const bySeniority = (a, b) =>
  (a.joinedAt || 0) - (b.joinedAt || 0) ||
  String(a.memberId).localeCompare(String(b.memberId));

export class ListenClient {
  // transport: { send(obj), onMessage(fn), onClose(fn), close() }
  constructor(transport, {
    name = "Convidado", onEvent = () => {}, memberId = null,
    creatorHash = null, creatorProof = null,
    memberTimeoutMs = MEMBER_TIMEOUT_MS,
  } = {}) {
    this.name = name;
    this.onEvent = onEvent;
    this.memberId = memberId || newListenId();
    this.creatorHash = creatorHash;
    this.creatorProof = creatorProof;
    this.room = null;
    this.isHost = false;
    this.state = null;
    this.members = [];
    this.suggestions = [];
    this.joinedAt = null;
    this.banned = new Set(); // removidos pelo anfitrião (memberIds)
    this.seenControls = new Set(); // ids de control já aplicados
    this.creatorYielded = false; // criador passou o anfitrião de propósito
    this.memberTimeoutMs = memberTimeoutMs;
    this.lastSeen = new Map(); // memberId -> último sinal (host)
    this.setTransport(transport);
  }

  // Troca o transporte sem perder sala/estado/membros: é assim que
  // a sala sobrevive à troca de anfitrião (mesmo código).
  setTransport(transport) {
    this.transport = transport;
    // Pub/sub padrão (listen-relay.js): mensagens vêm embrulhadas
    // com o id de quem mandou; o próprio eco é ignorado e o
    // anfitrião faz o papel do relay.
    transport.onMessage((envelope) => {
      if (this.transport !== transport) return;
      if (transport.pubsub) {
        if (!envelope || envelope.from === transport.clientId) return;
        this.handle({ ...envelope.msg, _from: envelope.from });
      } else this.handle(envelope);
    });
    transport.onClose?.(() => {
      if (this.transport === transport) this.onEvent({ type: "closed" });
    });
  }

  selfMember(isHost = this.isHost) {
    return {
      id: this.transport?.clientId || this.memberId,
      memberId: this.memberId, name: this.name, isHost,
      joinedAt: this.joinedAt || Date.now(),
      isCreator: Boolean(this.creatorProof) &&
        hashCreatorSecret(this.creatorProof) === this.creatorHash,
    };
  }

  broadcastMembers() {
    this.transport.send({ type: "members", members: this.members,
      creatorHash: this.creatorHash, banned: [...this.banned],
      creatorYielded: this.creatorYielded });
  }

  // Anfitrião remove uma pessoa: ela sai da sala e não volta com o
  // mesmo código enquanto esta sala existir (lista viaja com a sala).
  kickMember(memberId) {
    if (!this.isHost || !memberId || memberId === this.memberId) return false;
    if (!this.members.some((m) => m.memberId === memberId)) return false;
    this.banned.add(memberId);
    this.members = this.members.filter((m) => m.memberId !== memberId);
    this.transport.send({ type: "kicked", toMemberId: memberId,
      code: this.room, banned: [...this.banned] });
    this.broadcastMembers();
    this.onEvent({ type: "members", members: this.members });
    return true;
  }

  // Anfitrião passa a sala para outra pessoa, de propósito: mesmo
  // código, todos reconectam no novo anfitrião (host-changing). Se
  // quem passa é o criador, ele não reassume sozinho ao reconectar.
  transferHost(memberId) {
    if (!this.isHost || !memberId || memberId === this.memberId) return false;
    if (!this.members.some((m) => m.memberId === memberId)) return false;
    // Fantasma não recebe anfitrião: sem sinal recente (ping/join),
    // a pessoa caiu sem avisar e a sala ficaria sem anfitrião.
    if (!this.memberPresent(memberId)) {
      this.pruneStaleMembers();
      return false;
    }
    if (this.selfMember().isCreator) this.creatorYielded = true;
    this.transport.send({ type: "host-changing", toMemberId: memberId,
      reason: "transfer", creatorYielded: this.creatorYielded });
    this.onEvent({ type: "host-changing", toMemberId: memberId,
      reason: "transfer", creatorYielded: this.creatorYielded });
    return true;
  }

  memberPresent(memberId, now = Date.now()) {
    const seen = this.lastSeen.get(memberId);
    return seen != null && now - seen <= this.memberTimeoutMs;
  }

  touchMember(memberId, now = Date.now()) {
    if (memberId && memberId !== this.memberId) {
      this.lastSeen.set(memberId, now);
    }
  }

  // Poda fantasmas: membros sem sinal além do limite saem da
  // lista (e a lista nova é transmitida). Devolve quem saiu.
  pruneStaleMembers(now = Date.now()) {
    if (!this.isHost) return [];
    const gone = this.members.filter((m) =>
      m.memberId !== this.memberId && !this.memberPresent(m.memberId, now));
    if (!gone.length) return [];
    const goneIds = new Set(gone.map((m) => m.memberId));
    this.members = this.members.filter((m) => !goneIds.has(m.memberId));
    for (const id of goneIds) this.lastSeen.delete(id);
    this.broadcastMembers();
    this.onEvent({ type: "members", members: this.members });
    return gone;
  }

  // Assume como anfitrião mantendo código, estado e quem já estava
  // na sala (quem ainda não reconectou é podado depois pela sessão).
  becomeHost() {
    this.isHost = true;
    const others = this.members.filter((m) => m.memberId !== this.memberId);
    this.members = [this.selfMember(true),
      ...others.map((m) => ({ ...m, isHost: false }))].sort(bySeniority);
    // Herdados ganham o prazo de reconectar/mandar ping; quem não
    // der sinal nesse prazo é podado como fantasma.
    for (const m of others) {
      if (!this.memberPresent(m.memberId)) this.touchMember(m.memberId);
    }
    this.broadcastMembers();
    if (this.state) {
      this.transport.send({ type: "state", state: this.state });
    }
  }

  handle(msg) {
    if (!msg?.type) return;
    if (this.isHost && (msg._from || msg.memberId)) {
      const sender = this.members.find((m) =>
        m.memberId === msg.memberId || (msg._from && m.id === msg._from));
      if (sender) this.touchMember(sender.memberId);
    }
    if (msg.type === "ping") return; // só presença, sem evento
    if (msg.type === "room") {
      if (msg.to && this.transport.clientId && msg.to !== this.transport.clientId) return;
      this.room = msg.code;
      this.isHost = Boolean(msg.isHost);
      this.members = [...(msg.members || [])].sort(bySeniority);
      if (msg.state && (!this.state?.at || !msg.state.at ||
          msg.state.at >= this.state.at)) {
        this.state = msg.state;
      }
      if (msg.creatorHash) this.creatorHash = msg.creatorHash;
      if (Array.isArray(msg.banned)) this.banned = new Set(msg.banned);
      if (typeof msg.creatorYielded === "boolean") {
        this.creatorYielded = msg.creatorYielded;
      }
    } else if (msg.type === "state") {
      // Estado velho (reordenado na reserva) não pode voltar a
      // faixa/posição para trás.
      if (msg.state?.at && this.state?.at &&
          msg.state.at < this.state.at) return;
      this.state = msg.state;
    } else if (msg.type === "state-request" &&
        (this.transport.direct || this.transport.pubsub) && this.isHost) {
      // Convidado pediu o estado atual (entrou ou divergiu):
      // republica na hora, sem esperar o ciclo de 2s.
      if (this.state) {
        this.transport.send({ type: "state", state: this.state });
      }
      return;
    } else if (msg.type === "members") {
      this.members = [...(msg.members || [])].sort(bySeniority);
      if (msg.creatorHash) this.creatorHash = msg.creatorHash;
      if (Array.isArray(msg.banned)) this.banned = new Set(msg.banned);
      if (typeof msg.creatorYielded === "boolean") {
        this.creatorYielded = msg.creatorYielded;
      }
      const me = this.members.find((m) => m.memberId === this.memberId);
      if (me) this.isHost = Boolean(me.isHost);
    } else if (msg.type === "join" &&
        (this.transport.direct || this.transport.pubsub) && this.isHost) {
      // Direto/pub-sub: o anfitrião faz o papel do relay.
      if (msg.memberId && this.banned.has(msg.memberId)) {
        this.transport.send({ type: "kicked", toMemberId: msg.memberId,
          code: this.room, banned: [...this.banned] });
        return;
      }
      const member = {
        name: msg.name || "Convidado", isHost: false, id: msg._from,
        memberId: msg.memberId || msg._from,
        joinedAt: msg.joinedAt || Date.now(),
        isCreator: Boolean(msg.creatorProof) && this.creatorHash &&
          hashCreatorSecret(msg.creatorProof) === this.creatorHash,
      };
      this.members = [...this.members.filter((m) =>
        m.memberId !== member.memberId && m.id !== msg._from), member]
        .sort(bySeniority);
      this.touchMember(member.memberId);
      this.transport.send({ type: "room", code: this.room, isHost: false,
        to: msg._from, members: this.members, state: this.state,
        creatorHash: this.creatorHash, banned: [...this.banned],
        creatorYielded: this.creatorYielded });
      this.broadcastMembers();
      this.onEvent({ type: "members", members: this.members });
      // O criador voltou: ele reassume. Todos são avisados para
      // reconectar no mesmo código, sem eleição.
      if (member.isCreator && !this.creatorYielded &&
          member.memberId !== this.memberId) {
        this.transport.send({ type: "host-changing",
          toMemberId: member.memberId, reason: "creator-return" });
        this.onEvent({ type: "host-changing",
          toMemberId: member.memberId, reason: "creator-return" });
      }
      return;
    } else if (msg.type === "leave" && (this.transport.pubsub || this.transport.direct) && this.isHost) {
      for (const m of this.members) {
        if (m.id === msg._from || m.memberId === msg.memberId) {
          this.lastSeen.delete(m.memberId);
        }
      }
      this.members = this.members.filter((m) =>
        m.id !== msg._from && m.memberId !== msg.memberId);
      this.broadcastMembers();
      this.onEvent({ type: "members", members: this.members });
      return;
    } else if (msg.type === "kicked") {
      if (Array.isArray(msg.banned)) this.banned = new Set(msg.banned);
      this.members = this.members.filter((m) =>
        m.memberId !== msg.toMemberId);
    } else if (msg.type === "host-changing") {
      if (typeof msg.creatorYielded === "boolean") {
        this.creatorYielded = msg.creatorYielded;
      }
    } else if (msg.type === "control") {
      // Controle compartilhado: só o anfitrião aplica; os outros
      // convidados ignoram (recebem o estado novo em seguida).
      // Reentrega do mesmo comando não aplica duas vezes.
      if (!this.isHost) return;
      const control = msg.control;
      if (!control || !LISTEN_CONTROL_ACTIONS.has(control.action)) return;
      if (control.fromMemberId && this.banned.has(control.fromMemberId)) return;
      if (control.id) {
        if (this.seenControls.has(control.id)) return;
        this.seenControls.add(control.id);
        if (this.seenControls.size > 200) {
          this.seenControls = new Set([...this.seenControls].slice(-100));
        }
      }
    } else if (msg.type === "suggest") {
      if (this.transport.pubsub && !this.isHost) return;
      if (!msg.suggestion?.track?.videoId) return;
      if (msg.suggestion.id && this.suggestions.some((sg) =>
        sg.id === msg.suggestion.id)) return;
      this.suggestions.push(msg.suggestion);
    }
    this.onEvent(msg);
  }

  create(code = null) {
    this.joinedAt = this.joinedAt || Date.now();
    if (this.transport.direct || this.transport.pubsub) {
      this.room = normalizeRoomCode(code) ||
        Math.random().toString(36).slice(2, 8).toUpperCase();
      this.isHost = true;
      this.members = [this.selfMember(true)];
      this.onEvent({ type: "room", code: this.room, isHost: true, members: this.members });
      return;
    }
    this.transport.send({ type: "create", name: this.name,
      memberId: this.memberId, joinedAt: this.joinedAt });
  }
  join(code) {
    this.joinedAt = this.joinedAt || Date.now();
    this.transport.send({
      type: "join", code: normalizeRoomCode(code), name: this.name,
      memberId: this.memberId, joinedAt: this.joinedAt,
      creatorProof: this.creatorProof || undefined });
  }
  leave() {
    this.transport.send({ type: "leave", memberId: this.memberId });
    this.room = null;
    this.transport.close?.();
  }
  // Só o host publica estado; o relay recusa de convidado.
  publish(state) {
    if (!this.isHost) return false;
    this.stateSeq = (this.stateSeq || 0) + 1;
    this.state = { ...state, at: Date.now(), seq: this.stateSeq };
    this.transport.send({ type: "state", state: this.state });
    return true;
  }
  // Convidado pede o estado atual ao anfitrião.
  requestState() {
    if (this.isHost || !this.room) return false;
    this.transport.send({ type: "state-request", memberId: this.memberId });
    return true;
  }
  // Sinal de presença do convidado (host poda quem some sem LEAVE).
  ping() {
    if (this.isHost || !this.room) return false;
    this.transport.send({ type: "ping", memberId: this.memberId });
    return true;
  }
  // Convidado controla a sala inteira: o anfitrião aplica e
  // publica o estado novo. Anfitrião não manda (aplica direto).
  control(action, payload = {}) {
    if (this.isHost || !this.room) return false;
    if (!LISTEN_CONTROL_ACTIONS.has(action)) return false;
    this.transport.send({
      type: "control",
      control: { id: newListenId("ctl"), action, ...payload,
        from: this.name, fromMemberId: this.memberId, at: Date.now() },
    });
    return true;
  }
  suggest(track) {
    if (!track?.videoId) return false;
    this.transport.send({
      type: "suggest",
      suggestion: { id: newListenId("sug"), track, from: this.name,
        fromMemberId: this.memberId, at: Date.now() },
    });
    return true;
  }
}

export function webSocketTransport(url) {
  const ws = new WebSocket(url);
  const queue = [];
  let onMessage = () => {};
  let onClose = () => {};
  ws.addEventListener("open", () => {
    for (const msg of queue.splice(0)) ws.send(JSON.stringify(msg));
  });
  ws.addEventListener("message", (event) => {
    try { onMessage(JSON.parse(event.data)); } catch { /* ignora */ }
  });
  ws.addEventListener("close", () => onClose());
  ws.addEventListener("error", () => onClose());
  return {
    send(msg) {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
      else queue.push(msg);
    },
    onMessage(fn) { onMessage = fn; },
    onClose(fn) { onClose = fn; },
    close() { try { ws.close(); } catch { /* já fechado */ } },
  };
}

// Sessão da sala com sucessão de anfitrião.
//
// Se o anfitrião sair ou cair (fechar/reiniciar o app), a sala
// NÃO fecha: o convidado mais antigo assume registrando o mesmo
// código, os outros reconectam sozinhos e a música segue do
// estado que já tinham. Se quem assumiu também cair, o próximo
// da fila tenta. Quando o criador original volta e entra com o
// código, ele reassume (prova pelo segredo guardado no aparelho).
//
// Transportes são injetados: hostTransport(code|null) resolve
// { code, transport } (code null = criar código novo) e
// guestTransport(code) resolve o transporte de convidado.
export class ListenSession {
  constructor({
    name = "Convidado", memberId = null, onEvent = () => {},
    hostTransport, guestTransport,
    getCreatorSecret = () => null, setCreatorSecret = () => {},
    retryMs = 1500, electionMs = 9000, pruneMs = MEMBER_TIMEOUT_MS,
    hostTimeoutMs = 30000, heartbeatMs = MEMBER_HEARTBEAT_MS,
  } = {}) {
    this.name = name;
    this.memberId = memberId || newListenId();
    this.onEvent = onEvent;
    this.hostTransport = hostTransport;
    this.guestTransport = guestTransport;
    this.getCreatorSecret = getCreatorSecret;
    this.setCreatorSecret = setCreatorSecret;
    this.retryMs = retryMs;
    this.electionMs = electionMs;
    this.pruneMs = pruneMs;
    this.hostTimeoutMs = hostTimeoutMs;
    this.heartbeatMs = heartbeatMs;
    this.client = null;
    this.generation = 0;
    this.leaving = false;
    this.succeeding = false;
    this.roomWaiters = [];
    this.pruneTimer = null;
    // Presença: convidado manda ping; anfitrião poda fantasmas.
    this.heartbeatTimer = setInterval(() => {
      if (this.leaving || !this.client?.room) return;
      if (this.isHost) this.client.pruneStaleMembers();
      else this.client.ping();
    }, Math.max(10, this.heartbeatMs));
    this.heartbeatTimer.unref?.();
  }

  get room() { return this.client?.room || null; }
  get isHost() { return Boolean(this.client?.isHost); }
  get members() { return this.client?.members || []; }
  get state() { return this.client?.state || null; }

  newClient(transport, { creatorHash = null, creatorProof = null } = {}) {
    this.client = new ListenClient(transport, {
      name: this.name, memberId: this.memberId,
      creatorHash, creatorProof, memberTimeoutMs: this.pruneMs,
      onEvent: (msg) => this.handleClientEvent(msg),
    });
    return this.client;
  }

  async createRoom() {
    this.leaving = false;
    const generation = ++this.generation;
    const { code, transport } = await this.hostTransport(null);
    if (generation !== this.generation) { transport.close?.(false); return null; }
    const secret = newListenId("criador") + newListenId("");
    this.setCreatorSecret(code, secret);
    const client = this.newClient(transport, {
      creatorHash: hashCreatorSecret(secret), creatorProof: secret,
    });
    client.create(code);
    return code;
  }

  async joinRoom(code) {
    this.leaving = false;
    const generation = ++this.generation;
    const proof = this.getCreatorSecret(code) || null;
    const transport = await this.guestTransport(code);
    if (generation !== this.generation) { transport.close?.(false); return null; }
    const client = this.newClient(transport, { creatorProof: proof });
    client.room = normalizeRoomCode(code);
    client.join(code);
    return code;
  }

  publish(state) { return this.client?.publish(state) || false; }
  requestState() { return this.client?.requestState() || false; }
  // Sinal de presença do convidado (host poda quem some sem LEAVE).
  ping() {
    if (this.isHost || !this.room) return false;
    this.transport.send({ type: "ping", memberId: this.memberId });
    return true;
  }
  suggest(track) { return this.client?.suggest(track) || false; }
  control(action, payload) {
    return this.client?.control(action, payload) || false;
  }
  kickMember(memberId) { return this.client?.kickMember(memberId) || false; }
  transferHost(memberId) {
    return this.client?.transferHost(memberId) || false;
  }

  leave() {
    this.leaving = true;
    this.generation += 1;
    clearTimeout(this.pruneTimer);
    clearInterval(this.heartbeatTimer);
    // Anfitrião saindo não fecha a sala: os convidados recebem o
    // aviso e o mais antigo assume com o mesmo código.
    this.client?.leave();
    this.client = null;
  }

  handleClientEvent(msg) {
    if (msg.type === "room") {
      for (const resolve of this.roomWaiters.splice(0)) resolve(msg);
    }
    if (msg.type === "kicked" && msg.toMemberId === this.memberId) {
      // Removido pelo anfitrião: sai sem sucessão nem reconexão.
      this.leaving = true;
      this.generation += 1;
      clearTimeout(this.pruneTimer);
      clearInterval(this.heartbeatTimer);
      try { this.client?.transport.close?.(false); } catch { /* já caiu */ }
      this.client = null;
      this.onEvent(msg);
      return;
    }
    if (!this.leaving && msg.type === "host-changing") {
      this.onEvent(msg);
      if (msg.toMemberId === this.memberId) {
        this.becomeHost(msg.reason === "transfer"
          ? "transfer" : "creator-return");
      } else if (this.isHost) {
        this.stepDownToGuest();
      } else {
        this.reconnectGuest({ expectedHost: msg.toMemberId });
      }
      return;
    }
    if (!this.leaving && msg.type === "closed" && this.client?.room) {
      // Anfitrião saiu/caiu (ou a nossa conexão com ele): a sala
      // continua com o mais antigo que estiver nela.
      this.onEvent({ type: "host-lost", reason: msg.reason || "closed" });
      this.succeed();
      return;
    }
    this.onEvent(msg);
  }

  // Quem fica, em ordem de antiguidade, sem o anfitrião que saiu.
  remainingMembers() {
    return this.members
      .filter((m) => !m.isHost)
      .sort(bySeniority);
  }

  async succeed() {
    if (this.succeeding || this.leaving || !this.client) return;
    if (this.isHost) {
      // Nosso transporte de anfitrião caiu: tenta registrar de novo.
      this.becomeHost("host-reconnect");
      return;
    }
    const remaining = this.remainingMembers();
    // Criador na sala reassume: ninguém elege outro no lugar dele.
    const creator = this.client.creatorYielded
      ? null : remaining.find((m) => m.isCreator);
    if (creator && creator.memberId !== this.memberId) {
      this.reconnectGuest({ expectedHost: creator.memberId });
      return;
    }
    const rank = remaining.findIndex((m) => m.memberId === this.memberId);
    if (rank <= 0) {
      // Mais antigo (ou lista vazia): assume.
      this.becomeHost("succession");
      return;
    }
    // Espera o mais antigo assumir; se ele também tiver caído,
    // a nossa vez chega pelo tempo de eleição.
    this.reconnectGuest({ electionRank: rank });
  }

  async becomeHost(reason) {
    if (this.succeeding || this.leaving || !this.client) return;
    this.succeeding = true;
    const generation = this.generation;
    const code = this.client.room;
    const oldHost = this.members.find((m) => m.isHost);
    try { this.client.transport.close?.(false); } catch { /* já caiu */ }
    const deadline = Date.now() + this.hostTimeoutMs;
    let lastError = null;
    while (!this.leaving && generation === this.generation &&
        Date.now() < deadline) {
      try {
        const { transport } = await this.hostTransport(code);
        if (this.leaving || generation !== this.generation) {
          transport.close?.(false);
          return;
        }
        this.client.setTransport(transport);
        if (oldHost && oldHost.memberId !== this.memberId) {
          this.client.members = this.client.members
            .filter((m) => m.memberId !== oldHost.memberId);
        }
        this.client.becomeHost();
        this.succeeding = false;
        this.schedulePrune();
        this.onEvent({ type: "host-assumed", reason, code });
        this.onEvent({ type: "room", code, isHost: true,
          members: this.members, state: this.state });
        return;
      } catch (error) {
        lastError = error;
        // Código ainda registrado pelo anfitrião anterior: espera
        // o broker liberar e tenta de novo.
        await new Promise((r) => setTimeout(r, this.retryMs));
      }
    }
    this.succeeding = false;
    if (!this.leaving && generation === this.generation) {
      this.onEvent({ type: "closed", reason: "succession-failed",
        message: lastError?.message });
    }
  }

  async stepDownToGuest() {
    // Criador voltou: libera o código e volta como convidado.
    this.client.isHost = false;
    try { this.client.transport.close?.(false); } catch { /* já caiu */ }
    await new Promise((r) => setTimeout(r, this.retryMs));
    this.reconnectGuest({ expectedHost: "creator" });
  }

  async reconnectGuest({ electionRank = 0, expectedHost = null } = {}) {
    if (this.succeeding || this.leaving || !this.client) return;
    this.succeeding = true;
    const generation = this.generation;
    const code = this.client.room;
    try { this.client.transport.close?.(false); } catch { /* já caiu */ }
    // Troca avisada: espera o anfitrião anterior liberar o código
    // para não reconectar nele por engano.
    if (expectedHost) {
      await new Promise((r) => setTimeout(r, this.retryMs));
    }
    // Prazo FINITO também na troca avisada (transferência/volta do
    // criador): se quem devia assumir for um fantasma e nunca
    // aparecer, o mais antigo dos que ficaram assume
    // (succession-next), escalonado por antiguidade para dois não
    // assumirem ao mesmo tempo. Antes electionRank=0 dava
    // Infinity e a sala ficava sem anfitrião para sempre.
    let rank = electionRank;
    if (!(rank > 0)) {
      const waiting = this.members
        .filter((m) => m.memberId !== expectedHost &&
          !(expectedHost === "creator" && m.isCreator))
        .sort(bySeniority);
      const index = waiting.findIndex((m) => m.memberId === this.memberId);
      rank = index >= 0 ? index : 0;
    }
    const electionDeadline = Date.now() + this.electionMs * (rank + 1);
    while (!this.leaving && generation === this.generation) {
      try {
        const transport = await this.guestTransport(code);
        if (this.leaving || generation !== this.generation) {
          transport.close?.(false);
          return;
        }
        this.client.isHost = false;
        this.client.setTransport(transport);
        const joined = new Promise((resolve) =>
          this.roomWaiters.push(resolve));
        this.client.join(code);
        const room = await Promise.race([
          joined,
          new Promise((r) => {
            const timer = setTimeout(() => r(null),
              Math.max(this.retryMs * 4, 4000));
            timer.unref?.();
          }),
        ]);
        if (room) {
          this.succeeding = false;
          this.onEvent({ type: "reconnected", code, expectedHost });
          return;
        }
        try { transport.close?.(false); } catch { /* já caiu */ }
      } catch { /* anfitrião novo ainda não registrou o código */ }
      if (Date.now() > electionDeadline) {
        // Quem devia assumir não apareceu: é a nossa vez.
        this.succeeding = false;
        this.becomeHost("succession-next");
        return;
      }
      await new Promise((r) => setTimeout(r, this.retryMs));
    }
    this.succeeding = false;
  }

  // Quem estava na sala e não reconectou depois da troca sai da
  // lista (não fica fantasma para sempre).
  schedulePrune() {
    clearTimeout(this.pruneTimer);
    const seenAtStart = new Set(this.members
      .filter((m) => m.memberId !== this.memberId)
      .map((m) => m.memberId));
    if (!seenAtStart.size) return;
    const joinedBefore = new Map(this.members.map((m) =>
      [m.memberId, m.id]));
    this.pruneTimer = setTimeout(() => {
      if (!this.isHost || this.leaving) return;
      const before = this.client.members.length;
      this.client.members = this.client.members.filter((m) =>
        m.memberId === this.memberId || !seenAtStart.has(m.memberId) ||
        m.id !== joinedBefore.get(m.memberId));
      if (this.client.members.length !== before) {
        this.client.broadcastMembers();
        this.onEvent({ type: "members", members: this.members });
      }
    }, this.pruneMs);
    this.pruneTimer.unref?.();
  }
}
