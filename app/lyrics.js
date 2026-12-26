// Letras sincronizadas via LRCLIB (https://lrclib.net), serviço público com
// CORS liberado — funciona na web, no Android e no desktop sem servidor e
// sem login. É um complemento à letra do InnerTube (api.lyricsFor): quando
// o LRCLIB não tem a faixa, a interface cai para a letra sem sincronia.
//
// Contrato:
//   parseLrc(text) -> [{ time: segundos, text }] ordenado por tempo.
//   findActiveLineIndex(lines, currentTime) -> índice ou -1.
//   fetchSyncedLyrics({ artist, title, durationSeconds })
//     -> { synced: [{ time, text }] | null, plain: string | null,
//          source: "LRCLIB" } | null
//     Nunca lança exceção: qualquer falha de rede/parse vira null.
//   fetchSyncedLyricsDetailed(...) -> { result, hadError }
//     hadError distingue "não achou" (404/busca vazia: letra ausente
//     confirmada) de falha de rede/servidor (erro ao carregar).

const LRCLIB_BASE = "https://lrclib.net/api/";
const TIMEOUT_MS = 8000;

// ---------------------------------------------------------------------------
// Parse de LRC
// ---------------------------------------------------------------------------
//
// Suporta [mm:ss], [mm:ss.x], [mm:ss.xx], [mm:ss.xxx] (também com vírgula
// no lugar do ponto) e vários timestamps na mesma linha
// ("[00:10.00][01:20.00]Refrão" gera duas linhas). Metadados como [ti:],
// [ar:], [al:], [by:] e [length:] são ignorados; [offset:] (ms) É
// aplicado: offset positivo adianta a letra (melhoria nº 9). Timestamps inline de LRC "enhanced" (<mm:ss.xx>) são removidos
// do texto. Linhas com timestamp e texto vazio são MANTIDAS com text: ""
// para marcar respiros/pausas na exibição sincronizada. Linhas sem
// timestamp são descartadas. O resultado é ordenado por tempo.

const TIMESTAMP_RE = /\[(\d{1,3}):(\d{1,2})(?:[.:,](\d{1,3}))?\]/g;
const INLINE_TIMESTAMP_RE = /<\d{1,3}:\d{1,2}(?:[.:,]\d{1,3})?>/g;

export function parseLrc(text) {
  if (!text || typeof text !== "string") return [];
  const offsetMatch = /\[offset:\s*([+-]?\d+)\s*\]/i.exec(text);
  const offsetSec = offsetMatch ? Number(offsetMatch[1]) / 1000 : 0;
  const lines = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const stamps = [...rawLine.matchAll(TIMESTAMP_RE)];
    if (!stamps.length) continue;
    const content = rawLine
      .replace(TIMESTAMP_RE, "")
      .replace(INLINE_TIMESTAMP_RE, "")
      .trim();
    for (const stamp of stamps) {
      const minutes = Number(stamp[1]);
      const seconds = Number(stamp[2]);
      const fraction = stamp[3] ? Number(stamp[3].padEnd(3, "0")) / 1000 : 0;
      if (!Number.isFinite(minutes + seconds + fraction)) continue;
      lines.push({ time: Math.max(0, minutes * 60 + seconds + fraction - offsetSec), text: content });
    }
  }
  // Ordenação estável: linhas com o mesmo tempo mantêm a ordem original.
  return lines
    .map((line, index) => ({ ...line, _index: index }))
    .sort((a, b) => a.time - b.time || a._index - b._index)
    .map(({ _index, ...line }) => line);
}

// Índice da linha ativa em `currentTime` (a última com time <= currentTime).
// -1 antes da primeira linha, com lista vazia ou tempo inválido.
export function findActiveLineIndex(lines, currentTime) {
  if (!Array.isArray(lines) || !lines.length) return -1;
  const now = Number(currentTime);
  if (!Number.isFinite(now)) return -1;
  let low = 0;
  let high = lines.length - 1;
  let found = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (lines[mid].time <= now) {
      found = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return found;
}

// ---------------------------------------------------------------------------
// Limpeza do título para busca
// ---------------------------------------------------------------------------
//
// Conservadora: remove só sufixos entre parênteses/colchetes que indicam
// formato do vídeo/áudio ou participação, e sufixos " - ..." equivalentes.
// Não remove "(Ao Vivo)", "(Acústico)" etc., que são versões diferentes
// (a duração ajuda a escolher o match certo no LRCLIB).

// Fronteiras Unicode (?<!\p{L}) no lugar de \b, que não casa antes de "Á".
const TITLE_NOISE_RE =
  /\s*[([][^)\]]*(?<!\p{L})(official\s+(music\s+)?(video|audio|lyric\s+video)|official\s+visualizer|lyric\s+video|lyrics?|visualizer|audio|áudio|video|vídeo|clipe|hd|4k|remaster(ed|izado)?(\s+\d{4})?|feat\.?|ft\.?|featuring)(?!\p{L})[^)\]]*[)\]]/giu;
