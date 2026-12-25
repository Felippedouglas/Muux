// Insights de Estatísticas (lógica pura, sem DOM e sem rede).
//
// A página de estatísticas trabalha sobre um log de eventos de
// escuta guardado no aparelho (store.listenLog): um evento por
// play, com o tempo realmente ouvido naquele play. É esse log
// que permite recortar por período (24h, 7 dias, mês civil,
// tudo) e arquivar o resumo de cada mês que já passou.
//
// Evento: {videoId, title, artists: [{name, id}],
//          album: {id, name} | null, thumbnail,
//          at (epoch ms do início do play),
//          seconds (tempo realmente ouvido naquele play)}
//
// O log fica ordenado por `at` crescente (mais antigo primeiro)
// e limitado aos eventos mais recentes. Resumir um período não
// apaga nada: o arquivamento mensal só grava o resumo do mês,
// o histórico geral continua no log.

export const LISTEN_LOG_CAP = 5000;
// Janela para creditar segundos ao evento mais recente de uma
// faixa: play iniciado há 2h ou mais não recebe mais tempo (a
// faixa já acabou ou o app ficou aberto/pausado tempo demais).
export const RECENT_EVENT_WINDOW_MS = 2 * 60 * 60 * 1000;

const str = (v) => (typeof v === "string" ? v : "");
const arr = (v) => (Array.isArray(v) ? v : []);
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

// Artistas do evento: só quem tem nome, sem repetir o mesmo nome
// (a soma por artista contaria o play duas vezes). O id pode ser
// null (artista sem página conhecida), como em library.js.
function normalizeArtists(raw) {
  const byName = new Map();
  for (const a of arr(raw)) {
    const name = str(a?.name).trim();
    if (!name) continue;
    const id = a.id ? String(a.id) : null;
    const existing = byName.get(name);
    if (existing) {
      if (!existing.id && id) existing.id = id;
    } else {
      byName.set(name, { name, id });
    }
  }
  return [...byName.values()];
}

// Álbum do evento: diferente de library.normalizeTrack (que só
// guarda álbum com id), aqui o álbum só pelo nome também vale —
// ele entra no top de álbuns. Sem id e sem nome, vira null.
function normalizeAlbumRef(raw) {
  if (!raw || typeof raw !== "object") return null;
  const id = raw.id ? String(raw.id).trim() || null : null;
  const name = str(raw.name).trim();
  return id || name ? { id, name } : null;
}

// Um evento válido precisa de faixa identificável (videoId e
// título) e de um `at` positivo; o resto é limpo para o formato
// acima. Seconds negativo/inválido vira 0 (play sem tempo
// medido, como os vindos do histórico antigo).
function normalizeEvent(raw) {
  if (!raw || typeof raw !== "object") return null;
  const videoId = raw.videoId ? String(raw.videoId).trim() : "";
  const title = str(raw.title).trim();
  const at = Number(raw.at);
  if (!videoId || !title || !Number.isFinite(at) || at <= 0) return null;
  const seconds = Number(raw.seconds);
  return {
    videoId,
    title,
    artists: normalizeArtists(raw.artists),
    album: normalizeAlbumRef(raw.album),
    thumbnail: str(raw.thumbnail),
    at,
    seconds: Number.isFinite(seconds) && seconds > 0 ? seconds : 0,
  };
}

// Garante o formato mesmo vindo de backup antigo ou dado
// corrompido: descarta eventos inválidos, ordena por `at`
// crescente e corta no cap mantendo os mais recentes.
export function normalizeListenLog(raw, cap = LISTEN_LOG_CAP) {
  const limit = cap === Infinity
    ? Infinity
    : Number.isFinite(cap) ? Math.max(0, Math.floor(cap)) : LISTEN_LOG_CAP;
  const events = arr(raw).map(normalizeEvent).filter(Boolean)
    .sort((a, b) => a.at - b.at);
  return limit === Infinity || events.length <= limit
    ? events
    : events.slice(events.length - limit);
}

// Acrescenta um play ao log a partir de uma faixa normalizável
// (mesmo formato de library.normalizeTrack, normalizado aqui
// para não importar library.js e criar ciclo). O evento nasce
// com seconds 0; o tempo ouvido entra depois, via
// addListenSeconds. Faixa inválida não acrescenta nada.
// Retorna o próprio log (cria um novo se o recebido não for lista).
export function recordListenEvent(log, track, now = Date.now()) {
  const list = Array.isArray(log) ? log : [];
  const event = normalizeEvent({
    videoId: track?.videoId,
    title: track?.title,
    artists: track?.artists,
    album: track?.album,
    thumbnail: track?.thumbnail,
    at: now,
    seconds: 0,
  });
  if (event) list.push(event);
  return list;
}

