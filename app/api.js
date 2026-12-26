// Integração com o YouTube Music pelos mesmos endpoints InnerTube que a
// biblioteca não oficial ytmusicapi (Python) usa. Não é a API oficial do
// YouTube. Sem login: busca, explorar, paradas, artista, álbum, playlist
// pública, rádio e letra. Biblioteca da conta exige autenticação e não
// faz parte desta versão (sem servidor). A letra sincronizada vem do
// LRCLIB (app/lyrics.js), reexportada aqui.
//
// Transporte por plataforma:
// - Desktop (Tauri): processo em Rust faz a chamada (sem CORS).
// - Android (Capacitor): CapacitorHttp faz a chamada nativa (sem CORS).
// - Web/Pages: fetch direto é bloqueado por CORS pelo navegador (o
//   YouTube não libera leitura por outro site), então a chamada vai por
//   proxies CORS públicos, com reserva entre eles (ver WEB_CORS_PROXIES).
//   Só catálogo/player anônimos passam por proxy — nunca cookie, login
//   ou sessão. Se todos os proxies falharem, o erro é apresentado com
//   honestidade na interface; nenhum dado de exemplo é exibido como
//   se fosse real.

import {
  collectContinuation,
  collectPageContinuation,
  collectItems,
  collectSections,
  findLyricsBrowseId,
  findRelatedBrowseId,
  parseCredits,
  parseHeader,
  parseLyrics,
  parseQueue,
  orderSearchSections,
  withTopArtist,
} from "./parser.js";
import { fetchSyncedLyrics, fetchSyncedLyricsDetailed, findActiveLineIndex, parseLrc } from "./lyrics.js";
import {
  STREAM_CLIENTS, STREAM_USER_AGENTS, buildGuideRequest, buildPlayerRequest,
  parsePlayerResponse, parseVisitorData,
} from "./stream.js";

// Letras sincronizadas (LRCLIB), reexportadas para a interface importar
// tudo de api.js. Ver app/lyrics.js para o contrato.
export { fetchSyncedLyrics, fetchSyncedLyricsDetailed, findActiveLineIndex, parseLrc };

const BASE = "https://music.youtube.com/youtubei/v1/";

// visitorData da sessão anônima: cada resposta InnerTube traz um;
// devolvê-lo nas chamadas seguintes é o que faz os tokens de
// continuação (home paginada, "Mostrar mais") funcionarem — sem
// ele a continuação volta vazia.
let sessionVisitorData = null;
function contextWithVisitor() {
  if (!sessionVisitorData) return CONTEXT;
  return {
    context: {
      ...CONTEXT.context,
      client: { ...CONTEXT.context.client, visitorData: sessionVisitorData },
    },
  };
}
function captureVisitorData(json) {
  const value = json?.responseContext?.visitorData;
  if (typeof value === "string" && value) sessionVisitorData = value;
  return json;
}

const CONTEXT = {
  context: {
    client: {
      clientName: "WEB_REMIX",
      clientVersion: "1.20241202.01.00",
      hl: "pt",
      gl: "BR",
    },
    user: {},
  },
};

export class CorsBlockedError extends Error {
  constructor() {
    super("cors");
    this.name = "CorsBlockedError";
  }
}

function capacitorHttp() {
  const cap = globalThis.Capacitor;
  return (
    cap?.Plugins?.CapacitorHttp ||
    cap?.registerPlugin?.("CapacitorHttp") ||
    null
  );
}

export function transportName() {
  if (globalThis.muuxDesktop?.innertube) return "desktop";
  if (capacitorHttp()) return "android";
  return "web";
}