const TITLE_SUFFIX_RE =
  /\s+-\s+(official\s+(music\s+)?(video|audio)|lyric\s+video|visualizer|audio|vídeo oficial|áudio oficial|clipe oficial)\s*$/i;

export function cleanTrackTitle(title) {
  let clean = String(title || "").trim();
  clean = clean.replace(TITLE_NOISE_RE, " ");
  clean = clean.replace(TITLE_SUFFIX_RE, "");
  clean = clean.replace(/\s{2,}/g, " ").replace(/[\s\-–—]+$/, "").trim();
  return clean || String(title || "").trim();
}

// ---------------------------------------------------------------------------
// LRCLIB
// ---------------------------------------------------------------------------

function capacitorHttp() {
  const cap = globalThis.Capacitor;
  try {
    return cap?.Plugins?.CapacitorHttp || cap?.registerPlugin?.("CapacitorHttp") || null;
  } catch {
    return null;
  }
}

// GET JSON com timeout. Tenta fetch; se fetch falhar (rede/CORS) e houver
// CapacitorHttp (Android), tenta por ele. Retorna { status, data } ou null.
async function getJson(url) {
  try {
    const controller =
      typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = controller
      ? setTimeout(() => controller.abort(), TIMEOUT_MS)
      : null;
    try {
      const response = await fetch(url, {
        headers: { Accept: "application/json" },
        signal: controller?.signal,
      });
      if (response.status === 404) return { status: 404, data: null };
      if (!response.ok) return { status: response.status, data: null };
      return { status: response.status, data: await response.json() };
    } finally {
      if (timer) clearTimeout(timer);
    }
  } catch {
    const http = capacitorHttp();
    if (!http) return null;
    try {
      const response = await http.request({
        url,
        method: "GET",
        headers: { Accept: "application/json" },
        connectTimeout: TIMEOUT_MS,
        readTimeout: TIMEOUT_MS,
      });
      const data =
        typeof response.data === "string" && response.data
          ? JSON.parse(response.data)
          : response.data;
      return { status: response.status, data: data ?? null };
    } catch {
      return null;
    }
  }
}