// Soma tempo ouvido ao evento mais recente da faixa, se ele
// ainda for recente (iniciado há menos de 2h). Sem evento
// recente da faixa — ou com seconds inválido — ignora e
// retorna false, para o chamador saber que nada foi creditado.
export function addListenSeconds(log, videoId, seconds, now = Date.now()) {
  const amount = Number(seconds);
  const at = Number(now);
  if (!Array.isArray(log) || !videoId
    || !Number.isFinite(amount) || amount <= 0 || !Number.isFinite(at)) {
    return false;
  }
  const id = String(videoId);
  let latest = null;
  for (const event of log) {
    if (event?.videoId !== id) continue;
    if (!latest || Number(event.at) >= Number(latest.at)) latest = event;
  }
  if (!latest || at - Number(latest.at) >= RECENT_EVENT_WINDOW_MS) return false;
  const current = Number(latest.seconds);
  latest.seconds = (Number.isFinite(current) && current > 0 ? current : 0) + amount;
  return true;
}

// "YYYY-MM" no fuso local (o mês civil de quem ouve). Data
// inválida retorna null em vez de uma chave sem sentido.
export function monthKey(at) {
  const date = new Date(Number(at));
  if (!Number.isFinite(date.getTime())) return null;
  const month = String(date.getMonth() + 1).padStart(2, "0");
  return `${date.getFullYear()}-${month}`;
}

const byText = (get) => (a, b) =>
  get(a).localeCompare(get(b), "pt-BR", { sensitivity: "base" });
// Top ordenado pelo tempo ouvido; empate decide por plays e,
// persistindo, pelo nome (ordem estável para a tela e o arquivo).
const byListening = (label) => (a, b) =>
  b.seconds - a.seconds || b.plays - a.plays || byText(label)(a, b);

// Resumo de um período [from, to] (as duas pontas entram).
// Sem from/to, vale o log inteiro. Os tops são cortados no
// limit e ordenados por segundos ouvidos (empate: plays).
// Cada artista da faixa recebe o play e o tempo inteiros, como
// em library.recordPlay; álbum só entra se tiver id ou nome.
// byHour atribui todo o tempo do play à hora local em que ele
// começou; peakHour é a hora de maior tempo (empate: a mais
// cedo) ou null quando não há tempo ouvido no período.
export function summarizePeriod(events, { from = null, to = null, limit = 10 } = {}) {
  const start = from == null ? -Infinity : Number(from);
  const end = to == null ? Infinity : Number(to);
  const topLimit = Number.isFinite(limit)
    ? Math.max(0, Math.floor(limit)) : 10;
  const inPeriod = normalizeListenLog(events, Infinity)
    .filter((e) => e.at >= start && e.at <= end);

  const tracks = new Map();
  const artists = new Map();
  const albums = new Map();
  const byHourExact = Array(24).fill(0);
  let exactSeconds = 0;

  for (const event of inPeriod) {
    exactSeconds += event.seconds;
    byHourExact[new Date(event.at).getHours()] += event.seconds;

    // A faixa exibida é a do play mais recente do período
    // (título/capa podem ter mudado entre plays antigos).
    const trackEntry = tracks.get(event.videoId)
      || { track: null, plays: 0, seconds: 0 };
    trackEntry.track = {
      type: "track",
      videoId: event.videoId,
      title: event.title,
      artists: event.artists,
      album: event.album,
      thumbnail: event.thumbnail,
    };
    trackEntry.plays += 1;
    trackEntry.seconds += event.seconds;
    tracks.set(event.videoId, trackEntry);

    for (const artist of event.artists) {
      const entry = artists.get(artist.name)
        || { name: artist.name, id: null, thumbnail: "", plays: 0, seconds: 0 };
      // Id e capa para a tela mostrar a imagem do artista: o id
      // permite achar a foto já conhecida; sem foto, vale a capa
      // da faixa mais recente dele no período.
      if (!entry.id && artist.id) entry.id = artist.id;
      if (event.thumbnail) entry.thumbnail = event.thumbnail;
      entry.plays += 1;
      entry.seconds += event.seconds;
      artists.set(artist.name, entry);
    }

    if (event.album) {
      const key = event.album.id
        ? `id:${event.album.id}` : `name:${event.album.name}`;
      const entry = albums.get(key)
        || { album: { ...event.album, thumbnail: "" }, plays: 0, seconds: 0 };
      entry.album.id = event.album.id;
      entry.album.name = event.album.name;
      // Capa do álbum: a do play mais recente que tiver capa.
      if (event.thumbnail) entry.album.thumbnail = event.thumbnail;
      entry.plays += 1;
      entry.seconds += event.seconds;
      albums.set(key, entry);
    }
  }

  const rounded = (entry) => ({ ...entry, seconds: Math.round(entry.seconds) });
  const top = (map, label) => [...map.values()]
    .sort(byListening(label)).slice(0, topLimit).map(rounded);
  const peak = Math.max(...byHourExact);
  const seconds = Math.round(exactSeconds);

  return {
    seconds,
    minutes: Math.floor(seconds / 60),
    plays: inPeriod.length,
    topTracks: top(tracks, (e) => e.track.title),
    topArtists: top(artists, (e) => e.name),
    topAlbums: top(albums, (e) => e.album.name),
    byHour: byHourExact.map((s) => Math.round(s)),
    peakHour: peak > 0 ? byHourExact.indexOf(peak) : null,
  };
}