// ---------- Web: proxies CORS públicos com reserva ----------
// Sem servidor próprio, a versão web só alcança o InnerTube por um
// proxy que devolva Access-Control-Allow-Origin. Proxy público é
// instável por natureza (limite de uso, some, passa a exigir chave),
// então são vários, tentados em sequência até um responder com JSON
// do InnerTube de verdade: o que funcionou vira o preferido da sessão
// e o que falhou entra em espera, para as chamadas seguintes não
// pagarem a mesma fila de erros. A ordem inicial põe primeiro quem
// costuma responder sem conta em site publicado; em localhost os de
// desenvolvimento (corsfix/corsproxy.io) também entram na fila.
// Nenhuma credencial passa por aqui: são só as chamadas anônimas de
// catálogo/player, sem cookie nem cabeçalho de sessão.
// Proxy próprio (worker/muux-proxy.js): cole aqui a URL do seu
// Cloudflare Worker publicado e ele vira a primeira opção no
// site. Vazio = só os proxies públicos abaixo.
export const MUUX_WEB_PROXY = "https://muux-proxy.dfelipex18.workers.dev";
export const WEB_CORS_PROXIES = [
  ...(MUUX_WEB_PROXY ? [{
    name: "muux-proxy",
    url: (target) => `${MUUX_WEB_PROXY}/?url=${encodeURIComponent(target)}`,
  }] : []),
  { name: "allorigins",
    url: (target) => `https://api.allorigins.win/raw?url=${encodeURIComponent(target)}` },
  { name: "corsfix",
    url: (target) => `https://proxy.corsfix.com/?${target}` },
  { name: "corsproxy.io",
    url: (target) => `https://corsproxy.io/?url=${encodeURIComponent(target)}` },
  { name: "cors.lol",
    url: (target) => `https://api.cors.lol/?url=${encodeURIComponent(target)}` },
  { name: "cors-anywhere",
    url: (target) => `https://cors-anywhere.herokuapp.com/${target}` },
];
const WEB_PROXY_COOLDOWN_MS = 60_000;
let webProxyPreferred = null;
const webProxyCooldownUntil = new Map();

// Ordem de tentativa agora: preferido primeiro, fora de espera;
// se todos estiverem em espera, tenta todos mesmo assim (espera é
// otimização, não bloqueio — a rede pode ter voltado).
export function webProxyOrder(now = Date.now()) {
  const ready = WEB_CORS_PROXIES.filter(
    (proxy) => (webProxyCooldownUntil.get(proxy.name) || 0) <= now);
  const list = ready.length ? ready : [...WEB_CORS_PROXIES];
  return list.sort((a, b) =>
    (b.name === webProxyPreferred) - (a.name === webProxyPreferred));
}
export function noteWebProxyResult(name, ok, now = Date.now()) {
  if (ok) {
    webProxyPreferred = name;
    webProxyCooldownUntil.delete(name);
  } else {
    if (webProxyPreferred === name) webProxyPreferred = null;
    webProxyCooldownUntil.set(name, now + WEB_PROXY_COOLDOWN_MS);
  }
}
// Resposta de proxy que falhou costuma vir como HTML ou JSON de erro
// do próprio proxy, às vezes com HTTP 200. Só aceita o que tem cara
// de InnerTube; o resto conta como falha daquele proxy e a fila anda.
export function isInnertubeJson(json) {
  if (!json || typeof json !== "object" || Array.isArray(json)) return false;
  return Boolean(
    json.responseContext || json.contents || json.continuationContents ||
    json.streamingData || json.playabilityStatus || json.videoDetails);
}