function normalizeForMatch(text) {
  return String(text || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

// Pontua um candidato da busca: duração próxima pesa mais, depois ter
// letra sincronizada, depois semelhança de título/artista.
function scoreCandidate(candidate, { artist, title, durationSeconds }) {
  let score = 0;
  if (candidate.syncedLyrics) score += 40;
  else if (candidate.plainLyrics) score += 10;
  const wantedTitle = normalizeForMatch(title);
  const candidateTitle = normalizeForMatch(candidate.trackName);
  if (candidateTitle === wantedTitle) score += 30;
  else if (candidateTitle.includes(wantedTitle) || wantedTitle.includes(candidateTitle)) score += 15;
  const wantedArtist = normalizeForMatch(artist);
  const candidateArtist = normalizeForMatch(candidate.artistName);
  if (candidateArtist === wantedArtist) score += 20;
  else if (candidateArtist.includes(wantedArtist) || wantedArtist.includes(candidateArtist)) score += 10;
  if (Number.isFinite(durationSeconds) && Number.isFinite(candidate.duration)) {
    const diff = Math.abs(candidate.duration - durationSeconds);
    score += Math.max(0, 30 - diff * 2);
  }
  return score;
}

function resultFromRecord(record) {
  if (!record || typeof record !== "object") return null;
  const synced = record.syncedLyrics ? parseLrc(record.syncedLyrics) : [];
  const plain =
    typeof record.plainLyrics === "string" && record.plainLyrics.trim()
      ? record.plainLyrics
      : null;
  if (!synced.length && !plain) {
    // Faixa instrumental conhecida do LRCLIB: sinaliza "sem letra" sem
    // fingir um texto; a interface pode tratar como ausência de letra.
    return record.instrumental
      ? { synced: null, plain: null, source: "LRCLIB" }
      : null;
  }
  return { synced: synced.length ? synced : null, plain, source: "LRCLIB" };
}

// Busca a letra sincronizada no LRCLIB. Primeiro /api/get (match exato por
// artista + título + duração); se não achar ou vier só texto puro, tenta
// /api/search e escolhe o melhor match. Com duração conhecida, candidatos
// da busca a mais de 15s de distância são descartados para não sincronizar
// a versão errada (ao vivo, remix etc.). Retorna null em qualquer falha.
//
// A versão detalhada também informa se houve erro de rede/servidor:
// 404 e busca vazia são "não achou" (ausência confirmada, sem erro);
// falha de rede, timeout ou HTTP >= 400 (exceto 404) é erro.
export async function fetchSyncedLyricsDetailed({ artist, title, durationSeconds } = {}) {
  let hadError = false;
  const noteStatus = (response) => {
    if (!response || (response.status >= 400 && response.status !== 404)) {
      hadError = true;
    }
    return response;
  };
  try {
    const cleanTitle = cleanTrackTitle(title);
    const cleanArtist = String(artist || "").trim();
    if (!cleanTitle || !cleanArtist) return { result: null, hadError: false };
    const duration =
      Number.isFinite(durationSeconds) && durationSeconds > 0
        ? Math.round(durationSeconds)
        : null;

    const getParams = new URLSearchParams({
      artist_name: cleanArtist,
      track_name: cleanTitle,
    });
    if (duration) getParams.set("duration", String(duration));
    const direct = noteStatus(await getJson(`${LRCLIB_BASE}get?${getParams}`));
    const directResult = direct?.data ? resultFromRecord(direct.data) : null;
    if (directResult?.synced) return { result: directResult, hadError };

    // Fallback: busca. Se o artista vier como lista ("A, B"), tenta também
    // só o primeiro artista, que é como o LRCLIB costuma catalogar.
    const artistAttempts = [cleanArtist];
    for (const part of cleanArtist.split(/\s*(?:,|\bfeat\.?\b|\bft\.?\b)\s*/i)) {
      const attempt = part?.trim();
      if (attempt && !artistAttempts.includes(attempt)) artistAttempts.push(attempt);
      const solo = attempt?.split(/\s*&\s*/)[0]?.trim();
      if (solo && !artistAttempts.includes(solo)) artistAttempts.push(solo);
    }

    let best = null;
    let bestScore = -Infinity;
    // Última tentativa só pelo título (sem artista): versão de outro
    // intérprete com a mesma letra sincronizada e duração próxima
    // ainda serve; o filtro de duração abaixo barra versão errada.
    const attempts = [...artistAttempts, null];
    for (const attemptArtist of attempts) {
      const searchParams = new URLSearchParams({ track_name: cleanTitle });
      if (attemptArtist) searchParams.set("artist_name", attemptArtist);
      const search = noteStatus(await getJson(`${LRCLIB_BASE}search?${searchParams}`));
      const candidates = Array.isArray(search?.data) ? search.data : [];
      for (const candidate of candidates) {
        if (!candidate?.syncedLyrics && !candidate?.plainLyrics) continue;
        if (
          duration &&
          Number.isFinite(candidate.duration) &&
          Math.abs(candidate.duration - duration) > 15
        ) {
          continue;
        }
        const score = scoreCandidate(candidate, {
          artist: cleanArtist,
          title: cleanTitle,
          durationSeconds: duration,
        });
        if (score > bestScore) {
          bestScore = score;
          best = candidate;
        }
      }
      if (best?.syncedLyrics) break;
    }

    const searchResult = best ? resultFromRecord(best) : null;
    if (searchResult?.synced) return { result: searchResult, hadError };
    // Sem sincronizada em lugar nenhum: devolve o texto puro que houver.
    return { result: directResult || searchResult || null, hadError };
  } catch {
    return { result: null, hadError: true };
  }
}

export async function fetchSyncedLyrics(args = {}) {
  const { result } = await fetchSyncedLyricsDetailed(args);
  return result;
}