// Intervalo de cada recorte da tela, terminando em `now`:
// "24h" e "7d"/"30d" são janelas móveis; "month" é o mês civil
// atual (do dia 1 local até agora); "all" é todo o período.
// Kind desconhecido cai em "all" em vez de quebrar a tela.
export function periodRange(kind, now = Date.now()) {
  const end = Number.isFinite(Number(now)) ? Number(now) : Date.now();
  if (kind === "24h") return { from: end - DAY_MS, to: end };
  if (kind === "7d") return { from: end - 7 * DAY_MS, to: end };
  if (kind === "30d") return { from: end - 30 * DAY_MS, to: end };
  if (kind === "month") {
    const date = new Date(end);
    return { from: new Date(date.getFullYear(), date.getMonth(), 1).getTime(), to: end };
  }
  return { from: 0, to: end };
}

const MONTH_NAMES = [
  "janeiro", "fevereiro", "março", "abril", "maio", "junho",
  "julho", "agosto", "setembro", "outubro", "novembro", "dezembro",
];

// Arquiva o resumo de cada mês já passado presente no log e
// ainda não arquivado: archive["YYYY-MM"] recebe o
// summarizePeriod do mês inteiro, mais monthKey e label
// ("dezembro de 2026"). Mês atual e meses futuros ficam de
// fora, mês já arquivado não é refeito (plays tardios daquele
// mês continuam contando no log geral, mas não reabrem o
// arquivo) e nenhum evento é apagado do log.
// Retorna {archive, changed}; o archive recebido é alterado
// no lugar (cria um novo se o recebido não for objeto).
export function archivePastMonths(log, archive, now = Date.now()) {
  const target = archive && typeof archive === "object" && !Array.isArray(archive)
    ? archive : {};
  const current = monthKey(Number.isFinite(Number(now)) ? Number(now) : Date.now());
  const byMonth = new Map();
  for (const event of normalizeListenLog(log, Infinity)) {
    const key = monthKey(event.at);
    if (!byMonth.has(key)) byMonth.set(key, []);
    byMonth.get(key).push(event);
  }

  let changed = false;
  for (const key of [...byMonth.keys()].sort()) {
    if (key >= current) continue; // mês atual ou futuro
    if (target[key] && typeof target[key] === "object") continue; // já arquivado
    const [year, month] = key.split("-").map(Number);
    const from = new Date(year, month - 1, 1).getTime();
    const to = new Date(year, month, 1).getTime() - 1;
    target[key] = {
      ...summarizePeriod(byMonth.get(key), { from, to }),
      monthKey: key,
      label: `${MONTH_NAMES[month - 1]} de ${year}`,
    };
    changed = true;
  }
  return { archive: target, changed };
}

// Aproveita o histórico antigo (store.history, do mais recente
// para o mais antigo) como eventos do log: at = playedAt e
// seconds 0, sem inventar tempo ouvido que nunca foi medido.
// Só entra quem tem playedAt positivo e faixa válida; o
// resultado já sai ordenado por `at` crescente, como o log.
export function seedFromHistory(history) {
  return arr(history)
    .map((h) => normalizeEvent({
      videoId: h?.videoId,
      title: h?.title,
      artists: h?.artists,
      album: h?.album,
      thumbnail: h?.thumbnail,
      at: h?.playedAt,
      seconds: 0,
    }))
    .filter(Boolean)
    .sort((a, b) => a.at - b.at);
}

// Tempo ouvido em texto curto pt-BR: "0 min", "42 min",
// "1 h", "3 h 15 min". Segundos abaixo de um minuto não
// arredondam para cima; valor inválido/negativo vira "0 min".
export function formatMinutes(seconds) {
  const total = Number(seconds);
  const minutes = Number.isFinite(total) && total > 0
    ? Math.floor(total / 60) : 0;
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours} h ${rest} min` : `${hours} h`;
}