// ---------- Transporte rápido (princípios, código próprio) ----------
// O que travava: nenhuma chamada tinha timeout nem repetição — uma
// requisição pendurada (rede móvel, 429, 5xx) segurava a tela e a
// busca "dava erro"/não voltava. E tudo competia igual: foto de
// artista e seção fora da tela disputavam com busca e play.
// Agora: timeout por tipo, 1 repetição em falha transitória,
// pedidos idênticos dividem a mesma requisição (dedupe) e fila de
// prioridades com teto — play/busca furam a fila, fundo espera.
export const PRIORITY = { high: 0, normal: 1, low: 2 };
const ENDPOINT_POLICY = {
  player: { priority: 0, timeout: 3500, retries: 0 },
  guide: { priority: 0, timeout: 3000, retries: 0 },
  next: { priority: 0, timeout: 10000, retries: 1 },
  search: { priority: 0, timeout: 10000, retries: 1 },
  browse: { priority: 1, timeout: 10000, retries: 1 },
  "music/get_search_suggestions": { priority: 0, timeout: 4000, retries: 0 },
};
export function isRetryableError(error) {
  const status = Number(error?.status) ||
    Number(String(error?.message || "").match(/HTTP (\d{3})/)?.[1]) || 0;
  if (status) return status === 408 || status === 429 || status >= 500;
  return error?.name !== "CorsBlockedError";
}
export function createRequestScheduler({ maxConcurrent = 4, maxBackground = 3 } = {}) {
  let running = 0;
  let runningBackground = 0;
  const queue = [];
  const pump = () => {
    queue.sort((a, b) => a.priority - b.priority || a.seq - b.seq);
    for (let i = 0; i < queue.length;) {
      const job = queue[i];
      const background = job.priority > 0;
      if (running >= maxConcurrent || (background && runningBackground >= maxBackground)) {
        i += 1; continue;
      }
      queue.splice(i, 1);
      running += 1;
      if (background) runningBackground += 1;
      job.task().then(job.resolve, job.reject).finally(() => {
        running -= 1;
        if (background) runningBackground -= 1;
        pump();
      });
    }
  };
  let seq = 0;
  return {
    run(task, priority = 1) {
      return new Promise((resolve, reject) => {
        queue.push({ task, priority, resolve, reject, seq: seq++ });
        pump();
      });
    },
    get pending() { return queue.length; },
  };
}
const scheduler = createRequestScheduler();
const inflightRequests = new Map();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function timeoutError() {
  const e = new Error("tempo esgotado");
  e.name = "TimeoutError";
  return e;
}
// Cabeçalhos do transporte Android (CapacitorHttp). No "player" o
// cliente declarado é nativo (ANDROID_VR/IOS/ANDROID/VISIONOS/...):
// manda o User-Agent fiel a ele e NÃO manda Origin — cliente nativo
// não manda Origin, e Origin de site com cliente Android é
// incoerente (mesma regra do desktop). Nos demais endpoints, e num
// "player" de cliente desconhecido, segue como antes: Origin do
// site, sem User-Agent próprio.
export function androidRequestHeaders(endpoint, payload) {
  const clientName = payload?.context?.client?.clientName;
  const userAgent = endpoint === "player" ? STREAM_USER_AGENTS[clientName] : null;
  if (userAgent) {
    return { "Content-Type": "application/json", "User-Agent": userAgent };
  }
  return {
    "Content-Type": "application/json",
    Origin: "https://music.youtube.com",
  };
}

// Web: tenta os proxies públicos em sequência dentro do orçamento
// de tempo. Proxy é mais lento que a chamada nativa, então o
// orçamento web é maior que o da política do endpoint; cada tentativa
// ganha uma fatia do que resta, para um proxy pendurado não comer o
// tempo dos outros. Todos falhando, lança CorsBlockedError com o
// resumo das tentativas (proxy + motivo), para o registro de bugs.
async function webInnertube(url, payload, budgetMs) {
  const startedAt = Date.now();
  const attempts = [];
  const candidates = webProxyOrder();
  for (let i = 0; i < candidates.length; i += 1) {
    const proxy = candidates[i];
    const remaining = budgetMs - (Date.now() - startedAt);
    if (remaining < 800) break;
    const slice = Math.max(1500,
      Math.min(7000, Math.floor(remaining / (candidates.length - i))));
    try {
      const response = await fetch(proxy.url(url), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout?.(Math.min(slice, remaining)),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const json = await response.json().catch(() => null);
      if (!isInnertubeJson(json)) throw new Error("resposta não é do InnerTube");
      noteWebProxyResult(proxy.name, true);
      return json;
    } catch (error) {
      noteWebProxyResult(proxy.name, false);
      attempts.push({
        proxy: proxy.name,
        status: error?.name === "TimeoutError" || error?.name === "AbortError"
          ? "tempo esgotado" : String(error?.message || error),
      });
    }
  }
  const blocked = new CorsBlockedError();
  blocked.attempts = attempts;
  throw blocked;
}

async function rawInnertube(endpoint, payload, timeout) {
  const url = BASE + endpoint + "?prettyPrint=false";
  const native = Boolean(globalThis.muuxDesktop?.innertube || capacitorHttp());
  // Na web o caminho é proxy público: orçamento maior que o nativo.
  const budget = native ? timeout
    : Math.max(timeout, timeout <= 4000 ? 8000 : 16000);
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(timeoutError()), budget);
  });
  try {
    return await Promise.race([(async () => {
      if (globalThis.muuxDesktop?.innertube) {
        return globalThis.muuxDesktop.innertube(endpoint, payload);
      }
      const http = capacitorHttp();
      if (http) {
        const response = await http.request({
          url,
          method: "POST",
          headers: androidRequestHeaders(endpoint, payload),
          data: payload,
          connectTimeout: Math.min(timeout, 5000),
          readTimeout: timeout,
        });
        if (response.status >= 400) {
          const e = new Error(`HTTP ${response.status}`);
          e.status = response.status;
          throw e;
        }
        return typeof response.data === "string"
          ? JSON.parse(response.data)
          : response.data;
      }
      // Web: direto seria bloqueado por CORS (e sujaria o console);
      // vai pelos proxies públicos com reserva.
      return webInnertube(url, payload, budget);
    })(), deadline]);
  } finally {
    clearTimeout(timer);
  }
}
async function innertube(endpoint, body, opts = {}) {
  // Corpo com contexto próprio (player/guide do stream) manda o
  // dele; o resto vai com o visitorData da sessão.
  const payload = body?.context ? { ...body } : { ...contextWithVisitor(), ...body };
  const policy = ENDPOINT_POLICY[endpoint] || { priority: 1, timeout: 10000, retries: 1 };
  const priority = opts.priority ?? policy.priority;
  const key = endpoint + ":" + JSON.stringify(body);
  const existing = inflightRequests.get(key);
  if (existing) return existing;
  const promise = scheduler.run(async () => {
    let lastError;
    for (let attempt = 0; attempt <= policy.retries; attempt += 1) {
      try {
        return captureVisitorData(await rawInnertube(endpoint, payload, policy.timeout));
      } catch (error) {
        lastError = error;
        if (attempt >= policy.retries || !isRetryableError(error)) throw error;
        await sleep(350 + Math.random() * 350);
      }
    }
    throw lastError;
  }, priority);
  inflightRequests.set(key, promise);
  promise.catch(() => {}).finally(() => {
    if (inflightRequests.get(key) === promise) inflightRequests.delete(key);
  });
  return promise;
}

// Parâmetros de filtro iguais aos da ytmusicapi (parsers/search.py).
const SEARCH_PARAMS = {
  songs: "EgWKAQIIAWoMEA4QChADEAQQCRAF",
  albums: "EgWKAQIYAWoMEA4QChADEAQQCRAF",
  artists: "EgWKAQIgAWoMEA4QChADEAQQCRAF",
  playlists: "Eg-KAQwIABAAGAAgACgBMABqChAEEAMQCRAFEAo=",
  // Playlists da comunidade: mesmo filtro, seção própria na busca.
  community: "Eg-KAQwIABAAGAAgACgBMABqChAEEAMQCRAFEAo=",
  podcasts: "EgWKAQJQAWoMEA4QChADEAQQCRAF",
  episodes: "EgWKAQJIAWoMEA4QChADEAQQCRAF",
};

// Sugestões ao digitar (music/get_search_suggestions, como a
// ytmusicapi): só com o campo focado e debounce na interface.
export function parseSearchSuggestions(json) {
  const out = [];
  const seen = new Set();
  const walk = (node) => {
    if (!node || typeof node !== "object") return;
    const r = node.searchSuggestionRenderer || node.historySuggestionRenderer;
    if (r) {
      const text = (r.suggestion?.runs || []).map((run) => run.text || "").join("").trim();
      const key = text.toLowerCase();
      if (text && !seen.has(key)) { seen.add(key); out.push(text); }
    }
    for (const v of Object.values(node)) {
      if (Array.isArray(v)) v.forEach(walk); else walk(v);
    }
  };
  walk(json);
  return out.slice(0, 8);
}

export async function searchSuggestions(query) {
  const json = await innertube("music/get_search_suggestions", { input: query });
  return parseSearchSuggestions(json);
}

export async function search(query, filter = null) {
  const body = { query };
  if (filter && SEARCH_PARAMS[filter]) body.params = SEARCH_PARAMS[filter];
  if (filter) return collectSections(await innertube("search", body));
  // "Tudo": em paralelo, o filtro de artistas — pesquisar um
  // artista conhecido tem que mostrar o artista primeiro, não só
  // as músicas dele. Falha da segunda busca não derruba a primeira.
  const artistsPromise = innertube("search", { query, params: SEARCH_PARAMS.artists })
    .catch(() => null);
  const json = await innertube("search", body);
  const artistsJson = await Promise.race([
    artistsPromise,
    new Promise((resolve) => setTimeout(() => resolve(null), 800)),
  ]);
  // Ordem inteligente: relevância da API + correspondência
  // com o termo; Podcasts atrás da música e Episódios por último.
  return orderSearchSections(
    withTopArtist(collectSections(json), query,
      artistsJson ? collectSections(artistsJson) : []),
    query);
}

export async function browsePage(browseId, extra = {}, opts = {}) {
  const json = await innertube("browse", { browseId, ...extra }, opts);
  return { header: parseHeader(json), sections: collectSections(json),
    continuation: collectPageContinuation(json) };
}

// Próxima página de uma prateleira/busca pelo token de continuação que o
// próprio InnerTube devolveu. Só é chamada quando o usuário pede
// "Mostrar mais" — nunca em lote nem em segundo plano.
export async function continuationPage(endpoint, token) {
  const json = await innertube(endpoint, { continuation: token });
  return collectContinuation(json);
}

export const explore = () => browsePage("FEmusic_explore");
// Paradas por país, como get_charts(country) da ytmusicapi.
// "ZZ" é o Global. Código inválido cai no Brasil.
export const CHART_COUNTRIES = [
  ["BR", "Brasil"], ["ZZ", "Global"], ["US", "Estados Unidos"],
  ["PT", "Portugal"], ["GB", "Reino Unido"], ["ES", "Espanha"],
  ["MX", "México"], ["AR", "Argentina"],
];
export const charts = (country = "BR") => {
  const code = CHART_COUNTRIES.some(([c]) => c === country) ? country : "BR";
  return browsePage("FEmusic_charts", { formData: { selectedValues: [code] } });
};
// Home sem seção nenhuma é resposta quebrada (não é "home vazia"):
// lança para não ficar 30 min em cache e para a tela usar a
// reserva (Explorar em cache + conteúdo pessoal).
export async function home() {
  const data = await browsePage("FEmusic_home");
  if (!data.sections?.length) throw new Error("home sem seções");
  return data;
}
// Próxima página de seções da home pelo token da resposta anterior.
// Só é chamada quando o placeholder do fim da home entra na tela.
export async function homeContinuation(token) {
  const json = await innertube("browse", { continuation: token });
  return { sections: collectSections(json), continuation: collectPageContinuation(json) };
}
// Descoberta sem login: momentos/gêneros, lançamentos e podcasts.
// Só são chamadas quando a seção entra na tela (regra da interface).
export const moodsAndGenres = () => browsePage("FEmusic_moods_and_genres");
export const newReleases = () => browsePage("FEmusic_new_releases");
export const podcasts = () => browsePage("FEmusic_podcasts");

export function playlistBrowseId(id) {
  if (!id) return id;
  return id.startsWith("VL") ? id : "VL" + id;
}

// Rádio a partir de uma faixa (watch playlist), como get_watch_playlist.
export async function radio(videoId) {
  const json = await innertube("next", {
    videoId,
    playlistId: "RDAMVM" + videoId,
    isAudioOnly: true,
    params: "wAEB",
  });
  return parseQueue(json);
}

// Página da faixa: a faixa atual (com artistas/álbum/duração) e a fila do
// rádio a partir dela, numa chamada só ao next (RDAMVM). Retorna null se a
// fila vier vazia; erros de transporte (ex.: CORS na web) são propagados
// para a interface apresentar a limitação, como nas outras chamadas.
export async function trackPage(videoId) {
  if (!videoId) return null;
  const json = await innertube("next", {
    videoId,
    playlistId: "RDAMVM" + videoId,
    isAudioOnly: true,
    params: "wAEB",
  });
  const queue = parseQueue(json);
  if (!queue.length) return null;
  const track = queue.find((item) => item.videoId === videoId) || queue[0];
  return { track, queue, relatedBrowseId: findRelatedBrowseId(json) };
}

export async function lyricsFor(videoId) {
  const next = await innertube("next", {
    videoId,
    playlistId: "RDAMVM" + videoId,
    isAudioOnly: true,
    params: "wAEB",
  });
  const browseId = findLyricsBrowseId(next);
  if (!browseId) return null;
  const json = await innertube("browse", { browseId });
  return parseLyrics(json);
}

// URL direta de áudio da faixa (endpoint "player"; ver app/stream.js).
// Sem login: primeiro busca o visitorData da sessão anônima
// (endpoint "guide", 1 requisição por sessão, cache em memória) e
// pede o player como ANDROID_VR 1.65.10 com ele — é essa combinação
// que libera faixa oficial. Se recusar, os clientes reserva vão em
// paralelo. Retorna o objeto de parsePlayerResponse: { ok: true,
// url, ... } ou { ok: false, status, reason } — recusa não lança,
// para a interface cair para o player incorporado. Só erro de
// transporte em todas as tentativas lança.
//
// Orçamento de tempo: o play não pode ficar esperando. visitorData
// até 2,5s, cliente principal até 3s, reservas em paralelo até 3s —
// no pior caso ~4s até cair no incorporado, no caso normal 1 pedido.
//
// Cache da URL só em memória, por videoId, válido até 60s antes de
// expirar; nunca localStorage (URL assinada não deve persistir).
// `force` ignora o cache (ex.: a URL guardada falhou ao tocar).
// Renovação depois que a URL de um cliente já falhou ao tocar
// (ex.: 403 no áudio): `excludePrimary: true` pula só o cliente
// principal e tenta as reservas primeiro; `skipClients` pula os
// clientNames listados (aceita também "NOME versão", para pular uma
// versão só — ANDROID_VR aparece duas vezes na lista). Qualquer
// pulo também ignora o cache, senão devolveria a mesma URL que
// acabou de falhar.
const streamCache = new Map();
let probeAudio = null;

function audioCanPlay(mimeType) {
  if (typeof document === "undefined") return true;
  probeAudio ??= document.createElement("audio");
  return probeAudio.canPlayType(mimeType) !== "";
}

function withTimeout(promise, ms) {
  return Promise.race([
    promise,
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error("tempo esgotado")), ms)),
  ]);
}

// visitorData anônimo da sessão (ver stream.js). Cache em memória
// com validade de 30 min; pedidos simultâneos dividem a mesma
// requisição. Falha devolve null (o player ainda é tentado sem ele).
let visitorCache = null; // { value, at }
let visitorPromise = null;
async function fetchVisitorData({ force = false } = {}) {
  if (!force && visitorCache && Date.now() - visitorCache.at < 30 * 60_000) {
    return visitorCache.value;
  }
  if (!force && visitorPromise) return visitorPromise;
  visitorPromise = (async () => {
    try {
      // Na web o guide vai por proxy público: espera mais que no nativo.
      const json = await withTimeout(innertube("guide", buildGuideRequest()),
        transportName() === "web" ? 8000 : 2500);
      const value = parseVisitorData(json);
      if (value) visitorCache = { value, at: Date.now() };
      return value;
    } catch {
      return null;
    } finally {
      visitorPromise = null;
    }
  })();
  return visitorPromise;
}

// Pré-aquece o visitorData em segundo plano (abertura do app, em
// idle): sem isso o primeiro play pagava guide + player em série
// (~0,3–0,75s medidos). É 1 requisição por sessão, a mesma que os
// clientes reais fazem ao abrir; se o play vier antes, divide a
// mesma promessa em andamento.
export function prewarmStream() {
  fetchVisitorData().catch(() => {});
}

async function tryStreamClient(videoId, client, visitorData, lowQuality = false) {
  const label = `${client.clientName} ${client.clientVersion}`;
  try {
    const json = await withTimeout(
      innertube("player", buildPlayerRequest(videoId, client, visitorData)),
      // Web via proxy público é mais lenta; sem folga, toda faixa
      // cairia no incorporado antes de o proxy responder.
      transportName() === "web" ? 8000 : 3000
    );
    const result = parsePlayerResponse(json, audioCanPlay, Date.now(), { lowQuality });
    return {
      label,
      result,
      attempt: { client: label, ok: result.ok, status: result.ok ? "OK" : result.status },
    };
  } catch (error) {
    return {
      label,
      result: null,
      error,
      attempt: { client: label, ok: false, status: "TRANSPORT_ERROR" },
    };
  }
}

export async function fetchStreamUrl(
  videoId,
  { force = false, lowQuality = false, skipClients = [], excludePrimary = false } = {}
) {
  if (!videoId) return { ok: false, status: "NO_VIDEO_ID", reason: null };
  const skip = new Set(Array.isArray(skipClients) ? skipClients : []);
  const clients = STREAM_CLIENTS.filter((client, index) => {
    if (excludePrimary && index === 0) return false;
    return !skip.has(client.clientName) &&
      !skip.has(`${client.clientName} ${client.clientVersion}`);
  });
  if (!clients.length) {
    return { ok: false, status: "NO_STREAM_CLIENT", reason: null, attempts: [] };
  }
  // Qualidade entra na chave: link econômico não serve para o
  // modo normal e vice-versa.
  const cacheKey = lowQuality ? `${videoId}:low` : videoId;
  const cached = streamCache.get(cacheKey);
  if (
    !force &&
    !excludePrimary &&
    !skip.size &&
    cached?.expiresAt &&
    Date.now() < cached.expiresAt - 60_000
  ) {
    return cached;
  }
  const attempts = [];
  const finish = (outcome) => {
    const found = { ...outcome.result, client: outcome.label, attempts };
    if (found.expiresAt) streamCache.set(cacheKey, found);
    else streamCache.delete(cacheKey);
    return found;
  };

  // Principal da lista (ANDROID_VR 1.65.10, ou a primeira reserva
  // quando ele é pulado) + visitorData.
  let visitorData = await fetchVisitorData();
  const [primary, ...reserves] = clients;
  const outcomes = [];
  const track = (promise) => promise.then((outcome) => {
    outcomes.push(outcome);
    return outcome;
  });
  // Hedge: se o principal não responder em 1,2s, as reservas
  // entram em paralelo em vez de esperar o timeout de 3s dele —
  // o primeiro OK vence. Recusa rápida do principal também libera
  // as reservas na hora. No caso normal (principal responde em
  // ~0,15–0,3s) continua sendo 1 pedido só.
  const firstPromise = track(
    tryStreamClient(videoId, primary, visitorData, lowQuality));
  const hedged = await Promise.race([
    firstPromise.then(() => false),
    sleep(1200).then(() => true),
  ]);
  let first = hedged ? null : outcomes[0];
  if (first?.result?.ok) { attempts.push(first.attempt); return finish(first); }

  // LOGIN_REQUIRED com visitorData velho pode ser sessão vencida:
  // renova uma vez e repete o principal antes das reservas.
  if (first?.result?.status === "LOGIN_REQUIRED" && visitorData) {
    const fresh = await fetchVisitorData({ force: true });
    if (fresh && fresh !== visitorData) {
      visitorData = fresh;
      first = await track(
        tryStreamClient(videoId, primary, visitorData, lowQuality));
      if (first.result?.ok) {
        attempts.push(...outcomes.map((o) => o.attempt));
        return finish(first);
      }
    }
  }

  // Reservas em paralelo (limiares de bot diferentes), primeiro OK
  // vence; o resumo mantém a ordem dos clientes.
  const reservePromises = reserves.map((client) =>
    track(tryStreamClient(videoId, client, visitorData, lowQuality)));
  const winner = await new Promise((resolve) => {
    let pending = reservePromises.length + (hedged ? 1 : 0);
    // skipClients pode deixar um cliente só, sem reservas.
    if (!pending) { resolve(null); return; }
    const settle = (outcome) => {
      if (outcome?.result?.ok) resolve(outcome);
      else if (--pending <= 0) resolve(null);
    };
    if (hedged) firstPromise.then(settle);
    reservePromises.forEach((p) => p.then(settle));
  });
  attempts.push(...outcomes.map((o) => o.attempt));
  if (winner) return finish(winner);

  streamCache.delete(cacheKey);
  const refusal = outcomes.find((o) => o.result);
  if (refusal) return { ...refusal.result, attempts };
  const error = new Error("transporte do stream falhou");
  error.attempts = attempts;
  throw error;
}

// Stream de UM cliente específico, sem cache: é o download que
// pede (VISIONOS/IOS/ANDROID baixam a faixa inteira em ranges
// pequenos; ver app/full-audio.js). URL sempre fresca, porque a
// guardada pode ser de outro cliente ou já ter batido no teto.
export async function fetchStreamUrlForClient(videoId, clientName) {
  const client = STREAM_CLIENTS.find((c) => c.clientName === clientName);
  if (!videoId || !client) return { ok: false, status: "NO_STREAM_CLIENT", reason: null };
  const visitorData = await fetchVisitorData();
  const outcome = await tryStreamClient(videoId, client, visitorData);
  if (!outcome.result) throw outcome.error || new Error("transporte do stream falhou");
  return { ...outcome.result, client: outcome.label, clientName };
}

export { collectItems };

// Relacionadas da faixa (aba do next, MPTR...): prateleiras do
// catálogo. Só chamar com a seção na tela.
export const songRelated = (browseId) => browsePage(browseId);

// Créditos da música: browse MPTC<videoId>, sem login. Faixa sem
// créditos no catálogo devolve [] e a interface esconde a seção.
export async function songCredits(videoId) {
  if (!videoId) return [];
  const json = await innertube("browse", { browseId: "MPTC" + videoId });
  return parseCredits(json);
}
