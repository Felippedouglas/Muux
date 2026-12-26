// Muux — interface.
// Navegação: Início, Explorar (busca + novidades enquanto vazio) e Biblioteca
// local na barra lateral (playlists, álbuns salvos, artistas, curtidas).
// Player próprio (mini + expandido) com motor de áudio próprio: o link
// temporário de stream toca num <audio> do Muux; se o YouTube recusar
// (sem login pode recusar conforme o IP), cai para o player incorporado
// oculto, sem o usuário perceber. Foco é música: capa, fila e letra.
// Sem servidor e sem login: tudo vem da camada de dados (api.js) e do
// armazenamento local (fila, tema, buscas recentes).

import { MUUX_VERSION } from "./version.js";
import * as api from "./api.js";
import {
  AUDIO_CHUNK_BYTES, assembleAudioParts, decodeBase64Chunk,
  nextChunkOffset, summarizeAttempts, validateAudioChunk,
} from "./stream.js";
import {
  EMBED_API_READY_TIMEOUT_MS, buildEmbedUrl, createDiagLog,
  describeAudioError, embedCommand, embedListening, EMBED_HOST, nextEmbedHost,
  isYouTubeOrigin, parseEmbedMessage, planEmbedTransition, streamHostOf,
} from "./embed.js";
import { icon } from "./icons.js";
import {
  instrumentalGap, isRealTrackEnd, isSameTrackAsCurrent, lyricLineProgress, marqueeNeeded, marqueePlan, nextPlayableIndex,
  planShuffleAhead, playbackErrorReason, playButtonIcon, preloadWindowIndices, queueSourceKey,
  pullDownShouldClose, reorderQueue, sheetDragShouldClose, swipeDirection,
  trimQueueHistory,
} from "./player-helpers.js";
import { buildHomeFeed, itemKey } from "./home-feed.js";
import { extractCoverColor, gradientColor } from "./color.js";
import * as lib from "./library.js";
import * as importer from "./import.js";
import * as dl from "./downloads.js";
import * as listen from "./listen.js";
import { WebRtcGuest, WebRtcHost } from "./listen-webrtc.js";
import { defaultListenTransport, newRoomCode } from "./listen-relay.js";
import { createPeerRoom, createPeerHostForCode, createPeerGuestTransport, createPeerRelayGuestTransport, normalizeDigits } from "./listen-peer.js";
import { qrSvg } from "./qr.js";
import {
  INVIDIOUS_HOSTS, fetchDirectAudio, fetchFullAudio, fetchHlsAudio,
  invidiousLocalUrl,
} from "./full-audio.js";
import { TTL, cachedFetch, createPersistentCache } from "./cache.js";
import {
  buildDiscordActivity, discordActivityEssencial, discordActivityTemExtras,
  loadSettings, normalizeSettings, prefVisibleOn,
  renderTemplate, saveSettings,
} from "./settings.js";
import {
  BUG_AREAS, bugStamp, createBugLog, formatAllBugs, formatBug,
} from "./bugs.js";
import {
  CACHE_LIMIT_STEP_MB, MAX_CACHE_LIMIT_MB, cacheSliderMaxMb,
  cacheUsageBytes, dataSaverNotice, formatCacheLimitMb,
  planCacheEviction, resolveDataSaver, shouldCacheTrack,
  snapCacheLimitMb,
} from "./data-saver.js";
import * as insights from "./insights.js";
import {
  applyAudioVersion, audioVersionQuery, pickAudioVersion,
} from "./audio-version.js";
import * as updater from "./updater.js";
import {
  DISCORD_MIN_INTERVAL_MS, createDiscordRateGate,
} from "./discord-rate.js";

// Economia de dados (estado efetivo): manual das Configurações ou
// automática por dados móveis. Declarado cedo porque capas e
// player consultam antes das Configurações carregarem.
let dataSaverState = { active: false, source: null, connection: { kind: "unknown" } };
const dataSaverActive = () => dataSaverState.active;

// Bugs de todas as ferramentas (Configurações → Bugs): registro
// estruturado da sessão, já redigido em bugs.js. reportBug é o ponto
// único; playerDiag continua como atalho do player.
const bugLog = createBugLog(60);
function reportBug(area, message, level = "erro") {
  const text = message instanceof Error
    ? `${message.name || "Erro"}: ${message.message || message}`
    : String(message ?? "");
  try {
    const entry = bugLog.push({ area, level, message: text });
    paintBugs();
    return entry;
  } catch { return null; }
}
const bugError = (area, prefix, error) =>
  reportBug(area, `${prefix}: ${error?.name || "erro"}: ${error?.message || error || "sem detalhes"}`);
// Erros globais e promessas rejeitadas também entram, sem dados da
// página além da mensagem (redigida) e da linha do script próprio.
window.addEventListener("error", (ev) => {
  if (ev.target && ev.target !== window) return; // recurso externo: não é bug do app
  reportBug("sistema", `erro não tratado: ${ev.message || "sem mensagem"}${ev.lineno ? ` (linha ${ev.lineno})` : ""}`);
});
window.addEventListener("unhandledrejection", (ev) => {
  bugError("sistema", "promessa rejeitada sem tratamento", ev.reason);
});

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const view = $("#view");
const main = $("#main");

// Gradiente da cor de destaque nos heróis (artista/álbum/música/
// playlist/curtidas/biblioteca): desligado. O código segue
// salvo (gradientColor em color.js +
// bloco "Herói: gradiente na cor de destaque" em styles.css, já
// enfraquecido para 40%); para reativar, basta trocar para true.
// Não afeta o gradiente discreto do topo da home nem o do
// player/painel Tocando agora.
const HERO_GRADIENT = false;

// ---------- Estado local ----------
const STORE_KEY = "muux.v2";
const store = loadStore();
function loadStore() {
  const fallback = {
    queue: [], queueIndex: -1, queueSource: null, shuffle: false, repeat: "off",
    volume: 80, muted: false, position: 0, recentSearches: [],
    library: lib.emptyLibrary(), history: [], stats: lib.emptyStats(),
    listenLog: [], insightsArchive: {},
    rate: 1, libraryFilter: null, dismissedHighlights: [],
    audioVersions: {},
  };
  try {
    const saved = JSON.parse(localStorage.getItem(STORE_KEY) || "{}");
    localStorage.removeItem("muux.v1");
    const merged = { ...fallback, ...saved };
    delete merged.theme; // tema claro removido: só escuro
    // Migração segura: biblioteca/histórico/estatísticas sempre normalizados.
    merged.library = lib.normalizeLibrary(merged.library);
    merged.history = (Array.isArray(merged.history) ? merged.history : [])
      .map((h) => { const t = lib.normalizeTrack(h); return t ? { ...t, playedAt: Number(h.playedAt) || 0 } : null; })
      .filter(Boolean).slice(0, 60);
    merged.stats = lib.normalizeStats(merged.stats);
    merged.listenLog = insights.normalizeListenLog(merged.listenLog);
    if (!merged.listenLog.length && merged.history.length) {
      merged.listenLog = insights.seedFromHistory(merged.history);
    }
    if (!merged.insightsArchive || typeof merged.insightsArchive !== "object" ||
        Array.isArray(merged.insightsArchive)) merged.insightsArchive = {};
    const archived = insights.archivePastMonths(
      merged.listenLog, merged.insightsArchive, Date.now());
    merged.insightsArchive = archived.archive;
    // Faixa tipo vídeo guardada na fila continua nela: o filtro
    // de vídeo é de card/prateleira, nunca de reprodução.
    merged.queue = (Array.isArray(merged.queue) ? merged.queue : [])
      .map(lib.normalizeTrack).filter(Boolean);
    if (merged.queueIndex >= merged.queue.length) merged.queueIndex = merged.queue.length - 1;
    const trimmedQueue = trimQueueHistory(merged.queue, merged.queueIndex);
    merged.queue = trimmedQueue.queue;
    merged.queueIndex = trimmedQueue.queueIndex;
    merged.queueSource = merged.queue.length ? normalizeQueueSource(merged.queueSource) : null;
    if (![0.75, 1, 1.25, 1.5].includes(merged.rate)) merged.rate = 1;
    merged.volume = Number.isFinite(merged.volume)
      ? Math.max(0, Math.min(100, merged.volume)) : 80;
    merged.position = Number.isFinite(merged.position) && merged.position > 0
      ? merged.position : 0;
    // Sem botões Tudo/Curtidas: filtro antigo vira "mostrar tudo".
    merged.libraryFilter = lib.normalizeLibraryFilter(merged.libraryFilter);
    // Mapa versão vídeo -> versão áudio já resolvida:
    // repetir a faixa não paga a busca de novo.
    if (!merged.audioVersions || typeof merged.audioVersions !== "object" ||
        Array.isArray(merged.audioVersions)) merged.audioVersions = {};
    merged.audioVersions = Object.fromEntries(
      Object.entries(merged.audioVersions)
        .filter(([from, to]) => from && to?.videoId && to.videoId !== from)
        .slice(-300));
    merged.dismissedHighlights = (Array.isArray(merged.dismissedHighlights)
      ? merged.dismissedHighlights : [])
      .filter((k) => typeof k === "string" && k).slice(-200);
    return merged;
  } catch {
    return fallback;
  }
}
function save() {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(store)); }
  catch (error) { bugError("sistema", "não foi possível guardar os dados locais", error); }
}

// ---------- Utilidades ----------
const library = () => store.library;
// Baixada toca do arquivo local: bloqueio de artista/álbum e
// filtro de vídeo não valem para ela.
const isBlockedItem = (item) => !item?.downloaded && lib.isBlocked(library(), item);
const visible = (items) => lib.visibleItems(library(), items);
function saveLibrary() { save(); renderSidebarLibrary(); }

const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const artistNames = (item) =>
  item?.artists?.length ? item.artists.map((a) => a.name).filter(Boolean).join(", ")
    : String(item?.artist || item?.artistName || "").trim();
const currentTrack = () => store.queue[store.queueIndex] || null;
// A faixa da fila pode ter trocado para a versão áudio:
// a linha da lista (id original) continua sendo a que toca.
const isCurrentItem = (item) =>
  isSameTrackAsCurrent(currentTrack(), item, store.audioVersions);

// Botão play da faixa/coleção que está tocando vira pause:
// tocando -> ícone pause e clicar pausa; pausada -> play e clicar
// retoma; carregando -> spinner, como no player. Todo botão desses
// carrega data-play-toggle com a chave da faixa (track:<videoId>) ou
// da coleção de origem da fila (album:/playlist:/artist:/
// local-playlist:/liked/downloads) e é atualizado ao vivo por
// refreshPlayButtons a cada troca de estado. uiPlaying/uiPlayLoading
// espelham o motor para renderizar certo mesmo antes de ele existir.
let uiPlaying = false;
let uiPlayLoading = false;
const trackPlayKey = (item) => (item?.videoId ? `track:${item.videoId}` : "");
function itemPlayKey(item) {
  if (!item) return "";
  if (item.type === "track" || item.type === "episode") return trackPlayKey(item);
  if (item.type === "local-playlist") return item.id ? `local-playlist:${item.id}` : "";
  if (item.type === "liked" || item.type === "downloads") return item.type;
  if (["album", "playlist", "artist"].includes(item.type)) {
    const browseId = browseIdOf(item) || item.browseId || "";
    return browseId ? `${item.type}:${browseId}` : "";
  }
  return "";
}
function libraryEntryPlayKey(entry) {
  if (!entry) return "";
  if (entry.kind === "playlist") return entry.id ? `local-playlist:${entry.id}` : "";
  if (entry.kind === "saved-playlist") {
    return `playlist:${browseIdOf({ type: "playlist", browseId: entry.id })}`;
  }
  if (entry.kind === "liked" || entry.kind === "downloads") return entry.kind;
  return entry.id ? `${entry.kind}:${entry.id}` : "";
}
function isActivePlayKey(key) {
  if (!key || !currentTrack()) return false;
  if (key.startsWith("track:")) {
    return isSameTrackAsCurrent(currentTrack(),
      { videoId: key.slice("track:".length) }, store.audioVersions);
  }
  return queueSourceKey(store.queueSource) === key;
}
function playBtnLabel(active, title) {
  const name = String(title || "").trim();
  if (active && uiPlaying) return name ? `Pausar ${name}` : "Pausar";
  if (active && uiPlayLoading) return name ? `Carregando ${name}` : "Carregando";
  if (active) return name ? `Retomar ${name}` : "Retomar";
  return name ? `Tocar ${name}` : "Tocar";
}
const playBtnAttrs = (key, size, title) => (key
  ? ` data-play-toggle="${esc(key)}" data-play-size="${size}" data-play-title="${esc(title || "")}"`
  : "");
const playBtnClass = (active) => (active ? " is-current-play-btn" : "");
function playBtnIconHtml(active, size) {
  const name = playButtonIcon({ isCurrent: active, playing: uiPlaying, loading: uiPlayLoading });
  return `<span data-play-btn-icon data-icon-name="${name}">${icon(name, size, name === "loader-circle" ? "play-spinner" : "")}</span>`;
}
function refreshPlayButtons() {
  $$("[data-play-toggle]").forEach((btn) => {
    const active = isActivePlayKey(btn.dataset.playToggle);
    const size = Number(btn.dataset.playSize) || 20;
    const name = playButtonIcon({ isCurrent: active, playing: uiPlaying, loading: uiPlayLoading });
    const slot = btn.querySelector("[data-play-btn-icon]");
    if (slot && slot.dataset.iconName !== name) {
      slot.dataset.iconName = name;
      slot.innerHTML = icon(name, size, name === "loader-circle" ? "play-spinner" : "");
    }
    btn.classList.toggle("is-current-play-btn", active);
    const label = playBtnLabel(active, btn.dataset.playTitle || "");
    btn.setAttribute("aria-label", label);
    if (btn.hasAttribute("title")) btn.title = label;
    btn.setAttribute("aria-busy", String(active && uiPlayLoading));
  });
}
// Play grande do herói (álbum/artista/playlist/coleção/música):
// mesma regra — vira pause enquanto aquela origem/faixa toca.
function heroPlayBtnHtml(key, title, action = "play-all", idx = null) {
  const active = isActivePlayKey(key);
  const label = playBtnLabel(active, title);
  return `<button type="button" class="hero-play${playBtnClass(active)}" data-action="${action}"${idx !== null ? ` data-idx="${idx}"` : ""}${playBtnAttrs(key, 26, title)} aria-label="${esc(label)}" title="${esc(label)}">${playBtnIconHtml(active, 26)}</button>`;
}
// Só as 5 últimas anteriores ficam na fila.
function applyQueueHistoryLimit() {
  const trimmed = trimQueueHistory(store.queue, store.queueIndex);
  store.queue = trimmed.queue;
  store.queueIndex = trimmed.queueIndex;
}

// Origem da fila (playlist/álbum/artista/curtidas/baixadas de onde a
// reprodução começou): vira o título clicável do player expandido no
// lugar de "Tocando agora". Sem origem conhecida, o título volta a
// ser "Tocando agora" e não clica.
function normalizeQueueSource(src) {
  const kinds = ["album", "playlist", "artist", "local-playlist", "liked", "downloads"];
  if (!src || !kinds.includes(src.kind)) return null;
  const title = String(src.title || "").trim().slice(0, 160);
  if (!title) return null;
  const out = { kind: src.kind, title, thumbnail: String(src.thumbnail || "") };
  if (["album", "playlist", "artist"].includes(src.kind)) {
    out.browseId = String(src.browseId || "");
    if (!out.browseId) return null;
  }
  if (src.kind === "local-playlist") {
    out.playlistId = String(src.playlistId || src.id || "");
    if (!out.playlistId) return null;
  }
  return out;
}
function queueSourceFromItem(item) {
  if (!item) return null;
  if (item.type === "local-playlist") {
    return normalizeQueueSource({ kind: "local-playlist", title: item.title || item.name, playlistId: item.id, thumbnail: item.thumbnail });
  }
  if (item.type === "liked" || item.type === "downloads") {
    return normalizeQueueSource({ kind: item.type, title: item.title, thumbnail: item.thumbnail });
  }
  if (["album", "playlist", "artist"].includes(item.type)) {
    return normalizeQueueSource({
      kind: item.type, title: item.title || item.name,
      browseId: browseIdOf(item), thumbnail: item.thumbnail,
    });
  }
  return null;
}
function queueSourceFromPage() {
  const entry = currentEntry();
  const item = pageContext.item;
  const title = pageContext.header?.title || item?.title || "";
  if (entry.kind === "local-playlist") {
    return normalizeQueueSource({ kind: "local-playlist", title, playlistId: entry.playlistId });
  }
  if (entry.kind === "liked" || entry.kind === "downloads") {
    return normalizeQueueSource({ kind: entry.kind, title });
  }
  if (["album", "playlist", "artist"].includes(entry.kind)) {
    return normalizeQueueSource({
      kind: entry.kind, title, browseId: entry.browseId,
      thumbnail: pageContext.header?.thumbnail || item?.thumbnail || "",
    });
  }
  return null;
}
function openQueueSource() {
  const src = store.queueSource;
  if (!src) return;
  if (src.kind === "local-playlist") openLibraryEntry("playlist", src.playlistId);
  else if (src.kind === "liked" || src.kind === "downloads") openLibraryEntry(src.kind, src.kind);
  else navigate({
    kind: src.kind, browseId: src.browseId,
    item: { type: src.kind, title: src.title, browseId: src.browseId, thumbnail: src.thumbnail },
  });
}
const isCorsError = (err) =>
  err?.name === "CorsBlockedError" ||
  (api.CorsBlockedError && err instanceof api.CorsBlockedError);

function parseDurationText(text) {
  const parts = String(text || "").trim().split(":").map(Number);
  if (!parts.length || parts.some((n) => !Number.isFinite(n))) return null;
  return parts.reduce((acc, n) => acc * 60 + n, 0);
}
const durationSecondsOf = (item) =>
  item?.durationSeconds || parseDurationText(item?.durationText) || null;

function fmt(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const s = Math.floor(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rest = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${rest}` : `${m}:${rest}`;
}

// Capas do Google vêm com tamanho no fim da URL (=w120-h120); pede maior
// para cabeçalhos e player expandido sem perder qualidade.
// a reescrita só vale onde é comprovada — host
// googleusercontent com o sufixo de tamanho no FIM da URL, sem
// query. A regex antiga (=w..-h..[^&]*) comia o resto da URL
// (query/assinatura de vários tipos de capa) e gerava URL
// inválida: prateleiras inteiras com imagem quebrada.
// Fora desse formato, a URL original vai intacta, e toda capa tem
// cadeia de reserva (transformada -> original -> vídeo -> some,
// nunca ícone de imagem quebrada).
const GOOGLE_THUMB_RE =
  /^(https:\/\/(?:lh3|yt3)\.googleusercontent\.com\/[^?#]+)=w\d+-h\d+(?:-[a-z0-9]+)*$/i;
// hqdefault/sddefault do ytimg têm barras pretas embutidas (4:3);
// mqdefault é 16:9 limpo e o object-fit: cover corta p/ quadrado.
const normalizeThumb = (url) =>
  String(url || "").replace(
    /(i\.ytimg\.com\/vi\/[^/]+\/)(?:hq|sd)default\.jpg/,
    "$1mqdefault.jpg");
function bigThumb(url, size = 544) {
  if (!url) return "";
  const clean = normalizeThumb(url);
  // Economia de dados: capa menor basta para a tela do celular.
  const wanted = dataSaverActive() ? Math.min(size, 256) : size;
  // -c: corte quadrado no servidor (comprovado no lh3/yt3: larga
  // 16:9 volta 320x320 cortada; sem ele volta 320x180 e as barras
  // aparecem dentro do quadrado — "1 BILHÃO", ).
  return clean.replace(GOOGLE_THUMB_RE,
    `$1=w${wanted}-h${wanted}-c-l90-rj`);
}

// Foto larga do herói do artista: pede largura de banner mantendo a
// proporção larga (o bigThumb quadrado cortaria a foto). Mesma
// regra: só reescreve o formato comprovado, resto intacto.
function wideThumb(url, width = 1440, height = 720) {
  if (!url) return "";
  const w = dataSaverActive() ? Math.min(width, 720) : width;
  const h = dataSaverActive() ? Math.min(height, 360) : height;
  return normalizeThumb(url).replace(GOOGLE_THUMB_RE,
    `$1=w${w}-h${h}-l90-rj`);
}

// Capa da faixa com cadeia de reserva: URL grande, URL original e a
// miniatura pública do vídeo. Item de playlist às vezes vem com URL
// quebrada ou sem capa — sem a cadeia, o player mostrava o ícone de
// imagem quebrada (relato de uso).
const videoThumb = (videoId) =>
  videoId ? `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg` : "";
function coverCandidates(track, size = 544) {
  const list = [bigThumb(track?.thumbnail, size),
    normalizeThumb(track?.thumbnail), videoThumb(track?.videoId)];
  return [...new Set(list.filter(Boolean))];
}
function setCoverImg(img, track, size, fallbackEl = null) {
  const candidates = coverCandidates(track, size);
  img.hidden = !candidates.length;
  if (fallbackEl) fallbackEl.hidden = Boolean(candidates.length);
  if (!candidates.length) {
    img.removeAttribute("src");
    delete img.dataset.coverSrc;
    return;
  }
  // Mesma capa já exibida/carregando: não reatribuir o src.
  // updatePlayerUi roda a cada mudança de estado e reatribuir
  // fazia o navegador recarregar a imagem — a capa piscava,
  // demorava ou sumia no player (melhoria nº 7).
  if (img.dataset.coverSrc === candidates[0]) return;
  img.dataset.coverSrc = candidates[0];
  img.fetchPriority = "high";
  let idx = 0;
  img.onerror = () => {
    idx += 1;
    if (idx < candidates.length) {
      img.dataset.coverSrc = candidates[idx];
      img.src = candidates[idx];
      return;
    }
    img.onerror = null;
    delete img.dataset.coverSrc;
    img.hidden = true;
    if (fallbackEl) fallbackEl.hidden = false;
  };
  img.src = candidates[0];
}
// Pré-carrega a capa da próxima faixa da fila (tamanhos do
// player e do miniplayer) para ela já estar em cache quando a
// música trocar, em vez de começar a baixar na troca.
const preloadedCovers = new Set();
function preloadNextCover() {
  const next = store.queue[store.queueIndex + 1];
  if (!next) return;
  for (const size of [720, 120]) {
    const url = coverCandidates(next, size)[0];
    if (!url || preloadedCovers.has(url)) continue;
    preloadedCovers.add(url);
    const img = new Image();
    img.decoding = "async";
    img.src = url;
  }
}
// Reserva inline p/ <img> de template: tenta data-fb1, depois
// data-fb2, e por fim remove a imagem (o fundo do cartão fica) —
// nunca o ícone de imagem quebrada.
const IMG_FALLBACK =
  ` onerror="if(this.dataset.fb1){this.src=this.dataset.fb1;` +
  `this.dataset.fb1=this.dataset.fb2||'';this.dataset.fb2=''}else{this.remove()}"`;
const imgFallbackAttrs = (candidates) => {
  const rest = [...new Set(candidates.filter(Boolean))];
  return (rest[0] ? ` data-fb1="${esc(rest[0])}"` : "") +
    (rest[1] ? ` data-fb2="${esc(rest[1])}"` : "") + IMG_FALLBACK;
};

let toastTimer;
function toast(message) {
  const el = $("#toast");
  if (!el) return; // aviso é cosmético: nunca trava a reprodução
  el.textContent = message;
  el.classList.add("is-show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("is-show"), 2600);
}

// Registro de itens referenciados pelos templates por índice
// (data-idx/data-drag-idx). Os índices são estáveis e nunca reusados:
// o painel "Tocando agora"/expandido persiste entre renders da tela
// principal, então zerar o registro a cada render deixava as linhas
// de "Você também pode gostar" apontando para nada (ou para outro
// item) — arrastar, clique e menu quebravam. beginRender só poda os
// itens da tela principal (#view, que vai ser substituída); os de
// fora dela (painel, expandido, barra lateral) continuam válidos.
let items = [];
let nextItemIdx = 0;
function reg(item) {
  const idx = nextItemIdx++;
  items[idx] = item;
  return idx;
}
function beginRender() {
  const keep = new Set();
  document.querySelectorAll("[data-drag-idx], [data-idx]").forEach((el) => {
    if (el.closest("#view")) return;
    if (el.dataset.dragIdx !== undefined) keep.add(Number(el.dataset.dragIdx));
    if (el.dataset.idx !== undefined) keep.add(Number(el.dataset.idx));
  });
  items = items.map((item, idx) => (keep.has(idx) ? item : undefined));
  pageContext = { tracks: [], item: null, header: null };
}

// ---------- Peças de renderização ----------
function coverHtml(item, { big = false } = {}) {
  // Quadrada com corte onde comprovado; se a URL transformada
  // falhar, cai para a original e depois para a miniatura do
  // vídeo — nunca ícone quebrado .
  const candidates = coverCandidates(item, big ? 544 : 320);
  if (candidates.length) {
    return `<img src="${esc(candidates[0])}" alt="" loading="lazy" decoding="async" draggable="false"${imgFallbackAttrs(candidates.slice(1))}>`;
  }
  const fallbackIcon =
    item?.type === "artist" ? "user" :
    item?.type === "album" ? "disc-3" :
    item?.type === "playlist" ? "list-music" : "music-2";
  return `<span class="cover-fallback" aria-hidden="true">${icon(fallbackIcon, 48)}</span>`;
}

// Nome dos cantores clicável (vai à página do artista) e arrastável
// como artista: agarrar o nome carrega o artista (seguir na
// biblioteca), nunca a faixa/card que o contém. Sem id, o arrastar é
// bloqueado com aviso em vez de virar a música.
function artistLinksHtml(item, max = Infinity) {
  const all = (item?.artists || []).filter((a) => a?.name);
  if (!all.length) return "";
  // No card o espaço é curto: nomes além do limite viram "…" em
  // texto, sem link cortado fora da área visível.
  const artists = all.slice(0, max);
  const html = artists
    .map((a) =>
      a.id
        ? `<button type="button" class="artist-link" data-action="artist" data-id="${esc(a.id)}" data-name="${esc(a.name)}" draggable="true" data-drag-artist-id="${esc(a.id)}" data-drag-artist-name="${esc(a.name)}" data-drag-artist-thumb="${esc(a.thumbnail || cachedArtistThumbnail(a.id))}">${esc(a.name)}</button>`
        : `<span class="artist-link" draggable="true" data-drag-artist-name="${esc(a.name)}">${esc(a.name)}</span>`)
    .join('<span class="sep">,&nbsp;</span>');
  return all.length > artists.length ? `${html}<span class="sep">…</span>` : html;
}

function trackSubHtml(item) {
  const parts = [];
  const artists = artistLinksHtml(item);
  if (artists) parts.push(artists);
  else if (item.subtitle) parts.push(`<span class="artist-link">${esc(cleanSubtitle(item))}</span>`);
  if (!parts.length) return "";
  const explicit = item.explicit
    ? `<span class="explicit-badge" title="Conteúdo explícito" aria-label="Conteúdo explícito">E</span>`
    : "";
  return `<span class="track-sub"><span class="marquee-inner">${parts.join('<span class="sep">•</span>')}${explicit}</span></span>`;
}

// Subtítulos de busca às vezes vêm como "Música • Artista • Álbum • 3:12";
// quando não há artistas estruturados, mostra só o miolo útil.
function cleanSubtitle(item) {
  const parts = String(item.subtitle || "").split("•").map((s) => s.trim()).filter(Boolean);
  const useful = parts.filter(
    (p) => !/^(música|musica|song|álbum|album|single|ep|playlist|artista|artist|vídeo|video)$/i.test(p) &&
      !/^\d{1,2}:\d{2}(:\d{2})?$/.test(p));
  return useful.join(" • ") || item.subtitle || "";
}

const eqHtml = `<span class="eq" aria-hidden="true"><span></span><span></span><span></span></span>`;

// lista numerada mostra número + capa antes do nome
// (Top músicas, álbum/playlist e Estatísticas, mesmo padrão).
function trackRowHtml(item, { number = null, keepBlocked = false, meta = "", showCover = false } = {}) {
  // Linha de lista (álbum, playlist, busca de músicas, fila):
  // faixa marcada como tipo vídeo aparece e toca normalmente,
  // com capa quadrada — o filtro de vídeo só tira o card de
  // clipe das prateleiras (1.9.1, álbum ICEMAN só tocava a 1ª).
  const blocked = isBlockedItem(item);
  if (blocked && !keepBlocked) return "";
  const idx = reg(item);
  const isCurrent = isCurrentItem(item);
  // Faixa atual: o botão da capa vira pause (tocando) / play
  // (pausada, retoma) — clicar na linha continua sem reiniciar
  //; pausar/retomar é pelo botão.
  const coverBtn = `<button type="button" class="row-cover${playBtnClass(isCurrent)}" data-drag-handle data-action="play" data-idx="${idx}"${playBtnAttrs(trackPlayKey(item), 20, item.title)} aria-label="${esc(playBtnLabel(isCurrent, item.title))}">
         ${coverHtml(item)}
         <span class="row-cover-overlay">${playBtnIconHtml(isCurrent, 20)}</span>
       </button>`;
  // Um play só: o sobre a capa. O número continua clicável para
  // tocar/pausar, mas sem trocar pelo ícone no hover (play duplicado).
  const lead = number !== null
    ? `<button type="button" class="row-number${playBtnClass(isCurrent)}" data-drag-handle data-action="play" data-idx="${idx}"${playBtnAttrs(trackPlayKey(item), 20, item.title)} aria-label="${esc(playBtnLabel(isCurrent, item.title))}">
         <span class="row-num">${number}</span>${eqHtml}
       </button>${coverBtn}`
    : coverBtn;
  return `<div class="track-row${isCurrent ? " is-current" : ""}${blocked ? " is-blocked" : ""}" data-video-id="${esc(item.videoId || "")}" draggable="true" data-drag-idx="${idx}">
    ${lead}
    <div class="track-main">
      <button type="button" class="track-title" data-action="title" data-idx="${idx}" data-drag-handle><span class="marquee-inner">${esc(item.title)}</span></button>
      ${trackSubHtml(item)}
    </div>
    ${blocked ? `<span class="blocked-badge">${icon("ban", 14)}Bloqueada</span>` : ""}
    ${meta ? `<span class="track-duration insights-meta">${esc(meta)}</span>`
      : item.durationText ? `<span class="track-duration">${esc(item.durationText)}</span>` : ""}
  </div>`;
}

const TYPE_LABEL = { track: "Música", album: "Álbum", artist: "Artista", playlist: "Playlist", podcast: "Podcast", episode: "Episódio" };

// Só áudio no card: clipe não
// vira card 16:9 em prateleira, home, Ouvir de novo/histórico ou
// destaques. Mas faixa de álbum/playlist/busca marcada como tipo
// vídeo é música da lista: aparece em linha, entra na fila e
// reproduz o áudio com capa quadrada. Clipe/UGC pelo tipo;
// histórico antigo sem videoType é reconhecido pela capa larga
// (ytimg ou =w..-h.. 16:9): faixa de áudio tem capa quadrada.
function isVideoItem(item, sectionTitle = "") {
  if (!item || item.downloaded) return false;
  if (item.type && item.type !== "track") return false;
  if (!item.videoId && item.type !== "track") return false;
  const t = String(item.videoType || "");
  if (t.includes("OMV") || t.includes("UGC")) return true;
  if (t) return false;
  if (/v[ií]deo/i.test(sectionTitle || "")) return true;
  const thumb = String(item.thumbnail || "");
  if (/i\.ytimg\.com\/vi\//.test(thumb)) return true;
  const m = thumb.match(/=w(\d+)-h(\d+)/);
  return Boolean(m && Number(m[1]) > Number(m[2]) * 1.3);
}
const audioOnly = (items, sectionTitle = "") =>
  (items || []).filter((i) => !isVideoItem(i, sectionTitle));

function itemSubHtml(item, maxArtists = 2) {
  const subParts = [];
  if (item.type === "artist") subParts.push("Artista");
  else if (item.type === "podcast" || item.type === "episode") {
    subParts.push(TYPE_LABEL[item.type]);
    if (item.subtitle) subParts.push(esc(cleanSubtitle(item)));
  }
  else {
    if (item.year) subParts.push(esc(item.year));
    const artists = artistLinksHtml(
      { ...item, artists: (item.artists || []).filter((a) => String(a.name) !== String(item.year || "")) },
      maxArtists);
    if (artists) subParts.push(artists);
    else if (item.subtitle) subParts.push(esc(cleanSubtitle(item)));
    else if (TYPE_LABEL[item.type]) subParts.push(TYPE_LABEL[item.type]);
  }
  return subParts.join(" • ");
}

function cardHtml(item, sectionTitle = "") {
  if (isBlockedItem(item) || isVideoItem(item, sectionTitle)) return "";
  const idx = reg(item);
  if (item.type === "category" || (item.type === "browse" && !item.thumbnail)) {
    return `<button type="button" class="category-card" data-action="open" data-idx="${idx}"${item.color ? ` style="--category-color:${esc(item.color)}"` : ""}>
      ${icon("sparkles", 22)}<span>${esc(item.title)}</span>
    </button>`;
  }
  const typeLabel = { album: "Álbum", artist: "Artista", playlist: "Playlist", podcast: "Podcast" }[item.type];
  const rawSub = itemSubHtml(item, 1);
  const sub = typeLabel && !String(rawSub || "").toLowerCase().includes(typeLabel.toLowerCase())
    ? `${typeLabel}${rawSub ? ` • ${rawSub}` : ""}` : rawSub;
  const playKey = itemPlayKey(item);
  const isActive = isActivePlayKey(playKey);
  const playLabel = playBtnLabel(isActive, item.title);
  const dragKind = ["track", "album", "artist", "playlist"].includes(item.type) ? item.type : null;
  return `<div class="card${item.type === "artist" ? " is-artist" : ""}"${dragKind ? ` draggable="true" data-drag-idx="${idx}"` : ""}>
    <div class="card-cover${item.type === "artist" && item.browseId ? " is-photo-loading" : ""}"${item.type === "artist" && item.browseId ? ` data-artist-photo="${esc(item.browseId)}" data-artist-name="${esc(item.title)}"` : ""}>
      <button type="button" data-action="open" data-idx="${idx}" data-drag-handle aria-label="${esc(item.title)}" style="display:block;width:100%;height:100%">
        ${item.type === "artist" && !item.thumbnail
          ? `<span class="cover-fallback" aria-hidden="true">${icon("user", 48)}</span>`
          : coverHtml(item)}
      </button>
      <button type="button" class="card-play${playBtnClass(isActive)}" data-action="card-play" data-idx="${idx}"${playBtnAttrs(playKey, 22, item.title)} aria-label="${esc(playLabel)}">${playBtnIconHtml(isActive, 22)}</button>
    </div>
    <button type="button" class="card-title" data-action="open" data-idx="${idx}" data-drag-handle>${esc(item.title)}</button>
    ${sub ? `<span class="card-sub">${sub}</span>` : ""}
  </div>`;
}

// Linha vertical padronizada (busca filtrada): mesmo desenho da
// linha de música para álbum/artista/playlist/podcast/comunidade/
// vídeo — capa quadrada (circular no artista, 16:9 no vídeo),
// título/subtítulo, abrir no clique e play à direita.
function itemRowHtml(item, sectionTitle = "") {
  if (isBlockedItem(item)) return "";
  if (item.type === "track" || item.type === "episode") {
    return trackRowHtml(item);
  }
  if (isVideoItem(item, sectionTitle)) return "";
  const idx = reg(item);
  const typeLabel = { album: "Álbum", artist: "Artista", playlist: "Playlist", podcast: "Podcast" }[item.type];
  const rawSub = itemSubHtml(item, 1);
  const sub = typeLabel && !String(rawSub || "").toLowerCase().includes(typeLabel.toLowerCase())
    ? `${typeLabel}${rawSub ? ` • ${rawSub}` : ""}` : rawSub;
  const playKey = itemPlayKey(item);
  const isActive = isActivePlayKey(playKey);
  const playLabel = playBtnLabel(isActive, item.title);
  const dragKind = ["track", "album", "artist", "playlist"].includes(item.type) ? item.type : null;
  return `<div class="track-row item-row${item.type === "artist" ? " is-artist" : ""}"${dragKind ? ` draggable="true" data-drag-idx="${idx}"` : ""}>
    <div class="row-cover-wrap${item.type === "artist" && item.browseId ? " is-photo-loading" : ""}"${item.type === "artist" && item.browseId ? ` data-artist-photo="${esc(item.browseId)}" data-artist-name="${esc(item.title)}"` : ""}>
      <button type="button" class="item-row-cover" data-action="open" data-idx="${idx}" data-drag-handle aria-label="${esc(item.title)}">
        ${item.type === "artist" && !item.thumbnail
          ? `<span class="cover-fallback" aria-hidden="true">${icon("user", 48)}</span>`
          : coverHtml(item)}
      </button>
    </div>
    <div class="track-main">
      <button type="button" class="track-title" data-action="open" data-idx="${idx}" data-drag-handle><span class="marquee-inner">${esc(item.title)}</span></button>
      ${sub ? `<span class="track-sub">${sub}</span>` : ""}
    </div>
    ${item.durationText ? `<span class="track-duration">${esc(item.durationText)}</span>` : ""}
    <button type="button" class="icon-btn item-row-play${playBtnClass(isActive)}" data-action="card-play" data-idx="${idx}"${playBtnAttrs(playKey, 22, item.title)} aria-label="${esc(playLabel)}">${playBtnIconHtml(isActive, 22)}</button>
  </div>`;
}

let sectionSeq = 0;
// Carregadores "Mostrar mais" por seção: só disparam requisição quando o
// usuário clica, uma por clique, com cache de sessão nas camadas acima.
const sectionLoaders = new Map();
// "Ver tudo" da discografia do artista (álbuns/singles): abre a
// página completa (MPAD + params), em vez de só expandir a prateleira.
const discographyTargets = new Map();

// Cabeçalho de seção: só o título à esquerda; à direita, na mesma
// linha, "Mostrar mais" e as setas da prateleira (quando ela transborda).
function shelfNavHtml(shelfId) {
  return `<span class="shelf-nav" data-shelf-nav="${shelfId}" hidden>
    <button type="button" class="shelf-arrow" data-action="shelf-prev" data-target="${shelfId}" aria-label="Voltar nesta lista">${icon("chevron-left", 20)}</button>
    <button type="button" class="shelf-arrow" data-action="shelf-next" data-target="${shelfId}" aria-label="Avançar nesta lista">${icon("chevron-right", 20)}</button>
  </span>`;
}
function sectionHeadHtml(title, iconName = "", actionsHtml = "") {
  if (!title && !actionsHtml) return "";
  const label = title ? `<h2>${esc(title)}</h2>` : "";
  return `<div class="section-head">${label}${actionsHtml ? `<span class="section-actions">${actionsHtml}</span>` : ""}</div>`;
}
// Estado das setas: só aparecem com overflow; desabilitam nas pontas.
function refreshShelfNav(shelf) {
  if (!shelf?.id) return;
  const nav = document.querySelector(`[data-shelf-nav="${shelf.id}"]`);
  if (!nav) return;
  const max = shelf.scrollWidth - shelf.clientWidth;
  nav.hidden = max <= 4;
  const [prev, next] = nav.querySelectorAll(".shelf-arrow");
  if (prev) prev.disabled = shelf.scrollLeft <= 4;
  if (next) next.disabled = shelf.scrollLeft >= max - 4;
}
function refreshAllShelfNavs() {
  $$(".shelf").forEach(refreshShelfNav);
}
function registerSectionLoader(section, endpoint = "browse", customLoader = null) {
  if (!customLoader && !section?.continuation && !section?.moreBrowse) return null;
  const id = `more-${++sectionSeq}`;
  sectionLoaders.set(id, {
    section, endpoint, customLoader,
    seen: new Set((section.items || []).map((i) => i.videoId || i.browseId || i.title)),
    done: false, loading: false,
  });
  return id;
}
async function loadMoreSection(id, button) {
  const state = sectionLoaders.get(id);
  if (!state || state.done || state.loading) return;
  state.loading = true;
  const original = button.textContent;
  button.textContent = "Carregando…";
  button.disabled = true;
  try {
    let items = [];
    if (state.customLoader) {
      items = await state.customLoader();
      state.done = true;
    } else if (state.section.moreBrowse) {
      const { browseId, params } = state.section.moreBrowse;
      const data = params
        ? await cachedFetch(dataCache, `browse:${browseId}:${params}`, TTL.browse,
            () => api.browsePage(browseId, { params: decodeBrowseParams(params) }))
        : await browseData(browseId);
      items = (data.sections || []).flatMap((sec) => sec.items || []);
      state.done = true;
    } else if (state.section.continuation) {
      const page = await api.continuationPage(state.endpoint, state.section.continuation);
      items = page.items || [];
      state.section.continuation = page.continuation;
      if (!page.continuation) state.done = true;
    }
    const body = document.querySelector(`[data-section-body="${id}"]`);
    // Corpo em linhas (lista de músicas/busca filtrada): faixa
    // tipo vídeo entra e toca. Prateleira de cards: sem clipe.
    const asCardShelf = body && body.dataset.rows !== "1" &&
      !body.classList.contains("rows");
    const fresh = (asCardShelf
      ? audioOnly(visible(items), state.section?.title || "")
      : visible(items)).filter((i) => {
      const key = i.videoId || i.browseId || i.title;
      if (state.seen.has(key)) return false;
      state.seen.add(key);
      return true;
    });
    if (body && fresh.length) {
      const secTitle = state.section?.title || "";
      const allTracks = fresh.every((i) => i.type === "track");
      const numbered = Boolean(state.section?._numbered);
      const offset = numbered ? body.querySelectorAll(".track-row").length : 0;
      // Seção em lista vertical (busca filtrada) continua em linhas;
      // prateleira continua em cards.
      const asRows = body.dataset.rows === "1";
      body.insertAdjacentHTML("beforeend",
        asRows ? fresh.map((i) => itemRowHtml(i, secTitle)).join("")
        : allTracks ? fresh.map((t, i) => trackRowHtml(t, { number: numbered ? offset + i + 1 : null })).join("")
                  : fresh.map((i) => cardHtml(i, secTitle)).join(""));
      // Continua prateleira rolável (setas/arrastar), sem virar grade.
      observeArtistPhotos();
      refreshShelfNav(body);
      updatePlayingRows();
    }
    if (state.done || !fresh.length) button.remove();
    else { button.textContent = original; button.disabled = false; }
  } catch (error) {
    bugError("catalogo", "carregar mais itens da seção falhou", error);
    button.textContent = "Tentar de novo";
    button.disabled = false;
    toast("Não foi possível carregar mais agora.");
  } finally {
    state.loading = false;
  }
}

function sectionHtml(section, opts = {}) {
  const { trackLimit = null, endpoint = "browse", customLoader = null, grid = false, suppressTitle = null, homeCards = false, listRows = false } = opts;
  let { numbered = false } = opts;
  // Seção de clipes não aparece; nas outras, faixa tipo vídeo em
  // lista de músicas aparece e toca (card de prateleira continua
  // sem clipe, pelo cardHtml/homeSectionHtml).
  if (/^v[ií]deos?$/i.test(String(section.title || "").trim())) return "";
  const list = visible((section.items || []).filter(Boolean));
  if (!list.length) return "";
  // Seção nunca sem título: se o catálogo não mandar, nome pelo tipo.
  // Exceção: título do catálogo que só repete o cabeçalho de quem
  // chamou (ex.: "Talvez você também goste de" sob "Relacionadas").
  const fallback = { track: "Músicas", album: "Álbuns", artist: "Artistas", playlist: "Playlists", podcast: "Podcasts", episode: "Episódios" };
  const rawTitle = String(section.title || "").trim();
  const title = suppressTitle?.test(rawTitle) ? "" : rawTitle || fallback[list[0]?.type] || "Explorar";
  const iconName = section._icon;
  const allTracks = list.every((i) => i.type === "track" || i.type === "episode");
  const moreId = registerSectionLoader(section, endpoint, customLoader);
  const loadMore = moreId
    ? `<button type="button" class="show-more" data-action="load-more" data-target="${moreId}">Mostrar mais</button>`
    : "";
  if (allTracks && !homeCards) {
    // "Top músicas"/"Mais ouvidas" sempre numeradas, mesmo sem o
    // chamador passar numbered (página do artista).
    if (/top|mais ouvidas|popular/i.test(section.title || "")) {
      numbered = true;
      section._numbered = true;
    }
    const limit = trackLimit ??
      (/popular|mais ouvidas|top/i.test(section.title || "") ? 10 : 12);
    const id = `section-${++sectionSeq}`;
    const rows = list.map((item, i) =>
      `<div class="${i >= limit ? "extra-row" : ""}" ${i >= limit ? `hidden data-extra="${id}"` : ""}>${
        trackRowHtml(item, { number: numbered ? i + 1 : null })}</div>`).join("");
    const more = list.length > limit
      ? `<button type="button" class="show-more" data-action="expand-section" data-target="${id}">Mostrar mais</button>`
      : "";
    // Um só "Mostrar mais" visível: primeiro expande as linhas locais;
    // o de carregar da API só aparece depois dessa expansão.
    const loadMoreAfter = more && loadMore
      ? loadMore.replace('class="show-more"', `class="show-more" hidden data-after-expand="${id}"`)
      : loadMore;
    const head = sectionHeadHtml(title, iconName, `${more}${loadMoreAfter}`);
    return `${head}<div class="rows"${listRows ? ` data-rows="1"` : ""} ${moreId ? `data-section-body="${moreId}"` : ""}>${rows}</div>`;
  }
  if (listRows) {
    // Busca filtrada: lista vertical igual à de Músicas, ocupando a
    // tela, em vez de uma prateleira horizontal com o resto vazio.
    const limit = trackLimit ?? 12;
    const id = `section-${++sectionSeq}`;
    const rows = list.map((item, i) =>
      `<div class="${i >= limit ? "extra-row" : ""}" ${i >= limit ? `hidden data-extra="${id}"` : ""}>${
        itemRowHtml(item, section.title)}</div>`).join("");
    const more = list.length > limit
      ? `<button type="button" class="show-more" data-action="expand-section" data-target="${id}">Mostrar mais</button>`
      : "";
    const loadMoreAfter = more && loadMore
      ? loadMore.replace('class="show-more"', `class="show-more" hidden data-after-expand="${id}"`)
      : loadMore;
    const head = sectionHeadHtml(title, iconName, `${more}${loadMoreAfter}`);
    return `${head}<div class="rows" data-rows="1" ${moreId ? `data-section-body="${moreId}"` : ""}>${rows}</div>`;
  }
  // Daqui para baixo é card/prateleira: clipe não entra.
  const cardList = audioOnly(list, section.title);
  if (!cardList.length) return "";
  const allCategories = cardList.every((i) => i.type === "category" || (i.type === "browse" && !i.thumbnail));
  if (allCategories) {
    return `${sectionHeadHtml(title, iconName)}<div class="cards-grid">${cardList.map(cardHtml).join("")}</div>`;
  }
  if (grid) {
    return `${sectionHeadHtml(title, iconName, loadMore)}<div class="cards-grid" ${moreId ? `data-section-body="${moreId}"` : ""}>${cardList.map((i) => cardHtml(i, section.title)).join("")}</div>`;
  }
  const shelfId = `shelf-${++sectionSeq}`;
  let verTudo = "";
  if (section.moreBrowse?.browseId?.startsWith("MPAD")) {
    const id = `disc-${++sectionSeq}`;
    discographyTargets.set(id, { ...section.moreBrowse, title });
    verTudo = `<button type="button" class="show-more" data-action="open-discography" data-target="${id}">Ver tudo</button>`;
  }
  const head = sectionHeadHtml(title, iconName, `${verTudo}${loadMore}${shelfNavHtml(shelfId)}`);
  return `${head}<div class="shelf" id="${shelfId}" ${moreId ? `data-section-body="${moreId}"` : ""}>${cardList.map((i) => cardHtml(i, section.title)).join("")}</div>`;
}

const sectionsHtml = (sections, opts = {}) =>
  (sections || []).map((s) => sectionHtml(s, opts)).join("");

// ---------- Estados ----------
const infinityLoadingHtml = (label = "Carregando…", page = false) => `
  <div class="infinity-loading${page ? " is-page" : ""}" role="status" aria-label="${esc(label)}">
    <svg viewBox="0 0 120 60" fill="none" aria-hidden="true">
      <path class="inf-track" d="M30 12c-11 0-20 8-20 18s9 18 20 18c15 0 23-36 38-36 11 0 20 8 20 18s-9 18-20 18c-15 0-23-36-38-36Z" stroke-width="9" stroke-linecap="round"/>
      <path class="inf-run" d="M30 12c-11 0-20 8-20 18s9 18 20 18c15 0 23-36 38-36 11 0 20 8 20 18s-9 18-20 18c-15 0-23-36-38-36Z" stroke-width="9" stroke-linecap="round" pathLength="200"/>
    </svg>
    <p>${esc(label)}</p>
  </div>`;

// Skeleton só na página inicial; o resto usa o infinito animado.
function skeletonHtml() {
  return `<div class="skeleton" role="status" aria-label="Carregando">
    <div class="sk sk-title"></div>
    <div class="sk-cards">${'<div class="sk sk-card"></div>'.repeat(5)}</div>
    ${'<div class="sk sk-row"></div>'.repeat(4)}
  </div>`;
}
const loadingHtml = () => infinityLoadingHtml();
// Página inteira carregando: ocupa a altura visível do #view e
// centra nos dois eixos (loadings de seção ficam como estão).
const pageLoadingHtml = () => infinityLoadingHtml("Carregando…", true);

function emptyHtml(title, message, iconName = "music-2") {
  return `<div class="state-box">
    <span class="state-icon">${icon(iconName, 34)}</span>
    <h2>${esc(title)}</h2><p>${esc(message)}</p>
  </div>`;
}

function errorHtml(err) {
  const web = isCorsError(err) || api.transportName?.() === "web";
  return `<div class="state-box">
    <span class="state-icon">${icon("circle-alert", 34)}</span>
    <h2>Não foi possível carregar</h2>
    <p>Tente de novo em instantes.</p>
    <div class="actions" style="justify-content:center">
      ${web ? `<a class="btn-primary" href="https://github.com/Felippedouglas/Muux/releases" rel="noopener">Baixar o aplicativo</a>` : ""}
      <button type="button" class="${web ? "btn-ghost" : "btn-primary"}" data-action="retry">${icon("history", 20)}Tentar de novo</button>
    </div>
  </div>`;
}

// ---------- Navegação (pilha + voltar do navegador/Android) ----------
let pageContext = { tracks: [], item: null, header: null };
let navStack = [{ kind: "view", name: "home" }];
let navIndex = 0;
let activeView = "home";
// Cache persistente (localStorage) com TTL e revalidação em segundo
// plano: home/explorar/busca/artista/álbum/faixa não recarregam à toa.
const dataCache = createPersistentCache(localStorage, "muux.cache.v1", { maxEntries: 96 });
const browseData = (browseId, opts = {}) => cachedFetch(
  dataCache, `browse:${browseId}`, TTL.browse, () => api.browsePage(browseId, {}, { priority: opts.priority }), opts)
  .then((data) => {
    // Artista já salvo sem foto ganha a foto quando a página/cache
    // dele carrega (vale para qualquer caminho que busque o browse).
    if (data?.header?.thumbnail) {
      updateSavedArtistPhoto(browseId, data.header.thumbnail, data.header.title);
    }
    return data;
  });

// Foto já conhecida do artista (cache do browse, ex.: seção "Sobre o
// artista" já carregada), sem requisição nova.
function cachedArtistThumbnail(browseId) {
  if (!browseId) return "";
  return dataCache.get(`browse:${browseId}`)?.value?.header?.thumbnail || "";
}
// Artistas seguidos cuja foto ainda está sendo buscada: estado só de
// tela (não persiste) para a linha da biblioteca mostrar shimmer no
// círculo da foto até ela chegar ou a busca falhar.
const pendingArtistPhotos = new Set();
function paintLibraryLists() {
  renderSidebarLibrary();
  if (activeView === "library") renderLibraryPage();
}
function updateSavedArtistPhoto(browseId, thumbnail, title = "") {
  if (!lib.updateArtistThumbnail(library(), browseId, thumbnail, title)) return false;
  saveLibrary();
  if (activeView === "library") renderLibraryPage();
  return true;
}
// Seguir artista sempre tentando entrar com foto: usa a do payload ou
// a do cache; sem nenhuma, busca o browse ao seguir/soltar (1
// requisição, cache de 6h) e atualiza a entrada quando voltar.
function followArtistWithPhoto(item) {
  const browseId = item?.browseId || item?.id;
  const thumbnail = item?.thumbnail || cachedArtistThumbnail(browseId);
  const result = lib.followArtist(library(), { ...item, browseId, thumbnail });
  if (browseId && !thumbnail) pendingArtistPhotos.add(browseId);
  saveLibrary();
  if (browseId && !thumbnail) {
    if (activeView === "library") renderLibraryPage();
    browseData(browseId)
      .catch(() => { /* falhou: volta ao ícone padrão */ })
      .finally(() => {
        pendingArtistPhotos.delete(browseId);
        paintLibraryLists();
      });
  }
  return result;
}
const decodeBrowseParams = (params) => {
  try { return decodeURIComponent(params || ""); } catch { return params || ""; }
};
const browseParamsData = (browseId, params, opts = {}) => cachedFetch(
  dataCache, `browse:${browseId}:${params || ""}`, TTL.browse,
  () => api.browsePage(browseId, params ? { params: decodeBrowseParams(params) } : {}), opts);
const trackData = (videoId, opts = {}) => cachedFetch(
  dataCache, `track2:${videoId}`, TTL.track,
  async () => (api.trackPage ? api.trackPage(videoId)
    : { track: null, queue: await api.radio(videoId) }), opts);

const currentEntry = () => navStack[navIndex];

// Camadas sobre a página (player expandido, painel, menu, modal) entram
// no histórico: o botão voltar do aparelho/navegador fecha a camada do
// topo em vez de sair da página. Fechar pela interface consome a entrada
// (replaceState), sem corrida com a navegação seguinte.
let overlayStack = [];
let applyingOverlayPop = false;
function pushOverlay(name) {
  if (applyingOverlayPop || overlayStack.at(-1) === name) return;
  overlayStack.push(name);
  history.pushState({ muux: navIndex, overlay: name, depth: overlayStack.length }, "");
}
function consumeOverlay(name) {
  if (applyingOverlayPop) return;
  const idx = overlayStack.lastIndexOf(name);
  if (idx === -1) return;
  overlayStack = overlayStack.slice(0, idx);
  if (history.state?.overlay === name) {
    history.replaceState(
      { muux: navIndex, overlay: overlayStack.at(-1) || null, depth: overlayStack.length,
        view: navIndex === 0 ? activeView : undefined }, "");
  }
}
function closeOverlayActual(name) {
  applyingOverlayPop = true;
  try {
    if (name === "expanded") setExpanded(false);
    else if (name === "drawer") closeDrawer();
    else if (name === "menu") closeMenu();
    else if (name === "modal") closeModal();
    else if (name === "listen") closeListenSheet();
  } finally { applyingOverlayPop = false; }
}
function closeAllOverlays() {
  while (overlayStack.length) closeOverlayActual(overlayStack.pop());
}

function navigate(entry, { replace = false } = {}) {
  closeAllOverlays();
  if (replace) {
    navStack[navIndex] = entry;
    history.replaceState({ muux: navIndex, depth: 0 }, "");
  } else {
    navStack = navStack.slice(0, navIndex + 1);
    navStack.push(entry);
    navIndex = navStack.length - 1;
    history.pushState({ muux: navIndex, depth: 0 }, "");
  }
  renderEntry(entry);
}

// No PC a sidebar já é a biblioteca: a página da biblioteca é só do
// mobile (aba inferior). Qualquer rota para ela no PC cai na inicial —
// inclusive voltar no histórico ou excluir uma playlist aberta.
const desktopLayoutQuery = matchMedia("(min-width: 1024px)");
const isDesktopLayout = () => desktopLayoutQuery.matches;
// PC largo (>=1280px): coluna direita "Tocando agora" e player sem
// maximizar. Abaixo disso o painel sumiria apertando o conteúdo,
// então o expandido continua valendo (1024–1279px e mobile).
const nowPanelQuery = matchMedia("(min-width: 1280px)");
const isNowPanelLayout = () => nowPanelQuery.matches;

// Botão Explorar sempre abre o Explorar: limpa a busca anterior em
// vez de pesquisar o mesmo termo de novo.
function openExplore() {
  searchQuery = "";
  searchDraft = "";
  searchFilter = null;
  hideSuggestions();
  syncSearchFields();
  goToView("search");
}
function goToView(name) {
  if (name === "library" && isDesktopLayout()) name = "home";
  if (name === "search" && activeView !== "search") searchFilter = null;
  closeAllOverlays();
  activeView = name;
  navStack = [{ kind: "view", name }];
  navIndex = 0;
  history.pushState({ muux: 0, depth: 0, view: name }, "");
  renderEntry(currentEntry());
globalThis.muuxDesktop?.updateCleanup?.().catch?.(() => {});
if (settings.prefs.checkUpdatesOnOpen) {
  setTimeout(() => checkUpdates(), 4000);
}
}

function goBack() {
  if (overlayStack.length || navIndex > 0) history.back();
  else goToView("home");
}

// Fecha só a camada do topo (modal > menu > letra/fila > player
// expandido, na ordem em que foram abertas) e sincroniza a entrada
// atual do histórico, sem depender de popstate.
function closeTopOverlay() {
  const name = overlayStack.pop();
  if (!name) return false;
  closeOverlayActual(name);
  history.replaceState(
    { muux: navIndex, overlay: overlayStack.at(-1) || null, depth: overlayStack.length,
        view: navIndex === 0 ? activeView : undefined }, "");
  return true;
}

// Voltar do aparelho (Android/Capacitor): sem o plugin App, o gesto/
// botão fecha a atividade em vez de voltar no histórico da WebView —
// era o player expandido "saindo do app". Com o ouvinte, voltar fecha
// a camada do topo (player minimiza para o miniplayer), depois volta
// na navegação, depois para a inicial; só sai estando na inicial sem
// nenhuma camada aberta.
function handleNativeBack() {
  if (videoFullscreen) { exitVideoFullscreen(); return; }
  if (closeTopOverlay()) return;
  if (activeView === "settings" && settingsSection !== "main") { history.back(); return; }
  if (navIndex > 0) { history.back(); return; }
  if (activeView !== "home") { goToView("home"); return; }
  const capApp = globalThis.Capacitor?.Plugins?.App;
  capApp?.exitApp?.();
}
try {
  const cap = globalThis.Capacitor;
  const capApp = cap?.Plugins?.App || cap?.registerPlugin?.("App") || null;
  capApp?.addListener?.("backButton", () => handleNativeBack());
} catch { /* fora do Android não há botão voltar do aparelho */ }

// Redimensionar do mobile para o PC estando na página da biblioteca:
// troca pela inicial no lugar, sem empilhar histórico nem quebrar a tela.
// No sentido contrário nada muda — a aba inferior volta a aparecer.
desktopLayoutQuery.addEventListener?.("change", (ev) => {
  const entry = currentEntry();
  if (ev.matches && entry?.kind === "view" && entry.name === "library") {
    navigate({ kind: "view", name: "home" }, { replace: true });
  } else if (entry?.kind === "view" && entry.name === "search") {
    // O campo muda de lugar (topo no PC, página no mobile): redesenha
    // mantendo termo e resultados (cache), sem roubar o foco.
    renderSearch();
  } else {
    // Home/outra página: a pílula mobile some e a nav aparece (ou o
    // contrário) — o rascunho digitado acompanha nos dois sentidos.
    syncSearchFields();
    hideSuggestions();
  }
});

window.addEventListener("popstate", (ev) => {
  if (typeof ev.state?.settings === "string" && activeView === "settings") {
    renderSettingsPage(ev.state.settings); return;
  }
  // Voltar de uma subpágina das Configurações cai na entrada da
  // vista (sem "settings" no estado): reabre a lista principal em
  // vez de deixar o voltar morto (o segundo voltar ia para a home).
  if (ev.state?.view === "settings" && activeView === "settings" &&
      settingsSection !== "main") {
    renderSettingsPage("main"); return;
  }
  const targetDepth = Number(ev.state?.depth) || 0;
  // Voltar fecha as camadas acima do destino, sem recarregar a página.
  while (overlayStack.length > targetDepth) {
    closeOverlayActual(overlayStack.pop());
  }
  // Avançar de volta para uma camada: reabre player/painel.
  if (targetDepth > overlayStack.length && ev.state?.overlay) {
    const name = ev.state.overlay;
    // Camada do expandido criada no mobile não reabre no PC com
    // painel: volta uma entrada para não deixar voltar "morto".
    if (name === "expanded" && isNowPanelLayout()) { history.back(); return; }
    overlayStack = [...overlayStack, name].slice(0, targetDepth);
    applyingOverlayPop = true;
    try {
      if (name === "expanded") setExpanded(true);
      else if (name === "drawer") openDrawer(drawerTab);
    } finally { applyingOverlayPop = false; }
    return;
  }
  const idx = ev.state?.muux;
  // Voltar para uma aba (Início/Pesquisar/Biblioteca): a entrada guarda
  // a vista, então o voltar troca de aba em vez de ficar morto.
  if (ev.state?.view && targetDepth === 0 &&
      (navIndex !== 0 || activeView !== ev.state.view)) {
    navStack = [{ kind: "view", name: ev.state.view }];
    navIndex = 0;
    activeView = ev.state.view;
    if (ev.state.view === "settings") settingsSection = "main";
    renderEntry(currentEntry());
  } else if (typeof idx === "number" && navStack[idx] && idx !== navIndex) {
    navIndex = idx;
    renderEntry(navStack[idx]);
  } else if (typeof idx === "number" && !navStack[idx] && targetDepth === 0) {
    // Entrada de uma pilha já descartada (troca de aba no meio):
    // cai na inicial em vez de deixar o voltar sem efeito.
    navStack = [{ kind: "view", name: "home" }];
    navIndex = 0;
    activeView = "home";
    renderEntry(currentEntry());
  } else if (typeof idx !== "number" && navIndex > 0 && targetDepth === 0) {
    navIndex -= 1;
    renderEntry(navStack[navIndex]);
  }
});

function syncNavUi() {
  $$("[data-view]").forEach((b) => {
    const active = b.dataset.view === activeView;
    b.classList.toggle("is-active", active);
    if (active) b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
  });
}

async function renderEntry(entry, { force = false } = {}) {
  // Histórico criado no mobile não reabre a página da biblioteca no PC.
  if (entry.kind === "view" && entry.name === "library" && isDesktopLayout()) {
    entry = { kind: "view", name: "home" };
    navStack[navIndex] = entry;
  }
  closeMenu();
  // Sair da pesquisa e voltar: filtro volta para "Tudo".
  if (entry.kind === "view" && entry.name === "search" && activeView !== "search") {
    searchFilter = null;
  }
  if (entry.kind === "view") activeView = entry.name;
  else if (entry.kind === "local-playlist" || entry.kind === "liked" || entry.kind === "downloads") activeView = "library";
  syncNavUi();
  main.scrollTop = 0;
  try {
    if (entry.kind === "view") {
      if (entry.name === "home") await renderHome(force);
      else if (entry.name === "search" || entry.name === "explore") await renderSearch();
      else if (entry.name === "library") renderLibraryPage();
      else if (entry.name === "settings" || entry.name === "stats") renderSettingsPage();
      else if (entry.name === "blocked") renderBlockedPage();
    } else if (entry.kind === "local-playlist") {
      renderLocalPlaylistPage(entry.playlistId);
    } else if (entry.kind === "liked") {
      renderLikedPage();
    } else if (entry.kind === "downloads") {
      await renderDownloadsPage();
    } else if (entry.kind === "track") {
      await renderTrackPage(entry.item, force);
    } else {
      await renderBrowsePage(entry, force);
    }
  } catch (err) {
    bugError("catalogo", "abrir a página falhou", err);
    beginRender();
    view.innerHTML = errorHtml(err);
  }
  updatePlayingRows();
}

// ---------- Abertura de itens ----------
function browseIdOf(item) {
  if (!item?.browseId) return null;
  if (item.type === "playlist") {
    return api.playlistBrowseId?.(item.browseId) ||
      (item.browseId.startsWith("VL") ? item.browseId : "VL" + item.browseId);
  }
  return item.browseId;
}

function openItem(item, contextTracks = null) {
  if (!item) return;
  if (item.type === "track" || item.type === "episode") {
    const seen = new Set();
    const tracks = (contextTracks || items).filter((i) => {
      // items tem buracos undefined da poda do beginRender.
      if ((i?.type !== "track" && i?.type !== "episode") || !i.videoId || seen.has(i.videoId)) return false;
      seen.add(i.videoId);
      return true;
    });
    const queue = tracks.length ? tracks : [item];
    // Tocou de dentro de uma playlist/álbum/etc.: a origem é a página.
    const fromPage = pageContext.tracks.some((t) => t.videoId === item.videoId)
      ? queueSourceFromPage() : null;
    playQueue(queue, Math.max(0, queue.findIndex((t) => t.videoId === item.videoId)), fromPage);
    return;
  }
  const browseId = browseIdOf(item);
  if (!browseId) return;
  navigate({ kind: item.type || "browse", browseId, params: item.params || "", item });
}

// Toque no nome da música: página do álbum (se houver) ou da música.
function openTitle(item) {
  if (!item) return;
  if (item.type === "track") {
    if (item.album?.id) {
      navigate({
        kind: "album",
        browseId: item.album.id,
        item: { type: "album", title: item.album.name, browseId: item.album.id, thumbnail: item.thumbnail, artists: item.artists },
      });
    } else {
      navigate({ kind: "track", item });
    }
    return;
  }
  openItem(item);
}

// Play sobre a capa de álbum/artista/playlist: busca as faixas e toca,
// sem sair da tela atual.
async function playBrowseItem(item) {
  const browseId = browseIdOf(item);
  if (!browseId) return openItem(item);
  try {
    const data = await browseData(browseId);
    const tracks = (data.sections || []).flatMap((s) =>
      (s.items || []).filter((i) => i.type === "track" && i.videoId));
    if (tracks.length) {
      playQueue(tracks, 0, queueSourceFromItem(item));
      toast(`Tocando ${item.title}.`);
    } else openItem(item);
  } catch (error) {
    bugError("catalogo", "tocar álbum/artista/playlist falhou", error);
    openItem(item);
  }
}

function openArtist(id, name) {
  if (!id) return;
  navigate({ kind: "artist", browseId: id, item: { type: "artist", title: name, browseId: id } });
}
function openAlbum(id, name, thumbnail = "") {
  if (!id) return;
  navigate({ kind: "album", browseId: id, item: { type: "album", title: name, browseId: id, thumbnail } });
}

// ---------- Início ----------
// Home rica: o que ele ouviu (estatísticas/histórico/curtidas/biblioteca)
// misturado com catálogo e relacionadas do artista mais ouvido. Catálogo
// vem do cache (home + explorar/paradas); relacionadas só buscam quando a
// seção aparece na tela (1 requisição, cache de 6 h do browse do artista).
let homeRelatedObserver = null;

// Chips da home no PC (referência): filtram o que já está na home,
// sem buscar nada novo — descoberta continua só no Explorar.
let homeChip = "tudo";
const HOME_CHIPS = [["tudo", "Tudo"], ["musica", "Música"],
  ["podcasts", "Podcasts"], ["audiolivros", "Audiolivros"]];
function homeChipsHtml() {
  return `<div class="chips home-chips" role="group" aria-label="Filtro da página inicial">${
    HOME_CHIPS.map(([value, label]) =>
      `<button type="button" class="chip${homeChip === value ? " is-active" : ""}" data-action="home-chip" data-filter="${value}" aria-pressed="${homeChip === value}">${label}</button>`).join("")
  }</div>`;
}
const homeSectionKind = (sec) => {
  const types = (sec.items || []).map((i) => i.type);
  if (/podcast|episódio/i.test(sec.title || "") ||
      types.some((t) => t === "podcast" || t === "episode")) return "podcasts";
  if (/audiolivro|audiobook/i.test(sec.title || "")) return "audiolivros";
  return "musica";
};

// Grade de destaques do topo: tiles horizontais (capa + título),
// misturando músicas, playlists, álbuns e artistas mais ouvidos.
function highlightTileHtml(item) {
  if (isBlockedItem(item) || isVideoItem(item)) return "";
  const idx = reg(item);
  const isArtistPhoto = item.type === "artist" && item.browseId;
  const cover = item.type === "artist"
    ? `<span class="cover-fallback" aria-hidden="true">${icon("user", 22)}</span>`
    : item.thumbnails?.length
      ? mosaicHtml(item.thumbnails, item.type === "liked" ? "heart" : "list-music")
      : coverHtml(item);
  const playKey = itemPlayKey(item);
  const isActive = isActivePlayKey(playKey);
  const playLabel = playBtnLabel(isActive, item.title);
  const tileCover = item.thumbnail || item.thumbnails?.[0] || videoThumb(item.videoId) || "";
  return `<div class="highlight-tile${item.type === "artist" ? " is-artist" : ""}" draggable="true" data-drag-idx="${idx}" data-highlight="1"${tileCover ? ` data-cover="${esc(tileCover)}"` : ""}>
    <button type="button" class="highlight-main" data-action="highlight-open" data-idx="${idx}" data-drag-handle aria-label="${esc(item.title)}">
      <span class="highlight-cover${isArtistPhoto ? " is-photo-loading" : ""}"${isArtistPhoto ? ` data-artist-photo="${esc(item.browseId)}" data-artist-name="${esc(item.title)}"` : ""}>${cover}</span>
      <span class="highlight-title">${esc(item.title)}</span>
    </button>
    <button type="button" class="highlight-play${playBtnClass(isActive)}" data-action="highlight-play" data-idx="${idx}"${playBtnAttrs(playKey, 20, item.title)} aria-label="${esc(playLabel)}">${playBtnIconHtml(isActive, 20)}</button>
  </div>`;
  // Sem três pontos no tile (sobrepunha o play): o menu, incluindo
  // "Remover do destaque", abre por clique direito (PC) e clique
  // prolongado (celular) via data-drag-idx + data-highlight.
}
function highlightsHtml(highlights) {
  if (!highlights?.length) return "";
  return `<section class="highlight-grid" aria-label="Destaques">${highlights.map(highlightTileHtml).join("")}</section>`;
}
function openHighlight(item) {
  if (!item) return;
  if (item.type === "local-playlist") openLibraryEntry("playlist", item.id);
  else if (item.type === "liked") openLibraryEntry("liked", "liked");
  else openItem(item);
}
function playHighlight(item) {
  if (!item) return;
  if (item.type === "local-playlist" || item.type === "liked") {
    const tracks = item.type === "liked" ? library().liked
      : library().playlists.find((p) => p.id === item.id)?.tracks || item.tracks || [];
    if (tracks.length) playQueue(tracks, 0, queueSourceFromItem(item));
    else toast("Nenhuma música aqui ainda.");
  } else if (item.type === "track") openItem(item);
  else playBrowseItem(item);
}
function removeFromHighlights(item) {
  const key = itemKey(item);
  if (!key) return;
  if (!store.dismissedHighlights.includes(key)) {
    store.dismissedHighlights.push(key);
    store.dismissedHighlights = store.dismissedHighlights.slice(-200);
    save();
  }
  toast("Removido dos destaques.");
  if (activeView === "home") renderHome();
}

function homeSectionHtml(section) {
  // Home só em cards quadrados (capa + título + artista), para caber
  // muito mais música; lista continua em playlist/álbum/artista.
  if (section.kind === "catalog") return `<section class="home-section" data-kind="catalog">${sectionHtml(section, { homeCards: true })}</section>`;
  const items = audioOnly(section.items, section.title);
  if (!items.length) return "";
  const shelfId = `shelf-${++sectionSeq}`;
  const head = sectionHeadHtml(section.title, section._icon || "compass", shelfNavHtml(shelfId));
  const body = `<div class="shelf" id="${shelfId}">${items.map((i) => cardHtml(i, section.title)).join("")}</div>`;
  return `<section class="home-section" data-kind="${esc(section.kind)}">${head}${body}</section>`;
}

function relatedFromArtistData(data) {
  const sections = data?.sections || [];
  return {
    tracks: sections.flatMap((sec) => (sec.items || [])
      .filter((i) => i.type === "track" && i.videoId && !isVideoItem(i, sec.title))),
    albums: sections.flatMap((sec) => sec.items || [])
      .filter((i) => i.type === "album" && (i.browseId || i.id)),
  };
}

// Fundo do topo da home no PC: cor dominante da capa do tile sob o
// mouse (ou foco), com transição suave; em repouso, a do primeiro
// tile. Só PC com hover — mobile não muda.
function wireHomeTopColor() {
  if (!window.matchMedia("(min-width: 1024px) and (hover: hover)").matches) return;
  const gradient = $(".home-top-gradient");
  const tiles = [...document.querySelectorAll(".highlight-tile")];
  if (!gradient || !tiles.length) return;
  let current = "";
  const apply = (tile) => {
    const cover = tile?.dataset.cover || "";
    if (cover === current) return;
    current = cover;
    if (!cover) { gradient.style.removeProperty("--home-top-color"); return; }
    extractCoverColor(cover).then((color) => {
      if (!gradient.isConnected || current !== cover) return;
      if (color) gradient.style.setProperty("--home-top-color", gradientColor(color).css);
      else gradient.style.removeProperty("--home-top-color");
    });
  };
  for (const tile of tiles) {
    tile.addEventListener("mouseenter", () => apply(tile));
    tile.addEventListener("focusin", () => apply(tile));
  }
  apply(tiles[0]);
}


// Home paginada: a primeira resposta traz só 2-3 prateleiras e o
// resto fica atrás do token de continuação. O placeholder no fim
// da home só busca a próxima página quando entra na tela (lazy de
// verdade): no PC, com a tela vazia abaixo da primeira seção, ele
// já nasce visível e as seções seguintes carregam na primeira
// abertura; fora da tela, nenhuma requisição.
let homeMoreObserver = null;
function homeMoreHtml(token) {
  return token ? `<div id="home-more" data-home-more="${esc(token)}" aria-hidden="true">
    <section class="home-section"><div class="sk sk-title"></div>
    <div class="sk-cards">${'<div class="sk sk-card"></div>'.repeat(4)}</div></section>
  </div>` : "";
}
function observeHomeMore(feed) {
  homeMoreObserver?.disconnect();
  const el = $("#home-more");
  if (!el || !("IntersectionObserver" in window)) return;
  const seenTitles = new Set((feed?.sections || [])
    .map((sec) => String(sec.title || "").toLowerCase()));
  const seenKeys = feed?.seenKeys || new Set();
  let loading = false;
  homeMoreObserver = new IntersectionObserver(async (entries) => {
    if (loading || !entries.some((e) => e.isIntersecting)) return;
    loading = true;
    let token = el.dataset.homeMore || "";
    try {
      // Uma página por vez, só enquanto o placeholder seguir na
      // tela: encheu a viewport, para; rolou, continua.
      for (let page = 0; token && el.isConnected && page < 8; page += 1) {
        const data = await api.homeContinuation(token).catch(() => null);
        if (!el.isConnected || activeView !== "home") return;
        token = data?.continuation || "";
        const fresh = (data?.sections || [])
          .map((sec) => ({ ...sec, items: visible(sec.items || []).filter((i) => {
            const key = i.type === "track" && i.videoId ? `track:${i.videoId}`
              : i.browseId ? `${i.type}:${i.browseId}` : null;
            if (!key) return true;
            if (seenKeys.has(key)) return false;
            seenKeys.add(key);
            return true;
          }) }))
          .filter((sec) => sec.items.length >= 2 && sec.title &&
            !seenTitles.has(sec.title.toLowerCase()));
        for (const sec of fresh) {
          seenTitles.add(sec.title.toLowerCase());
          el.insertAdjacentHTML("beforebegin", homeSectionHtml({
            title: sec.title, _icon: sec._icon || "compass",
            items: sec.items.slice(0, 14), kind: "catalog",
          }));
        }
        if (fresh.length) { updatePlayingRows(); observeArtistPhotos(); }
        if (el.getBoundingClientRect().top > window.innerHeight) break;
      }
    } finally {
      loading = false;
      if (!el.isConnected) return;
      if (token) el.dataset.homeMore = token;
      else { homeMoreObserver?.disconnect(); el.remove(); }
    }
  }, { threshold: 0.01, rootMargin: "0px" });
  homeMoreObserver.observe(el);
}


// Uma seção quebrada (dado velho de cache/histórico) some sozinha;
// nunca derruba a página inicial inteira para a tela de erro.
function safeHomeHtml(render, label) {
  try { return render() || ""; } catch (error) {
    bugError("catalogo", `seção da página inicial falhou: ${label}`, error);
    return "";
  }
}

async function renderHome(force = false) {
  beginRender();
  if (force || !dataCache.get("home")) {
    view.innerHTML = skeletonHtml();
  }
  const revalidate = () => {
    if (currentEntry().kind === "view" && activeView === "home") renderHome();
  };
  // Regra de rede: a home busca só o conteúdo principal (visível).
  const [homeRes] = await Promise.allSettled([
    cachedFetch(dataCache, "home", TTL.home, () => api.home(), { force, onRevalidate: revalidate }),
  ]);
  if (currentEntry().kind !== "view" || activeView !== "home") return;
  // Descoberta (Explorar/Paradas/lançamentos/momentos/podcasts)
  // vive só na página Explorar — nunca na home.
  let catalogSections =
    homeRes.status === "fulfilled" ? homeRes.value?.sections || [] : [];
  if (homeRes.status === "rejected") {
    bugError("catalogo", "carregar a página inicial falhou (usando reserva)", homeRes.reason);
  }
  // Reserva: home da API falhou/vazia não vira tela de
  // erro — abre com o Explorar guardado em cache (se houver) e
  // com o conteúdo pessoal (histórico/biblioteca) de qualquer
  // forma. Antes, uma falha aqui derrubava a página inteira.
  if (!catalogSections.length) {
    const cachedExplore = dataCache.get("explore")?.value;
    if (Array.isArray(cachedExplore) && cachedExplore.length) {
      catalogSections = withoutCharts(cachedExplore);
    }
  }

  const feedInput = {
    history: store.history || [], stats: store.stats,
    library: library(), catalogSections,
    dismissedHighlights: store.dismissedHighlights || [],
  };
  let feed;
  try {
    feed = buildHomeFeed(feedInput);
  } catch (error) {
    bugError("catalogo", "montar a página inicial falhou (usando catálogo cru)", error);
    feed = {
      personalized: false, highlights: [], topArtist: null,
      seenKeys: new Set(),
      sections: catalogSections.map((sec) => ({ ...sec, kind: "catalog" })),
    };
  }
  // Relacionadas já em cache entram de imediato, sem rede.
  let relatedLoaded = false;
  if (feed.topArtist?.browseId) {
    const cached = dataCache.get(`browse:${feed.topArtist.browseId}`);
    if (cached?.value) {
      try {
        const related = relatedFromArtistData(cached.value);
        feed = buildHomeFeed({
          ...feedInput,
          relatedTracks: related.tracks, relatedAlbums: related.albums,
        });
        relatedLoaded = true;
      } catch (error) {
        bugError("catalogo", "relacionadas da página inicial falharam", error);
      }
    }
  }

  // Revalidação redesenhando a home com o usuário digitando na
  // pílula: guardar foco/cursor para devolver depois do render.
  const heroWasFocused = document.activeElement?.id === "hero-search-input";
  const heroSelection = heroWasFocused
    ? [document.activeElement.selectionStart, document.activeElement.selectionEnd]
    : null;
  beginRender();
  feed.highlights = visible(feed.highlights || []);
  const homePref = (title) => {
    const p = settings.prefs || {};
    if (/ouvir de novo/i.test(title)) return p.homeReplay !== false;
    if (/seus artistas|artistas em alta/i.test(title)) return p.homeArtists !== false;
    if (/feito para você/i.test(title)) return p.homeForYou !== false;
    if (/álbuns/i.test(title)) return p.homeAlbums !== false;
    if (/em alta/i.test(title)) return p.homeTrending !== false;
    return true;
  };
  // Foto de perfil do artista (nunca capa da música): do cache do
  // browse quando houver; sem foto, ícone padrão até abrir o artista.
  for (const sec of feed.sections || []) {
    for (const item of sec.items || []) {
      if (item.type === "artist" && item.browseId) {
        const cached = dataCache.get(`browse:${item.browseId}`)?.value;
        const photo = cached?.header?.thumbnail || cached?.header?.wideThumbnail;
        if (photo) item.thumbnail = photo;
      }
    }
  }
  feed.sections = (feed.sections || [])
    .filter((sec) => homePref(sec.title || ""))
    .map((sec) => ({ ...sec, items: visible(sec.items || []) }))
    .filter((sec) => sec.items.length)
    .filter((sec) => homeChip === "tudo" || homeSectionKind(sec) === homeChip);
  const showHighlights = homeChip === "tudo" || homeChip === "musica";
  const homeContinuationToken =
    homeRes.status === "fulfilled" ? homeRes.value?.continuation || "" : "";
  view.innerHTML = `
    <div class="home-top-gradient" aria-hidden="true"></div>
    <div class="hero-search-wrap">
      <form class="hero-search" id="hero-search" role="search">
        ${icon("search", 20)}
        <label class="sr-only" for="hero-search-input">Buscar músicas, álbuns, artistas e playlists</label>
        <input id="hero-search-input" type="search" placeholder="O que você quer ouvir?"
          autocomplete="off" enterkeyhint="search" value="${esc(searchDraft)}">
        <button type="button" id="hero-search-clear" class="icon-btn" aria-label="Limpar busca"${searchDraft || searchQuery ? "" : " hidden"}>${icon("x", 18)}</button>
        <span class="hero-search-sep" aria-hidden="true"></span>
        <button type="button" class="hero-explore" data-action="goto" data-view-target="search" aria-label="Explorar" title="Explorar">${icon("compass", 22)}</button>
      </form>
      <div id="hero-suggestions" class="search-suggestions" hidden></div>
    </div>
    ${homeChipsHtml()}
    ${showHighlights ? safeHomeHtml(() => highlightsHtml(feed.highlights), "destaques") : ""}
    ${feed.sections.map((sec) =>
      safeHomeHtml(() => homeSectionHtml(sec), sec.title || "seção")).join("") ||
      (showHighlights && feed.highlights?.length ? "" :
        emptyHtml("Nada por aqui ainda", "Explore para começar a ouvir.", "compass"))}
    ${homeChip === "tudo" ? homeMoreHtml(homeContinuationToken) : ""}
`;
  // Pílula da home (mobile) é campo de verdade, igual à nav do PC:
  // focar/digitar não navega; Enter/sugestão busca e abre o
  // Explorar; quem abre o Explorar sem buscar é o botão Explorar (compass).
  wireSearchField({
    form: $("#hero-search"), input: $("#hero-search-input"),
    clear: $("#hero-search-clear"), box: $("#hero-suggestions"),
  });
  if (heroWasFocused) {
    const heroInput = $("#hero-search-input");
    heroInput?.focus({ preventScroll: true });
    try { heroInput?.setSelectionRange(heroSelection[0], heroSelection[1]); } catch { /* sem seleção */ }
    if (heroInput?.value) loadSuggestions(heroInput.value, $("#hero-suggestions"));
  }
  // Pós-pintura também não derruba a home já desenhada.
  for (const step of [updatePlayingRows, observeArtistPhotos,
    () => observeHomeMore(feed), () => observeLazyCatalog(feed),
    wireHomeTopColor]) {
    try { step(); } catch (error) {
      bugError("catalogo", "acabamento da página inicial falhou", error);
    }
  }

  // Relacionadas sob demanda: só quando "Feito para você" entra na tela.
  homeRelatedObserver?.disconnect();
  if (!relatedLoaded && feed.personalized && feed.topArtist?.browseId &&
      "IntersectionObserver" in window) {
    const target = $('.home-section[data-kind="mix"]') ||
      $('.home-section[data-kind="albums"]');
    if (target) {
      const artistId = feed.topArtist.browseId;
      const seenKeys = feed.seenKeys;
      homeRelatedObserver = new IntersectionObserver(async (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        homeRelatedObserver.disconnect();
        try {
          const data = await browseData(artistId);
          if (currentEntry().kind !== "view" || activeView !== "home") return;
          const related = relatedFromArtistData(data);
          const mixShelf = $('.home-section[data-kind="mix"] .shelf');
          if (mixShelf) {
            const fresh = audioOnly(visible(related.tracks))
              .filter((t) => !seenKeys.has(`track:${t.videoId}`))
              .slice(0, 6);
            if (fresh.length) {
              mixShelf.insertAdjacentHTML("afterbegin",
                fresh.map((t) => cardHtml(t)).join(""));
              [...mixShelf.children].slice(18).forEach((card) => card.remove());
              refreshShelfNav(mixShelf);
            }
          }
          const albumShelf = $('.home-section[data-kind="albums"] .shelf');
          if (albumShelf) {
            const fresh = visible(related.albums)
              .filter((a) => !seenKeys.has(`album:${a.browseId || a.id}`))
              .slice(0, 6);
            if (fresh.length) {
              albumShelf.insertAdjacentHTML("afterbegin", fresh.map(cardHtml).join(""));
              [...albumShelf.children].slice(18).forEach((card) => card.remove());
            }
          }
          updatePlayingRows();
        } catch { /* sem relacionadas agora; a home já está completa */ }
      }, { threshold: 0.01, rootMargin: "0px" });
      homeRelatedObserver.observe(target);
    }
  }
}

// ---------- Explorar/paradas (seções lazy: só na tela) ----------
// Explorar e paradas são requisições separadas. Na página Explorar o
// Explorar é o conteúdo principal visível; as paradas ficam abaixo e
// só buscam quando o placeholder delas entra na tela. Na home, os
// dois são seções abaixo e seguem a mesma regra. Cache fresco
// renderiza sem rede; cache vencido renderiza e só revalida quando a
// seção estiver visível (o IntersectionObserver do placeholder).
// Sem paradas (bloco próprio) e sem a seção de atalhos "Humores e
// gêneros": os botões do topo do Explorar já fazem esse trabalho.
const withoutCharts = (sections) =>
  (sections || []).filter((sec) =>
    !/^paradas/i.test(String(sec.title || "").trim()) &&
    !/^humores e gêneros$/i.test(String(sec.title || "").trim()));
function exploreOnlySections(opts = {}) {
  return cachedFetch(dataCache, "explore", TTL.explore, async () => {
    const data = await api.explore();
    return withoutCharts(data.sections);
  }, opts).then(withoutCharts);
}
let chartsCountry = "BR";
const chartCountryName = (code) =>
  (api.CHART_COUNTRIES || []).find(([c]) => c === code)?.[1] || "Brasil";
function chartsSections(country = "BR", opts = {}) {
  return cachedFetch(dataCache, `charts:${country}`, TTL.charts, async () => {
    const data = await api.charts(country);
    const name = chartCountryName(country);
    return (data.sections || []).map((sec, i) => ({
      ...sec,
      _icon: "trending-up",
      title: i === 0 ? `Paradas — ${name}` : (sec.title ? `Paradas — ${sec.title}` : `Paradas — ${name}`),
    }));
  }, opts);
}
function chartsBlockHtml() {
  const chips = (api.CHART_COUNTRIES || [["BR", "Brasil"]]).map(([code, name]) =>
    `<button type="button" class="chip${code === chartsCountry ? " is-active" : ""}" data-action="charts-country" data-country="${code}" aria-pressed="${code === chartsCountry}">${name}</button>`).join("");
  return `<section class="home-section charts-block" aria-label="Paradas">
    <div class="section-head"><h2>Paradas</h2></div>
    <div class="chips charts-chips" role="group" aria-label="País das paradas">${chips}</div>
    <div id="charts-body">${lazyCatalogHtml(`charts:${chartsCountry}`)}</div>
  </section>`;
}
function discoverySections(kind, opts = {}) {
  const fetchers = {
    releases: () => api.newReleases(),
    moods: () => api.moodsAndGenres(),
    podcasts: () => api.podcasts(),
  };
  return cachedFetch(dataCache, kind, TTL.discovery, async () => {
    const data = await fetchers[kind]();
    return (data.sections || []).slice(0, kind === "podcasts" ? 4 : 8);
  }, opts);
}
const catalogLoader = (kind) =>
  kind.startsWith("charts:") ? (opts) => chartsSections(kind.slice(7), opts)
  : kind === "explore" ? exploreOnlySections
  : (opts) => discoverySections(kind, opts);

function filterCatalogSections(sections, feed = null) {
  const titles = new Set((feed?.sections || []).map((sec) => String(sec.title || "").toLowerCase()));
  return (sections || [])
    .filter((sec) => !titles.has(String(sec.title || "").toLowerCase()))
    .map((sec) => ({
      ...sec,
      items: visible((sec.items || []).filter((i) => {
        const key = i.type === "track" ? `track:${i.videoId}`
          : i.type === "album" ? `album:${i.browseId || i.id}`
          : i.type === "artist" ? `artist:${i.browseId || i.id}` : null;
        return !key || !feed?.seenKeys?.has(key);
      })),
    }))
    .filter((sec) => sec.items.length);
}

// Placeholder de seção de catálogo fora da tela: sem requisição até
// entrar na tela. Cache fresco já entrou no feed (home) ou renderiza
// direto; aqui só chega vencido (renderiza o guardado) ou ausente.
function lazyCatalogHtml(kind, feed = null) {
  const hit = dataCache.get(kind);
  if (hit?.fresh) return sectionsHtml(filterCatalogSections(hit.value, feed));
  const cached = hit?.value ? filterCatalogSections(hit.value, feed) : [];
  return `<div data-lazy-catalog="${kind}">${cached.length
    ? sectionsHtml(cached)
    : `<section class="home-section lazy-catalog" aria-hidden="true"><div class="sk sk-title"></div><div class="sk-cards">${'<div class="sk sk-card"></div>'.repeat(4)}</div></section>`}</div>`;
}

let lazyCatalogObserver = null;
function observeLazyCatalog(feed = null) {
  lazyCatalogObserver?.disconnect();
  const targets = $$("[data-lazy-catalog]");
  if (!targets.length || !("IntersectionObserver" in window)) return;
  lazyCatalogObserver = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      lazyCatalogObserver.unobserve(entry.target);
      loadLazyCatalog(entry.target, feed);
    }
  }, { threshold: 0.01, rootMargin: "0px" });
  targets.forEach((el) => lazyCatalogObserver.observe(el));
  // Primeira pintura: seção já visível carrega sem precisar trocar
  // de tela e voltar (não depender só do observer registrar).
  requestAnimationFrame(() => {
    for (const el of targets) {
      if (!el.isConnected || el.dataset.lazyLoading) continue;
      const r = el.getBoundingClientRect();
      if (r.bottom > 0 && r.top < window.innerHeight && r.right > 0 && r.left < window.innerWidth) {
        lazyCatalogObserver?.unobserve(el);
        loadLazyCatalog(el, feed);
      }
    }
  });
}
async function loadLazyCatalog(el, feed = null) {
  if (el.dataset.lazyLoading) return;
  el.dataset.lazyLoading = "1";
  const kind = el.dataset.lazyCatalog;
  const paint = (sections) => {
    if (!el.isConnected) return;
    el.innerHTML = sectionsHtml(filterCatalogSections(sections, feed));
    updatePlayingRows();
  };
  try {
    const sections = await catalogLoader(kind)({ onRevalidate: paint });
    paint(sections);
  } catch {
    if (el.isConnected && !dataCache.get(kind)?.value) el.innerHTML = "";
  }
}

// ---------- Explorar (PC: digita no input do topo; mobile: input na página) ----------
let searchQuery = "";
// Rascunho digitado, ainda não submetido: é o mesmo termo nos três
// campos (nav do PC, pílula da home no mobile e campo da página
// Explorar), sincronizado ao digitar e ao redimensionar.
let searchDraft = "";
let searchFilter = null;
const SEARCH_FILTERS = [
  [null, "Tudo"], ["songs", "Músicas"], ["albums", "Álbuns"],
  ["artists", "Artistas"], ["playlists", "Playlists"], ["community", "Comunidade"],
  ["podcasts", "Podcasts"], ["episodes", "Episódios"],
];

async function renderSearch({ focus = false } = {}) {
  beginRender();
  syncSearchFields();
  // A caixa de sugestões do PC é fixa na nav: não deixar aberta de
  // uma digitação anterior ao (re)entrar na página.
  const staleBox = document.querySelector("#topnav #search-suggestions");
  if (staleBox) { staleBox.hidden = true; staleBox.innerHTML = ""; }
  // No PC não há input duplicado: digita-se no campo do topo da tela.
  // No mobile não há campo no topo, então ele fica na página.
  const desktop = isDesktopLayout();
  view.innerHTML = `
    ${desktop ? "" : `
    <form class="search-box" id="search-box-form" role="search">
      ${icon("search", 20)}
      <label class="sr-only" for="search-box-input">Buscar músicas, álbuns, artistas e playlists</label>
      <input id="search-box-input" type="search" placeholder="O que você quer ouvir?"
        autocomplete="off" enterkeyhint="search" value="${esc(searchDraft)}">
      <button type="button" id="search-box-clear" class="icon-btn" aria-label="Limpar busca"${searchDraft || searchQuery ? "" : " hidden"}>${icon("x", 20)}</button>
    </form>`}
    ${desktop ? "" : `<div id="search-suggestions" class="search-suggestions" hidden></div>`}
    ${searchQuery ? `
    <div class="chips" role="group" aria-label="Filtro de busca">
      ${SEARCH_FILTERS.map(([value, label]) =>
        `<button type="button" class="chip${searchFilter === value ? " is-active" : ""}" data-action="chip" data-filter="${value ?? ""}" aria-pressed="${searchFilter === value}">${label}</button>`).join("")}
    </div>` : ""}
    <div id="search-results"></div>`;

  wireSearchField({
    form: $("#search-box-form"), input: $("#search-box-input"),
    clear: $("#search-box-clear"), box: $("#view #search-suggestions"),
  });
  if (focus) focusSearchInput();

  if (searchQuery) {
    runSearch();
    return;
  }
  // Sem busca: recentes, sugestões e o Explorar logo abaixo.
  const recent = store.recentSearches || [];
  const target = $("#search-results");
  target.innerHTML = `
    ${recent.length ? `
      <div class="section-head"><h2>Buscas recentes</h2>
        <span class="section-actions"><button type="button" class="show-more" data-action="clear-recent">Limpar</button></span>
      </div>
      <div>${recent.map((term) => `
        <div class="recent-row">
          ${icon("history", 20)}
          <button type="button" class="recent-term" data-action="recent" data-term="${esc(term)}">${esc(term)}</button>
          <button type="button" class="icon-btn" data-action="recent-remove" data-term="${esc(term)}" aria-label="Remover ${esc(term)} das buscas recentes">${icon("x", 18)}</button>
        </div>`).join("")}
      </div>` : ""}
    <div id="explore-block">${loadingHtml()}</div>`;
  // Cache persistente pinta na hora (sem loading); a revalidação,
  // se vencido, acontece em segundo plano e redesenha ao voltar.
  const cachedExplore = dataCache.get("explore")?.value;
  if (cachedExplore?.length) {
    const block = $("#explore-block");
    if (block) {
      block.innerHTML = `
        ${sectionsHtml(withoutCharts(cachedExplore))}
        ${lazyCatalogHtml("releases")}
        ${lazyCatalogHtml("moods")}
        ${lazyCatalogHtml("podcasts")}
        ${chartsBlockHtml()}`;
      updatePlayingRows();
      observeLazyCatalog();
      observeArtistPhotos();
    }
  }
  // Explorar só busca quando o bloco entra na tela (com recentes
  // acima, ele pode nascer abaixo da dobra: zero requisição até lá).
  const exploreBlock = $("#explore-block");
  if (exploreBlock && !cachedExplore?.length && "IntersectionObserver" in window) {
    await new Promise((resolve) => {
      const io = new IntersectionObserver((entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        io.disconnect();
        resolve();
      }, { threshold: 0.01, rootMargin: "0px" });
      io.observe(exploreBlock);
    });
    if (searchQuery || activeView !== "search") return;
  }
  try {
    const sections = await exploreOnlySections({
      onRevalidate: () => {
        if (activeView === "search" && !searchQuery) renderSearch();
      },
    });
    const block = $("#explore-block");
    if (!block || searchQuery || activeView !== "search") return;
    if (cachedExplore?.length) return; // já pintado do cache
    // Sem título "Explorar" nem descrição; cada seção mantém o
    // próprio título (ex.: "Em alta").
    block.innerHTML = `
      ${sectionsHtml(sections)}
      ${lazyCatalogHtml("releases")}
      ${lazyCatalogHtml("moods")}
      ${lazyCatalogHtml("podcasts")}
      ${chartsBlockHtml()}`;
    updatePlayingRows();
    observeLazyCatalog();
    observeArtistPhotos();
  } catch (err) {
    bugError("catalogo", "carregar Explorar falhou", err);
    const block = $("#explore-block");
    if (block && !searchQuery) block.innerHTML = errorHtml(err);
  }
}

async function runSearch() {
  const target = $("#search-results");
  if (!target || !searchQuery) return;
  const query = searchQuery;
  const filter = searchFilter;
  // v2: ordem das seções mudou; cache antigo pintaria a
  // ordem velha (Episódios primeiro) até vencer.
  const cacheKey = `search:v6:${filter || "tudo"}:${query.toLowerCase()}`;
  if (!dataCache.get(cacheKey)) target.innerHTML = loadingHtml();
  try {
    const sections = await cachedFetch(dataCache, cacheKey, TTL.search,
      () => api.search(query, filter), {
        onRevalidate: () => {
          if (activeView === "search" && searchQuery === query && searchFilter === filter) runSearch();
        },
      });
    if (activeView !== "search" || searchQuery !== query || searchFilter !== filter) return;
    const box = $("#search-results");
    if (!box) return;
    beginRenderKeepItems();
    box.innerHTML = sections?.length
      ? sectionsHtml(sections, { endpoint: "search", listRows: true })
      : emptyHtml("Nada encontrado", `Nenhum resultado para “${query}”. Tente outro termo.`, "search");
    updatePlayingRows();
    observeArtistPhotos();
  } catch (err) {
    bugError("busca", "pesquisar falhou", err);
    const box = $("#search-results");
    if (box && activeView === "search" && searchQuery === query) box.innerHTML = errorHtml(err);
  }
}

// Sugestões: cada campo tem sua caixa (nav do PC, pílula da home e
// página Explorar no mobile); sem caixa explícita, vale a do layout.
const suggestionsBox = () => $(isDesktopLayout()
  ? "#topnav #search-suggestions" : "#view #search-suggestions");
function hideSuggestions() {
  $$(".search-suggestions").forEach((box) => { box.hidden = true; box.innerHTML = ""; });
}

const remoteSuggestionsCache = new Map();
let suggestionsSeq = 0;
function paintSuggestions(value, box = suggestionsBox(), remote = []) {
  if (!box) return;
  const libraryTitles = [
    ...library().playlists.map((pl) => pl.name),
    ...library().albums.map((a) => a.title),
    ...library().artists.map((a) => a.title),
    ...library().liked.map((t) => t.title),
  ];
  const local = lib.localSuggestions(value, {
    recents: store.recentSearches || [],
    libraryTitles,
    terms: [],
  });
  const seen = new Set(local.map((sug) => sug.text.toLowerCase()));
  const suggestions = [...local];
  for (const text of remote) {
    const key = String(text).trim().toLowerCase();
    if (!key || key === value.trim().toLowerCase() || seen.has(key)) continue;
    seen.add(key);
    suggestions.push({ text: String(text).trim(), kind: "term" });
  }
  const shown = suggestions.slice(0, 8);
  if (!shown.length) { box.hidden = true; box.innerHTML = ""; return; }
  box.innerHTML = shown.map((sug) => `
    <button type="button" class="suggestion-row" data-action="recent" data-term="${esc(sug.text)}">
      ${icon(sug.kind === "recent" ? "history" : sug.kind === "library" ? "library" : "search", 18)}
      <span>${esc(sug.text)}</span>
    </button>`).join("");
  box.hidden = false;
}

// Local na hora; catálogo com debounce (wireSearchField), mínimo de
// 2 letras, cache por termo e guarda de sequência para resposta
// antiga não sobrescrever a digitação atual. Em economia de dados,
// só sugestões locais.
async function loadSuggestions(value, box = suggestionsBox()) {
  const query = String(value || "").trim();
  paintSuggestions(value, box);
  if (query.length < 2 || dataSaverActive() || !navigator.onLine) return;
  const key = query.toLowerCase();
  const seq = ++suggestionsSeq;
  try {
    let remote = remoteSuggestionsCache.get(key);
    if (!remote) {
      remote = await api.searchSuggestions(query);
      if (remoteSuggestionsCache.size > 40) remoteSuggestionsCache.clear();
      remoteSuggestionsCache.set(key, remote);
    }
    if (seq !== suggestionsSeq || !box || box.hidden && !remote.length) return;
    if (document.activeElement?.value?.trim().toLowerCase() !== key) return;
    paintSuggestions(value, box, remote);
  } catch { /* sugestão é opcional: mantém as locais */ }
}

function submitSearch(raw) {
  const query = String(raw || "").trim();
  if (!query) return;
  // Nova pesquisa sempre começa em "Tudo": filtro de uma busca
  // anterior (ex.: Podcasts) não vaza para a próxima.
  if (query.toLowerCase() !== searchQuery.toLowerCase()) searchFilter = null;
  searchQuery = query;
  searchDraft = query;
  if (settings?.prefs?.saveSearchHistory !== false) {
    store.recentSearches = [query, ...(store.recentSearches || []).filter(
      (t) => t.toLowerCase() !== query.toLowerCase())].slice(0, 12);
  }
  save();
  hideSuggestions();
  // Ao pesquisar, tirar o foco do campo (fecha o teclado no mobile).
  document.activeElement?.blur?.();
  syncSearchFields();
  if (currentEntry().kind !== "view" || activeView !== "search") {
    goToView("search");
  } else {
    renderSearch();
  }
}

// Um termo só nos três campos: digitar num reflete nos outros (o
// que estiver no DOM) e o X aparece quando há rascunho ou busca
// submetida para limpar.
function syncSearchFields() {
  for (const sel of ["#top-search-input", "#hero-search-input", "#search-box-input"]) {
    const input = $(sel);
    if (input && input.value !== searchDraft) input.value = searchDraft;
  }
  for (const sel of ["#top-search-clear", "#hero-search-clear", "#search-box-clear"]) {
    const clear = $(sel);
    if (clear) clear.hidden = !(searchDraft || searchQuery);
  }
}
function focusSearchInput() {
  if (isDesktopLayout()) $("#top-search-input")?.focus({ preventScroll: true });
  else ($("#search-box-input") || $("#hero-search-input"))?.focus({ preventScroll: true });
}
function clearSearch() {
  searchQuery = "";
  searchDraft = "";
  searchFilter = null;
  hideSuggestions();
  // Ao pesquisar, tirar o foco do campo (fecha o teclado no mobile).
  document.activeElement?.blur?.();
  syncSearchFields();
  if (activeView === "search") renderSearch();
}

// Fiação única dos campos de busca (nav, home mobile, página
// Explorar): focar/digitar nunca navega; sugestões locais com
// debounce e sem rede; Enter submete; X limpa sem navegar (na
// página Explorar, limpar volta a recentes + seções); Esc limpa
// ou fecha o dropdown.
function wireSearchField({ form, input, clear, box }) {
  if (!form || !input) return;
  let suggestTimer = null;
  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    submitSearch(input.value);
  });
  input.addEventListener("focus", () => {
    if (input.value) loadSuggestions(input.value, box);
  });
  input.addEventListener("input", () => {
    searchDraft = input.value;
    syncSearchFields();
    clearTimeout(suggestTimer);
    suggestTimer = setTimeout(() => loadSuggestions(input.value, box), 120);
  });
  input.addEventListener("blur", () => setTimeout(() => {
    if (box) box.hidden = true;
  }, 150));
  input.addEventListener("keydown", (ev) => {
    if (ev.key !== "Escape") return;
    if (input.value || searchQuery) {
      ev.preventDefault(); ev.stopPropagation();
      const wasSearch = activeView === "search";
      clearSearch();
      if (!wasSearch) input.focus({ preventScroll: true });
    } else { hideSuggestions(); input.blur(); }
  });
  clear?.addEventListener("click", () => {
    const wasSearch = activeView === "search";
    clearSearch();
    if (!wasSearch) input.focus({ preventScroll: true });
  });
}

// ---------- Páginas de artista / álbum / playlist / categoria ----------
// Herói full-bleed no padrão da referência: foto/capa ocupando todo o
// topo da coluna, título gigante sobre ela no canto inferior esquerdo
// e, abaixo, faixa de ações sobre gradiente da cor dominante
// desvanecendo para o fundo (play redondo, Seguir/Salvar e "Sobre"
// em pílula logo ao lado do play, aleatório, rádio e compartilhar
// por último — a descrição não mora mais no herói, abre em modal).
// Artista: foto larga nítida (wideThumbnail do cabeçalho imersivo;
// sem ela, a foto que houver recortada). Álbum/música/playlist/
// curtidas: capa desfocada de fundo + capa/mosaico nítido à esquerda
// do título. Sem selo/kicker e sem três pontos: menu por clique
// direito/prolongado no herói, que continua arrastável como o item.
function pageHeadHtml({ kind, item, header, tracks, coverOverride = null, actionsOverride = null, metaOverride = null }) {
  const title = header?.title || item?.title || "";
  const thumbnail = header?.thumbnail || item?.thumbnail || "";
  const isArtist = kind === "artist";
  const heroImage = isArtist ? (header?.wideThumbnail || thumbnail) : thumbnail;
  const audience = isArtist ? (header?.audience || "") : "";
  const artistsItem = { artists: header?.artists?.length ? header.artists : item?.artists || [] };
  const metaParts = [];
  if (audience) metaParts.push(`<span class="head-audience">${esc(audience)}</span>`);
  const artists = artistLinksHtml(artistsItem);
  if (artists && !isArtist) metaParts.push(`<span class="head-artists">${artists}</span>`);
  const year = header?.year || item?.year || "";
  if (year && !isArtist) metaParts.push(`<span>${esc(year)}</span>`);
  const meta = header?.meta || header?.subtitle || item?.subtitle || "";
  // Uma contagem e uma duração, calculadas das faixas: o meta cru
  // ("25 itens • 1 hora e 33 minutos") é limpo para não duplicar; no
  // artista, audiência duplicada (ouvintes/inscritos) também sai.
  for (const part of lib.cleanHeroMeta(meta, {
    year, title,
    artistNames: (artistsItem.artists || []).map((a) => a.name),
  })) {
    if (audience && /ouvintes|inscritos/i.test(part)) continue;
    if (isArtist && part === audience) continue;
    metaParts.push(`<span>${esc(part)}</span>`);
  }
  if (tracks?.length && !isArtist && kind !== "track") {
    const total = tracks.reduce((acc, t) => acc + (durationSecondsOf(t) || 0), 0);
    metaParts.push(`<span>${tracks.length} ${tracks.length === 1 ? "faixa" : "faixas"}</span>`);
    if (total) metaParts.push(`<span>${fmt(total)}</span>`);
  }
  const description = (header?.description || "").trim();
  const browseId = browseIdOf(item) || item?.browseId || "";
  const saved = kind === "album" ? lib.isAlbumSaved(library(), browseId)
    : kind === "playlist" ? lib.isPlaylistSaved(library(), browseId)
    : isArtist ? lib.isArtistFollowed(library(), browseId) : false;
  const saveBtn = (kind === "album" || kind === "playlist" || isArtist) && browseId
    ? `<button type="button" class="hero-pill hero-save${saved ? " is-saved" : ""}" data-action="save-page" aria-pressed="${saved}">${saved ? icon("check", 18) : ""}${saved ? (isArtist ? "Seguindo" : "Salvo") : (isArtist ? "Seguir" : "Salvar")}</button>`
    : "";
  const aboutBtn = description
    ? `<button type="button" class="hero-pill" data-action="about-page">Sobre</button>` : "";
  const actions = (actionsOverride ?? `
          ${(tracks?.length || isArtist) ? `
            ${heroPlayBtnHtml(browseId ? `${kind}:${browseId}` : "", title)}` : ""}
          ${saveBtn}
          ${aboutBtn}
          ${tracks?.length ? `
            <button type="button" class="hero-icon-btn" data-action="shuffle-all" aria-label="Aleatório" title="Aleatório">${icon("shuffle", 24)}</button>
            <button type="button" class="hero-icon-btn" data-action="radio-first" aria-label="Rádio" title="Rádio">${icon("radio", 24)}</button>` : ""}
          <button type="button" class="hero-icon-btn" data-action="share-page" aria-label="Compartilhar" title="Compartilhar">${icon("share-2", 22)}</button>`);
  // Herói arrastável como o próprio item (álbum/artista/música/
  // playlist do catálogo); playlist local e curtidas não arrastam.
  // Foto, título e área do herói arrastáveis de verdade: o atributo
  // vai nos três (agarrar a foto/título não depende do contêiner), a
  // imagem interna é draggable=false (senão o navegador arrasta a
  // imagem nativa) e o CSS tira seleção de texto/cursor grab.
  const dragPage = ["album", "artist", "track", "playlist"].includes(kind)
    ? ` draggable="true" data-drag-page="${esc(kind)}"` : "";
  // Artista: <img> de verdade, com reserva — se o tamanho largo
  // pedido (wideThumb) for recusado, cai para a URL original e
  // depois para a foto quadrada, em vez de herói vazio.
  const backdrop = heroImage
    ? isArtist
      ? `<img class="page-head-backdrop is-photo" src="${esc(wideThumb(heroImage))}" alt="" aria-hidden="true" draggable="false" data-hero-fallback="${esc(heroImage)}" data-hero-fallback-2="${esc(thumbnail)}" onerror="if(this.dataset.heroFallback&&this.src!==this.dataset.heroFallback){this.src=this.dataset.heroFallback;this.dataset.heroFallback=this.dataset.heroFallback2||''}else{this.remove()}">`
      : `<div class="page-head-backdrop is-blurred" aria-hidden="true" style="background-image:url(&quot;${esc(bigThumb(heroImage, 800))}&quot;)"></div>`
    : "";
  const cover = isArtist ? "" :
    `<div class="page-cover"${dragPage}>${coverOverride ?? coverHtml({ ...item, thumbnail, type: kind }, { big: true })}</div>`;
  return `<div class="page-head${isArtist ? " is-artist" : " is-cover"}${dragPage ? " is-draggable" : ""}${HERO_GRADIENT ? " is-gradient" : ""}" data-kind="${esc(kind)}"${dragPage}${heroImage ? ` data-cover="${esc(heroImage)}"` : ""}>
    <div class="page-head-hero"${dragPage}>
      ${backdrop}
      <div class="page-head-shade" aria-hidden="true"></div>
      <div class="page-head-inner">
        ${cover}
        <div class="page-head-text">
          <h1 class="head-title" tabindex="-1"${dragPage}>${esc(title)}</h1>
          ${!isArtist && artists ? `<p class="head-artist-row">${thumbnail ? `<img class="head-artist-avatar" src="${esc(bigThumb(thumbnail, 96))}" alt="" draggable="false"${imgFallbackAttrs([normalizeThumb(thumbnail)])}>` : ""}${artists}</p>` : ""}
          ${(metaOverride ?? metaParts).length ? `<p class="head-meta">${(metaOverride ?? metaParts).join('<span class="sep">•</span>')}</p>` : ""}
        </div>
      </div>
    </div>
    ${actions.trim() ? `<div class="page-head-actions"><div class="actions">${actions}</div></div>` : ""}
  </div>`;
}

// "Sobre": descrição completa fora do herói, em modal com foto, nome
// e audiência (fecha por X, Esc, clique fora e voltar — modal comum).
function openAboutModal() {
  const { item, header } = pageContext;
  const title = header?.title || item?.title || "";
  const description = (header?.description || "").trim();
  if (!description) return;
  const photo = header?.wideThumbnail || header?.thumbnail || item?.thumbnail || "";
  const audience = header?.audience || "";
  openModal("Sobre", `
    <div class="about-page">
      ${photo ? `<img class="about-page-photo" src="${esc(wideThumb(photo))}" alt="" draggable="false"${imgFallbackAttrs([normalizeThumb(photo)])}>` : ""}
      <h3>${esc(title)}</h3>
      ${audience ? `<p class="about-page-audience">${esc(audience)}</p>` : ""}
      ${description.split(/\n{2,}/).map((para) =>
        `<p class="about-page-description">${esc(para.trim()).replace(/\n/g, "<br>")}</p>`).join("")}
    </div>`);
}

async function renderBrowsePage(entry, force = false) {
  const { browseId, item } = entry;
  const kind = entry.kind;
  const params = entry.params || item?.params || "";
  if (force || !dataCache.get(params ? `browse:${browseId}:${params}` : `browse:${browseId}`)) {
    beginRender();
    view.innerHTML = pageLoadingHtml();
  }
  const data = await (params ? browseParamsData(browseId, params, {
    force,
    onRevalidate: () => { if (currentEntry() === entry) renderBrowsePage(entry); },
  }) : browseData(browseId, {
    force,
    onRevalidate: () => { if (currentEntry() === entry) renderBrowsePage(entry); },
  }));
  if (currentEntry() !== entry) return;
  const { header, sections } = data;
  const allTracks = (sections || []).flatMap((s) =>
    (s.items || []).filter((i) => i.videoId &&
      (i.type === "track" || i.type === "episode" || i.type === "song" || !i.type)));

  beginRender();
  pageContext = { tracks: allTracks, item, header };
  let body = "";
  if (kind === "discography" || kind === "category") {
    body = (sections || []).map((section) => sectionHtml(section, { grid: true })).join("");
  } else if (kind === "album" || kind === "playlist" || kind === "podcast") {
    // Lista numerada contínua + seções extras (outros álbuns etc.) em prateleiras.
    let number = 0;
    body = (sections || []).map((section) => {
      const list = section.items || [];
      if (list.length && list.every((i) => i.type === "track" || i.type === "episode")) {
        const rows = list.map((t) =>
          trackRowHtml(t, { number: ++number, keepBlocked: true })).join("");
        const head = section.title && number > list.length
          ? `<div class="section-head"><h2>${esc(section.title)}</h2></div>` : "";
        return `${head}<div class="rows">${rows}</div>`;
      }
      return sectionHtml(section);
    }).join("");
  } else {
    body = sectionsHtml(sections);
  }
  view.innerHTML = `
    ${pageHeadHtml({ kind, item, header, tracks: allTracks })}
    ${body || emptyHtml("Nada para mostrar", "Esta página não trouxe conteúdo agora.", "disc-3")}`;
  $(".head-title")?.focus({ preventScroll: true });
  applyHeadColor();
  // Sem isto, os artistas relacionados ("Os fãs também podem
  // gostar de") ficavam só no ícone genérico: era a única tela que
  // não disparava o carregamento das fotos.
  observeArtistPhotos();
}

// Fundo do cabeçalho/player: gradiente da cor dominante da capa
// (extraída no aparelho, com cache; sem cor, fica o neutro).
function applyHeadColor() {
  // PC: gradiente só com a flag ligada. Mobile (<1024px): o design
  // novo usa a cor dominante da capa descendo e dissolvendo no
  // preto, então extrai também — só pinta via CSS mobile.
  const mobile = window.matchMedia("(max-width: 1023px)").matches;
  if (!HERO_GRADIENT && !mobile) return;
  const head = $(".page-head[data-cover]");
  if (!head) return;
  extractCoverColor(head.dataset.cover).then((color) => {
    if (!color || !head.isConnected) return;
    // Só o gradiente ganha a cor dominante, normalizada para o
    // fundo (luminosidade limitada + alfa: cor clara não apaga o
    // texto); o play do herói é sempre o vermelho padrão #E60914.
    head.style.setProperty("--head-color", gradientColor(color).css);
  });
}

// ---------- Página da música ----------
async function renderTrackPage(item, force = false) {
  let data = null;
  let loadError = null;
  if (item.videoId) {
    if (force || !dataCache.get(`track2:${item.videoId}`)) {
      beginRender();
      view.innerHTML = pageLoadingHtml();
    }
    try {
      data = await trackData(item.videoId, {
        force,
        onRevalidate: () => {
          const e = currentEntry();
          if (e.kind === "track" && e.item?.videoId === item.videoId) renderTrackPage(item);
        },
      });
      if (data && !data.track) data = { ...data, track: item };
    } catch (err) {
      bugError("catalogo", "carregar a página da música falhou", err);
      loadError = err;
    }
  }
  const entry = currentEntry();
  if (entry.kind !== "track" || entry.item?.videoId !== item.videoId) return;

  const track = { ...item, ...(data?.track || {}) };
  if (!track.artists?.length && item.artists?.length) track.artists = item.artists;
  if (!track.album && item.album) track.album = item.album;
  const upNext = visible((data?.queue || []).filter((t) => t.videoId && t.videoId !== track.videoId));

  beginRender();
  pageContext = { tracks: [track, ...upNext], item: track, header: null };
  const trackIdx = reg(track);
  const metaParts = [];
  const artists = artistLinksHtml(track);
  if (artists) metaParts.push(artists);
  else if (track.subtitle) metaParts.push(`<span>${esc(cleanSubtitle(track))}</span>`);
  if (track.year) metaParts.push(`<span>${esc(track.year)}</span>`);
  if (track.durationText) metaParts.push(`<span>${esc(track.durationText)}</span>`);
  if (track.explicit) metaParts.push(`<span class="explicit-badge" title="Conteúdo explícito">E</span>`);

  view.innerHTML = `
    ${pageHeadHtml({
      kind: "track", item: track, header: null, tracks: null, metaOverride: metaParts,
      actionsOverride: `
            ${heroPlayBtnHtml(trackPlayKey(track), track.title, "track-play", trackIdx)}
            <button type="button" class="hero-icon-btn" data-action="track-next" data-idx="${trackIdx}" aria-label="Tocar a seguir" title="Tocar a seguir">${icon("list-plus", 24)}</button>
            <button type="button" class="hero-icon-btn" data-action="track-add" data-idx="${trackIdx}" aria-label="Adicionar à fila" title="Adicionar à fila">${icon("plus", 24)}</button>
            <button type="button" class="hero-icon-btn" data-action="track-radio" data-idx="${trackIdx}" aria-label="Rádio" title="Rádio">${icon("radio", 24)}</button>
            <button type="button" class="hero-icon-btn" data-action="track-lyrics" data-idx="${trackIdx}" aria-label="Letra" title="Letra">${icon("mic", 24)}</button>
            <button type="button" class="hero-icon-btn" data-action="share-page" aria-label="Compartilhar" title="Compartilhar">${icon("share-2", 22)}</button>`,
    })}
    ${upNext.length ? `
      <div class="section-head"><h2>A seguir</h2></div>
      <div class="rows">${upNext.slice(0, 20).map((t) => trackRowHtml(t)).join("")}</div>`
    : loadError ? errorHtml(loadError)
    : emptyHtml("Sem fila de rádio", "Não foi possível montar a fila a partir desta música agora.", "radio")}
    <div data-track-lazy="related"></div>
    <div data-track-lazy="credits"></div>`;
  $(".head-title")?.focus({ preventScroll: true });
  applyHeadColor();
  observeTrackLazy(track, data?.relatedBrowseId || "");
}

// Relacionadas e créditos da faixa: só buscam quando a seção entra
// na tela (1 requisição cada, com cache). Sem dado, a seção some.
let trackLazyObserver = null;
function observeTrackLazy(track, relatedBrowseId) {
  trackLazyObserver?.disconnect();
  const targets = $$("[data-track-lazy]");
  if (!targets.length || !("IntersectionObserver" in window)) return;
  trackLazyObserver = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      trackLazyObserver.unobserve(entry.target);
      loadTrackLazy(entry.target, track, relatedBrowseId);
    }
  }, { threshold: 0.01, rootMargin: "0px" });
  targets.forEach((el) => trackLazyObserver.observe(el));
}
async function loadTrackLazy(el, track, relatedBrowseId) {
  try {
    if (el.dataset.trackLazy === "related") {
      if (!relatedBrowseId) { el.remove(); return; }
      const data = await cachedFetch(dataCache, `related:${relatedBrowseId}`,
        TTL.browse, () => api.songRelated(relatedBrowseId));
      if (!el.isConnected) return;
      const sections = (data.sections || [])
        .map((sec) => ({ ...sec, items: visible(sec.items || []) }))
        .filter((sec) => sec.items.length);
      el.innerHTML = sections.length
        ? `<div class="section-head"><h2>Relacionadas</h2></div>${sectionsHtml(sections, { suppressTitle: /talvez você também goste|você também pode gostar/i })}`
        : "";
      updatePlayingRows();
      observeArtistPhotos();
    } else {
      const credits = await cachedFetch(dataCache, `credits:${track.videoId}`,
        TTL.browse, () => api.songCredits(track.videoId));
      if (!el.isConnected) return;
      el.innerHTML = credits?.length ? `
        <div class="section-head"><h2>Créditos</h2></div>
        <div class="credits-list">${credits.map((c) => `
          <div class="credits-row"><span>${esc(c.title)}</span><strong>${esc(c.names.join(", "))}</strong></div>`).join("")}
        </div>` : "";
    }
  } catch (error) {
    bugError("catalogo", "relacionadas/créditos da faixa falhou", error);
    if (el.isConnected) el.innerHTML = "";
  }
}


// ---------- Biblioteca local (sidebar, página, playlists, curtidas) ----------
// Sem "Tudo" (sem filtro já mostra tudo) e sem "Curtidas" (é a
// playlist padrão fixa no topo). Clicar no filtro ativo limpa.
const LIBRARY_FILTERS = [
  ["playlists", "Playlists"], ["albums", "Álbuns"], ["artists", "Artistas"],
];

function mosaicHtml(thumbnails, fallbackIcon) {
  const covers = (thumbnails || []).filter(Boolean);
  const tile = (src) =>
    `<img src="${esc(bigThumb(src, 320))}" alt="" loading="lazy" draggable="false"${imgFallbackAttrs([normalizeThumb(src)])}>`;
  if (covers.length >= 4) {
    return `<span class="playlist-collage">${covers.slice(0, 4).map(tile).join("")}</span>`;
  }
  if (covers.length >= 2) {
    return `<span class="playlist-collage is-partial">${covers.map(tile).join("")}</span>`;
  }
  if (covers.length === 1) return tile(covers[0]);
  return `<span class="cover-fallback">${icon(fallbackIcon, 26)}</span>`;
}

function libraryRowHtml(entry) {
  const dropKind = entry.kind === "playlist" ? ` data-drop="playlist:${esc(entry.id)}"`
    : entry.kind === "saved-playlist" ? ` data-drop="saved-playlist"`
    : entry.kind === "album" ? ` data-drop="album"`
    : entry.kind === "artist" ? ` data-drop="artist"`
    : entry.kind === "downloads" ? ` data-drop="downloads"`
    : ` data-drop="liked"`;
  const dragKind = entry.kind === "liked" || entry.kind === "downloads" ? "" : ` draggable="true" data-drag-library="${entry.kind}:${esc(entry.id)}"`;
  const playKey = libraryEntryPlayKey(entry);
  const isActive = isActivePlayKey(playKey);
  return `<div class="library-row${entry.kind === "artist" ? " is-artist" : ""}${entry.blocked ? " pref-unavailable" : ""}"${entry.blocked ? "" : dropKind + dragKind} data-library-kind="${entry.kind}" data-library-id="${esc(entry.id)}">
    <button type="button" class="library-row-main" data-drag-handle data-action="library-open" data-kind="${entry.kind}" data-id="${esc(entry.id)}"${entry.blocked ? ' disabled aria-disabled="true"' : ""}>
      <span class="library-cover${entry.kind === "artist" && !entry.thumbnail && pendingArtistPhotos.has(entry.id) ? " is-photo-loading" : ""}">${mosaicHtml(entry.thumbnails?.length ? entry.thumbnails : [entry.thumbnail].filter(Boolean),
        entry.kind === "liked" ? "heart" : entry.kind === "downloads" ? "download" : entry.kind === "artist" ? "user" : entry.kind === "album" ? "disc-3" : "list-music")}${entry.kind === "artist" && !entry.thumbnail && pendingArtistPhotos.has(entry.id) ? `<span class="sr-only" role="status">Buscando foto do artista…</span>` : ""}</span>
      <span class="library-row-text"><strong>${esc(entry.title)}</strong><span>${esc(entry.subtitle)}</span></span>
    </button>
    ${entry.blocked ? "" : `<button type="button" class="library-play${playBtnClass(isActive)}" data-action="library-play" data-kind="${entry.kind}" data-id="${esc(entry.id)}" data-title="${esc(entry.title)}"${playBtnAttrs(playKey, 20, entry.title)} aria-label="${esc(playBtnLabel(isActive, entry.title))}">${playBtnIconHtml(isActive, 20)}</button>`}
  </div>`;
}

function libraryFiltersHtml(current) {
  return LIBRARY_FILTERS.map(([value, label]) =>
    `<button type="button" class="chip${current === value ? " is-active" : ""}" data-action="library-filter" data-filter="${value}" aria-pressed="${current === value}">${label}</button>`).join("");
}

function renderSidebarLibrary() {
  const list = $("#sidebar-library-list");
  if (!list) return;
  const filter = lib.normalizeLibraryFilter(store.libraryFilter);
  $("#sidebar-filters").innerHTML = libraryFiltersHtml(filter);
  const entries = lib.libraryItems(library(), filter)
    .filter((e) => !isBlockedItem({ type: e.kind, browseId: e.id }));
  const downloadsRow = !filter || filter === "playlists"
    ? `<div data-downloads-row></div>` : "";
  list.innerHTML = downloadsRow + (entries.length
    ? entries.map(libraryRowHtml).join("")
    : `<p class="library-empty">Nada por aqui ainda.</p>`);
  paintDownloadsRows();
}

function renderLibraryPage() {
  beginRender();
  const filter = lib.normalizeLibraryFilter(store.libraryFilter);
  const entries = lib.libraryItems(library(), filter)
    .filter((e) => !isBlockedItem({ type: e.kind, browseId: e.id }));
  view.innerHTML = `
    <h1 data-library-header>Sua biblioteca</h1>
    <p class="page-subtitle">Playlists, álbuns salvos, artistas e curtidas — guardados neste aparelho.</p>
    <div class="actions">
      <button type="button" class="btn-primary" data-action="create-playlist">${icon("plus", 20)}Nova playlist</button>
    </div>
    <div class="chips" role="group" aria-label="Filtrar biblioteca">${libraryFiltersHtml(filter)}</div>
    <div class="library-page-list" data-drop="library">
      ${!filter || filter === "playlists" ? `<div data-downloads-row></div>` : ""}
      ${entries.length ? entries.map(libraryRowHtml).join("")
        : emptyHtml("Nada por aqui ainda",
            filter === "albums" ? "Nenhum álbum salvo ainda."
            : filter === "artists" ? "Nenhum artista seguido ainda."
            : "Crie uma playlist para começar.", "library")}
    </div>`;
  paintDownloadsRows();
}

function localPlaylistCover(playlist) {
  const thumbs = lib.mosaicCovers(playlist.tracks);
  if (thumbs.length >= 2) return mosaicHtml(thumbs, "list-music");
  if (thumbs.length) return `<img src="${esc(bigThumb(thumbs[0]))}" alt="" draggable="false"${imgFallbackAttrs([normalizeThumb(thumbs[0])])}>`;
  return `<span class="cover-fallback">${icon("list-music", 56)}</span>`;
}

// Playlist local e curtidas no mesmo sistema visual do herói de
// álbum/artista: mosaico, ações em pílulas e lista refinada, com busca
// e ordenação internas (só exibição; a ordem guardada não muda).
let collectionState = { key: "", query: "", sort: "original" };

function collectionTracks() {
  const entry = currentEntry();
  if (entry.kind === "liked") return library().liked;
  if (entry.kind === "downloads") return downloadedEntries.map((d) => d.track);
  if (entry.kind === "local-playlist") {
    return library().playlists.find((pl) => pl.id === entry.playlistId)?.tracks || [];
  }
  return [];
}

function paintCollectionList() {
  const box = $("#collection-list");
  if (!box) return;
  const all = collectionTracks();
  const shown = lib.sortTracks(lib.filterTracks(all, collectionState.query), collectionState.sort);
  pageContext.tracks = shown;
  const count = $("#collection-count");
  if (count) {
    count.textContent = collectionState.query
      ? `${shown.length} de ${all.length} ${all.length === 1 ? "música" : "músicas"}`
      : "";
  }
  box.innerHTML = shown.length
    ? `<div class="rows">${shown.map((t, i) => trackRowHtml(t, { number: i + 1, keepBlocked: true })).join("")}</div>`
    : emptyHtml("Nada encontrado",
        collectionState.query
          ? `Nenhuma música combina com “${collectionState.query}” aqui.`
          : "Esta lista ainda está vazia.",
        "search");
  updatePlayingRows();
}

function collectionToolbarHtml(total) {
  if (total < 2) return "";
  const sorts = [
    ["original", "Ordem da lista"], ["title", "Título"],
    ["artist", "Artista"], ["duration", "Duração"],
  ];
  return `<div class="collection-toolbar">
    <label class="collection-search">
      ${icon("search", 18)}
      <span class="sr-only">Buscar nesta lista</span>
      <input id="collection-filter" type="search" placeholder="Buscar nesta lista…"
        autocomplete="off" value="${esc(collectionState.query)}">
    </label>
    <label class="collection-sort">
      <span class="sr-only">Ordenar por</span>
      <select id="collection-sort" aria-label="Ordenar por">
        ${sorts.map(([value, label]) =>
          `<option value="${value}"${collectionState.sort === value ? " selected" : ""}>${label}</option>`).join("")}
      </select>
    </label>
    <span class="collection-count" id="collection-count" role="status"></span>
  </div>`;
}

function renderCollectionPage({ kind, title, tracks, cover, actions, emptyTitle, emptyMessage, emptyIcon }) {
  const key = kind === "liked" ? "liked" : kind === "downloads" ? "downloads" : `playlist:${currentEntry().playlistId}`;
  if (collectionState.key !== key) {
    collectionState = { key, query: "", sort: "original" };
  }
  view.innerHTML = `
    ${pageHeadHtml({
      kind,
      item: { type: kind, title, thumbnail: tracks[0]?.thumbnail || "" },
      header: null, tracks, coverOverride: cover, actionsOverride: actions,
    })}
    ${tracks.length ? `
      ${collectionToolbarHtml(tracks.length)}
      <div id="collection-list"></div>`
      : emptyHtml(emptyTitle, emptyMessage, emptyIcon)}`;
  paintCollectionList();
  $(".head-title")?.focus({ preventScroll: true });
  applyHeadColor();
}

function renderLocalPlaylistPage(playlistId) {
  const playlist = library().playlists.find((pl) => pl.id === playlistId);
  beginRender();
  if (!playlist) {
    view.innerHTML = emptyHtml("Playlist não encontrada", "Ela pode ter sido excluída.", "list-music");
    return;
  }
  pageContext = {
    tracks: playlist.tracks,
    item: { type: "local-playlist", id: playlist.id, title: playlist.name },
    header: null,
  };
  renderCollectionPage({
    kind: "local-playlist",
    title: playlist.name,
    tracks: playlist.tracks,
    cover: localPlaylistCover(playlist),
    actions: `
            ${playlist.tracks.length ? `
              ${heroPlayBtnHtml(`local-playlist:${playlist.id}`, playlist.name)}` : `
              <button type="button" class="hero-play" disabled aria-label="Tocar tudo (playlist vazia)" title="Playlist vazia">${icon("play", 26)}</button>`}
            <button type="button" class="hero-pill" data-action="rename-playlist" data-id="${esc(playlist.id)}">${icon("pencil", 18)}Renomear</button>
            ${playlist.tracks.length ? `
              <button type="button" class="hero-icon-btn" data-action="shuffle-all" aria-label="Aleatório" title="Aleatório">${icon("shuffle", 24)}</button>` : `
              <button type="button" class="hero-icon-btn" disabled aria-label="Aleatório (playlist vazia)" title="Playlist vazia">${icon("shuffle", 24)}</button>`}`,
    emptyTitle: "Playlist vazia",
    emptyMessage: "Arraste músicas para ela na biblioteca ou use “Adicionar à playlist” no menu de cada música.",
    emptyIcon: "list-music",
  });
}

const enrichingDurations = new Set();
async function enrichMissingDurations(tracks) {
  for (const track of tracks || []) {
    if (!track?.videoId || track.durationText || enrichingDurations.has(track.videoId)) continue;
    enrichingDurations.add(track.videoId);
    try {
      const page = await api.trackPage(track.videoId);
      const full = page?.track;
      if (full?.durationText) {
        track.durationText = full.durationText;
        if (!track.artists?.length && full.artists?.length) track.artists = full.artists;
        save();
        if (currentEntry().kind === "liked") renderLikedPage();
      }
    } catch { /* sem rede: fica sem duração por enquanto */ }
  }
}

function renderLikedPage() {
  beginRender();
  const tracks = library().liked;
  enrichMissingDurations(tracks);
  pageContext = { tracks, item: { type: "liked", title: "Músicas curtidas" }, header: null };
  renderCollectionPage({
    kind: "liked",
    title: "Músicas curtidas",
    tracks,
    cover: lib.mosaicCovers(tracks).length >= 2
      ? mosaicHtml(lib.mosaicCovers(tracks), "heart")
      : tracks[0]?.thumbnail
        ? `<img src="${esc(bigThumb(tracks[0].thumbnail))}" alt="" draggable="false"${imgFallbackAttrs([normalizeThumb(tracks[0].thumbnail), videoThumb(tracks[0].videoId)])}>`
        : `<span class="cover-fallback">${icon("heart", 56)}</span>`,
    actions: `
            ${tracks.length ? `
              ${heroPlayBtnHtml("liked", "Músicas curtidas")}
              <button type="button" class="hero-icon-btn" data-action="shuffle-all" aria-label="Aleatório" title="Aleatório">${icon("shuffle", 24)}</button>` : `
              <button type="button" class="hero-play" disabled aria-label="Tocar tudo (nenhuma curtida)" title="Nenhuma curtida ainda">${icon("play", 26)}</button>
              <button type="button" class="hero-icon-btn" disabled aria-label="Aleatório (nenhuma curtida)" title="Nenhuma curtida ainda">${icon("shuffle", 24)}</button>`}`,
    emptyTitle: "Nenhuma curtida ainda",
    emptyMessage: "Curta uma música pelo menu dela para ela aparecer aqui.",
    emptyIcon: "heart",
  });
}

async function renderDownloadsPage() {
  beginRender();
  await refreshDownloads();
  // Downloads antigos sem letra completam com rede, um a um, só
  // com a página Baixadas na tela.
  if (navigator.onLine !== false) {
    (async () => {
      for (const entry of downloadedEntries) {
        if (dl.downloadNeedsLyrics(entry)) {
          await completeDownloadLyrics(entry.track).catch(() => {});
        }
      }
    })();
  }
  const tracks = downloadedEntries.map((d) => d.track);
  pageContext = { tracks, item: { type: "downloads", title: "Baixadas" }, header: null };
  renderCollectionPage({
    kind: "downloads",
    title: "Baixadas",
    tracks,
    cover: lib.mosaicCovers(tracks).length >= 2
      ? mosaicHtml(lib.mosaicCovers(tracks), "download")
      : tracks[0]?.thumbnail
        ? `<img src="${esc(bigThumb(tracks[0].thumbnail))}" alt="" draggable="false"${imgFallbackAttrs([normalizeThumb(tracks[0].thumbnail), videoThumb(tracks[0].videoId)])}>`
        : `<span class="cover-fallback">${icon("download", 56)}</span>`,
    actions: `
            ${tracks.length ? `
              ${heroPlayBtnHtml("downloads", "Baixadas")}
              <button type="button" class="hero-icon-btn" data-action="shuffle-all" aria-label="Aleatório" title="Aleatório">${icon("shuffle", 24)}</button>` : `
              <button type="button" class="hero-play" disabled aria-label="Tocar tudo (nenhuma baixada)" title="Nenhuma baixada ainda">${icon("play", 26)}</button>
              <button type="button" class="hero-icon-btn" disabled aria-label="Aleatório (nenhuma baixada)" title="Nenhuma baixada ainda">${icon("shuffle", 24)}</button>`}`,
    emptyTitle: "Nenhuma música baixada",
    emptyMessage: "Use “Baixar” no menu de uma música, álbum ou playlist.",
    emptyIcon: "download",
  });
}

function renderBlockedPage() {
  beginRender();
  const blocked = library().blocked || { tracks: [], albums: [], artists: [] };
  const group = (title, kind, items) => items.length ? `
    <div class="section-head"><h2>${title}</h2></div>
    <div class="rows">${items.map((item) => `
      <div class="track-row is-blocked">
        <span class="queue-cover">${coverHtml(item)}</span>
        <div class="track-main">
          <span class="track-title"><span class="marquee-inner">${esc(item.title)}</span></span>
          ${kind === "track" ? trackSubHtml(item) : ""}
        </div>
        <button type="button" class="btn-ghost" data-action="unblock"
          data-kind="${kind}" data-id="${esc(kind === "track" ? item.videoId : item.browseId)}">Desbloquear</button>
      </div>`).join("")}
    </div>` : "";
  const total = blocked.tracks.length + blocked.albums.length + blocked.artists.length;
  view.innerHTML = `
    <h1>Bloqueados</h1>
    <p class="page-subtitle">Artistas, músicas e álbuns bloqueados somem das listas e são pulados na reprodução. Guardados só neste aparelho.</p>
    ${total ? `
      ${group("Artistas", "artist", blocked.artists)}
      ${group("Músicas", "track", blocked.tracks)}
      ${group("Álbuns", "album", blocked.albums)}`
    : emptyHtml("Nada bloqueado", "Bloqueie um artista, música ou álbum pelo menu dele (clique direito ou clique prolongado).", "ban")}`;
}


// ---------- Configurações e Discord ("Ouvindo agora") ----------
let settings = loadSettings(localStorage);
queueMicrotask(() => applyPrefs());
let discordStatus = "disconnected"; // connected | disconnected | unavailable | connecting
let discordConnectError = ""; // último erro de conexão, exibido na pill
let discordPresenceError = ""; // Discord recusou a presença (SET_ACTIVITY)
let discordStripExtras = false; // republicar sem capa/botão após recusa
let discordLastTrackKey = "";
let discordLastBugKey = "";
let discordExtrasTimer = null; // enriquecimento (capa/botão) adiado
let discordExtrasRejectedKey = ""; // faixa cujos extras já foram recusados
let discordLastSendWasExtras = false;
let discordLastSentKey = ""; // diagnóstico em Bugs, sem repetir
let discordLastAcceptedKey = "";
let discordPresenceAccepted = false; // Discord confirmou a presença
let discordSyncTimer = null;
let discordPausedSince = 0; // início da pausa atual (presença some após 1 min)
let discordPausedClearTimer = null;
let discordPausedClearedKey = ""; // faixa cuja presença já sumiu na pausa
let lastDiscordSentAt = 0;
// Diagnóstico visível na seção Discord: onde o caminho
// app -> ponte -> pipe -> Discord parou, com hora. Sem isto,
// "não exibe" não diz se nem conectou, não enviou, enviou e o
// Discord não confirmou, ou confirmou e limpou depois.
let discordDiagPipe = null;
let discordDiagLast = "nenhuma presença enviada ainda";
let discordBusyRetries = 0;
let discordLastFrameKey = ""; // frames do Discord já registrados
let discordReaderDeadKey = "";
function discordDiagTime(at = Date.now()) {
  const d = new Date(at);
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
function paintDiscordDiag() {
  const el = $("#discord-diag");
  if (!el) return;
  const transport = discordBridge()?.__discordTransport;
  const via = transport
    ? `, via ${transport.via === "ipc" ? "IPC" : "reserva HTTP"}` +
      (transport.error ? ` (IPC recusou: ${transport.error})` : "")
    : "";
  const pipe = discordDiagPipe != null
    ? ` no pipe discord-ipc-${discordDiagPipe}` : "";
  const estado = !discordAvailable() ? "sem ponte de computador"
    : discordStatus === "connected" ? `conectado${pipe}${via}`
    : discordStatus === "connecting" ? "conectando…"
    : `desconectado${via}`;
  el.textContent = `Diagnóstico: ${estado} · ${discordDiagLast}.`;
}
function noteDiscordNative(native) {
  if (!native) return;
  if (native.pipe != null) discordDiagPipe = native.pipe;
  // Frames recebidos do Discord (op/cmd/evt/nonce): mostra se a
  // resposta do SET_ACTIVITY chega. Só respostas e erros, uma
  // vez cada, para não inundar Bugs.
  for (const frame of native.frames || []) {
    if (frame.cmd !== "SET_ACTIVITY" && frame.evt !== "ERROR"
        && frame.op !== 2) continue;
    const key = `${frame.at}:${frame.cmd}:${frame.evt}:${frame.nonce}`;
    if (key === discordLastFrameKey) continue;
    discordLastFrameKey = key;
    reportBug("discord",
      `Discord respondeu: cmd=${frame.cmd} evt=${frame.evt} ` +
      `nonce=${frame.nonce}`, "info");
  }
  // Leitor do pipe morto com status conectado: a resposta nunca
  // seria vista. Registra uma vez por motivo.
  if (native.status === "connected" && native.readerAlive === false
      && native.readerNote
      && native.readerNote !== discordReaderDeadKey) {
    discordReaderDeadKey = native.readerNote;
    reportBug("discord",
      `leitor do pipe do Discord parou: ${native.readerNote}`);
  }
  if (native.status === "connected") {
    noteDiscordPresenceError(native.error);
    noteDiscordPresence(native.presence);
  }
  paintDiscordDiag();
}
// Presença só no aplicativo de PC, pelo IPC local com o Discord
// aberto no computador. No site não funciona nem com o Discord
// aberto na mesma máquina: o canal WebSocket local é depreciado e
// o Discord recusa a conexão vinda do navegador (testado em
// 2026-12-25, todas as portas 6463–6472 recusaram). No celular,
// o Discord de lá não expõe esse canal, e token da conta /
// automação de conta de usuário não é caminho legítimo. A seção
// explica isso com mensagem própria para site e para mobile, sem
// fingir conectado.
const discordBridge = () => window.muuxDesktop?.discordConnect ? window.muuxDesktop : null;
const discordUnavailableText = () => window.Capacitor
  ? "Disponível apenas no PC."
  : "Disponível apenas no app para PC.";
const discordAvailable = () => Boolean(discordBridge());
let discordUserDisconnected = false; // Desconectar não religa sozinho
localStorage.removeItem("muux-discord-session"); // sessão antiga do mobile

function persistSettings() {
  settings = normalizeSettings(settings);
  saveSettings(localStorage, settings);
}

// ---------- Economia de dados + cache ----------
// Detecção: plugin Android (tipo real da rede) quando houver,
// senão navigator.connection (type/effectiveType/saveData).
// Automática liga em dados móveis e desliga no Wi-Fi, com aviso
// na tela; manual só o usuário liga/desliga.
async function readConnectionInfo() {
  const info = { online: navigator.onLine !== false };
  const conn = navigator.connection;
  if (conn) {
    info.type = conn.type || "";
    info.effectiveType = conn.effectiveType || "";
    info.saveData = Boolean(conn.saveData);
  }
  try {
    const plugin = globalThis.Capacitor?.Plugins?.MuuxLogin;
    if (plugin?.networkType) {
      const native = await plugin.networkType();
      if (native?.type) info.type = native.type;
      if (typeof native?.metered === "boolean") info.metered = native.metered;
      if (typeof native?.connected === "boolean") info.online = native.connected;
    }
  } catch { /* sem plugin: vale o navigator.connection */ }
  return info;
}
async function refreshDataSaver({ announce = true } = {}) {
  const previous = dataSaverState;
  const connection = await readConnectionInfo();
  dataSaverState = resolveDataSaver({
    manual: Boolean(settings.prefs.dataSaverManual), connection,
  });
  const notice = announce ? dataSaverNotice(previous, dataSaverState) : null;
  if (notice === "enabled-auto") {
    toast("Dados móveis: economia de dados ativada.");
    cancelPendingCache();
  } else if (notice === "disabled-auto") {
    toast("Wi-Fi: economia de dados desativada.");
  }
  // Economia desligada com música tocando: a janela de pré-carga
  // volta a buscar pela rede (em economia só entra arquivo local).
  if (previous.active && !dataSaverState.active && isPlaying()) {
    schedulePrefetchWindow();
  }
  paintDataSaverSettings();
  return dataSaverState;
}
let netBannerTimer;
function netBanner(message) {
  const el = $("#net-banner");
  if (!el) return;
  el.hidden = false;
  el.textContent = message;
  requestAnimationFrame(() => el.classList.add("is-show"));
  clearTimeout(netBannerTimer);
  netBannerTimer = setTimeout(() => {
    el.classList.remove("is-show");
    setTimeout(() => { el.hidden = true; }, 300);
  }, 3200);
}
let wasOnline = navigator.onLine !== false;
function watchConnection() {
  const conn = navigator.connection;
  conn?.addEventListener?.("change", () => refreshDataSaver());
  window.addEventListener("online", () => {
    refreshDataSaver();
    if (!wasOnline) netBanner("Conexão retomada.");
    wasOnline = true;
  });
  window.addEventListener("offline", () => {
    refreshDataSaver();
    wasOnline = false;
    netBanner("Você está offline.");
  });
  if (!wasOnline) netBanner("Você está offline.");
  // Android nem sempre dispara change no WebView: confere ao
  // voltar para o app.
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) refreshDataSaver();
  });
}
queueMicrotask(() => { watchConnection(); refreshDataSaver(); });
// Splash: só o ícone infinito, animação simples e curta.
{
  const splash = document.querySelector("#splash");
  if (splash) {
    const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    setTimeout(() => {
      splash.classList.add("is-done");
      setTimeout(() => splash.remove(), reduced ? 0 : 400);
    }, reduced ? 300 : 1400);
  }
}
function discordTrack() {
  const track = currentTrack();
  if (!track) return null;
  return {
    title: track.title,
    artists: track.artists,
    artist: artistNames(track),
    album: track.album?.name || "",
    thumbnail: track.thumbnail ? bigThumb(track.thumbnail, 512) : "",
  };
}
// Publica (ou limpa) a presença no Discord desktop. O limitador
// central (discord-rate.js) respeita o rate limit; ocultar/desconectar limpa na hora (immediate).
// Ordem provada no Discord real: primeiro o payload mínimo
// (nome/tipo/details/state/timestamps — o que o diagnóstico exibiu
// no perfil), só depois capa/botão enriquecem. Extra recusado nunca
// derruba a presença já exibida: volta o mínimo e não tenta de novo
// na mesma faixa.
function discordPresenceLabel(activity) {
  if (!activity) return "";
  return [activity.details, activity.state].filter(Boolean).join(" — ");
}
// Limitador central: teto abaixo do limite do Discord
// (~5 atualizações/20s), coalescência de rajadas e nada de
// republicar payload igual. Todo SET_ACTIVITY passa por aqui.
const discordRateGate = createDiscordRateGate({
  onSend: (activity, opts) => doSendDiscordActivity(activity, opts),
});
function sendDiscordActivity(activity, { extras = false } = {}) {
  const outcome = discordRateGate.offer(activity, { extras });
  if (outcome === "aguardando") {
    discordDiagLast =
      "presença aguardando o limite de atualizações do Discord";
    paintDiscordDiag();
  }
  return outcome;
}
function doSendDiscordActivity(activity, { extras = false } = {}) {
  const bridge = discordBridge();
  if (!bridge) return;
  lastDiscordSentAt = Date.now();
  discordLastSendWasExtras = extras;
  const label = discordPresenceLabel(activity);
  const sentKey = activity ? `${extras ? "extras" : "essencial"}:${label}` : "limpa";
  if (sentKey !== discordLastSentKey) {
    discordLastSentKey = sentKey;
    reportBug("discord", activity
      ? `Presença enviada ao Discord${extras ? " (com capa/botão)" : ""}: ${label}`
      : "Presença limpa no Discord (pausado, oculto ou sem faixa).", "info");
  }
  if (!activity) discordPresenceAccepted = false;
  discordDiagLast = activity
    ? `presença enviada às ${discordDiagTime()}, aguardando confirmação: ${label}`
    : `presença limpa às ${discordDiagTime()}`;
  paintDiscordDiag();
  let sendSettled = false;
  setTimeout(() => {
    if (sendSettled) return;
    discordDiagLast =
      `envio sem retorno do processo nativo desde ${discordDiagTime()}: ${label}`;
    paintDiscordDiag();
    reportBug("discord",
      `envio da presença sem retorno do processo nativo: ${label}`);
  }, 6000);
  bridge.discordSetActivity(activity).then((result) => {
    sendSettled = true;
    if (result?.ok) { discordBusyRetries = 0; paintDiscordDiag(); return; }
    if (result?.code === "DISCORD_WRITE_BUSY") {
      // Escrita anterior presa no pipe: esta NÃO foi enviada.
      // Tenta de novo algumas vezes em vez de sumir em silêncio.
      discordDiagLast =
        `presença não enviada às ${discordDiagTime()} (escrita anterior ocupada)`;
      paintDiscordDiag();
      if (activity && discordBusyRetries < 5) {
        discordBusyRetries += 1;
        setTimeout(() => scheduleDiscordSync(true), 1200);
      }
      return;
    }
    discordDiagLast =
      `falha ao enviar presença às ${discordDiagTime()}: ` +
      `${result?.code || "erro"} ${result?.message || ""}`.trim();
    paintDiscordDiag();
    // Pipe morreu sem evento chegar (origem remota do Tauri):
    // o status não pode continuar "Conectado".
    if (result && result.ok === false && discordStatus === "connected") {
      discordStatus = "disconnected";
      discordPresenceAccepted = false;
      paintDiscordStatus();
    }
  }).catch((error) => {
    sendSettled = true;
    discordDiagLast =
      `falha ao enviar presença às ${discordDiagTime()}: ` +
      `${error?.message || error}`;
    paintDiscordDiag();
    bugError("discord", "publicar a presença falhou", error);
  });
}
function scheduleDiscordSync(immediate = false) {
  const bridge = discordBridge();
  if (!bridge || discordStatus !== "connected") {
    if (bridge && settings.discord.enabled) {
      discordDiagLast =
        `nada enviado: ${discordStatus === "connecting" ? "ainda conectando" : "não conectado"}`;
      paintDiscordDiag();
    }
    return;
  }
  clearTimeout(discordSyncTimer);
  clearTimeout(discordExtrasTimer);
  const send = () => {
    const track = discordTrack();
    const trackKey = track ? `${track.title}|${track.artist}` : "";
    const mesmaFaixa = Boolean(trackKey) && trackKey === discordLastTrackKey;
    if (!mesmaFaixa) {
      discordLastTrackKey = trackKey;
      discordStripExtras = false; // faixa nova tenta enriquecer de novo
    }
    // Pausado por 1 minuto: a presença some do Discord e só
    // volta quando a reprodução retomar (melhoria nº 4). Vale
    // mesmo com "mostrar quando pausado" ligado — antes de 1 min
    // a presença pausada continua aparecendo normalmente.
    if (isPlaying()) {
      discordPausedSince = 0;
      discordPausedClearedKey = "";
      clearTimeout(discordPausedClearTimer);
      discordPausedClearTimer = null;
    } else if (track && settings.discord.enabled) {
      if (discordPausedClearedKey === trackKey) {
        discordDiagLast = "nada exibido (pausado há mais de 1 min), presença limpa";
        sendDiscordActivity(null);
        return;
      }
      if (!discordPausedSince) {
        discordPausedSince = Date.now();
        clearTimeout(discordPausedClearTimer);
        discordPausedClearTimer = setTimeout(() => {
          discordPausedClearTimer = null;
          if (isPlaying() || discordStatus !== "connected") return;
          const now = discordTrack();
          const nowKey = now ? `${now.title}|${now.artist}` : "";
          if (!nowKey || nowKey !== trackKey) return;
          discordPausedClearedKey = trackKey;
          scheduleDiscordSync(true);
        }, 60000);
      }
    } else {
      discordPausedSince = 0;
      clearTimeout(discordPausedClearTimer);
      discordPausedClearTimer = null;
    }
    ensureDiscordListenRoom();
    const activity = buildDiscordActivity(settings, track, {
      playing: isPlaying(),
      positionSec: engineTime(),
      durationSec: engineDuration(),
      nowMs: Date.now(),
      listenCode: listenClient?.room || "",
    });
    if (!activity) {
      const motivo = !settings.discord.enabled ? "mostrar desligado"
        : !track ? "sem faixa" : "pausado";
      discordDiagLast = `nada exibido (${motivo}), presença limpa`;
      sendDiscordActivity(null);
      return;
    }
    // Mesma faixa já publicada: republica direto com capa/botão.
    // Voltar ao essencial sem imagem a cada pausa/play/seek fazia
    // a capa trocar pelo ícone do app até o enriquecimento voltar.
    // Faixa nova continua essencial primeiro, capa depois.
    if (mesmaFaixa && !discordStripExtras
        && discordActivityTemExtras(activity)
        && discordExtrasRejectedKey !== trackKey) {
      sendDiscordActivity(activity, { extras: true });
      return;
    }
    // Mínimo provado primeiro — é o que garante exibição.
    sendDiscordActivity(discordActivityEssencial(activity));
    // Capa/botão só depois, e nunca se já foram recusados nesta
    // faixa ou se uma recusa anterior pediu o essencial.
    if (!discordStripExtras && discordActivityTemExtras(activity)
        && discordExtrasRejectedKey !== trackKey) {
      discordExtrasTimer = setTimeout(() => {
        if (discordStatus !== "connected" || discordPresenceError) return;
        const now = discordTrack();
        const nowKey = now ? `${now.title}|${now.artist}` : "";
        if (nowKey !== trackKey) return; // faixa trocou: sync novo cuida
        const fresh = buildDiscordActivity(settings, now, {
          playing: isPlaying(),
          positionSec: engineTime(),
          durationSec: engineDuration(),
          nowMs: Date.now(),
          listenCode: listenClient?.room || "",
        });
        if (fresh && discordActivityTemExtras(fresh)) {
          // Só enriquece depois que o essencial saiu de verdade;
          // se ele ainda aguarda o limitador, tenta de novo depois
          // em vez de furar a ordem essencial -> capa/botão.
          const essencialSaiu = discordLastSentKey ===
            `essencial:${discordPresenceLabel(fresh)}`;
          if (essencialSaiu) {
            sendDiscordActivity(fresh, { extras: true });
          } else {
            discordExtrasTimer = setTimeout(() => {
              if (discordStatus === "connected" && !discordPresenceError) {
                scheduleDiscordSync(true);
              }
            }, DISCORD_MIN_INTERVAL_MS);
          }
        }
      }, 4000);
    }
  };
  const wait = immediate ? 0 : Math.max(0, DISCORD_MIN_INTERVAL_MS - (Date.now() - lastDiscordSentAt));
  discordSyncTimer = setTimeout(send, wait);
}
let discordConnecting = false;
// Reconexão automática com espera crescente: 15s, 30s, 60s (teto).
// Discord fechado por horas não vira tentativa a cada 15s para
// sempre; abrir o Discord depois reconecta em no máximo 1 min.
let discordReconnectFailures = 0;
let discordNextReconnectAt = 0;
async function connectDiscord({ quiet = false } = {}) {
  if (discordConnecting) return;
  const bridge = discordBridge();
  if (!bridge) { discordStatus = "unavailable"; paintDiscordStatus(); return; }
  if (!quiet) discordUserDisconnected = false;
  discordConnecting = true;
  discordStatus = "connecting";
  paintDiscordStatus();
  // Uma tentativa por vez: a reconexão automática de 15s já
  // cobre a próxima; repetir aqui só empilhava espera.
  discordDiagLast = `conectando desde ${discordDiagTime()}`;
  paintDiscordDiag();
  // Prazo no frontend também: se a ponte nunca responder, o
  // estado não pode ficar "Conectando…" para sempre — a
  // reconexão de 15s só age a partir de "desconectado".
  const result = await Promise.race([
    bridge.discordConnect(),
    new Promise((_, reject) => setTimeout(
      () => reject(new Error("tempo esgotado ao conectar")), 7000)),
  ]).catch((error) => {
    bugError("discord", "conectar ao Discord falhou", error);
    discordDiagLast =
      `conexão falhou às ${discordDiagTime()}: ${error?.message || error}`;
    return null;
  });
  if (result?.pipe != null) discordDiagPipe = result.pipe;
  if (result?.ok && result?.status === "connected") {
    discordReconnectFailures = 0;
    discordNextReconnectAt = 0;
    discordStatus = "connected";
    discordConnectError = "";
    discordPresenceError = "";
    // Conectar implica mostrar: sem isto, quem só apertava Conectar
    // (sem ligar o interruptor) nunca exibia nada — enabled nascia
    // desligado e a activity ia sempre null.
    if (!settings.discord.enabled) {
      settings.discord.enabled = true;
      persistSettings();
      $("#discord-enabled")?.setAttribute("aria-checked", "true");
      paintDiscordPreview();
    }
    if (!quiet) toast("Discord conectado.");
    scheduleDiscordSync(true);
  } else if (quiet) {
    discordReconnectFailures += 1;
    discordNextReconnectAt = Date.now() +
      Math.min(60000, 15000 * 2 ** (discordReconnectFailures - 1));
    discordStatus = "disconnected";
    if (result) {
      discordDiagLast =
        `conexão falhou às ${discordDiagTime()}: ${result.code || "sem resposta"}`;
    }
  } else {
    discordStatus = "disconnected";
    reportBug("discord", result?.code === "DISCORD_NOT_RUNNING"
      ? "Discord de desktop não encontrado ao conectar"
      : "não foi possível conectar ao Discord");
    discordConnectError = result?.code === "DISCORD_NOT_RUNNING"
      ? "Discord não encontrado"
      : "Não conectou";
    toast(result?.code === "DISCORD_NOT_RUNNING"
      ? "Discord não encontrado — abra o aplicativo do Discord neste computador (não é o navegador) e aperte Conectar de novo. Não abre janela de login."
      : "Não foi possível conectar ao Discord. Confira se o aplicativo do Discord está aberto neste computador.");
  }
  discordConnecting = false;
  paintDiscordStatus();
}
async function disconnectDiscord() {
  discordUserDisconnected = true;
  const bridge = discordBridge();
  clearTimeout(discordSyncTimer);
  clearTimeout(discordExtrasTimer);
  discordRateGate.reset();
  discordRateGate.noteExternalSend(null);
  discordPresenceAccepted = false;
  discordLastTrackKey = ""; // reconectar volta ao essencial primeiro
  try { await bridge?.discordSetActivity(null); } catch { /* já caiu */ }
  try { await bridge?.discordDisconnect(); } catch { /* já caiu */ }
  localStorage.removeItem("muux-discord-session");
  discordStatus = discordAvailable() ? "disconnected" : "unavailable";
  paintDiscordStatus();
}
// Erro de presença vindo do processo nativo (evt ERROR do Discord
// em resposta ao SET_ACTIVITY): vira pill + registro em Bugs, uma
// vez por erro distinto, e dispara a republicação simplificada.
function noteDiscordPresenceError(error) {
  if (!error) {
    if (discordPresenceError) {
      discordPresenceError = "";
      paintDiscordStatus();
    }
    return;
  }
  const message = String(error.message || "Discord recusou a presença");
  discordPresenceError = "Presença recusada pelo Discord";
  discordDiagLast = `presença recusada pelo Discord às ${discordDiagTime()}: ${message}`;
  paintDiscordDiag();
  const bugKey = `${error.code || ""}:${message}`;
  if (bugKey !== discordLastBugKey) {
    discordLastBugKey = bugKey;
    reportBug("discord", `Discord recusou a presença: ${message}`);
  }
  paintDiscordStatus();
  // Recusa do enriquecimento: volta o mínimo provado e não tenta
  // capa/botão de novo nesta faixa. Recusa do próprio mínimo não
  // republica em loop — pill e Bugs já mostram o erro exato.
  if (discordLastSendWasExtras && discordStatus === "connected"
      && discordExtrasRejectedKey !== discordLastTrackKey) {
    // Espera antes de republicar: recusa não vira insistência.
    discordRateGate.backoff(DISCORD_MIN_INTERVAL_MS);
    discordStripExtras = true;
    discordExtrasRejectedKey = discordLastTrackKey;
    scheduleDiscordSync(true);
  }
}
// Diagnóstico da última presença (processo nativo): enviada,
// aceita ou recusada pelo Discord, em Configurações → Bugs.
function noteDiscordPresence(presence) {
  if (!presence || presence.result !== "aceita") return;
  const label = [presence.details, presence.state].filter(Boolean).join(" — ");
  discordPresenceAccepted = true;
  discordDiagLast =
    `presença aceita pelo Discord às ${discordDiagTime(presence.at || Date.now())}: ${label}`;
  paintDiscordDiag();
  const key = `${label}:${presence.extras ? "extras" : "essencial"}`;
  if (key !== discordLastAcceptedKey) {
    discordLastAcceptedKey = key;
    reportBug("discord",
      `Discord aceitou a presença${presence.extras ? " (com capa/botão)" : ""}: ${label}`,
      "info");
  }
  paintDiscordStatus();
}
function paintDiscordStatus() {
  paintDiscordDiag();
  const el = $("#discord-status");
  if (!el) return;
  const bridge = discordBridge();
  const label = !discordAvailable() ? discordUnavailableText().replace(/\.$/, "")
    : discordStatus === "connected" && discordPresenceError
      ? discordPresenceError
    : discordStatus === "connected" && discordPresenceAccepted
      ? "Exibindo no Discord"
    : discordStatus === "connected" ? "Conectado"
    : discordStatus === "connecting" ? "Conectando…"
    : discordConnectError || "Desconectado";
  el.textContent = label;
  $("#discord-status-pill")?.classList.toggle("is-on",
    discordStatus === "connected" && !discordPresenceError);
  const btn = $("#discord-connect");
  if (btn) {
    btn.textContent = discordStatus === "connected" ? "Desconectar" : "Conectar";
    btn.classList.toggle("is-disconnect", discordStatus === "connected");
    btn.disabled = !discordAvailable() || discordStatus === "connecting";
  }
}
function discordPreviewHtml() {
  const d = settings.discord;
  const track = discordTrack() || {
    title: "Nome da música", artist: "Nome do artista", album: "Nome do álbum",
    thumbnail: "", example: true,
  };
  const line1 = renderTemplate(d.detailsTemplate, track) || track.title;
  const line2 = renderTemplate(d.stateTemplate, track);
  const duration = currentTrack() ? engineDuration() : 114;
  const position = currentTrack() ? engineTime() : 9;
  const pct = duration > 0 ? Math.min(100, (position / duration) * 100) : 0;
  return `
    <div class="discord-card" aria-label="Prévia de como aparece no Discord">
      <p class="discord-card-head">Ouvindo agora</p>
      <div class="discord-card-body">
        ${d.showCover
          ? (track.thumbnail
            ? `<img class="discord-cover" src="${esc(bigThumb(track.thumbnail, 96))}" alt="" draggable="false"${imgFallbackAttrs([normalizeThumb(track.thumbnail), videoThumb(track.videoId)])}>`
            : `<span class="discord-cover cover-fallback">${icon("music-2", 28)}</span>`)
          : ""}
        <div class="discord-card-text">
          <strong>${esc(line1)}</strong>
          ${line2 ? `<span>${esc(line2)}</span>` : ""}
          ${d.showTimestamps ? `
          <div class="discord-progress">
            <span>${fmt(position)}</span>
            <span class="discord-bar"><span style="width:${pct.toFixed(1)}%"></span></span>
            <span>${fmt(duration)}</span>
          </div>` : ""}
          ${d.buttonLabel && d.buttonUrl ? `<span class="discord-button">${esc(d.buttonLabel)}</span>` : ""}
        </div>
      </div>
      ${track.example ? `<p class="muted discord-example">Exemplo — toque uma música para ver a prévia real.</p>` : ""}
      ${!d.enabled ? `<p class="muted discord-example">Oculto: nada é exibido no Discord.</p>`
        : discordAvailable() && discordStatus !== "connected"
          ? `<p class="muted discord-example">Ainda não conectado ao Discord: nada é exibido por enquanto.</p>`
        : !track.example && !isPlaying() && !d.showWhenPaused
          ? `<p class="muted discord-example">Pausado: nada é exibido no Discord. Dê play ou ative “Continuar mostrando quando pausado”.</p>`
        : ""}
    </div>`;
}
function paintDiscordPreview() {
  const el = $("#discord-preview");
  if (el) el.innerHTML = discordPreviewHtml();
}

function applyPrefs() {
  const p = settings.prefs || {};
  document.body.classList.toggle("pref-no-gradient", p.coverGradient === false);
  document.body.classList.toggle("pref-mini-neutral", p.miniplayerColor === false);
  document.body.classList.toggle("pref-no-anim", p.playerAnimations === false);
  document.body.classList.toggle("pref-no-lyric-preview", p.lyricsPreview === false);
  document.body.dataset.lyricsSize = p.lyricsSize || "normal";
  document.body.dataset.textSize = p.textSize || "normal";
  document.body.classList.toggle("a11y-contrast", p.highContrast === true);
  document.body.classList.toggle("a11y-reduce-motion", p.reduceMotion === true);
  document.body.classList.toggle("a11y-large-targets", p.largeTargets === true);
  document.body.classList.toggle("a11y-visible-focus", p.visibleFocus === true);
  document.body.classList.toggle("a11y-reduce-transparency", p.reduceTransparency === true);
  document.body.classList.toggle("pref-hide-explicit", p.showExplicitBadge === false);
  document.body.classList.toggle("pref-compact-lists", p.compactLists === true);
  refreshWakeLock();
}

// Aviso do aparelho ao trocar de música (só com permissão dada).
function notifyTrack(track) {
  if (!settings.prefs.trackNotifications || !track) return;
  try {
    if (typeof Notification === "undefined" ||
        Notification.permission !== "granted") return;
    new Notification(track.title || "Muux", {
      body: artistNames(track), icon: track.thumbnail || undefined,
      tag: "muux-now-playing", silent: true,
    });
  } catch { /* plataforma sem notificação */ }
}

// Manter a tela acesa enquanto toca (Wake Lock, onde houver).
let wakeLockSentinel = null;
async function refreshWakeLock() {
  try {
    const want = Boolean(settings.prefs.keepScreenOn && isPlaying() &&
      document.visibilityState === "visible" && navigator.wakeLock);
    if (want && !wakeLockSentinel) {
      wakeLockSentinel = await navigator.wakeLock.request("screen");
      wakeLockSentinel.addEventListener?.("release", () => {
        wakeLockSentinel = null;
      });
    } else if (!want && wakeLockSentinel) {
      const sentinel = wakeLockSentinel;
      wakeLockSentinel = null;
      await sentinel.release();
    }
  } catch { wakeLockSentinel = null; }
}
document.addEventListener("visibilitychange", () => refreshWakeLock());
let settingsSection = "main";
// Foto de perfil dos artistas da home: busca só quando o card
// entra na tela (1 requisição por artista, cache de 6h do browse).
// Foto só entra se o cabeçalho for DESTE artista: colaboradores
// distintos podem apontar para o mesmo browse/capa, e era isso que
// repetia a mesma imagem em vários cantores ao paginar a prateleira.
// Nome divergente ou mesma foto já usada por outro artista = genérico.
const artistPhotoClaims = new Map(); // foto normalizada -> { id, el, generic }
const normArtistName = (v) => String(v || "").trim().toLowerCase()
  .normalize("NFD").replace(/[\u0300-\u036f]/g, "");
const sameArtistName = (a, b) => {
  const x = normArtistName(a); const y = normArtistName(b);
  return Boolean(x && y && (x === y || x.includes(y) || y.includes(x)));
};
function observeArtistPhotos() {
  const els = $$("[data-artist-photo]:not([data-artist-photo-seen])", view);
  if (!els.length) return;
  const io = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      io.unobserve(entry.target);
      const el = entry.target;
      const id = el.dataset.artistPhoto;
      const name = el.dataset.artistName || "";
      browseData(id, { priority: 2 }).then((data) => {
        if (!el.isConnected) return;
        el.classList.remove("is-photo-loading");
        const photo = data?.header?.thumbnail;
        // Cabeçalho de outro nome: a foto não é deste artista.
        if (!photo || !sameArtistName(name, data?.header?.title)) return;
        const key = photo.split("=")[0];
        const claim = artistPhotoClaims.get(key);
        if (claim && claim.id !== id) {
          // Mesma foto em artista distinto: dado errado, os dois
          // voltam ao genérico — nunca foto de outro.
          if (claim.el?.isConnected) {
            const btn = claim.el.querySelector("button");
            if (btn) btn.innerHTML = claim.generic;
            else claim.el.innerHTML = claim.generic;
          }
          artistPhotoClaims.set(key, { id: "", el: null, generic: "" });
          return;
        }
        const btn = el.querySelector("button");
        const generic = btn ? btn.innerHTML : el.innerHTML;
        artistPhotoClaims.set(key, { id, el, generic });
        const img = `<img src="${esc(bigThumb(photo, 320))}" alt="" loading="lazy" draggable="false"${imgFallbackAttrs([normalizeThumb(photo)])}>`;
        if (btn) btn.innerHTML = img; else el.innerHTML = img;
      }).catch(() => el.classList.remove("is-photo-loading"));
    }
  }, { rootMargin: "0px" });
  els.forEach((el) => { el.dataset.artistPhotoSeen = "1"; io.observe(el); });
}

// ---------- Importar playlists + downloads offline ----------
// Login Spotify/YouTube em WebView oficial (Android/desktop),
// sessão só neste aparelho. Na web não há como abrir a
// página oficial e ler a sessão — a interface diz isso.
const importState = { provider: null, playlists: [], busy: false };
const sessionKey = (provider) => `muux-import-${provider}`;
const getSession = (provider) => localStorage.getItem(sessionKey(provider)) || "";
const setSession = (provider, cookie) =>
  cookie ? localStorage.setItem(sessionKey(provider), cookie)
    : localStorage.removeItem(sessionKey(provider));

function importBridge() {
  if (globalThis.muuxDesktop?.importLogin) {
    return {
      login: (p) => globalThis.muuxDesktop.importLogin(p),
      logout: (p) => globalThis.muuxDesktop.importLogout(p),
    };
  }
  const plugin = globalThis.Capacitor?.Plugins?.MuuxLogin;
  if (plugin?.login) {
    return {
      login: async (p) => ({ ok: true, cookie: (await plugin.login({ provider: p })).cookie }),
      logout: (p) => plugin.logout({ provider: p }),
    };
  }
  return null;
}

async function importFetchJson(request) {
  if (globalThis.muuxDesktop?.importFetch) {
    return globalThis.muuxDesktop.importFetch(request);
  }
  const http = globalThis.Capacitor?.Plugins?.CapacitorHttp;
  if (http?.request) {
    const response = await http.request({
      url: request.url, method: request.method || "GET",
      headers: request.headers || {},
      data: request.body ? JSON.parse(request.body) : undefined,
    });
    return {
      status: response.status,
      data: typeof response.data === "string"
        ? JSON.parse(response.data || "null") : response.data,
    };
  }
  const response = await fetch(request.url, {
    method: request.method || "GET", headers: request.headers || {},
    body: request.body || undefined,
  });
  return { status: response.status, data: await response.json().catch(() => null) };
}

async function importFetchText(url) {
  if (globalThis.muuxDesktop?.importFetch) {
    const res = await globalThis.muuxDesktop.importFetch({ url, method: "GET", headers: {} });
    if (res?.status >= 400) throw new Error(`HTTP ${res.status}`);
    return typeof res?.data === "string" ? res.data : JSON.stringify(res?.data || "");
  }
  const http = globalThis.Capacitor?.Plugins?.CapacitorHttp;
  if (http?.request) {
    const response = await http.request({ url, method: "GET", headers: {} });
    if (response.status >= 400) throw new Error(`HTTP ${response.status}`);
    return typeof response.data === "string" ? response.data : JSON.stringify(response.data || "");
  }
  const response = await fetch(url);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.text();
}


function importProgressHtml(name, done, total, matched, missing = 0) {
  const pct = total ? Math.round((done / total) * 100) : 0;
  return `<div class="import-progress" role="status">
    <div class="import-progress-head"><strong>${esc(name)}</strong><span>${pct}%</span></div>
    <div class="import-bar"><span style="width:${pct}%"></span></div>
    <p>${done} de ${total} · ${matched} encontradas${missing ? ` · ${missing} faltando` : ""}</p>
  </div>`;
}
function importResultHtml(r) {
  return `<div class="import-result">
    <span class="import-result-icon">${icon("check", 20)}</span>
    <div class="import-result-text">
      <strong>${esc(r.name)}</strong>
      <span>${r.matched} de ${r.total} músicas na biblioteca${r.result === "exists" ? " · já existia, sem duplicar" : ""}</span>
      ${r.missing.length ? `<details class="import-missing"><summary>${r.missing.length} não encontradas</summary><p>${r.missing.map(esc).join("<br>")}</p></details>` : ""}
    </div>
  </div>`;
}
async function importSearchTracks(wanted) {
  const artist = (wanted.artists || [])[0] || "";
  const queries = [`${wanted.title} ${artist}`.trim(), wanted.title];
  const seen = new Set(), out = [];
  for (const query of queries) {
    const data = await api.search(query, "songs");
    for (const item of (data.sections || []).flatMap((sec) => sec.items || [])) {
      if (item.videoId && !seen.has(item.videoId)) { seen.add(item.videoId); out.push(item); }
    }
    if (importer.pickMatch(wanted, out)) break;
  }
  return out;
}

async function importByLink() {
  const input = $("#import-link");
  const area = $("#import-area");
  const link = importer.parsePlaylistLink(input?.value || "");
  if (!link) return toast("Cole o link de uma playlist pública do Spotify ou do YouTube.");
  if (importState.busy) return;
  importState.busy = true;
  if (area) area.innerHTML = `<div class="import-progress" role="status"><p>Buscando a playlist…</p><div class="import-bar is-indeterminate"><span></span></div></div>`;
  try {
    let name, sourceTracks, sourceKey;
    if (link.source === "youtube") {
      const data = await api.browsePage(api.playlistBrowseId(link.id));
      name = data.header?.title || "Playlist importada";
      sourceTracks = (data.sections || []).flatMap((sec) =>
        (sec.items || []).filter((i) => i.type === "track" && i.videoId)
          .map((i) => ({ ...i, matched: i })));
      sourceKey = `youtube:${link.id}`;
    } else {
      const html = await importFetchText(importer.spotifyEmbedUrl(link));
      const parsed = importer.parseSpotifyEmbed(html);
      name = parsed.name;
      sourceTracks = parsed.tracks;
      sourceKey = `${link.source}:${link.id}`;
    }
    if (!sourceTracks.length) throw new Error("Playlist vazia ou não é pública.");
    const report = await importer.importPlaylists({
      playlists: [{ source: link.source, sourceId: link.id, name }],
      loadTracks: async () => sourceTracks,
      searchTracks: importSearchTracks,
      savePlaylist: (playlistName, tracks) => {
        const result = lib.upsertImportedPlaylist(library(), playlistName, tracks, sourceKey);
        saveLibrary();
        return result;
      },
      onProgress: ({ done, total, matched, missing }) => {
        if (area) area.innerHTML = importProgressHtml(name, done, total, matched, missing);
      },
    });
    if (area) area.innerHTML = importResultHtml(report[0]);
    toast("Playlist importada para a biblioteca.");
  } catch (error) {
    bugError("importar", "importar por link falhou", error);
    if (area) area.innerHTML =
      `<p class="settings-help">${esc(error?.message || "Não foi possível importar esse link.")}</p>`;
  } finally {
    importState.busy = false;
  }
}

function importCardHtml() {
  const bridge = importBridge();
  const row = (provider, label) => {
    const connected = Boolean(getSession(provider));
    return `
    <div class="import-provider">
      <span class="import-provider-badge" aria-hidden="true">${icon("music", 20)}</span>
      <div class="import-provider-text">
        <strong>${label}</strong>
        <span>${connected ? "Conectado neste aparelho" : "Todas as playlists da sua conta"}</span>
      </div>
      ${connected
        ? `<button type="button" class="btn-connect" data-import-list="${provider}">Ver playlists</button>
           <button type="button" class="btn-connect is-disconnect" data-import-logout="${provider}">Sair</button>`
        : `<button type="button" class="btn-connect is-disconnect" data-import-login="${provider}" ${bridge ? "" : "disabled"}>Entrar</button>`}
    </div>`;
  };
  return `
  <section class="settings-card import-card" aria-labelledby="settings-import-title">
    <div class="settings-card-head">
      <span class="settings-card-icon">${icon("list-plus", 20)}</span>
      <div class="settings-card-titles">
        <h2 id="settings-import-title">Importar</h2>
        <p>Playlists do Spotify e do YouTube.</p>
      </div>
    </div>
    <div class="import-link-box">
      <label for="import-link">Link da playlist</label>
      <div class="import-link-row">
        <span class="import-link-icon" aria-hidden="true">${icon("link", 18)}</span>
        <input type="url" id="import-link" class="import-link-input"
          placeholder="Cole o link da playlist pública" autocomplete="off" inputmode="url">
      </div>
      <button type="button" class="btn-connect import-link-run" id="import-link-run">Importar playlist</button>
    </div>
    <div class="import-divider"><span>ou pela conta</span></div>
    ${row("spotify", "Spotify")}
    ${row("youtube", "YouTube")}
    <div id="import-area"></div>
  </section>`;
}

async function importLogin(provider) {
  const bridge = importBridge();
  if (!bridge) return toast("Entrar na conta só no app Android ou de computador.");
  toast("Abrindo a página oficial de login…");
  try {
    const result = await bridge.login(provider);
    if (!result?.ok || !result.cookie) {
      reportBug("importar", `login ${provider} não concluído: ${result?.message || "sem detalhes"}`);
      return toast(result?.message || "Login não concluído.");
    }
    setSession(provider, result.cookie);
    toast("Conta conectada neste aparelho.");
    renderSettingsPage("import");
    importList(provider);
  } catch (error) {
    bugError("importar", `login ${provider} falhou`, error);
    toast(error?.message || "Login não concluído.");
  }
}

async function importList(provider) {
  const area = $("#import-area");
  if (!area || importState.busy) return;
  importState.busy = true;
  area.innerHTML = `<div class="import-progress" role="status"><p>Buscando suas playlists…</p><div class="import-bar is-indeterminate"><span></span></div></div>`;
  try {
    const cookie = getSession(provider);
    let playlists;
    if (provider === "spotify") {
      const { token } = await importer.spotifyAccessToken({ cookie, fetchJson: importFetchJson });
      importState.spotifyToken = token;
      playlists = await importer.spotifyPlaylists({ token, fetchJson: importFetchJson });
    } else {
      playlists = await importer.youtubePlaylists({ cookie, fetchJson: importFetchJson });
    }
    importState.provider = provider;
    importState.playlists = playlists;
    area.innerHTML = playlists.length ? `
      <div class="import-list-head">
        <strong>${playlists.length} playlists</strong>
        <button type="button" class="import-all" id="import-all">Selecionar todas</button>
      </div>
      <div class="import-list">
      ${playlists.map((p, i) => `
      <label class="import-playlist">
        <span class="import-playlist-cover">${p.thumbnail
          ? `<img src="${esc(bigThumb(p.thumbnail, 320))}" alt="" loading="lazy" draggable="false"${imgFallbackAttrs([normalizeThumb(p.thumbnail)])}>`
          : icon("list-music", 22)}</span>
        <span class="import-playlist-text">
          <strong>${esc(p.name)}</strong>
          <span>${p.total != null ? `${p.total} músicas` : "Playlist"}</span>
        </span>
        <input type="checkbox" class="import-check" data-import-check="${i}" checked
          aria-label="Importar ${esc(p.name)}">
      </label>`).join("")}
      </div>
      <button type="button" class="btn-connect import-run" id="import-run">Importar selecionadas</button>
      <div id="import-progress" role="status"></div>
      <div id="import-report"></div>`
      : `<p class="settings-help">Nenhuma playlist encontrada na conta.</p>`;
    $("#import-all")?.addEventListener("click", () =>
      area.querySelectorAll("[data-import-check]").forEach((c) => { c.checked = true; }));
    $("#import-run")?.addEventListener("click", importRun);
  } catch (error) {
    bugError("importar", `listar playlists de ${provider} falhou`, error);
    area.innerHTML = `<p class="settings-help">${esc(error?.message || "Não foi possível listar as playlists.")}</p>`;
  } finally {
    importState.busy = false;
  }
}

async function importRun() {
  const area = $("#import-area");
  const progress = $("#import-progress");
  const reportBox = $("#import-report");
  const selected = [...area.querySelectorAll("[data-import-check]:checked")]
    .map((c) => importState.playlists[Number(c.dataset.importCheck)]);
  if (!selected.length) return toast("Selecione ao menos uma playlist.");
  const provider = importState.provider;
  const cookie = getSession(provider);
  try {
    const report = await importer.importPlaylists({
      playlists: selected,
      loadTracks: (playlist) => provider === "spotify"
        ? importer.spotifyPlaylistTracks({
            token: importState.spotifyToken, fetchJson: importFetchJson,
            playlistId: playlist.sourceId })
        : importer.youtubePlaylistTracks({
            cookie, fetchJson: importFetchJson, playlistId: playlist.sourceId }),
      searchTracks: importSearchTracks,
      savePlaylist: (name, tracks, sourceKey) => {
        const result = lib.upsertImportedPlaylist(library(), name, tracks, sourceKey);
        saveLibrary();
        return result;
      },
      onProgress: ({ playlist, done, total, matched, missing }) => {
        if (progress) progress.innerHTML =
          importProgressHtml(playlist, done, total, matched, missing);
      },
    });
    if (progress) progress.innerHTML = "";
    reportBox.innerHTML = report.map(importResultHtml).join("");
    toast("Playlists importadas para a biblioteca.");
  } catch (error) {
    bugError("importar", "importação de playlists interrompida", error);
    if (progress) progress.innerHTML =
      `<p class="settings-help">${esc(error?.message || "Importação interrompida.")}</p>`;
  }
}

function wireImportCard() {
  $("#import-link-run")?.addEventListener("click", importByLink);
  $("#import-link")?.addEventListener("keydown", (event) => {
    if (event.key === "Enter") importByLink();
  });
  view.querySelectorAll("[data-import-login]").forEach((b) =>
    b.addEventListener("click", () => importLogin(b.dataset.importLogin)));
  view.querySelectorAll("[data-import-list]").forEach((b) =>
    b.addEventListener("click", () => importList(b.dataset.importList)));
  view.querySelectorAll("[data-import-logout]").forEach((b) =>
    b.addEventListener("click", async () => {
      const provider = b.dataset.importLogout;
      setSession(provider, "");
      try { await importBridge()?.logout(provider); }
      catch (error) { bugError("importar", `sair da conta ${provider} falhou`, error); }
      toast("Sessão apagada deste aparelho.");
      renderSettingsPage("import");
    }));
}

// ---------- Downloads offline ----------
const downloadedIds = new Set();
let downloadsReady = false;
let downloadedEntries = [];
async function refreshDownloads() {
  try {
    downloadedEntries = (await dl.listDownloads()).map((d) => ({
      ...d, track: { ...d.track, type: "track", downloaded: true },
    }));
  } catch (error) {
    bugError("downloads", "listar downloads falhou", error);
    downloadedEntries = [];
  }
  downloadedIds.clear();
  downloadedEntries.forEach((d) => downloadedIds.add(d.videoId));
  downloadsReady = true;
  paintDownloadsRows();
  return downloadedEntries;
}
function paintDownloadsRows() {
  const count = downloadedEntries.length;
  // sem o tamanho em MB no subtítulo de Baixadas.
  const subtitle = count
    ? `Playlist · ${count} ${count === 1 ? "música" : "músicas"}`
    : "Playlist · nenhuma música ainda";
  $$("[data-downloads-row]").forEach((box) => {
    box.innerHTML = libraryRowHtml({
      kind: "downloads", id: "downloads", title: "Baixadas", subtitle,
      thumbnails: lib.mosaicCovers(downloadedEntries.map((d) => d.track)),
    });
  });
}
refreshDownloads();

// ---------- Cache de músicas ouvidas ----------
// Guardado à parte dos downloads: LRU até o limite das
// Configurações (padrão 200 MB). Tocar baixada ou em cache usa o
// arquivo do aparelho, sem consumir dados.
const cachedIds = new Set();
let cacheIdsReady = false;
async function refreshCacheIds() {
  try {
    const entries = await dl.listCache();
    cachedIds.clear();
    entries.forEach((e) => cachedIds.add(e.videoId));
    cacheIdsReady = true;
    return entries;
  } catch { return []; }
}
refreshCacheIds();

// Arquivo local da faixa (download explícito primeiro, depois
// cache), direto do IndexedDB — sem depender de lista carregada
// na abertura, para nunca gastar rede tendo a música no aparelho.
async function localEntryFor(track) {
  if (!track?.videoId) return null;
  // Listas da abertura já dizem que não está no aparelho: play
  // vai direto para a rede, sem esperar o IndexedDB.
  if (downloadsReady && cacheIdsReady &&
      !downloadedIds.has(track.videoId) && !cachedIds.has(track.videoId)) {
    return null;
  }
  const [download, cached] = await Promise.all([
    dl.getDownload(track.videoId).catch(() => null),
    dl.getCache(track.videoId).catch(() => null),
  ]);
  if (download?.blob) {
    downloadedIds.add(track.videoId);
    return { entry: download, via: "offline" };
  }
  if (cached?.blob) {
    cachedIds.add(track.videoId);
    return { entry: cached, via: "cache" };
  }
  return null;
}

async function enforceCacheLimit(keepVideoId = currentTrack()?.videoId || null) {
  const entries = await refreshCacheIds();
  const evict = planCacheEviction(
    entries, settings.prefs.cacheLimitMb, keepVideoId);
  for (const videoId of evict) {
    await dl.deleteCache(videoId).catch(() => {});
    cachedIds.delete(videoId);
  }
  return evict.length;
}

// Guardar a faixa ouvida no cache. Só fora da economia de dados
// (baixar para o cache em dados móveis gastaria o que o usuário
// quer poupar), só completa e verificada — truncada não entra.
const cachingTracks = new Set();
let pendingCacheTimer = null;
let pendingCacheVideoId = null;
function cancelPendingCache() {
  if (pendingCacheTimer) { clearTimeout(pendingCacheTimer); pendingCacheTimer = null; }
  pendingCacheVideoId = null;
}
function scheduleCacheTrack(track) {
  if (!track?.videoId) return;
  if (downloadedIds.has(track.videoId) || cachedIds.has(track.videoId)) return;
  // `playing` dispara de novo a cada buffer/resume: sem esta guarda
  // o relógio de 10s reiniciava e a faixa nunca entrava no cache.
  if (pendingCacheTimer && pendingCacheVideoId === track.videoId) return;
  if (dataSaverActive()) {
    reportBug("cache", `cache: não guardou “${track.title}” (economia de dados ativa)`, "aviso");
    return;
  }
  if (!settings.prefs.cacheLimitMb) {
    reportBug("cache", `cache: não guardou “${track.title}” (limite desligado)`, "aviso");
    return;
  }
  cancelPendingCache();
  pendingCacheVideoId = track.videoId;
  // Só entra quem foi ouvida de verdade (10s), não quem foi pulada.
  pendingCacheTimer = setTimeout(() => {
    pendingCacheTimer = null;
    pendingCacheVideoId = null;
    if (currentTrack()?.videoId === track.videoId) cacheTrack(track);
  }, 10000);
}
async function cacheTrack(track) {
  if (cachingTracks.has(track.videoId)) return;
  if (!shouldCacheTrack({
    dataSaver: dataSaverActive(),
    limitMb: settings.prefs.cacheLimitMb,
    downloaded: downloadedIds.has(track.videoId),
    online: navigator.onLine !== false,
  })) return;
  cachingTracks.add(track.videoId);
  try {
    // A faixa ainda está baixando para tocar (MSE): espera esse
    // download e reaproveita o arquivo, em vez de baixar a mesma
    // faixa inteira uma segunda vez em paralelo.
    const foreground = foregroundDownloads.get(track.videoId);
    if (foreground) await foreground.catch(() => {});
    // Com o Blob já inteiro em mãos: reaproveita,
    // zero dado a mais. No app, busca o arquivo (só Wi-Fi/sem
    // economia, pela regra acima).
    const known = blobCache.get(track.videoId);
    const fetched = known?.blob
      ? { buffer: await known.blob.arrayBuffer(),
          expectedBytes: known.total, mime: known.mime }
      : await fetchAudioBytes(track);
    if (!shouldCacheTrack({
      dataSaver: dataSaverActive(),
      limitMb: settings.prefs.cacheLimitMb,
      bytes: fetched.buffer.byteLength,
      downloaded: downloadedIds.has(track.videoId),
      online: navigator.onLine !== false,
    })) return;
    const verdict = dl.verifyDownload({
      receivedBytes: fetched.buffer.byteLength,
      expectedBytes: fetched.expectedBytes });
    if (!verdict.ok) { // incompleta não finge cache
      reportBug("cache", `cache: não guardou “${track.title}” (áudio incompleto)`, "aviso");
      return;
    }
    // A letra não pode segurar a gravação: no máximo 6s esperando;
    // sem ela, guarda o áudio e a letra completa numa próxima vez.
    const lyricsData = await Promise.race([
      fetchLyricsData(track).catch(() => null),
      new Promise((resolve) => setTimeout(() => resolve(null), 6000)),
    ]);
    const now = Date.now();
    await dl.putCache({
      videoId: track.videoId,
      track: lib.normalizeTrack(track),
      blob: new Blob([fetched.buffer], { type: fetched.mime || "audio/mp4" }),
      bytes: fetched.buffer.byteLength,
      mime: fetched.mime || "audio/mp4",
      cachedAt: now, lastPlayedAt: now,
      lyrics: dl.normalizeDownloadLyrics(lyricsData
        ? { ...lyricsData, status: lyricsData.hadError ? "error" : "empty" }
        : null),
    });
    cachedIds.add(track.videoId);
    await enforceCacheLimit(track.videoId);
    paintDataSaverSettings();
    reportBug("cache", `cache: guardou “${track.title}” (${dl.formatBytes(fetched.buffer.byteLength)})`, "info");
  } catch (error) {
    // Cache é oportunista, mas não silencioso: o motivo fica em Bugs.
    reportBug("cache", `cache: não guardou “${track.title}” (${error?.name || "erro"}: ${error?.message || error})`);
  }
  finally { cachingTracks.delete(track.videoId); }
}

// Um range de áudio pela ponte da plataforma: desktop e Android
// buscam nativo (sem CORS); na web, fetch. `client` é o cliente
// InnerTube que resolveu a URL: a ponte manda o User-Agent fiel a
// ele — UA de navegador com URL de cliente nativo é incoerente e
// o googlevideo responde 403 (era parte do erro de download no PC).
async function fetchAudioRange(url, start, end, client = "") {
  if (globalThis.muuxDesktop?.downloadAudio) {
    const result = await globalThis.muuxDesktop.downloadAudio(url, { start, end, client });
    if (!result?.ok) throw new Error(result?.message || "Download falhou.");
    return decodeBase64Chunk(result.data);
  }
  const plugin = globalThis.Capacitor?.Plugins?.MuuxLogin;
  if (plugin?.downloadAudio) {
    const result = await plugin.downloadAudio({ url, start, end, client });
    return decodeBase64Chunk(result.data);
  }
  const response = await fetch(url, { headers: { Range: `bytes=${start}-${end}` } });
  if (!response.ok && response.status !== 206) {
    throw new Error(`HTTP ${response.status}`);
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  // Servidor que ignora o Range devolve o arquivo inteiro (200):
  // fatia o trecho pedido em vez de falhar por tamanho.
  return response.status === 200 && bytes.length > end - start + 1
    ? bytes.slice(start, end + 1) : bytes;
}

// GET inteiro pela mesma ponte (manifesto/segmentos HLS): sem
// Range, com o UA fiel ao cliente que resolveu a URL.
async function fetchAudioUrl(url, client = "") {
  if (globalThis.muuxDesktop?.downloadAudio) {
    const result = await globalThis.muuxDesktop.downloadAudio(url, { client });
    if (!result?.ok) throw new Error(result?.message || "Download falhou.");
    return decodeBase64Chunk(result.data);
  }
  const plugin = globalThis.Capacitor?.Plugins?.MuuxLogin;
  if (plugin?.downloadAudio) {
    const result = await plugin.downloadAudio({ url, client });
    return decodeBase64Chunk(result.data);
  }
  const response = await fetch(url);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}

// Resgate HLS: variante de áudio do manifesto do
// VISIONOS, segmentos com ratebypass — caminho sem o teto de
// 1 MiB do link direto. Só quando o direto falhou.
async function fetchHlsTrack(track) {
  return fetchHlsAudio({
    resolveHls: async () => {
      const stream = await api.fetchStreamUrlForClient(track.videoId, "VISIONOS");
      return stream?.ok ? stream.hlsManifestUrl || null : null;
    },
    fetchUrl: (url) => fetchAudioUrl(url, "VISIONOS"),
  });
}

// Parcial já baixado por faixa: resgate retoma do offset em vez
// de recomeçar do zero e manter o teto de ritmo aceso.
const partialDownloads = new Map();

async function fetchAudioBytes(track) {
  // Espaço: rota completa provada (SABR+poToken no servidor).
  if (fetchAudioChunkCap()) {
    const entry = await fetchProxyBlob(track, loadToken);
    const buffer = await entry.blob.arrayBuffer();
    return { buffer, expectedBytes: entry.total, mime: entry.mime };
  }
  // Aparelho/PC/web: link direto multi-cliente primeiro (ranges
  // de 128 KiB com UA fiel e respiro; cliente que para no meio
  // passa o ponto para o próximo). Direto bateu no teto de
  // 1 MiB em todos os clientes: variante HLS do VISIONOS. A rota
  // do Invidious fica de última reserva.
  try {
    const fetched = await fetchDirectAudio({
      resolve: (clientName) => api.fetchStreamUrlForClient(track.videoId, clientName),
      fetchRange: fetchAudioRange,
      initial: partialDownloads.get(track.videoId) || null,
    });
    partialDownloads.delete(track.videoId);
    return fetched;
  } catch (error) {
    if (error?.partial) partialDownloads.set(track.videoId, error.partial);
    reportBug("downloads",
      `download direto falhou em “${track.title}”, tentando HLS (${error?.message || error})`,
      "aviso");
  }
  try {
    const fetched = await fetchHlsTrack(track);
    partialDownloads.delete(track.videoId);
    return fetched;
  } catch (error) {
    reportBug("downloads",
      `HLS também falhou em “${track.title}”, tentando rota completa (${error?.message || error})`,
      "aviso");
  }
  try {
    return await fetchFullAudio(track.videoId, {
      fetchJson: async (url) => JSON.parse(await importFetchText(url)),
      fetchRange: fetchAudioRange,
    });
  } catch (error) {
    reportBug("downloads",
      `rota completa também falhou em “${track.title}” (${error?.message || error})`,
      "aviso");
    throw new Error("Não foi possível baixar agora. Tente de novo em instantes.");
  }
}

async function downloadTrack(original, { quiet = false } = {}) {
  // Baixa a versão áudio quando houver, numa cópia: o
  // item da playlist/curtidas continua como estava salvo. O
  // arquivo guardado é o da versão áudio, com título/capa da
  // faixa escolhida; tocar a faixa encontra o download pelo mapa.
  const track = { ...original };
  await resolveAudioVersion(track);
  if (downloadedIds.has(track.videoId)) {
    // Download antigo sem letra: completa agora que há rede.
    await completeDownloadLyrics(track).catch(() => {});
    if (!quiet) toast("Já está baixada.");
    return true;
  }
  if (!quiet) toast(`Baixando “${track.title}”…`);
  // A letra (sincronizada quando houver, senão texto simples) baixa
  // junto, em paralelo, e fica guardada com a faixa para o offline.
  const lyricsPromise = fetchLyricsData(track).catch(() => null);
  try {
    const { buffer, expectedBytes, mime } = await fetchAudioBytes(track);
    const verdict = dl.verifyDownload({
      receivedBytes: buffer.byteLength, expectedBytes });
    if (!verdict.ok) throw new Error(verdict.reason);
    const lyricsData = await lyricsPromise;
    await dl.putDownload({
      videoId: track.videoId,
      track: lib.normalizeTrack(track),
      blob: new Blob([buffer], { type: mime || "audio/mp4" }),
      bytes: buffer.byteLength, mime: mime || "audio/mp4",
      sha256: await dl.sha256Hex(buffer),
      downloadedAt: Date.now(),
      lyrics: dl.normalizeDownloadLyrics(lyricsData
        ? { ...lyricsData, status: lyricsData.hadError ? "error" : "empty" }
        : null),
    });
    downloadedIds.add(track.videoId);
    refreshDownloads();
    if (!quiet) toast(`“${track.title}” baixada para ouvir offline.`);
    return true;
  } catch (error) {
    bugError("downloads", `baixar “${track.title}” falhou`, error);
    if (!quiet) toast(error?.message || "Download falhou. Nada foi guardado.");
    return false;
  }
}

async function downloadTracks(tracks, label) {
  const list = (tracks || []).filter((t) => t?.videoId);
  if (!list.length) return toast("Nada para baixar aqui.");
  let done = 0, failed = 0;
  for (const track of list) {
    toast(`Baixando ${label}: ${done + failed + 1}/${list.length}…`);
    if (await downloadTrack(track, { quiet: true })) done += 1;
    else failed += 1;
  }
  toast(failed
    ? `${done} baixadas, ${failed} não baixaram (limite sem login ou rede).`
    : `${done} músicas baixadas para ouvir offline.`);
}

async function downloadBrowseItem(item) {
  const browseId = browseIdOf(item);
  if (!browseId) return;
  toast("Buscando as músicas para baixar…");
  try {
    const data = await browseData(browseId);
    const tracks = (data.sections || []).flatMap((sec) =>
      (sec.items || []).filter((i) => i.type === "track" && i.videoId));
    await downloadTracks(tracks, `“${item.title}”`);
  } catch (error) {
    bugError("downloads", "baixar a coleção falhou", error);
    toast("Não foi possível baixar agora.");
  }
}



// ---------- Ouvir junto ----------
let listenClient = null;
let listenSession = null;
let listenTimer = null;
let listenLastAppliedAt = 0;
let applyingListenState = false;

let discordRoomCreating = false;
async function ensureDiscordListenRoom() {
  if (!settings.discord.enabled || !settings.discord.showListenButton || listenClient?.room || discordRoomCreating) return;
  if (!globalThis.muuxDesktop) return;
  discordRoomCreating = true;
  try {
    await startListenSession("create", null);
    scheduleDiscordSync(true);
  } catch { /* sem sala: presença vai sem botão */ }
  discordRoomCreating = false;
}

function listenCardHtml() {
  const relay = localStorage.getItem("muux-listen-relay") || "";
  const name = localStorage.getItem("muux-listen-name") || "";
  const prefill = normalizeDigits(
    new URLSearchParams(location.search).get("sala") || "");
  return `
  <section class="listen-page" aria-label="Ouvir junto">
    <div class="listen-hero">
      <span class="listen-hero-icon">${icon("users", 30)}</span>
      <div class="listen-hero-text">
        <h2>Ouvir junto</h2>
        <p>Crie uma sala, compartilhe o código e ouçam a mesma
          música, juntos.</p>
      </div>
    </div>

    <div class="listen-panel" id="listen-setup">
      <label class="listen-name-field"><span>Seu nome na sala</span>
        <input type="text" id="listen-name" maxlength="40" value="${esc(name)}"
          placeholder="Como vão te ver" autocomplete="name"></label>

      <div class="listen-setup-cols">
        <div class="listen-setup-col">
          <h3>Criar uma sala</h3>
          <button type="button" class="listen-create" id="listen-create">
            ${icon("plus", 20)} Criar sala
          </button>
          <p class="listen-hint">Todo mundo na sala controla: trocar de
            música vale para todos. Pausar é só no seu aparelho.</p>
        </div>

        <div class="listen-divider" aria-hidden="true"><span>ou</span></div>

        <div class="listen-setup-col">
          <h3>Entrar numa sala</h3>
          <label class="listen-code-field"><span>Código da sala</span>
            <input type="text" id="listen-code" maxlength="4" value="${esc(prefill)}"
              placeholder="0000" inputmode="numeric" autocomplete="one-time-code"
              aria-label="Código de 4 dígitos da sala"></label>
          <button type="button" class="listen-join" id="listen-join">
            ${icon("play", 18)} Entrar e ouvir junto
          </button>
        </div>
      </div>
      <p class="listen-status" id="listen-status" role="status"></p>
    </div>

    <div id="listen-room"></div>

    <details class="listen-advanced">
      <summary>Opções avançadas ${icon("chevron-down", 16)}</summary>
      <div class="listen-advanced-body">
        <label class="settings-field"><span>Servidor da sala (relay próprio)</span>
          <input type="url" id="listen-relay" value="${esc(relay)}" placeholder="Opcional — vazio usa conexão direta"></label>
        <button type="button" class="btn-connect listen-secondary" id="listen-host-local" ${globalThis.muuxDesktop?.listenHostStart || globalThis.Capacitor?.Plugins?.MuuxLogin?.listenHostStart ? "" : "disabled"}>Criar sala neste aparelho (Wi-Fi)</button>
        <label class="settings-field"><span>Convite direto (internet)</span>
          <input type="text" id="listen-invite" placeholder="Código de convite/resposta" autocomplete="off"></label>
        <div class="listen-invite-actions">
          <button type="button" class="btn-connect listen-secondary" id="listen-webrtc-host">Gerar convite</button>
          <button type="button" class="btn-connect listen-secondary" id="listen-webrtc-join">Responder convite</button>
          <button type="button" class="btn-connect listen-secondary listen-wide" id="listen-webrtc-accept">Aceitar resposta</button>
        </div>
      </div>
    </details>
  </section>`;
}

// Sem configurar nada: relay público padrão (listen-relay.js).
// Relay próprio só se o usuário preencher nas opções avançadas;
// na web, o relay de teste da página continua valendo.
async function listenTransport(code) {
  if (globalThis.muuxListenRelay?.send) return globalThis.muuxListenRelay;
  const url = ($("#listen-relay")?.value || "").trim();
  localStorage.setItem("muux-listen-relay", url);
  if (url) return listen.webSocketTransport(url);
  return defaultListenTransport(code);
}

let listenStatusText = "";
function listenStatus(text) {
  listenStatusText = text;
  for (const el of $$(".listen-status")) el.textContent = text;
}

// Indicador no botão do player: ponto + destaque quando em sala.
function updateListenIndicator() {
  const inRoom = Boolean(listenClient?.room);
  for (const btn of $$("[data-listen-open]")) {
    btn.classList.toggle("is-in-room", inRoom);
    btn.setAttribute("aria-label", inRoom
      ? `Ouvir junto — na sala ${listenClient.room}` : "Ouvir junto");
    btn.title = inRoom ? `Ouvir junto — sala ${listenClient.room}` : "Ouvir junto";
    const dot = $(".listen-dot", btn);
    if (dot) dot.hidden = !inRoom;
  }
}

// Pause individual: quem pausa para só no próprio
// aparelho — convidado ou anfitrião — e ao dar play ressincroniza
// na posição da sala. listenRoomClock é o relógio virtual que o
// anfitrião publica enquanto está pausado só no aparelho dele:
// a sala continua tocando para os outros.
let listenLocalPaused = false;
let listenRoomClock = null;
let applyingListenControl = false;
let listenOwnControlUntil = 0;

const listenInRoom = () => Boolean(listenClient?.room);
const listenIsGuest = () => listenInRoom() && !listenClient.isHost;
function listenRoomPlaying() {
  if (!listenInRoom()) return isPlaying();
  if (listenClient.isHost) {
    return listenLocalPaused
      ? Boolean(listenRoomClock?.playing)
      : isPlaying() || playLoading;
  }
  return Boolean(listenClient.state?.playing);
}
// Convidado manda o comando e já aplica no próprio aparelho
// (otimista); o anfitrião aplica e publica, todos sincronizam.
// A janela evita o estado anterior ao comando desfazer o clique.
function sendListenControl(action, payload = {}) {
  if (!listenIsGuest()) return false;
  listenOwnControlUntil = Date.now() + 1000;
  return listenClient.control(action, payload);
}
// Anfitrião pausado só aqui aplicando comando da sala (dele ou de
// convidado): o relógio virtual acompanha a nova faixa/posição.
function syncListenRoomClock(position, playing = true) {
  if (!listenClient?.isHost || !listenLocalPaused) return;
  listenRoomClock = { position: Math.max(0, position || 0),
    at: Date.now(), playing, trackId: currentTrack()?.videoId || null };
  publishListenStateSoon();
}
function pauseListenLocally() {
  if (listenClient?.isHost) {
    listenRoomClock = { position: engineTime(), at: Date.now(),
      playing: true, trackId: currentTrack()?.videoId || null };
  }
  listenLocalPaused = true;
  if (playLoading && !isPlaying()) {
    loadToken += 1;
    clearWatchdogs();
    engineStop();
  } else enginePause("pausa individual do Ouvir junto");
  updatePlayerUi();
  publishListenState(); // anfitrião publica a sala tocando
  toast("Pausado só aqui. A sala continua.");
}
function resumeListenLocally() {
  listenLocalPaused = false;
  listenOwnControlUntil = 0;
  if (!listenClient?.isHost) {
    // Volta para onde a sala está agora, não de onde pausou.
    if (listenClient?.state) applyListenState(listenClient.state);
    else enginePlay();
    listenClient?.requestState();
    return;
  }
  const position = listen.expectedPosition(listenRoomClock);
  listenRoomClock = null;
  const track = currentTrack();
  if (track && engine === "audio" &&
      audioEl.dataset.videoId === track.videoId && audioEl.src) {
    engineSeek(position);
    enginePlay();
  } else if (track) {
    store.position = Math.floor(position);
    loadCurrent(true, position);
  }
  publishListenStateSoon();
}
// Play/pause de fora do botão (notificação, MediaSession):
// mesmo pause individual / ressincronia do botão.
function userPlay() {
  if (listenInRoom() && listenLocalPaused && listenRoomPlaying()) {
    resumeListenLocally();
    return;
  }
  if (listenIsGuest() && !listenRoomPlaying()) sendListenControl("play");
  listenLocalPaused = false;
  listenRoomClock = null;
  enginePlay();
}
function userPause(source = "controles de mídia") {
  if (listenInRoom() && !listenLocalPaused && listenRoomPlaying()) {
    pauseListenLocally();
    return;
  }
  enginePause(source);
}
// Buscar posição é compartilhado: vale para a sala toda. Arrastar
// a barra manda no máximo um comando por respiro, com o último
// destino; no aparelho de quem arrasta é imediato.
let listenSeekTimer = null;
let listenSeekTarget = null;
function userSeek(time, { play = false } = {}) {
  if (!Number.isFinite(time)) return;
  const target = Math.max(0, time);
  if (listenIsGuest()) {
    listenSeekTarget = { position: target,
      play: play && !listenLocalPaused };
    listenOwnControlUntil = Date.now() + 1000;
    clearTimeout(listenSeekTimer);
    listenSeekTimer = setTimeout(() => {
      if (listenSeekTarget) {
        sendListenControl("seek", listenSeekTarget);
        listenSeekTarget = null;
      }
    }, 250);
  }
  if (listenClient?.isHost && listenLocalPaused) {
    syncListenRoomClock(target,
      play ? true : Boolean(listenRoomClock?.playing));
    publishListenStateSoon();
  }
  engineSeek(target);
  if (play && !listenLocalPaused && !isPlaying()) enginePlay();
}

function listenShareText() {
  return `Ouvir junto no Muux — código da sala: ${listenClient.room}`;
}

function listenMembersHtml() {
  return listenClient.members.map((m) => {
    const isSelf = m.memberId === listenClient.memberId;
    const hostActions = listenClient.isHost && !isSelf ? `
      <span class="listen-member-actions">
        <button type="button" class="listen-member-btn"
          data-listen-transfer="${esc(m.memberId)}"
          aria-label="Passar o anfitrião para ${esc(m.name)}">Passar anfitrião</button>
        <button type="button" class="listen-member-btn is-remove"
          data-listen-kick="${esc(m.memberId)}"
          aria-label="Remover ${esc(m.name)} da sala">Remover</button>
      </span>` : "";
    return `
    <li class="listen-member">
      <span class="listen-avatar" aria-hidden="true">${esc((m.name || "?").trim().charAt(0).toUpperCase() || "?")}</span>
      <span class="listen-member-name">${esc(m.name)}${isSelf ? " (você)" : ""}</span>
      ${m.isHost ? `<span class="listen-badge">anfitrião</span>` : ""}
      ${hostActions}
    </li>`;
  }).join("");
}

function listenRoomHtml() {
  return `
  <div class="listen-room-card">
    <div class="listen-room-main">
      <p class="listen-room-label">Código da sala</p>
      <p class="listen-room-code" aria-label="Código ${esc(listenClient.room.split("").join(" "))}">${esc(listenClient.room)}</p>
      <div class="listen-qr-wrap">${qrSvg(`Muux sala ${listenClient.room}`)}</div>
      <div class="listen-room-actions">
        <button type="button" class="listen-create" data-listen-share>${icon("share-2", 18)} Compartilhar</button>
        <button type="button" class="listen-join" data-listen-copy>${icon("copy", 18)} Copiar código</button>
      </div>
    </div>
    <div class="listen-room-side">
      <p class="listen-hint">Todo mundo controla a sala: trocar de
        música, avançar e buscar posição vale para todos. Pausar é
        só no seu aparelho; ao dar play, você volta para onde a
        sala está.${listenClient.isHost
          ? " Se você sair, quem estiver na sala assume e o código continua valendo."
          : ""}</p>
      <h3 class="listen-members-title">Na sala (${listenClient.members.length})</h3>
      <ul class="listen-members">${listenMembersHtml()}</ul>
      <div class="listen-room-actions listen-room-actions-side">
        <button type="button" class="listen-leave" data-listen-leave>
          Sair da sala</button>
      </div>
    </div>
  </div>`;
}

function memberName(memberId) {
  return listenClient?.members.find((m) => m.memberId === memberId)?.name
    || "essa pessoa";
}

function wireListenRoom(box) {
  $("[data-listen-share]", box)?.addEventListener("click", async () => {
    const text = listenShareText();
    if (navigator.share) {
      try { await navigator.share({ title: "Muux — Ouvir junto", text }); return; }
      catch { /* cancelado ou sem suporte: cai para copiar */ }
    }
    if (await copyBugText(text)) toast("Convite copiado.");
  });
  $("[data-listen-copy]", box)?.addEventListener("click", async () => {
    if (await copyBugText(listenClient.room)) toast("Código copiado.");
  });
  $("[data-listen-leave]", box)?.addEventListener("click", leaveListenRoom);
  for (const btn of $$("[data-listen-kick]", box)) {
    btn.addEventListener("click", () => {
      const memberId = btn.dataset.listenKick;
      confirmAction({
        title: "Remover da sala",
        message: `${memberName(memberId)} vai sair da sala e não vai conseguir voltar com este código.`,
        confirmLabel: "Remover",
        onConfirm: () => {
          const name = memberName(memberId);
          const done = listenSession
            ? listenSession.kickMember(memberId)
            : listenClient?.kickMember(memberId);
          if (done) {
            toast(`${name} foi removido da sala.`);
            paintListenRoom();
          }
        },
      });
    });
  }
  for (const btn of $$("[data-listen-transfer]", box)) {
    btn.addEventListener("click", () => {
      const memberId = btn.dataset.listenTransfer;
      confirmAction({
        title: "Passar o anfitrião",
        message: `${memberName(memberId)} passa a ser o anfitrião. Você continua na sala como convidado, com o mesmo código.`,
        confirmLabel: "Passar anfitrião",
        onConfirm: () => {
          const done = listenSession
            ? listenSession.transferHost(memberId)
            : listenClient?.transferHost(memberId);
          if (done) listenStatus("Passando o anfitrião…");
        },
      });
    });
  }
}

function paintListenRoom() {
  updateListenIndicator();
  const box = $("#listen-room");
  if (box && listenClient?.room) {
    const setup = $("#listen-setup");
    if (setup) setup.hidden = true;
    box.innerHTML = listenRoomHtml();
    wireListenRoom(box);
  }
  paintListenSheet();
}

// Sala encerrada para este aparelho (saiu, caiu ou foi removido):
// limpa página, folha e indicador do player de uma vez.
function listenRoomEnded(statusText) {
  listenSession = null;
  listenClient = null;
  listenLocalPaused = false;
  listenRoomClock = null;
  clearInterval(listenTimer);
  const box = $("#listen-room");
  if (box) box.innerHTML = "";
  const setup = $("#listen-setup");
  if (setup) setup.hidden = false;
  updateListenIndicator();
  paintListenSheet();
  if (statusText) listenStatus(statusText);
}

// Reconexão automática (anotação A): guarda a última sala; se a
// conexão cair, volta para ela assim que a internet retornar —
// sem precisar digitar o código de novo.
let listenRejoin = null; // { code } aguardando conexão
let listenRejoinTimer = null;
function rememberListenRoom(code) {
  if (code) localStorage.setItem("muux-listen-last-room", code);
}
function scheduleListenRejoin(code) {
  if (!code) return;
  listenRejoin = { code };
  listenStatus("Conexão caiu. Voltando para a sala assim que a internet voltar…");
  clearTimeout(listenRejoinTimer);
  const attempt = async () => {
    if (!listenRejoin) return;
    if (navigator.onLine === false) {
      listenRejoinTimer = setTimeout(attempt, 3000);
      return;
    }
    const target = listenRejoin.code;
    listenRejoin = null;
    try {
      await startListenSession("join", target);
      listenStatus(`Você voltou para a sala ${target}.`);
    } catch {
      // Sala pode ter acabado ou a rede ainda não voltou: tenta
      // de novo em alguns segundos, sem desistir em silêncio.
      listenRejoin = { code: target };
      listenRejoinTimer = setTimeout(attempt, 5000);
    }
  };
  listenRejoinTimer = setTimeout(attempt, 1500);
}
window.addEventListener("online", () => {
  if (listenRejoin) {
    clearTimeout(listenRejoinTimer);
    listenRejoinTimer = setTimeout(() => {
      const code = listenRejoin?.code;
      if (code) { listenRejoin = null; scheduleListenRejoin(code); }
    }, 300);
  }
});

function leaveListenRoom() {
  listenRejoin = null;
  clearTimeout(listenRejoinTimer);
  localStorage.removeItem("muux-listen-last-room");
  // Sair não fecha a sala: se for o anfitrião, quem estiver
  // nela assume com o mesmo código.
  if (listenSession) listenSession.leave();
  else listenClient?.leave();
  listenRoomEnded("Você saiu da sala.");
}

// ---------- Ouvir junto (atalho no player) ----------
// No PC é modal centralizado; no celular, folha que sobe de
// baixo e fecha arrastando para baixo. Só o
// essencial: criar, entrar, compartilhar, quem está na sala,
// sair e, para o anfitrião, remover/passar o anfitrião. O resto
// fica na página, pelo botão de configurações da folha.
function listenSheetHtml() {
  if (listenClient?.room) {
    return `${listenRoomHtml()}
      <p class="listen-status" role="status">${esc(listenStatusText)}</p>`;
  }
  const name = localStorage.getItem("muux-listen-name") || "";
  const prefill = normalizeDigits(
    new URLSearchParams(location.search).get("sala") || "");
  return `
    <label class="listen-name-field"><span>Seu nome na sala</span>
      <input type="text" id="listen-sheet-name" maxlength="40"
        value="${esc(name)}" placeholder="Como vão te ver"
        autocomplete="name"></label>
    <button type="button" class="listen-create" id="listen-sheet-create">
      ${icon("plus", 20)} Criar sala
    </button>
    <div class="listen-divider" aria-hidden="true"><span>ou</span></div>
    <label class="listen-code-field"><span>Código da sala</span>
      <input type="text" id="listen-sheet-code" maxlength="4"
        value="${esc(prefill)}" placeholder="0000" inputmode="numeric"
        autocomplete="one-time-code"
        aria-label="Código de 4 dígitos da sala"></label>
    <button type="button" class="listen-join" id="listen-sheet-join">
      ${icon("play", 18)} Entrar e ouvir junto
    </button>
    <p class="listen-status" role="status">${esc(listenStatusText)}</p>`;
}

function paintListenSheet() {
  const backdrop = $("#listen-sheet-backdrop");
  if (!backdrop || backdrop.hidden) return;
  const body = $("#listen-sheet-body");
  // Não redesenha por cima de quem está digitando nome/código.
  const active = document.activeElement;
  if (!listenClient?.room && body.contains(active) &&
      (active.id === "listen-sheet-name" || active.id === "listen-sheet-code")) {
    const status = $(".listen-status", body);
    if (status) status.textContent = listenStatusText;
    return;
  }
  body.innerHTML = listenSheetHtml();
  if (listenClient?.room) {
    wireListenRoom(body);
  } else {
    $("#listen-sheet-create", body)?.addEventListener("click",
      () => startListen("create", body));
    $("#listen-sheet-join", body)?.addEventListener("click",
      () => startListen("join", body));
    const code = $("#listen-sheet-code", body);
    code?.addEventListener("input", (e) => {
      e.target.value = normalizeDigits(e.target.value);
    });
    code?.addEventListener("keydown", (e) => {
      if (e.key === "Enter") startListen("join", body);
    });
  }
}

function openListenSheet() {
  const backdrop = $("#listen-sheet-backdrop");
  if (!backdrop) return;
  if (backdrop.hidden) pushOverlay("listen");
  backdrop.hidden = false;
  paintListenSheet();
  $("#listen-sheet-close")?.focus({ preventScroll: true });
}

function closeListenSheet() {
  const backdrop = $("#listen-sheet-backdrop");
  if (!backdrop || backdrop.hidden) return;
  consumeOverlay("listen");
  resetSheetDrag($("#listen-sheet"), backdrop);
  backdrop.hidden = true;
}

function applyListenState(state) {
  if (!state || listenClient?.isHost) return;
  // Pausado só aqui: a sala segue sem este aparelho; o estado
  // mais novo fica guardado para ressincronizar ao dar play.
  if (listenLocalPaused) return;
  // Comando próprio a caminho do anfitrião: o estado anterior a
  // ele não desfaz o clique (o estado novo confirma em seguida).
  if (Date.now() < listenOwnControlUntil) return;
  if (state.at && state.at < listenLastAppliedAt) return; // estado velho
  if (state.at) listenLastAppliedAt = state.at;
  const plan = listen.planListenSync(state, currentTrack(), {
    localPosition: engineTime(), audioVersions: store.audioVersions,
  });
  applyingListenState = true;
  try {
    if (plan.action === "pause") {
      if (isPlaying()) enginePause("sala do Ouvir junto pausada");
      return;
    }
    if (plan.action === "load") {
      // Faixa do anfitrião, já na posição e no play/pause dele —
      // sem apertar nada, ao entrar e a cada troca de faixa.
      playQueue(plan.queue, plan.queueIndex, null, {
        force: true, startPosition: plan.position,
        autoplay: plan.playing,
      });
      return;
    }
    if (plan.action !== "sync") return;
    // Mesma faixa: fila acompanha a do anfitrião sem remontar o
    // que está tocando (mantém o objeto atual, versão áudio e tudo).
    const queue = plan.queue.map(cleanTrack)
      .filter((t) => t.videoId && !isBlockedItem(t));
    const index = queue.findIndex((t) =>
      listen.isSameListenTrack(t, state.track, store.audioVersions));
    if (queue.length && index >= 0) {
      queue[index] = currentTrack();
      store.queue = queue;
      store.queueIndex = index;
      applyQueueHistoryLimit();
      save();
      if (queueLyricsTabVisible("queue")) renderQueue();
    }
    // Não buscar enquanto carrega: cada seek reinicia o buffer
    // e a sincronização atrasa a si mesma. Só corrige desvio
    // grande, no máximo a cada 3s.
    if (plan.seekTo !== null && !playLoading
        && Math.abs(plan.seekTo - engineTime()) > 2
        && Date.now() - (applyListenState.lastSeekAt || 0) > 3000) {
      applyListenState.lastSeekAt = Date.now();
      engineSeek(plan.seekTo);
    }
    if (plan.playing && !isPlaying() && !playLoading) enginePlay();
    if (!plan.playing && isPlaying()) enginePause("sala do Ouvir junto pausada");
    if (!plan.playing) store.position = Math.floor(plan.position);
  } finally {
    applyingListenState = false;
  }
}

// Anfitrião publica faixa/fila/posição a cada 2s e na hora de
// cada mudança (play, pause, busca, troca de faixa); convidado
// aplica automaticamente (applyListenState).
function publishListenState() {
  if (!listenClient?.isHost || !listenClient.room) return;
  // Assumiu a sala pausado só aqui (sucessão): o relógio virtual
  // nasce do último estado da sala, sem pausar os outros.
  if (listenLocalPaused && !listenRoomClock) {
    listenRoomClock = {
      position: listen.expectedPosition(listenClient.state),
      at: Date.now(),
      playing: Boolean(listenClient.state?.playing ?? true),
      trackId: currentTrack()?.videoId || null,
    };
  }
  // Anfitrião pausado só no aparelho dele: a sala continua. O
  // relógio virtual avança a posição e, no fim da faixa, a sala
  // avança para a próxima sem tocar aqui.
  if (listenLocalPaused && listenRoomClock?.playing) {
    const duration = currentTrack()?.durationSeconds || 0;
    const expected = listen.expectedPosition(listenRoomClock);
    if (duration > 0 && expected >= duration) {
      if (store.repeat === "one") {
        syncListenRoomClock(0, true);
      } else {
        const before = currentTrack()?.videoId;
        next(false, "fim da faixa na sala (anfitrião pausado aqui)");
        if (currentTrack()?.videoId !== before) {
          syncListenRoomClock(0, true);
        } else {
          syncListenRoomClock(duration, false);
        }
      }
    }
  }
  const track = currentTrack();
  // Janela da fila em volta da faixa atual: a atual sempre vai,
  // mesmo com fila maior que 100.
  const start = Math.max(0, Math.min(store.queueIndex - 20,
    Math.max(0, store.queue.length - 100)));
  const windowTracks = store.queue.slice(start, start + 100);
  const virtual = listenLocalPaused && listenRoomClock;
  listenClient.publish({
    track: track ? lib.normalizeTrack(track) : null,
    queue: windowTracks.map((t) => lib.normalizeTrack(t)).filter(Boolean),
    queueIndex: track ? store.queueIndex - start : -1,
    position: virtual
      ? listen.expectedPosition(listenRoomClock) : engineTime(),
    playing: virtual ? Boolean(listenRoomClock.playing) : isPlaying(),
  });
}

let listenPublishTimer = null;
function publishListenStateSoon() {
  if (!listenClient?.isHost || !listenClient.room) return;
  clearTimeout(listenPublishTimer);
  listenPublishTimer = setTimeout(publishListenState, 50);
}

// Anfitrião aplica o comando de qualquer pessoa da sala e
// publica o estado novo: vale para todos, inclusive quem mandou.
// Se o anfitrião está pausado só no aparelho dele, aplica sem
// tocar aqui (relógio virtual segue) — pause continua individual.
function applyListenControl(control) {
  if (!listenClient?.isHost || !control?.action) return;
  applyingListenControl = true;
  try {
    if (control.action === "play") {
      // Sala parada e alguém deu play: começa para todos. Se a
      // sala já tocava (anfitrião pausado só aqui), nada muda.
      if (!listenLocalPaused) enginePlay();
    } else if (control.action === "next") {
      next(true, "ouvir junto");
      syncListenRoomClock(0, true);
    } else if (control.action === "prev") {
      prev(); // relógio virtual ajustado dentro do prev
    } else if (control.action === "seek") {
      const target = Math.max(0, Number(control.position) || 0);
      engineSeek(target);
      if (listenLocalPaused) {
        syncListenRoomClock(target,
          control.play ? true : Boolean(listenRoomClock?.playing));
      } else if (control.play && !isPlaying()) enginePlay();
    } else if (control.action === "play-queue" &&
        Array.isArray(control.queue) && control.queue.length) {
      playQueue(control.queue, control.queueIndex || 0, null, {
        force: true, startPosition: control.startPosition || 0,
        autoplay: true,
      });
      syncListenRoomClock(control.startPosition || 0, true);
      if (control.from) toast(`${control.from} trocou a música.`);
    } else if (control.action === "queue-add" && control.track?.videoId) {
      insertInQueue(control.track, control.where === "next"
        ? store.queueIndex + 1 : store.queue.length);
      if (control.from) {
        toast(`${control.from} adicionou à fila: ${control.track.title}`);
      }
    } else if (control.action === "queue-remove" && control.videoId) {
      let index = Number(control.index);
      if (store.queue[index]?.videoId !== control.videoId) {
        index = store.queue.findIndex((t) => t.videoId === control.videoId);
      }
      if (index >= 0) removeFromQueue(index);
    } else if (control.action === "queue-reorder" &&
        Array.isArray(control.queue) && control.queue.length) {
      store.queue = control.queue.map(cleanTrack)
        .filter((t) => t.videoId);
      store.queueIndex = Math.max(0, Math.min(
        control.queueIndex || 0, store.queue.length - 1));
      save();
      queueChanged();
      if (queueLyricsTabVisible("queue")) renderQueue();
      updatePlayingRows();
    } else if (control.action === "queue-clear") {
      clearQueue();
      syncListenRoomClock(0, false);
    }
  } finally {
    applyingListenControl = false;
  }
  publishListenState();
}

function listenMemberId() {
  let id = localStorage.getItem("muux-listen-member-id");
  if (!id) {
    id = listen.newListenId();
    localStorage.setItem("muux-listen-member-id", id);
  }
  return id;
}

// Sessão padrão (ponto a ponto) com sucessão de anfitrião: se o
// anfitrião sair/cair, o mais antigo assume com o mesmo código;
// o criador, ao voltar, reassume.
async function startListenSession(mode, code, nameInput = null) {
  const name = (nameInput || $("#listen-name")?.value || "").trim()
    || localStorage.getItem("muux-listen-name") || "Convidado";
  localStorage.setItem("muux-listen-name", name);
  listenSession?.leave();
  listenLocalPaused = false;
  listenRoomClock = null;
  listenLastAppliedAt = 0;
  listenSession = new listen.ListenSession({
    name,
    memberId: listenMemberId(),
    hostTransport: (roomCode) => roomCode
      ? createPeerHostForCode(roomCode) : createPeerRoom(),
    guestTransport: async (roomCode) => {
      try {
        return await createPeerGuestTransport(roomCode,
          { timeoutMs: 4000 } /* anotação E: não esperar 12s pelo direto */);
      } catch (error) {
        if (error.code === "not-found") throw error;
        // Rede bloqueou o direto: reserva pelo broker, mesmo código.
        return createPeerRelayGuestTransport(roomCode);
      }
    },
    getCreatorSecret: (roomCode) =>
      localStorage.getItem(`muux-listen-creator-${roomCode}`),
    setCreatorSecret: (roomCode, secret) =>
      localStorage.setItem(`muux-listen-creator-${roomCode}`, secret),
    onEvent: (msg) => {
      if (msg.type === "kicked" &&
          msg.toMemberId === listenSession?.memberId) {
        toast("Você foi removido da sala.");
        listenRoomEnded("Você foi removido da sala pelo anfitrião.");
        return;
      }
      listenClient = listenSession?.client || listenClient;
      if (msg.type === "room") {
        listenStatus(listenClient.isHost
          ? "Sala criada. Compartilhe o código."
          : `Você entrou na sala ${msg.code}.`);
        rememberListenRoom(msg.code);
        paintListenRoom();
        if (msg.state && !listenClient.isHost) applyListenState(msg.state);
        if (!listenClient.isHost) listenClient.requestState();
        clearInterval(listenTimer);
        listenTimer = setInterval(publishListenState, 200);
        publishListenState();
      } else if (msg.type === "state") {
        applyListenState(msg.state);
      } else if (msg.type === "control") {
        applyListenControl(msg.control);
      } else if (msg.type === "members" || msg.type === "suggest" ||
          msg.type === "kicked") {
        if (msg.type === "suggest" && listenClient.isHost) {
          // Versão anterior sugerindo: entra na fila direto.
          const [sg] = listenClient.suggestions.splice(0, 1);
          if (sg) {
            insertInQueue(sg.track, store.queue.length);
            toast(`${sg.from} adicionou à fila: ${sg.track.title}`);
          }
        }
        paintListenRoom();
        publishListenState();
      } else if (msg.type === "host-lost") {
        listenStatus("O anfitrião saiu. Mantendo a sala…");
      } else if (msg.type === "host-assumed") {
        listenStatus(msg.reason === "creator-return"
          ? "Você voltou e reassumiu a sala."
          : msg.reason === "transfer"
            ? "Você agora é o anfitrião da sala."
            : "Você assumiu a sala. O código continua o mesmo.");
        paintListenRoom();
        publishListenState();
      } else if (msg.type === "host-changing") {
        listenStatus(msg.reason === "transfer"
          ? (msg.toMemberId === listenSession.memberId
            ? "Você vai assumir a sala…"
            : "O anfitrião passou a sala para outra pessoa…")
          : "O criador da sala voltou e está reassumindo…");
      } else if (msg.type === "reconnected") {
        listenStatus("Você continua na sala.");
        paintListenRoom();
        if (!listenClient.isHost) listenClient.requestState();
      } else if (msg.type === "error") {
        reportBug("ouvirJunto", msg.message || "não foi possível entrar na sala");
        listenStatus(msg.message || "Não foi possível entrar.");
      } else if (msg.type === "closed") {
        const code = localStorage.getItem("muux-listen-last-room");
        listenRoomEnded("");
        scheduleListenRejoin(code);
      }
    },
  });
  listenClient = null;
  const result = mode === "create"
    ? await listenSession.createRoom()
    : await listenSession.joinRoom(code);
  listenClient = listenSession.client;
  return result;
}

function attachListenClient(transport, mode, code, nameInput = null) {
  listenSession?.leave();
  listenSession = null;
  const name = (nameInput || $("#listen-name")?.value || "").trim()
    || localStorage.getItem("muux-listen-name") || "Convidado";
  localStorage.setItem("muux-listen-name", name);
  listenClient?.leave();
  listenLocalPaused = false;
  listenRoomClock = null;
  listenLastAppliedAt = 0;
  listenClient = new listen.ListenClient(transport, {
    name,
    onEvent: (msg) => {
      if (msg.type === "room") {
        listenStatus(listenClient.isHost
          ? "Sala criada. Compartilhe o código."
          : `Você entrou na sala ${msg.code}.`);
        rememberListenRoom(msg.code);
        paintListenRoom();
        if (msg.state && !listenClient.isHost) applyListenState(msg.state);
        if (!listenClient.isHost) listenClient.requestState();
        clearInterval(listenTimer);
        listenTimer = setInterval(publishListenState, 200);
        publishListenState();
      } else if (msg.type === "state") {
        applyListenState(msg.state);
      } else if (msg.type === "kicked") {
        if (msg.toMemberId === listenClient.memberId) {
          toast("Você foi removido da sala.");
          listenClient.leave();
          listenRoomEnded("Você foi removido da sala pelo anfitrião.");
        } else paintListenRoom();
      } else if (msg.type === "host-changing") {
        // Sem sessão não há troca de transporte: só o papel muda.
        listenClient.isHost = msg.toMemberId === listenClient.memberId;
        listenStatus(listenClient.isHost
          ? "Você agora é o anfitrião da sala."
          : "O anfitrião passou a sala para outra pessoa.");
        paintListenRoom();
        publishListenState();
      } else if (msg.type === "control") {
        applyListenControl(msg.control);
      } else if (msg.type === "members" || msg.type === "suggest") {
        if (msg.type === "suggest" && listenClient.isHost) {
          const [sg] = listenClient.suggestions.splice(0, 1);
          if (sg) {
            insertInQueue(sg.track, store.queue.length);
            toast(`${sg.from} adicionou à fila: ${sg.track.title}`);
          }
        }
        paintListenRoom();
        publishListenState(); // quem acabou de entrar sincroniza já
      } else if (msg.type === "error") {
        reportBug("ouvirJunto", msg.message || "não foi possível entrar na sala");
        listenStatus(msg.message || "Não foi possível entrar.");
      } else if (msg.type === "closed") {
        const hostLeft = msg.reason === "host-left";
        reportBug("ouvirJunto",
          hostLeft ? "anfitrião encerrou a sala" : "conexão com a sala caiu", "aviso");
        if (hostLeft) {
          listenRoomEnded("O anfitrião encerrou a sala.");
        } else {
          const code = localStorage.getItem("muux-listen-last-room");
          listenRoomEnded("");
          scheduleListenRejoin(code);
        }
      }
    },
  });
  if (mode === "create") listenClient.create(code);
  else listenClient.join(code);
}

async function startListen(mode, root = document) {
  const relayInput = $("#listen-relay");
  const relayUrl = (relayInput
    ? relayInput.value : localStorage.getItem("muux-listen-relay") || "").trim();
  const nameInput = ($("#listen-sheet-name", root)?.value ??
    $("#listen-name", root)?.value ?? "").trim();
  const codeInput = $("#listen-sheet-code", root)?.value ??
    $("#listen-code", root)?.value ?? "";
  localStorage.setItem("muux-listen-relay", relayUrl);
  // Relay próprio preenchido nas opções avançadas continua valendo;
  // o padrão é conexão direta ponto a ponto em qualquer rede.
  if (relayUrl || globalThis.muuxListenRelay?.send) {
    const code = mode === "create" ? newRoomCode()
      : listen.normalizeRoomCode(codeInput);
    if (mode === "join" && code.length < 4) {
      return listenStatus("Digite o código da sala.");
    }
    listenStatus("Conectando…");
    try {
      attachListenClient(await listenTransport(code), mode, code, nameInput);
    } catch (error) {
      bugError("ouvirJunto", "relay não respondeu", error);
      listenStatus("Não foi possível conectar à sala agora. Confira a internet e tente de novo.");
    }
    return;
  }
  if (mode === "create") {
    listenStatus("Criando sala…");
    try {
      await startListenSession("create", null, nameInput);
    } catch (error) {
      bugError("ouvirJunto", "criar sala direta falhou", error);
      listenStatus("Não foi possível criar a sala agora. Confira a internet e tente de novo.");
    }
    return;
  }
  const code = normalizeDigits(codeInput);
  if (code.length !== 4) {
    return listenStatus("Digite o código de 4 dígitos da sala.");
  }
  listenStatus("Entrando na sala…");
  try {
    await startListenSession("join", code, nameInput);
    // Reserva pelo broker não confirma existência na conexão:
    // se o anfitrião não responder, avisa em vez de fingir sala.
    let tries = 0;
    const retry = setInterval(() => {
      tries += 1;
      if (!listenClient) { clearInterval(retry); return; }
      if (listenClient?.room && listenClient.members.length > 1 ||
          tries > 5) {
        clearInterval(retry);
        if (!(listenClient?.members.length > 1)) {
          listenStatus("Sala não encontrada. Confira o código.");
        }
        return;
      }
      listenClient?.join(code);
    }, 1000);
  } catch (error) {
    if (error.code === "not-found") {
      return listenStatus("Sala não encontrada. Confira o código.");
    }
    bugError("ouvirJunto", "entrar na sala falhou", error);
    listenStatus("Não foi possível conectar ao anfitrião agora. Confira a internet e tente de novo.");
  }
}

let webrtcHost = null;
let webrtcGuest = null;

function startListenWithTransport(transport, mode) {
  attachListenClient(transport, mode,
    mode === "join" ? ($("#listen-code")?.value || "") : null);
}

async function startLocalHost() {
  // Desktop: processo principal. Android: plugin nativo.
  let info = null;
  if (globalThis.muuxDesktop?.listenHostStart) {
    info = await globalThis.muuxDesktop.listenHostStart();
  } else if (globalThis.Capacitor?.Plugins?.MuuxLogin?.listenHostStart) {
    info = await globalThis.Capacitor.Plugins.MuuxLogin.listenHostStart();
  }
  if (!info?.ok || !info.addresses?.length) {
    reportBug("ouvirJunto", info?.message || "servidor local indisponível neste aparelho");
    return listenStatus(info?.message ||
      "Servidor local só no app Android ou de computador, na mesma rede Wi-Fi.");
  }
  const address = info.addresses[0];
  const relayInput = $("#listen-relay");
  if (relayInput) relayInput.value = address;
  startListenWithTransport(listen.webSocketTransport(address), "create");
  listenStatus(`Servidor neste aparelho: convidados na mesma Wi-Fi entram com o endereço ${address} e o código da sala.`);
}

function wireListenCard() {
  $("#listen-create")?.addEventListener("click", () => startListen("create"));
  $("#listen-host-local")?.addEventListener("click", startLocalHost);
  $("#listen-webrtc-host")?.addEventListener("click", async () => {
    webrtcHost = new WebRtcHost();
    const code = await webrtcHost.inviteCode();
    const input = $("#listen-invite");
    if (input) input.value = code;
    startListenWithTransport(webrtcHost.transport, "create");
    listenStatus("Convite gerado: copie o código e mande ao convidado.");
  });
  $("#listen-webrtc-join")?.addEventListener("click", async () => {
    webrtcGuest = new WebRtcGuest();
    try {
      const answer = await webrtcGuest.answerCode($("#listen-invite")?.value || "");
      const input = $("#listen-invite");
      if (input) input.value = answer;
      const transport = await webrtcGuest.channelReady;
      startListenWithTransport(transport, "join");
      listenStatus("Resposta gerada: devolva o código ao anfitrião (código da sala já preenchido entra ao conectar).");
    } catch (error) {
      bugError("ouvirJunto", "responder convite direto falhou", error);
      listenStatus("Convite inválido.");
    }
  });
  $("#listen-webrtc-accept")?.addEventListener("click", async () => {
    if (!webrtcHost) return listenStatus("Gere o convite primeiro.");
    try {
      await webrtcHost.acceptAnswer($("#listen-invite")?.value || "");
      listenStatus("Resposta aceita. Conectando direto entre os aparelhos…");
    } catch (error) {
      bugError("ouvirJunto", "aceitar resposta direta falhou", error);
      listenStatus("Resposta inválida ou rede bloqueou a conexão direta. Use o relay.");
    }
  });
  $("#listen-join")?.addEventListener("click", () => startListen("join"));
  $("#listen-code")?.addEventListener("input", (e) => {
    e.target.value = normalizeDigits(e.target.value);
  });
  $("#listen-code")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") startListen("join");
  });
  if (listenClient?.room) paintListenRoom();
}


// ---------- Bugs: página e cópia ----------
async function copyBugText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // WebView antiga sem clipboard assíncrono: textarea temporária.
    try {
      const area = document.createElement("textarea");
      area.value = text;
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.append(area);
      area.select();
      const ok = document.execCommand("copy");
      area.remove();
      return ok;
    } catch {
      return false;
    }
  }
}

function paintBugs() {
  const list = $("#bugs-list");
  if (!list) return;
  const entries = bugLog.entries();
  const count = $("#bugs-count");
  if (count) {
    const erros = entries.filter((e) => e.level === "erro").length;
    count.innerHTML = `<span class="status-dot${erros ? " is-error" : ""}"></span>${
      entries.length ? `${entries.length} ${entries.length === 1 ? "registro" : "registros"}` : "Nenhum bug"}`;
  }
  const copyAll = $("#bugs-copy-all");
  if (copyAll) copyAll.disabled = !entries.length;
  const clear = $("#bugs-clear");
  if (clear) clear.disabled = !entries.length;
  if (!entries.length) {
    list.innerHTML = `
      <div class="bugs-empty">
        <span class="bugs-empty-icon">${icon("check", 26)}</span>
        <strong>Nenhum bug nesta sessão</strong>
        <span>Quando algo falhar em qualquer ferramenta, aparece aqui.</span>
      </div>`;
    return;
  }
  list.innerHTML = [...entries].reverse().map((entry) => `
    <article class="bug-item is-${esc(entry.level)}">
      <span class="bug-dot" aria-hidden="true"></span>
      <div class="bug-body">
        <div class="bug-head">
          <span class="bug-area">${esc(BUG_AREAS[entry.area] || "Sistema")}</span>
          <span class="bug-level">${esc(entry.level)}</span>
          <time class="bug-time">${esc(bugStamp(entry.at))}${entry.count > 1 ? ` · ×${entry.count}` : ""}</time>
        </div>
        <p class="bug-message">${esc(entry.message)}</p>
      </div>
      <button type="button" class="bug-copy" data-bug-copy="${entry.id}"
        aria-label="Copiar este bug" title="Copiar este bug">
        ${icon("copy", 17)}<span>Copiar</span>
      </button>
    </article>`).join("");
  list.querySelectorAll("[data-bug-copy]").forEach((button) => {
    button.addEventListener("click", async () => {
      const entry = bugLog.entries().find((e) => e.id === Number(button.dataset.bugCopy));
      if (!entry) return;
      const ok = await copyBugText(formatBug(entry));
      toast(ok ? "Bug copiado." : "Não foi possível copiar.");
      if (ok) {
        button.classList.add("is-copied");
        button.querySelector("span").textContent = "Copiado";
        setTimeout(() => {
          button.classList.remove("is-copied");
          const label = button.querySelector("span");
          if (label) label.textContent = "Copiar";
        }, 1800);
      }
    });
  });
}


// ---------- Atualizações (releases públicas do GitHub) ----------
const updateState = { message: "", busy: false };
function updatePlatform() {
  if (globalThis.Capacitor?.isNativePlatform?.()) return "android";
  if (globalThis.muuxDesktop) {
    return /windows/i.test(navigator.userAgent) ? "windows" : "linux-appimage";
  }
  return "web";
}
function paintUpdateStatus() {
  const el = $("#update-status");
  if (el) el.textContent = updateState.message;
}
async function installUpdate(result) {
  const { asset, sha256, version } = result;
  if (!asset) { toast(result.message); return; }
  updateState.message = `Baixando a versão ${version}…`;
  paintUpdateStatus();
  try {
    if (globalThis.muuxDesktop?.updateDownloadInstall) {
      const r = await globalThis.muuxDesktop.updateDownloadInstall({
        url: asset.browser_download_url || asset.url, name: asset.name, sha256,
      });
      if (!r?.ok) throw new Error(r?.message || "falha");
      updateState.message = "Instalador aberto. Siga as instruções na tela.";
    } else if (globalThis.Capacitor?.Plugins?.MuuxLogin?.installUpdate) {
      const r = await globalThis.Capacitor.Plugins.MuuxLogin.installUpdate({
        url: asset.browser_download_url || asset.url, name: asset.name,
        sha256: sha256 || "",
      });
      if (r && r.ok === false) throw new Error(r.message || "falha");
      updateState.message = "Instalador aberto. Confirme a instalação no aparelho.";
    } else {
      window.open(result.notesUrl || updater.RELEASES_PAGE_URL, "_blank", "noopener");
      updateState.message = "Abra a página de versões para baixar a nova versão.";
    }
  } catch {
    updateState.message = "Não foi possível baixar a atualização. Tente de novo.";
    toast(updateState.message);
  }
  paintUpdateStatus();
}
async function checkUpdates({ manual = false } = {}) {
  if (updatePlatform() === "web") return; // site não instala versão
  if (updateState.busy) return;
  updateState.busy = true;
  if (manual) { updateState.message = "Verificando…"; paintUpdateStatus(); }
  try {
    const result = await updater.checkForUpdate({
      currentVersion: MUUX_VERSION, platform: updatePlatform(),
    });
    updateState.message = result.message || "";
    paintUpdateStatus();
    if (result.status === "disponivel") {
      confirmAction({
        title: `Muux ${result.version} disponível`,
        message: "Quer baixar e instalar a nova versão agora?",
        confirmLabel: "Baixar e instalar",
        onConfirm: () => installUpdate(result),
      });
    } else if (manual && result.status === "erro") {
      toast(result.message);
    }
  } finally {
    updateState.busy = false;
  }
}

function renderSettingsPage(section = settingsSection, { push = false } = {}) {
  if (BLOCKED_SECTIONS.has(section)) section = "main";
  // Atualizações não existe na web (nada para instalar no site).
  if (section === "updates" && !globalThis.muuxDesktop && !globalThis.Capacitor) {
    section = "main";
  }
  settingsSection = section;
  if (push) history.pushState({ muux: navIndex, depth: 0, settings: section }, "");
  beginRender();
  const d = settings.discord;
  // Plataforma deste aparelho: opção de outro aparelho nem aparece
  // (exibição condicional, nada removido do app).
  const platform = globalThis.muuxDesktop ? "desktop"
    : globalThis.Capacitor ? "mobile" : "web";
  const onPlatform = (pref) => prefVisibleOn(pref, platform);
  const bridge = discordBridge();
  const discordBlocked = !bridge; // web/mobile: só no aplicativo de PC
  const toggle = (id, label, desc, value, main = false, disabled = false) => `
    <div class="settings-line${main ? " is-main" : ""}${disabled ? " is-disabled" : ""}">
      <div class="settings-line-text">
        <span class="settings-line-label" id="${id}-label">${label}</span>
        ${desc ? `<span class="settings-line-desc">${desc}</span>` : ""}
      </div>
      <button type="button" class="switch" role="switch" id="${id}"${disabled ? " disabled" : ""}
        aria-checked="${value ? "true" : "false"}" aria-labelledby="${id}-label">
        <span class="switch-thumb"></span>
      </button>
    </div>`;
  view.innerHTML = `
  <div class="settings-page">
    <header class="settings-head">
      <h1>Configurações</h1>
      
    </header>

    <section class="settings-card" aria-labelledby="settings-discord-title">
      <div class="settings-card-head">
        <span class="settings-card-icon">${icon("audio-lines", 20)}</span>
        <div class="settings-card-titles">
          <h2 id="settings-discord-title">Conectar com Discord</h2>
          <p>Mostre o que está tocando no seu perfil.</p>
        </div>
        <span class="status-pill" id="discord-status-pill">
          <span class="status-dot" aria-hidden="true"></span>
          <span id="discord-status" role="status"></span>
        </span>
      </div>

      <div class="discord-layout">
        <div class="discord-controls">
          ${toggle("discord-enabled", "Mostrar o que estou ouvindo",
            discordBlocked ? discordUnavailableText() : "Ocultar limpa a presença na hora.",
            d.enabled, true, discordBlocked)}

          <div class="settings-group">
            <h3>Conexão</h3>
            <div class="settings-connect">
              <button type="button" class="btn-connect" id="discord-connect"${discordBlocked ? " disabled" : ""}>Conectar</button>
            </div>
            ${bridge
              ? `<p class="settings-help">Conecta direto com o Discord aberto neste computador, sem login e sem abrir o navegador. Aparece com uma música tocando e o compartilhamento de atividade ligado no Discord (Privacidade de atividade).</p>`
              : `<p class="settings-help">${discordUnavailableText()} Abra o Muux no computador, com o Discord aberto lá.</p>`}
            <p class="settings-help" id="discord-diag" role="status"></p>
            <details class="settings-more">
              <summary>Como funciona ${icon("chevron-down", 16)}</summary>
              <p>A conexão é direta com o aplicativo do Discord aberto
              neste computador, sem login. Com o Discord fechado, fica
              desconectado e tenta de novo sozinho. No celular, o
              Discord não aceita presença de outros aplicativos.</p>
            </details>
          </div>

          <div class="settings-group">
            <h3>Layout do card</h3>
            <div class="settings-grid">
              <label class="settings-field"><span>Linha 1</span>
                <input type="text" id="discord-details" maxlength="128"${discordBlocked ? " disabled" : ""} value="${esc(d.detailsTemplate)}"></label>
              <label class="settings-field"><span>Linha 2</span>
                <input type="text" id="discord-state" maxlength="128"${discordBlocked ? " disabled" : ""} value="${esc(d.stateTemplate)}"></label>
            </div>
            <div class="var-chips" aria-label="Inserir variável na linha selecionada">
              <span>Inserir:</span>
              <button type="button" class="var-chip"${discordBlocked ? " disabled" : ""} data-var="{titulo}">{titulo}</button>
              <button type="button" class="var-chip"${discordBlocked ? " disabled" : ""} data-var="{artista}">{artista}</button>
              <button type="button" class="var-chip"${discordBlocked ? " disabled" : ""} data-var="{album}">{album}</button>
            </div>
            ${toggle("discord-cover", "Capa do álbum", "", d.showCover, false, discordBlocked)}
            ${toggle("discord-timestamps", "Tempo decorrido e restante",
              "Barra de progresso no card.", d.showTimestamps, false, discordBlocked)}
            ${toggle("discord-paused", "Continuar mostrando quando pausado", "", d.showWhenPaused, false, discordBlocked)}
            ${toggle("discord-listen-button", "Botão Ouvir junto", "Quem clicar abre o site e entra na sua sala.", d.showListenButton, false, discordBlocked)}
            <details class="settings-more settings-button-group" ${d.buttonLabel || d.buttonUrl ? "open" : ""}>
              <summary>Botão no card <span class="muted">(opcional)</span> ${icon("chevron-down", 16)}</summary>
              <div class="settings-grid">
                <label class="settings-field"><span>Texto do botão</span>
                  <input type="text" id="discord-button-label" maxlength="32"${discordBlocked ? " disabled" : ""} value="${esc(d.buttonLabel)}"></label>
                <label class="settings-field"><span>Link (https://)</span>
                  <input type="url" id="discord-button-url"${discordBlocked ? " disabled" : ""} value="${esc(d.buttonUrl)}"></label>
              </div>
            </details>
          </div>
        </div>

        <aside class="discord-preview-col" aria-label="Prévia">
          <p class="discord-preview-label">Prévia</p>
          <div id="discord-preview">${discordPreviewHtml()}</div>
        </aside>
      </div>
    </section>

    <section class="settings-card" aria-labelledby="settings-prefs-title">
      <div class="settings-card-head">
        <span class="settings-card-icon">${icon("settings", 20)}</span>
        <div class="settings-card-titles">
          <h2 id="settings-prefs-title">Preferências</h2>
          <p>Personalize o Muux.</p>
        </div>
      </div>
      <div class="settings-group"><h3>Aparência</h3>
        ${toggle("pref-gradient", "Gradiente da capa", "Cor da capa no topo das páginas e do player.", settings.prefs.coverGradient)}
        ${toggle("pref-mini-color", "Miniplayer na cor da capa", "Desligado, fica neutro.", settings.prefs.miniplayerColor)}
        ${toggle("pref-anim", "Animações do player", "Expandir e retrair suaves.", settings.prefs.playerAnimations)}
      </div>
      <div class="settings-group"><h3>Letra</h3>
        ${onPlatform("lyricsPreview") ? toggle("pref-lyric-preview", "Prévia da letra no player", "Linha atual acima do título.", settings.prefs.lyricsPreview) : ""}
        <div class="settings-line"><div class="settings-line-text">
          <span class="settings-line-label" id="pref-lyrics-size-label">Tamanho da letra</span>
          <span class="settings-line-desc">Na tela de letra sincronizada.</span></div>
          <select id="pref-lyrics-size" class="settings-select" aria-labelledby="pref-lyrics-size-label">
            <option value="pequena" ${settings.prefs.lyricsSize === "pequena" ? "selected" : ""}>Pequena</option>
            <option value="normal" ${settings.prefs.lyricsSize === "normal" ? "selected" : ""}>Normal</option>
            <option value="grande" ${settings.prefs.lyricsSize === "grande" ? "selected" : ""}>Grande</option>
          </select></div>
      </div>
      <div class="settings-group"><h3>Início</h3>
        ${toggle("pref-home-replay", "Ouvir de novo", "", settings.prefs.homeReplay)}
        ${toggle("pref-home-artists", "Seus artistas / Artistas em alta", "", settings.prefs.homeArtists)}
        ${toggle("pref-home-foryou", "Feito para você", "", settings.prefs.homeForYou)}
        ${toggle("pref-home-albums", "Álbuns para você / em alta", "", settings.prefs.homeAlbums)}
        ${toggle("pref-home-trending", "Em alta", "", settings.prefs.homeTrending)}
      </div>
      <div class="settings-group"><h3>Reprodução e fila</h3>
        ${toggle("pref-autoplay-radio", "Continuar com rádio no fim da fila", "Ao acabar a fila, monta um rádio a partir da última música.", settings.prefs.autoplayRadio)}
        ${toggle("pref-skip-explicit", "Pular músicas explícitas", "Na fila, avança direto para a próxima.", settings.prefs.skipExplicit)}
      </div>
      <div class="settings-group"><h3>Listas</h3>
        ${toggle("pref-explicit-badge", "Selo de conteúdo explícito", "Mostra o “E” ao lado das músicas explícitas.", settings.prefs.showExplicitBadge)}
        ${toggle("pref-compact-lists", "Listas compactas", "Linhas mais baixas, mais músicas na tela.", settings.prefs.compactLists)}
      </div>
      <div class="settings-group"><h3>Histórico e privacidade</h3>
        ${toggle("pref-save-search", "Guardar buscas recentes", "Desligado, novas buscas não ficam guardadas.", settings.prefs.saveSearchHistory)}
      </div>
      ${(typeof Notification !== "undefined" ||
          (onPlatform("keepScreenOn") && navigator.wakeLock)) ? `
      <div class="settings-group"><h3>Avisos do aparelho</h3>
        ${typeof Notification !== "undefined"
          ? toggle("pref-notifications", "Avisar ao trocar de música", "Notificação com a música que começou.", settings.prefs.trackNotifications) : ""}
        ${onPlatform("keepScreenOn") && navigator.wakeLock
          ? toggle("pref-keep-screen", "Manter a tela acesa tocando", "Enquanto a música toca, a tela não apaga.", settings.prefs.keepScreenOn) : ""}
      </div>` : ""}
    </section>

    <section class="settings-card" aria-labelledby="settings-accessibility-title">
      <div class="settings-card-head">
        <span class="settings-card-icon">${icon("accessibility", 20)}</span>
        <div class="settings-card-titles">
          <h2 id="settings-accessibility-title">Acessibilidade</h2>
          <p>Leitura, toque e movimento.</p>
        </div>
      </div>
      <div class="settings-line"><div class="settings-line-text">
        <span class="settings-line-label" id="a11y-text-size-label">Tamanho do texto</span>
        <span class="settings-line-desc">Amplia a interface.</span></div>
        <select id="a11y-text-size" class="settings-select" aria-labelledby="a11y-text-size-label">
          <option value="normal" ${settings.prefs.textSize === "normal" ? "selected" : ""}>Normal</option>
          <option value="grande" ${settings.prefs.textSize === "grande" ? "selected" : ""}>Grande</option>
          <option value="maior" ${settings.prefs.textSize === "maior" ? "selected" : ""}>Maior</option>
        </select></div>
      ${toggle("a11y-contrast", "Contraste alto", "Texto e bordas mais fortes.", settings.prefs.highContrast)}
      ${toggle("a11y-reduce-motion", "Reduzir animações", "Menos movimento na interface.", settings.prefs.reduceMotion)}
      ${toggle("a11y-large-targets", "Alvos de toque maiores", "Botões e linhas mais altos.", settings.prefs.largeTargets)}
      ${toggle("a11y-visible-focus", "Foco visível", "Contorno forte ao navegar.", settings.prefs.visibleFocus)}
      <div class="settings-line"><div class="settings-line-text">
        <span class="settings-line-label" id="a11y-lyrics-size-label">Tamanho da letra</span>
        <span class="settings-line-desc">Na tela de letra sincronizada.</span></div>
        <select id="a11y-lyrics-size" class="settings-select" aria-labelledby="a11y-lyrics-size-label">
          <option value="pequena" ${settings.prefs.lyricsSize === "pequena" ? "selected" : ""}>Pequena</option>
          <option value="normal" ${settings.prefs.lyricsSize === "normal" ? "selected" : ""}>Normal</option>
          <option value="grande" ${settings.prefs.lyricsSize === "grande" ? "selected" : ""}>Grande</option>
        </select></div>
      ${toggle("a11y-reduce-transparency", "Reduzir gradientes e transparências", "Fundos sólidos, sem brilho da capa.", settings.prefs.reduceTransparency)}
    </section>

    <section class="settings-card" aria-labelledby="settings-data-title">
      <div class="settings-card-head">
        <span class="settings-card-icon">${icon("gauge", 20)}</span>
        <div class="settings-card-titles">
          <h2 id="settings-data-title">Dados e cache</h2>
          <p>Economia de dados e músicas guardadas.</p>
        </div>
      </div>
      ${toggle("data-saver-manual", "Economia de dados",
        "Qualidade menor, sem pré-carregar nem baixar para o cache.",
        settings.prefs.dataSaverManual, true)}
      <p class="settings-help" id="data-saver-status" role="status"></p>
      <div class="cache-limit-block">
        <div class="cache-limit-head">
          <span class="settings-line-label" id="cache-limit-label">Cache de músicas ouvidas</span>
          <strong class="cache-limit-value" id="cache-limit-value-label">${formatCacheLimitMb(settings.prefs.cacheLimitMb)}</strong>
        </div>
        <span class="settings-line-desc">Guardadas no aparelho para ouvir sem internet. As mais antigas saem ao passar do limite. Máximo de 2 GB.</span>
        <input type="range" id="cache-limit-slider" class="cache-limit-slider"
          min="0" max="${MAX_CACHE_LIMIT_MB}" step="${CACHE_LIMIT_STEP_MB}"
          value="${settings.prefs.cacheLimitMb}"
          aria-labelledby="cache-limit-label" aria-valuetext="${formatCacheLimitMb(settings.prefs.cacheLimitMb)}">
        <div class="cache-limit-scale" aria-hidden="true">
          <span>Desligado</span><span id="cache-limit-max">${formatCacheLimitMb(MAX_CACHE_LIMIT_MB)}</span>
        </div>
        <p class="settings-help" id="device-free-space" role="status">Espaço disponível: …</p>
      </div>
      <div class="settings-line"><div class="settings-line-text">
        <span class="settings-line-label">Uso do cache</span>
        <span class="settings-line-desc" id="cache-usage">—</span></div>
        <button type="button" class="btn-connect" id="cache-clear">Limpar cache</button>
      </div>
    </section>

    <section class="settings-card" aria-labelledby="settings-stats-title">
      <div class="settings-card-head">
        <span class="settings-card-icon">${icon("chart-column", 20)}</span>
        <div class="settings-card-titles">
          <h2 id="settings-stats-title">Estatísticas</h2>
          <p>O que você ouviu no Muux.</p>
        </div>
      </div>
      ${statsSectionHtml()}
    </section>

    <section class="settings-card" aria-labelledby="settings-updates-title">
      <div class="settings-card-head">
        <span class="settings-card-icon">${icon("download", 20)}</span>
        <div class="settings-card-titles">
          <h2 id="settings-updates-title">Atualizações</h2>
          <p>Versão instalada: Muux ${MUUX_VERSION}.</p>
        </div>
      </div>
      <p class="settings-help" id="update-status" role="status">${esc(updateState.message || "")}</p>
      <div class="settings-line"><div class="settings-line-text">
        <span class="settings-line-label">Nova versão</span>
        <span class="settings-line-desc">Só instala depois da sua confirmação.</span></div>
        <button type="button" class="btn-connect" id="update-check">Verificar atualizações</button>
      </div>
      ${toggle("pref-check-updates", "Verificar ao abrir o Muux",
        "Avisa se houver versão nova; nunca instala sozinho.",
        settings.prefs.checkUpdatesOnOpen)}
    </section>


    <section class="settings-card" aria-labelledby="settings-about-title">
      <div class="settings-card-head">
        <span class="settings-card-icon">${icon("disc-3", 20)}</span>
        <div class="settings-card-titles">
          <h2 id="settings-about-title">Sobre</h2>
        </div>
      </div>
      <dl class="about-rows">
        <div class="about-row"><dt>Versão</dt><dd>Muux ${MUUX_VERSION}</dd></div>
        <div class="about-row"><dt>Motor da faixa atual</dt>
          <dd id="settings-engine">${engine === "audio" ? "Próprio" : engine === "iframe" ? "Incorporado (fallback)" : "—"}</dd></div>
      </dl>
    </section>
  </div>`;

  // Subpáginas: principal só com a lista de itens separados e o
  // Sobre no final; cada item abre a própria página, com voltar.
  const page = $(".settings-page", view);
  const head = $(".settings-head", view);
  const cards = {
    discord: page.querySelector('[aria-labelledby="settings-discord-title"]'),
    prefs: page.querySelector('[aria-labelledby="settings-prefs-title"]'),
    stats: page.querySelector('[aria-labelledby="settings-stats-title"]'),
    accessibility: page.querySelector('[aria-labelledby="settings-accessibility-title"]'),
    data: page.querySelector('[aria-labelledby="settings-data-title"]'),
    updates: page.querySelector('[aria-labelledby="settings-updates-title"]'),
    about: page.querySelector('[aria-labelledby="settings-about-title"]'),
  };
  const titles = { main: "Configurações", discord: "Discord", stats: "Estatísticas", bugs: "Bugs", import: "Importar", listen: "Ouvir junto", accessibility: "Acessibilidade", prefs: "Preferências", data: "Dados e cache", updates: "Atualizações" };
  head.querySelector("h1").textContent = titles[section] || "Configurações";
  // página interna de Configurações tem botão voltar visível
  // junto ao título, só no computador (no celular o voltar do
  // aparelho já retorna; exibição condicional por dispositivo).
  if (section !== "main" && section !== "listen" &&
      platform === "desktop") {
    const back = document.createElement("button");
    back.type = "button";
    back.className = "settings-back";
    back.innerHTML = `${icon("arrow-left", 20)}<span>Voltar</span>`;
    back.setAttribute("aria-label", "Voltar para Configurações");
    back.addEventListener("click", () =>
      renderSettingsPage("main", { push: true }));
    head.prepend(back);
  }
  for (const [key, el] of Object.entries(cards)) {
    if (!el) continue;
    el.hidden = section === "main"
      ? key !== "about"
      : key !== section;
  }
  if (section === "main") {
    const nav = document.createElement("section");
    nav.className = "settings-card settings-nav";
    nav.innerHTML = [
      ["prefs", "settings", "Preferências", "Aparência, letra e início"],
      ["accessibility", "accessibility", "Acessibilidade", "Leitura, toque e movimento"],
      ["data", "gauge", "Dados e cache", "Economia de dados e cache offline"],
      // Na web não há versão para instalar: item oculto.
      ...(platform === "web" ? [] :
        [["updates", "download", "Atualizações", "Verificar e instalar nova versão"]]),
      ["discord", "audio-lines", "Conectar com Discord", "Mostrar o que estou ouvindo"],
      ["bugs", "circle-alert", "Bugs", "Erros de todas as ferramentas"],
    ].map(([key, ic, label, desc, blocked]) => `
      <button type="button" class="settings-nav-row" data-settings-go="${key}" ${blocked ? "disabled" : ""}>
        <span class="settings-card-icon">${icon(ic, 20)}</span>
        <span class="settings-nav-text"><strong>${label}</strong><span>${desc}</span></span>
        ${icon("chevron-right", 20)}
      </button>`).join("");
    cards.about.before(nav);
    nav.querySelectorAll("[data-settings-go]").forEach((b) =>
      b.addEventListener("click", () => renderSettingsPage(b.dataset.settingsGo, { push: true })));
  }
  if (section === "stats") {
    view.querySelectorAll("[data-insights-period]").forEach((b) =>
      b.addEventListener("click", () => {
        insightsPeriod = b.dataset.insightsPeriod;
        renderSettingsPage("stats");
      }));
    dl.listDownloads().then((downloads) => {
      const el = $("#stats-downloads");
      if (el) el.textContent = downloads.length
        ? `${downloads.length} · ${dl.formatBytes(dl.totalBytes(downloads))}` : "0";
    }).catch((error) => bugError("downloads", "contar downloads nas estatísticas falhou", error));
  }
  if (section === "import" || section === "listen") {
    const wrap = document.createElement("div");
    wrap.innerHTML = section === "import" ? importCardHtml() : listenCardHtml();
    page.append(...wrap.children);
    if (section === "import") wireImportCard();
    else wireListenCard();
  }
  if (section === "bugs") {
    const card = document.createElement("section");
    card.className = "settings-card bugs-card";
    card.innerHTML = `
      <div class="settings-card-head">
        <span class="settings-card-icon">${icon("circle-alert", 20)}</span>
        <div class="settings-card-titles"><h2>Bugs</h2>
        <p>Erros de todas as ferramentas, nesta sessão.</p></div>
        <span class="status-pill" id="bugs-count"></span>
      </div>
      <div class="bugs-meta">
        <span>Muux ${MUUX_VERSION}</span>
        <span aria-hidden="true">·</span>
        <span>Motor: ${engine === "audio" ? "próprio" : engine === "iframe" ? "incorporado" : "—"}</span>
      </div>
      <div class="bugs-actions">
        <button type="button" class="btn-connect bugs-copy-all" id="bugs-copy-all">
          ${icon("copy", 18)} Copiar todos os bugs</button>
        <button type="button" class="btn-connect is-disconnect" id="bugs-clear">
          ${icon("trash-2", 18)} Limpar</button>
      </div>
      <div class="bugs-list" id="bugs-list" aria-live="polite"></div>`;
    page.append(card);
    card.querySelector("#bugs-copy-all").addEventListener("click", async () => {
      const ok = await copyBugText(formatAllBugs(bugLog.entries(), { engine }));
      toast(ok ? "Todos os bugs copiados." : "Não foi possível copiar.");
    });
    card.querySelector("#bugs-clear").addEventListener("click", () => {
      bugLog.clear();
      diagLog.clear();
      paintBugs();
      toast("Bugs limpos.");
    });
    paintBugs();
  }
  const onChange = (immediate = false) => {
    persistSettings();
    paintDiscordPreview();
    paintDiscordStatus();
    scheduleDiscordSync(immediate);
  };
  $("#discord-connect")?.addEventListener("click", () => {
    if (discordStatus === "connected") disconnectDiscord();
    else connectDiscord();
  });
  const bindSwitch = (id, key, immediate = false) => {
    $(id)?.addEventListener("click", (ev) => {
      const next = ev.currentTarget.getAttribute("aria-checked") !== "true";
      ev.currentTarget.setAttribute("aria-checked", String(next));
      settings.discord[key] = next;
      onChange(immediate);
    });
  };
  bindSwitch("#discord-enabled", "enabled", true); // ocultar limpa na hora
  const bindPref = (id, key) => {
    $(id)?.addEventListener("click", (ev) => {
      const next = ev.currentTarget.getAttribute("aria-checked") !== "true";
      ev.currentTarget.setAttribute("aria-checked", String(next));
      settings.prefs[key] = next;
      persistSettings();
      applyPrefs();
    });
  };
  bindPref("#pref-gradient", "coverGradient");
  bindPref("#pref-mini-color", "miniplayerColor");
  bindPref("#pref-anim", "playerAnimations");
  bindPref("#pref-lyric-preview", "lyricsPreview");
  bindPref("#pref-home-replay", "homeReplay");
  bindPref("#pref-home-artists", "homeArtists");
  bindPref("#pref-home-foryou", "homeForYou");
  bindPref("#pref-home-albums", "homeAlbums");
  bindPref("#pref-home-trending", "homeTrending");
  bindPref("#pref-autoplay-radio", "autoplayRadio");
  bindPref("#pref-skip-explicit", "skipExplicit");
  bindPref("#pref-explicit-badge", "showExplicitBadge");
  bindPref("#pref-compact-lists", "compactLists");
  bindPref("#pref-save-search", "saveSearchHistory");
  bindPref("#pref-keep-screen", "keepScreenOn");
  $("#pref-notifications")?.addEventListener("click", async (ev) => {
    const next = ev.currentTarget.getAttribute("aria-checked") !== "true";
    if (next && typeof Notification !== "undefined" &&
        Notification.permission === "default") {
      await Notification.requestPermission().catch(() => {});
    }
    const allowed = !next || (typeof Notification !== "undefined" &&
      Notification.permission === "granted");
    ev.currentTarget.setAttribute("aria-checked", String(next && allowed));
    settings.prefs.trackNotifications = next && allowed;
    if (next && !allowed) toast("Permita as notificações para ativar.");
    persistSettings(); applyPrefs();
  });
  bindPref("#a11y-contrast", "highContrast");
  bindPref("#a11y-reduce-motion", "reduceMotion");
  bindPref("#a11y-large-targets", "largeTargets");
  bindPref("#a11y-visible-focus", "visibleFocus");
  bindPref("#a11y-reduce-transparency", "reduceTransparency");
  $("#a11y-text-size")?.addEventListener("change", (ev) => {
    settings.prefs.textSize = ev.target.value;
    persistSettings(); applyPrefs();
  });
  $("#a11y-lyrics-size")?.addEventListener("change", (ev) => {
    settings.prefs.lyricsSize = ev.target.value;
    persistSettings(); applyPrefs();
  });
  $("#pref-lyrics-size")?.addEventListener("change", (ev) => {
    settings.prefs.lyricsSize = ev.target.value;
    persistSettings();
    applyPrefs();
  });
  bindSwitch("#discord-cover", "showCover");
  bindSwitch("#discord-timestamps", "showTimestamps");
  bindSwitch("#discord-paused", "showWhenPaused", true);
  bindSwitch("#discord-listen-button", "showListenButton", true);
  const bindText = (id, key) => {
    $(id).addEventListener("input", (ev) => {
      settings.discord[key] = ev.target.value;
      onChange();
    });
  };
  bindText("#discord-details", "detailsTemplate");
  bindText("#discord-state", "stateTemplate");
  bindText("#discord-button-label", "buttonLabel");
  bindText("#discord-button-url", "buttonUrl");
  // Chips inserem a variável na última linha focada (padrão: Linha 1).
  let lastTemplateInput = $("#discord-details");
  for (const id of ["#discord-details", "#discord-state"]) {
    $(id).addEventListener("focus", (ev) => { lastTemplateInput = ev.target; });
  }
  for (const chip of view.querySelectorAll(".var-chip")) {
    chip.addEventListener("click", () => {
      const input = lastTemplateInput;
      const at = input.selectionStart ?? input.value.length;
      input.value = input.value.slice(0, at) + chip.dataset.var + input.value.slice(input.selectionEnd ?? at);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.focus();
      const pos = at + chip.dataset.var.length;
      input.setSelectionRange(pos, pos);
    });
  }
  $("#data-saver-manual")?.addEventListener("click", (ev) => {
    const next = ev.currentTarget.getAttribute("aria-checked") !== "true";
    ev.currentTarget.setAttribute("aria-checked", String(next));
    settings.prefs.dataSaverManual = next;
    persistSettings();
    if (next) cancelPendingCache();
    refreshDataSaver({ announce: false });
  });
  // Slider preciso (passo de 10 MB): arrastar mostra o valor na
  // hora; soltar salva e aplica o LRU. O máximo é o menor entre
  // 2 GB e o espaço livre do aparelho (paintDataSaverSettings).
  const cacheSlider = $("#cache-limit-slider");
  const paintCacheSlider = () => {
    if (!cacheSlider) return;
    const mb = Number(cacheSlider.value) || 0;
    const max = Number(cacheSlider.max) || MAX_CACHE_LIMIT_MB;
    cacheSlider.style.setProperty("--fill", `${max ? (mb / max) * 100 : 0}%`);
    cacheSlider.setAttribute("aria-valuetext", formatCacheLimitMb(mb));
    const label = $("#cache-limit-value-label");
    if (label) label.textContent = formatCacheLimitMb(mb);
  };
  cacheSlider?.addEventListener("input", paintCacheSlider);
  cacheSlider?.addEventListener("change", () => {
    settings.prefs.cacheLimitMb = snapCacheLimitMb(cacheSlider.value, {
      freeBytes: deviceStorage?.freeBytes,
      cacheBytes: lastCacheUsageBytes,
    });
    cacheSlider.value = String(settings.prefs.cacheLimitMb);
    paintCacheSlider();
    persistSettings();
    enforceCacheLimit().then(() => paintDataSaverSettings());
  });
  paintCacheSlider();
  $("#cache-clear")?.addEventListener("click", async () => {
    await dl.clearCache().catch((error) =>
      bugError("dados", "limpar o cache falhou", error));
    cachedIds.clear();
    toast("Cache limpo.");
    paintDataSaverSettings();
  });
  paintDataSaverSettings();
  bindPref("#pref-check-updates", "checkUpdatesOnOpen");
  $("#update-check")?.addEventListener("click", () => checkUpdates({ manual: true }));
  paintDiscordStatus();
}

// Espaço disponível: plugin Android (StatFs, livre real do
// celular) quando houver — aí o rótulo é "livre no aparelho".
// Senão a estimativa do navegador é só a cota que ele libera
// para o site (ex.: ~10 GB), não o livre do celular: o rótulo
// vira "disponível para o Muux". Sem leitura, freeBytes fica
// null e o slider vale só pelo teto de 2 GB.
let deviceStorage = null;
let lastCacheUsageBytes = 0;
async function readDeviceStorage() {
  try {
    const plugin = globalThis.Capacitor?.Plugins?.MuuxLogin;
    if (plugin?.storageInfo) {
      const native = await plugin.storageInfo();
      const free = Number(native?.freeBytes);
      if (Number.isFinite(free) && free >= 0) {
        deviceStorage = { freeBytes: free, totalBytes: Number(native.totalBytes) || null, source: "native" };
        return deviceStorage;
      }
    }
  } catch { /* cai para a estimativa do navegador */ }
  try {
    const estimate = await navigator.storage?.estimate?.();
    if (estimate && Number.isFinite(estimate.quota)) {
      deviceStorage = {
        freeBytes: Math.max(0, estimate.quota - (estimate.usage || 0)),
        totalBytes: estimate.quota,
        source: "estimate",
      };
      return deviceStorage;
    }
  } catch { /* sem estimativa nesta plataforma */ }
  deviceStorage = { freeBytes: null, totalBytes: null, source: null };
  return deviceStorage;
}

// Estado da economia + uso do cache na tela de Configurações
// (se ela estiver aberta). Sem tela, não faz nada.
function paintDataSaverSettings() {
  const status = $("#data-saver-status");
  if (status) {
    const kind = dataSaverState.connection?.kind;
    status.textContent = dataSaverState.source === "manual"
      ? "Ativada por você. Continua no Wi-Fi até você desligar."
      : dataSaverState.source === "auto"
        ? "Ativada automaticamente: dados móveis. Desliga sozinha no Wi-Fi."
        : kind === "wifi" || kind === "ethernet"
          ? "Desativada. Liga sozinha nos dados móveis."
          : "Desativada. Liga sozinha ao detectar dados móveis.";
    $("#data-saver-manual")?.setAttribute(
      "aria-checked", String(Boolean(settings.prefs.dataSaverManual)));
  }
  if ($("#cache-usage") || $("#cache-limit-slider")) {
    Promise.all([dl.listCache(), readDeviceStorage()]).then(([entries, storage]) => {
      lastCacheUsageBytes = cacheUsageBytes(entries);
      const el = $("#cache-usage");
      if (el) {
        el.textContent = `${dl.formatBytes(lastCacheUsageBytes)} de ${
          formatCacheLimitMb(settings.prefs.cacheLimitMb)} · ${
          entries.length} ${entries.length === 1 ? "música" : "músicas"}`;
      }
      const free = $("#device-free-space");
      if (free) {
        free.textContent = storage.freeBytes == null
          ? "Espaço disponível: indisponível nesta plataforma."
          : storage.source === "native"
            ? `Espaço livre no aparelho: ${dl.formatBytes(storage.freeBytes)}`
            : `Espaço disponível para o Muux: ${dl.formatBytes(storage.freeBytes)}`;
      }
      // Slider limitado ao que cabe: teto de 2 GB e espaço livre.
      // Se o limite salvo passar disso (ex.: aparelho encheu),
      // baixa para o máximo possível e aplica o LRU.
      const slider = $("#cache-limit-slider");
      if (slider) {
        const maxMb = cacheSliderMaxMb({
          freeBytes: storage.freeBytes, cacheBytes: lastCacheUsageBytes });
        slider.max = String(maxMb);
        const maxLabel = $("#cache-limit-max");
        if (maxLabel) maxLabel.textContent = formatCacheLimitMb(maxMb);
        if (settings.prefs.cacheLimitMb > maxMb) {
          settings.prefs.cacheLimitMb = maxMb;
          persistSettings();
          enforceCacheLimit().catch((error) => bugError("dados", "aplicar o limite do cache falhou", error));
        }
        slider.value = String(settings.prefs.cacheLimitMb);
        slider.dispatchEvent(new Event("input", { bubbles: true }));
      }
    }).catch(() => {});
  }
}

let insightsPeriod = "7d";
function statsSectionHtml() {
  const now = Date.now();
  const periods = [
    ["24h", "24 horas"], ["7d", "7 dias"], ["month", "Este mês"],
    ["all", "Todo o período"],
  ];
  const range = insights.periodRange(insightsPeriod, now);
  const sum = insights.summarizePeriod(store.listenLog, {
    from: range.from, to: range.to, limit: 10,
  });
  // Todo o período também conta o tempo e as execuções de antes do
  // registro detalhado (stats antigos, sem data por audição).
  const legacySeconds = insightsPeriod === "all"
    ? Math.max(0, store.stats.seconds -
        store.listenLog.reduce((acc, e) => acc + (e.seconds || 0), 0))
    : 0;
  const totalSeconds = sum.seconds + legacySeconds;
  const peak = sum.peakHour == null ? "—"
    : `${String(sum.peakHour).padStart(2, "0")}h–${String((sum.peakHour + 1) % 24).padStart(2, "0")}h`;
  const maxHour = Math.max(1, ...sum.byHour);
  const hourBars = sum.byHour.map((sec, h) => `
    <span class="insights-hour${h === sum.peakHour ? " is-peak" : ""}"
      title="${String(h).padStart(2, "0")}h: ${esc(insights.formatMinutes(sec))}">
      <i style="height:${Math.max(4, Math.round((sec / maxHour) * 100))}%"></i>
      ${h % 6 === 0 ? `<b>${String(h).padStart(2, "0")}h</b>` : "<b></b>"}
    </span>`).join("");
  const trackRows = sum.topTracks.filter((e) => !isBlockedItem(e.track));
  const artistRows = sum.topArtists;
  const albumRows = sum.topAlbums;
  // Imagem do artista: foto já conhecida (biblioteca/cache do
  // browse); sem foto, a capa da faixa dele; sem nada, ícone.
  const artistThumb = (a) => library().artists.find((x) =>
      (a.id && x.browseId === a.id) || x.title === a.name)?.thumbnail
    || cachedArtistThumbnail(a.id) || a.thumbnail || "";
  const statsCover = (item, round = false) =>
    `<span class="row-cover insights-cover${round ? " is-round" : ""}" aria-hidden="true">${coverHtml(item)}</span>`;
  const monthNames = ["janeiro", "fevereiro", "março", "abril", "maio",
    "junho", "julho", "agosto", "setembro", "outubro", "novembro",
    "dezembro"];
  const archiveKeys = Object.keys(store.insightsArchive || {}).sort().reverse();
  const archiveHtml = archiveKeys.length ? `
    <div class="section-head"><h2>Meses anteriores</h2></div>
    <div class="rows">${archiveKeys.map((key) => {
      const a = store.insightsArchive[key] || {};
      const [y, m] = key.split("-").map(Number);
      const label = `${monthNames[(m || 1) - 1]} de ${y}`;
      const top = a.topArtists?.[0]?.name || a.topTracks?.[0]?.track?.title || "";
      return `<div class="track-row">
        <div class="track-main"><span class="track-title">${esc(label)}</span>
        <span class="track-sub">${esc(insights.formatMinutes(a.seconds || 0))} ouvidos${top ? ` · mais ouvido: ${esc(top)}` : ""}</span></div>
        <span class="track-duration">${a.plays || 0}×</span></div>`;
    }).join("")}</div>` : "";
  return `
    <div class="insights-periods" role="tablist" aria-label="Período">
      ${periods.map(([key, label]) => `
        <button type="button" role="tab" data-insights-period="${key}"
          aria-selected="${insightsPeriod === key}"
          class="${insightsPeriod === key ? "is-active" : ""}">${label}</button>`).join("")}
    </div>
    <div class="stats-grid">
      <div class="stat-card"><strong>${esc(insights.formatMinutes(totalSeconds))}</strong><span>tempo ouvindo</span></div>
      <div class="stat-card"><strong>${sum.plays}</strong><span>${sum.plays === 1 ? "música tocada" : "músicas tocadas"}</span></div>
      <div class="stat-card"><strong>${peak}</strong><span>horário em que mais ouviu</span></div>
      <div class="stat-card"><strong>${library().liked.length}</strong><span>curtidas</span></div>
      <div class="stat-card"><strong>${library().playlists.length}</strong><span>playlists</span></div>
      <div class="stat-card"><strong id="stats-downloads">—</strong><span>downloads offline</span></div>
    </div>
    ${sum.seconds > 0 ? `
      <div class="section-head"><h2>Horário do dia</h2></div>
      <div class="insights-hours" aria-label="Tempo ouvido por hora do dia">${hourBars}</div>` : ""}
    ${trackRows.length ? `
      <div class="section-head"><h2>Músicas mais ouvidas</h2></div>
      <div class="rows">${trackRows.map((e, i) =>
        trackRowHtml(e.track, { number: i + 1, showCover: true,
          meta: `${e.plays}× · ${insights.formatMinutes(e.seconds)}` })).join("")}</div>` : ""}
    ${artistRows.length ? `
      <div class="section-head"><h2>Artistas mais ouvidos</h2></div>
      <div class="rows">${artistRows.map((a, i) => `
        <div class="track-row">
          <span class="row-number"><span class="row-num">${i + 1}</span></span>
          ${statsCover({ type: "artist", thumbnail: artistThumb(a) }, true)}
          <div class="track-main"><span class="track-title">${esc(a.name)}</span>
          <span class="track-sub">${esc(insights.formatMinutes(a.seconds))} ouvidos</span></div>
          <span class="track-duration insights-meta">${a.plays}×</span>
        </div>`).join("")}</div>` : ""}
    ${albumRows.length ? `
      <div class="section-head"><h2>Álbuns mais ouvidos</h2></div>
      <div class="rows">${albumRows.map((a, i) => `
        <div class="track-row">
          <span class="row-number"><span class="row-num">${i + 1}</span></span>
          ${statsCover({ type: "album", thumbnail: a.album.thumbnail })}
          <div class="track-main"><span class="track-title">${esc(a.album.name)}</span>
          <span class="track-sub">${esc(insights.formatMinutes(a.seconds))} ouvidos</span></div>
          <span class="track-duration insights-meta">${a.plays}×</span>
        </div>`).join("")}</div>` : ""}
    ${!trackRows.length && !artistRows.length
      ? emptyHtml("Nada ouvido neste período",
          "Toque algumas músicas e volte aqui para ver seus números.",
          "chart-column") : ""}
    ${archiveHtml}`;
}

// Play direto da Biblioteca, sem abrir a página do item.
function playLibraryEntry(kind, id, title = "") {
  const libData = library();
  let tracks = null;
  if (kind === "liked") tracks = libData.liked;
  else if (kind === "playlist") {
    tracks = libData.playlists.find((p) => p.id === id)?.tracks || [];
  } else if (kind === "downloads") {
    tracks = downloadedEntries.map((d) => d.track);
  }
  if (tracks) {
    if (tracks.length) playQueue(tracks, 0,
      kind === "downloads" ? { kind: "downloads", title: "Baixadas" }
      : kind === "liked" ? queueSourceFromItem({ type: "liked", title: title || "Músicas curtidas" })
      : queueSourceFromItem({ type: "local-playlist", id, title }));
    else toast("Nenhuma música aqui ainda.");
    return;
  }
  const type = kind === "saved-playlist" ? "playlist" : kind;
  playBrowseItem({ type, browseId: id, title });
}

function openLibraryEntry(kind, id) {
  if (kind === "playlist") navigate({ kind: "local-playlist", playlistId: id });
  else if (kind === "liked") navigate({ kind: "liked" });
  else if (kind === "downloads") navigate({ kind: "downloads" });
  else if (kind === "saved-playlist") {
    const saved = (library().savedPlaylists || []).find((p) => p.browseId === id);
    navigate({ kind: "playlist", browseId: browseIdOf({ type: "playlist", browseId: id }) || id, item: saved || { type: "playlist", title: "", browseId: id } });
  } else if (kind === "album") {
    const album = library().albums.find((a) => a.browseId === id);
    navigate({ kind: "album", browseId: id, item: album || { type: "album", title: "", browseId: id } });
  } else if (kind === "artist") {
    const artist = library().artists.find((a) => a.browseId === id);
    navigate({ kind: "artist", browseId: id, item: artist || { type: "artist", title: "", browseId: id } });
  }
}

// ---------- Modal (criar/renomear, confirmar, atalhos) ----------
let modalOnClose = null;
function openModal(title, bodyHtml) {
  if ($("#modal-backdrop").hidden) pushOverlay("modal");
  $("#modal-title").textContent = title;
  $("#modal-body").innerHTML = bodyHtml;
  $("#modal-backdrop").hidden = false;
  const input = $("#modal-body input");
  (input || $("#modal-close"))?.focus({ preventScroll: true });
  input?.select?.();
}
function closeModal() {
  $("#modal")?.classList.remove("is-download-app");
  $("#modal .download-app-particles")?.remove();
  consumeOverlay("modal");
  resetSheetDrag($("#modal"), $("#modal-backdrop"));
  $("#modal-backdrop").hidden = true;
  $("#modal-body").innerHTML = "";
  modalOnClose?.();
  modalOnClose = null;
}

// Ferramentas bloqueadas temporariamente: só opacity, sem texto.
const BLOCKED_SECTIONS = new Set(["import"]);
// Download para ouvir offline vale em todas as plataformas
// (IndexedDB + ponte nativa no desktop/Android): PC igual ao mobile.
const downloadOption = (label, fn) => ["download", label, fn];
// Menu do ícone de usuário (topo): flutuante compacto ancorado
// abaixo do ícone, sem modal nem fundo escurecido. Fecha clicando
// fora, com voltar e Esc; clicar no ícone de novo também fecha.
function openUserMenu(anchor = null) {
  const menu = $("#menu");
  if (!menu.hidden && menu.classList.contains("is-user-menu")) {
    closeMenu();
    return;
  }
  const btn = anchor || (isMobileLayout() ? $("#mobile-user") : $("#top-user"));
  const go = (section) => () => {
    settingsSection = section;
    goToView("settings");
  };
  openOptionsMenu([
    ["users", "Ouvir junto", () => { closeMenu(); openListenSheet(); },
      null, "Mesma música, em qualquer rede"],
    ["chart-column", "Estatísticas", go("stats"), null, "O que você ouviu neste aparelho"],
    ["cloud-download", "Importar", null, null, null, true],
    ["settings", "Configurações", go("main"), null, "Preferências, acessibilidade e mais"],
  ], btn, null, null, { floating: true, userMenu: true });
}
function promptPlaylistName({ title, initial = "", submitLabel, onSubmit }) {
  openModal(title, `
    <form id="modal-form">
      <label class="sr-only" for="modal-input">Nome da playlist</label>
      <input id="modal-input" type="text" maxlength="80" placeholder="Nome da playlist" value="${esc(initial)}" autocomplete="off">
      <div class="actions" style="justify-content:flex-end">
        <button type="button" class="btn-ghost" id="modal-cancel">Cancelar</button>
        <button type="submit" class="btn-primary">${esc(submitLabel)}</button>
      </div>
    </form>`);
  $("#modal-cancel").addEventListener("click", closeModal);
  $("#modal-form").addEventListener("submit", (ev) => {
    ev.preventDefault();
    const name = $("#modal-input").value.trim();
    if (!name) return;
    closeModal();
    onSubmit(name);
  });
}
function confirmAction({ title, message, confirmLabel, onConfirm }) {
  openModal(title, `
    <p class="modal-message">${esc(message)}</p>
    <div class="actions" style="justify-content:flex-end">
      <button type="button" class="btn-ghost" id="modal-cancel">Cancelar</button>
      <button type="button" class="btn-primary" id="modal-confirm">${esc(confirmLabel)}</button>
    </div>`);
  $("#modal-cancel").addEventListener("click", closeModal);
  $("#modal-confirm").addEventListener("click", () => { closeModal(); onConfirm(); });
}
function createPlaylistFlow(after) {
  promptPlaylistName({
    title: "Nova playlist", submitLabel: "Criar",
    onSubmit: (name) => {
      const playlist = lib.createPlaylist(library(), name);
      saveLibrary();
      toast(`Playlist “${playlist.name}” criada.`);
      after?.(playlist);
    },
  });
}
function openShortcutsModal() {
  const rows = [
    ["Espaço", "Tocar / pausar"], ["N / P", "Próxima / anterior"],
    ["← / →", "Voltar / avançar 5s"], ["↑ / ↓", "Volume"],
    ["L", "Curtir música atual"], ["Q", "Abrir fila"],
    ["/", "Buscar"], ["S", "Aleatório"], ["R", "Repetir"],
    ["M", "Silenciar"], ["?", "Esta ajuda"], ["Esc", "Fechar painel, menu ou player"],
  ];
  openModal("Atalhos de teclado", `
    <dl class="shortcuts-list">
      ${rows.map(([key, label]) => `<div><dt><kbd>${esc(key)}</kbd></dt><dd>${esc(label)}</dd></div>`).join("")}
    </dl>`);
}

// ---------- Ações de biblioteca compartilhadas ----------
function toggleLike(track) {
  const result = lib.toggleLiked(library(), track);
  if (result === null) return;
  saveLibrary();
  toast(result ? "Adicionada às curtidas." : "Removida das curtidas.");
  if (currentEntry().kind === "liked") renderLikedPage();
}
function addToPlaylistFlow(track, playlistId) {
  const playlist = library().playlists.find((pl) => pl.id === playlistId);
  const result = lib.addTrackToPlaylist(library(), playlistId, track);
  if (result === "added") { saveLibrary(); toast(`Adicionada a “${playlist.name}”.`); }
  else if (result === "duplicate") toast(`Já está em “${playlist.name}”.`);
}
function saveQueueAsPlaylist() {
  if (!store.queue.length) return toast("A fila está vazia.");
  promptPlaylistName({
    title: "Salvar fila como playlist", submitLabel: "Salvar",
    initial: `Fila de ${new Date().toLocaleDateString("pt-BR")}`,
    onSubmit: (name) => {
      const playlist = lib.createPlaylist(library(), name, store.queue);
      saveLibrary();
      toast(`Fila salva em “${playlist.name}”.`);
    },
  });
}


// ---------- Compartilhar ----------
async function shareItem(item) {
  const title = item?.title || "Muux";
  const text = [title, artistNames(item)].filter(Boolean).join(" — ");
  const url = item?.videoId
    ? `https://music.youtube.com/watch?v=${item.videoId}`
    : location.href;
  try {
    if (navigator.share) await navigator.share({ title, text, url });
    else {
      await navigator.clipboard.writeText(`${text}\n${url}`);
      toast("Link copiado.");
    }
  } catch { /* usuário cancelou */ }
}

// ---------- Menus de opções (clique direito / clique prolongado) ----------
let menuAnchor = null;
let menuReturnFocus = null;
let menuOptions = [];

function itemLink(item) {
  if (item?.videoId) return `https://music.youtube.com/watch?v=${item.videoId}`;
  if (item?.browseId) return `https://music.youtube.com/browse/${item.browseId}`;
  return location.href;
}
async function copyItemLink(item) {
  try {
    await navigator.clipboard.writeText(itemLink(item));
    toast("Link copiado.");
  } catch (error) {
    bugError("compartilhar", "copiar o link falhou", error);
    toast("Não foi possível copiar o link.");
  }
}

// Submenu "Adicionar à playlist": playlists existentes + criar nova.
function playlistSubmenu(track) {
  // "Músicas curtidas" sempre primeiro, por padrão (anotação B).
  const liked = lib.isLiked(library(), track.videoId);
  const options = [[
    "heart", liked ? "Músicas curtidas (remover)" : "Músicas curtidas",
    () => toggleLike(track),
  ], ...library().playlists.map((pl) => [
    "list-music", pl.name, () => addToPlaylistFlow(track, pl.id),
  ])];
  options.push(["plus", "Nova playlist…", () => createPlaylistFlow((pl) => addToPlaylistFlow(track, pl.id))]);
  return options;
}

const BLOCK_LABEL = { track: "música", album: "álbum", artist: "artista" };
function blockMenuOption(item) {
  const direct = lib.isDirectlyBlocked(library(), item);
  return ["ban", direct
    ? `Desbloquear ${BLOCK_LABEL[item.type] || "item"}`
    : `Bloquear ${BLOCK_LABEL[item.type] || "item"}`,
  () => toggleBlock(item)];
}
function toggleBlock(item) {
  const wasCurrentBlocked = currentTrack() && isBlockedItem(currentTrack());
  if (lib.isDirectlyBlocked(library(), item)) {
    lib.unblockItem(library(), item.type,
      item.type === "track" ? item.videoId : item.browseId);
    toast("Desbloqueado.");
  } else if (lib.blockItem(library(), item)) {
    toast(`${BLOCK_LABEL[item.type] === "música" ? "Música" : BLOCK_LABEL[item.type] === "álbum" ? "Álbum" : "Artista"} bloqueado${item.type === "track" ? "a" : ""}.`);
  } else {
    reportBug("biblioteca", "bloquear o item falhou");
    toast("Não foi possível bloquear este item.");
    return;
  }
  saveLibrary();
  // Bloquear o que está tocando pula para a próxima tocável.
  if (!wasCurrentBlocked && currentTrack() && isBlockedItem(currentTrack())) {
    const hasPlayable = store.queue.some((t) => !isBlockedItem(t));
    if (hasPlayable) next(true, "faixa atual bloqueada");
    else { enginePause(); updatePlayerUi(); }
  }
  expandedSectionsState.artistLoaded = false;
  if (queueLyricsOpen()) renderDrawer();
  renderEntry(currentEntry());
}

// Opção play do menu: faixa/coleção atual vira Pausar/Retomar.
function playMenuOption(key, label, fn) {
  if (!isActivePlayKey(key)) return ["play", label, fn];
  return [uiPlaying ? "pause" : "play", uiPlaying ? "Pausar" : "Retomar", () => togglePlay()];
}

function trackMenuOptions(item, context = {}) {
  const liked = lib.isLiked(library(), item.videoId);
  const inQueue = context.queueIndex !== undefined;
  const options = [
    playMenuOption(trackPlayKey(item), "Tocar",
      () => inQueue ? playQueueIndex(context.queueIndex) : openItem(item)),
    ["list-plus", "Tocar a seguir", () => { insertInQueue(item, store.queueIndex + 1); toast("Vai tocar a seguir."); }],
    ["plus", "Adicionar à fila", () => { insertInQueue(item, store.queue.length); toast("Adicionada à fila."); }],
    ["heart", liked ? "Remover das curtidas" : "Curtir", () => toggleLike(item)],
    ["list-music", "Adicionar à playlist", null, () => playlistSubmenu(item)],
    ["radio", "Iniciar rádio", () => startRadio(item)],
    downloadedIds.has(item.videoId)
      ? ["trash-2", "Apagar download", async () => {
          await dl.deleteDownload(item.videoId);
          downloadedIds.delete(item.videoId);
          await refreshDownloads();
          toast("Download apagado.");
          if (currentEntry().kind === "downloads") renderDownloadsPage();
          else if (activeView === "library") renderLibraryPage();
        }]
      : downloadOption("Baixar", () => downloadTrack(item)),
  ];
  if (inQueue) {
    const at = context.queueIndex;
    if (at > 0) {
      options.push(["arrow-up", "Mover para cima", () => applyQueueReorder(at, at - 1)]);
    }
    if (at < store.queue.length - 1) {
      options.push(["arrow-down", "Mover para baixo", () => applyQueueReorder(at, at + 2)]);
    }
    options.push(
      ["x", "Remover da fila", () => removeFromQueue(at)],
      ["trash-2", "Limpar fila", () => clearQueue()],
    );
  }
  if (context.playlistId) {
    options.push(
      ["arrow-up", "Mover para cima", () => {
        if (lib.moveTrackInPlaylist(library(), context.playlistId, context.playlistIndex, context.playlistIndex - 1)) {
          saveLibrary(); renderLocalPlaylistPage(context.playlistId);
        }
      }],
      ["arrow-down", "Mover para baixo", () => {
        if (lib.moveTrackInPlaylist(library(), context.playlistId, context.playlistIndex, context.playlistIndex + 1)) {
          saveLibrary(); renderLocalPlaylistPage(context.playlistId);
        }
      }],
      ["trash-2", "Remover desta playlist", () => {
        lib.removeTrackFromPlaylist(library(), context.playlistId, item.videoId);
        saveLibrary(); renderLocalPlaylistPage(context.playlistId);
        toast("Removida da playlist.");
      }],
    );
  }
  if (item.album?.id) {
    options.push(["disc-3", "Ver álbum", () => openAlbum(item.album.id, item.album.name, item.thumbnail)]);
    const saved = lib.isAlbumSaved(library(), item.album.id);
    options.push(["bookmark", saved ? "Remover álbum da biblioteca" : "Salvar álbum", () => {
      if (saved) { lib.removeAlbum(library(), item.album.id); toast("Álbum removido da biblioteca."); }
      else { lib.saveAlbum(library(), { browseId: item.album.id, title: item.album.name, thumbnail: item.thumbnail, artists: item.artists }); toast("Álbum salvo na biblioteca."); }
      saveLibrary();
    }]);
  }
  const firstArtist = item.artists?.find((a) => a.id);
  if (firstArtist) {
    options.push(["user", "Ver artista", () => openArtist(firstArtist.id, firstArtist.name)]);
    const followed = lib.isArtistFollowed(library(), firstArtist.id);
    options.push(["user-plus", followed ? "Deixar de seguir artista" : "Seguir artista", () => {
      if (followed) { lib.removeArtist(library(), firstArtist.id); toast("Artista removido da biblioteca."); }
      else { followArtistWithPhoto({ browseId: firstArtist.id, title: firstArtist.name }); toast("Artista salvo na biblioteca."); }
      saveLibrary();
    }]);
  }
  options.push(blockMenuOption(item));
  if (item.album?.id) {
    options.push(blockMenuOption({
      type: "album", browseId: item.album.id, title: item.album.name,
      thumbnail: item.thumbnail, artists: item.artists,
    }));
  }
  if (firstArtist) {
    options.push(blockMenuOption({
      type: "artist", browseId: firstArtist.id, title: firstArtist.name,
      thumbnail: item.thumbnail,
    }));
  }
  options.push(
    ["music-2", "Ver página da música", () => navigate({ kind: "track", item })],
    ["mic", "Letra", () => {
      if (!inQueue) { showLyricsFor(item); return; }
      if (context.queueIndex !== store.queueIndex) playQueueIndex(context.queueIndex);
      openDrawer("lyrics");
    }],
    ["share-2", "Compartilhar", () => shareItem(item)],
    ["link", "Copiar link", () => copyItemLink(item)],
  );
  return options;
}

function browseMenuOptions(item, context = {}) {
  const options = [
    playMenuOption(itemPlayKey(item),
      item.type === "artist" ? "Tocar populares" : "Tocar tudo",
      () => playBrowseItem(item)),
    [item.type === "artist" ? "user" : item.type === "album" ? "disc-3" : "list-music",
     item.type === "artist" ? "Ver artista" : item.type === "album" ? "Ver álbum" : "Abrir",
     () => openItem(item)],
  ];
  if (item.type === "album") {
    const saved = lib.isAlbumSaved(library(), item.browseId);
    options.push(["bookmark", saved ? "Remover da biblioteca" : "Salvar álbum", () => {
      if (saved) { lib.removeAlbum(library(), item.browseId); toast("Álbum removido da biblioteca."); }
      else { lib.saveAlbum(library(), item); toast("Álbum salvo na biblioteca."); }
      saveLibrary();
      if (activeView === "library") renderLibraryPage();
    }]);
  } else if (item.type === "artist") {
    const followed = lib.isArtistFollowed(library(), item.browseId);
    options.push(["user-plus", followed ? "Deixar de seguir" : "Seguir artista", () => {
      if (followed) { lib.removeArtist(library(), item.browseId); toast("Artista removido da biblioteca."); }
      else { followArtistWithPhoto(item); toast("Artista salvo na biblioteca."); }
      saveLibrary();
      if (activeView === "library") renderLibraryPage();
    }]);
  } else if (item.type === "playlist") {
    const saved = lib.isPlaylistSaved(library(), item.browseId);
    options.push(["bookmark", saved ? "Remover da biblioteca" : "Salvar na biblioteca", () => {
      if (saved) { lib.removeSavedPlaylist(library(), item.browseId); toast("Playlist removida da biblioteca."); }
      else { lib.savePlaylist(library(), item); toast("Playlist salva na biblioteca."); }
      saveLibrary();
      if (activeView === "library") renderLibraryPage();
    }]);
  }
  if (item.type === "album" || item.type === "playlist") {
    options.push(downloadOption("Baixar tudo para ouvir offline", () => downloadBrowseItem(item)));
  }
  const firstArtist = item.artists?.find((a) => a.id);
  if (firstArtist && item.type !== "artist") {
    options.push(["user", "Ver artista", () => openArtist(firstArtist.id, firstArtist.name)]);
  }
  if (item.type === "album" || item.type === "artist") options.push(blockMenuOption(item));
  options.push(
    ["share-2", "Compartilhar", () => shareItem(item)],
    ["link", "Copiar link", () => copyItemLink(item)],
  );
  return options;
}

function libraryMenuOptions(kind, id) {
  if (kind === "playlist") {
    const playlist = library().playlists.find((pl) => pl.id === id);
    if (!playlist) return [];
    return [
      playMenuOption(`local-playlist:${playlist.id}`, "Tocar tudo", () => { if (playlist.tracks.length) playQueue(playlist.tracks, 0, queueSourceFromItem({ type: "local-playlist", id: playlist.id, title: playlist.name })); else toast("Playlist vazia."); }),
      ["shuffle", "Aleatório", () => {
        if (!playlist.tracks.length) return toast("Playlist vazia.");
        store.shuffle = true; save(); updatePlayerUi();
        playQueue(playlist.tracks, Math.floor(Math.random() * playlist.tracks.length), queueSourceFromItem({ type: "local-playlist", id: playlist.id, title: playlist.name }));
      }],
      ["list-music", "Abrir playlist", () => openLibraryEntry("playlist", id)],
      downloadOption("Baixar tudo para ouvir offline", () => downloadTracks(playlist.tracks, `“${playlist.name}”`)),
      ["pencil", "Renomear", () => promptPlaylistName({
        title: "Renomear playlist", initial: playlist.name, submitLabel: "Salvar",
        onSubmit: (name) => {
          lib.renamePlaylist(library(), id, name); if (store.queueSource?.kind === "local-playlist" && store.queueSource.playlistId === id) { store.queueSource.title = name; } saveLibrary(); updatePlayerUi();
          if (currentEntry().kind === "local-playlist") renderLocalPlaylistPage(id);
          if (activeView === "library") renderLibraryPage();
        },
      })],
      ["trash-2", "Excluir playlist", () => confirmAction({
        title: "Excluir playlist",
        message: `Excluir “${playlist.name}” da sua biblioteca? As músicas continuam no catálogo.`,
        confirmLabel: "Excluir",
        onConfirm: () => {
          lib.deletePlaylist(library(), id); saveLibrary();
          toast("Playlist excluída.");
          if (currentEntry().kind === "local-playlist") goToView("library");
          else if (activeView === "library") renderLibraryPage();
        },
      })],
    ];
  }
  if (kind === "liked") {
    return [
      playMenuOption("liked", "Tocar tudo", () => { if (library().liked.length) playQueue(library().liked, 0, queueSourceFromItem({ type: "liked", title: "Músicas curtidas" })); else toast("Nenhuma curtida ainda."); }),
      ["shuffle", "Aleatório", () => {
        if (!library().liked.length) return toast("Nenhuma curtida ainda.");
        store.shuffle = true; save(); updatePlayerUi();
        playQueue(library().liked, Math.floor(Math.random() * library().liked.length), queueSourceFromItem({ type: "liked", title: "Músicas curtidas" }));
      }],
      ["heart", "Abrir curtidas", () => openLibraryEntry("liked", id)],
      downloadOption("Baixar tudo para ouvir offline", () => downloadTracks(library().liked, "curtidas")),
    ];
  }
  if (kind === "downloads") {
    const tracks = downloadedEntries.map((d) => d.track);
    return [
      playMenuOption("downloads", "Tocar tudo", () => { if (tracks.length) playQueue(tracks, 0, queueSourceFromItem({ type: "downloads", title: "Baixadas" })); else toast("Nenhuma música baixada ainda."); }),
      ["shuffle", "Aleatório", () => {
        if (!tracks.length) return toast("Nenhuma música baixada ainda.");
        store.shuffle = true; save(); updatePlayerUi();
        playQueue(tracks, Math.floor(Math.random() * tracks.length), queueSourceFromItem({ type: "downloads", title: "Baixadas" }));
      }],
      ["download", "Abrir Baixadas", () => openLibraryEntry("downloads", id)],
    ];
  }
  const item = kind === "album"
    ? library().albums.find((a) => a.browseId === id)
    : kind === "saved-playlist"
      ? (library().savedPlaylists || []).find((p) => p.browseId === id)
      : library().artists.find((a) => a.browseId === id);
  if (!item) return [];
  const options = browseMenuOptions({ ...item, type: kind === "saved-playlist" ? "playlist" : kind });
  return options;
}

function pageMenuOptions() {
  const item = pageContext.item;
  if (!item) return [];
  if (item.type === "track") return trackMenuOptions(item);
  if (item.type === "local-playlist") return libraryMenuOptions("playlist", item.id);
  if (item.type === "liked") return libraryMenuOptions("liked", "liked");
  if (item.type === "downloads") return libraryMenuOptions("downloads", "downloads");
  return browseMenuOptions(item);
}

function playerMenuOptions() {
  const track = currentTrack();
  if (!track) return [["music-2", "Nada tocando", () => toast("Escolha uma música para começar.")]];
  const options = trackMenuOptions(track);
  options.splice(6, 0,
    ["timer", sleepLabel(), null, () => sleepSubmenu()],
    ["gauge", `Velocidade: ${rateLabel()}`, null, () => rateSubmenu()],
    ["list-plus", "Salvar fila como playlist", () => saveQueueAsPlaylist()],
  );
  // Playlist, fila e letra já têm botões visíveis no player
  // (mobile e PC): fora do menu para não duplicar.
  return options.filter(([, label]) =>
    !["Adicionar à playlist", "Fila", "Letra"].includes(label));
}

// Menu três pontos do player expandido mobile: junta o que ficava
// abaixo do play (compartilhar, timer, velocidade) com
// o menu de pressão longa na capa, sem o que não faz sentido para a
// faixa que já está tocando (tocar, tocar a seguir, adicionar à
// fila, seguir artista). A pressão longa na capa abre este mesmo
// menu.
const EXPANDED_MENU_DROP = new Set([
  "Tocar", "Tocar a seguir", "Adicionar à fila",
  "Seguir artista", "Deixar de seguir artista",
]);
function expandedPlayerMenuOptions() {
  const track = currentTrack();
  if (!track) return playerMenuOptions();
  return playerMenuOptions()
    .filter(([, label]) => !EXPANDED_MENU_DROP.has(label));
}

function libraryHeaderMenuOptions() {
  return [
    ["plus", "Nova playlist", () => createPlaylistFlow()],
    ["ban", "Bloqueados", () => goToView("blocked")],
    ["keyboard", "Atalhos de teclado", () => openShortcutsModal()],
  ];
}

const isMobileLayout = () => matchMedia("(max-width: 1023px)").matches;
let menuForceFloating = false;
function applyMenuMode() {
  const menu = $("#menu");
  const sheet = isMobileLayout() && !menuForceFloating;
  menu.classList.toggle("is-sheet", sheet);
  $("#menu-backdrop").hidden = !sheet || menu.hidden;
}

function paintMenu(options, headHtml = "") {
  const menu = $("#menu");
  menuOptions = options;
  menu.innerHTML = `<div class="sheet-handle" aria-hidden="true"></div>${headHtml}
    ${options.map(([iconName, label, , submenu, desc, disabled], i) =>
      `<button type="button" role="menuitem" data-opt="${i}" ${disabled ? "disabled" : ""}>${icon(iconName, 20)}<span class="menu-item-text"><span>${esc(label)}</span>${desc ? `<small>${esc(desc)}</small>` : ""}</span>${submenu ? icon("chevron-right", 18) : ""}</button>`).join("")}`;
  menu.hidden = false;
  $$("[data-opt]", menu).forEach((b) =>
    b.addEventListener("click", (ev) => {
      // Sem parar a propagação, o clique sobe ao document depois que o
      // submenu troca o innerHTML: o botão clicado sai do DOM, o
      // closest("#menu") do handler global falha e ele fecha o submenu.
      ev.stopPropagation();
      const [, , fn, submenu] = menuOptions[Number(b.dataset.opt)];
      if (submenu) {
        paintMenu(submenu());
        positionMenu();
        $("[data-opt]", menu)?.focus();
        return;
      }
      const anchor = menuAnchor;
      closeMenu();
      fn?.(anchor);
    }));
}

function positionMenu() {
  const menu = $("#menu");
  if (!menuAnchor || menu.hidden) return;
  if (menu.classList.contains("is-sheet")) { menu.style.left = ""; menu.style.top = ""; return; }
  const rect = menuAnchor.getBoundingClientRect
    ? menuAnchor.getBoundingClientRect()
    : { left: menuAnchor.x, right: menuAnchor.x, top: menuAnchor.y, bottom: menuAnchor.y };
  const width = menu.offsetWidth;
  const height = menu.offsetHeight;
  menu.style.left = `${Math.max(8, Math.min(rect.right - width, innerWidth - width - 8))}px`;
  menu.style.top = rect.bottom + height + 8 <= innerHeight
    ? `${rect.bottom + 6}px`
    : `${Math.max(8, rect.top - height - 6)}px`;
}

function openOptionsMenu(options, anchor, headItem = null, point = null, opts = {}) {
  menuForceFloating = !!opts.floating;
  if ($("#menu").hidden) pushOverlay("menu");
  const head = headItem ? `
    <div class="menu-head">
      ${headItem.thumbnail ? `<img src="${esc(bigThumb(headItem.thumbnail))}" alt="" draggable="false"${imgFallbackAttrs([normalizeThumb(headItem.thumbnail), videoThumb(headItem.videoId)])}>` : coverHtml(headItem)}
      <div class="menu-head-text">
        <strong>${esc(headItem.title || "")}</strong>
        <span>${esc(artistNames(headItem) || cleanSubtitle(headItem) || TYPE_LABEL[headItem.type] || "")}</span>
      </div>
    </div>` : "";
  menuAnchor = point || anchor;
  menuReturnFocus = anchor?.focus ? anchor : document.activeElement;
  paintMenu(options, head);
  $("#menu").classList.toggle("is-user-menu", !!opts.userMenu);
  anchor?.setAttribute?.("aria-expanded", opts.userMenu ? "true" : "false");
  applyMenuMode();
  positionMenu();
  if (!$("#menu").classList.contains("is-sheet")) $("[data-opt]", $("#menu"))?.focus();
}

function openMenu(item, anchor, context = {}, point = null) {
  if (!item) return;
  const options = item.type === "track"
    ? trackMenuOptions(item, context)
    : item.type === "local-playlist"
      ? libraryMenuOptions("playlist", item.id)
      : item.type === "liked"
        ? libraryMenuOptions("liked", "liked")
        : browseMenuOptions(item, context);
  if (context.highlight) {
    options.push(["x", "Remover do destaque", () => removeFromHighlights(item)]);
  }
  openOptionsMenu(options, anchor, item, point);
}

// Menu de opções a partir de qualquer elemento com item:
// clique direito (PC) e pressão longa parada (mobile).
function openContextMenuFor(el, point = null) {
  if (!el) return false;
  if (el.closest("#expanded-source, #expanded-menu-btn")) return false;
  const anchor = el;
  // Nome do artista dentro de faixa/card/player: menu do artista,
  // não o da música que o contém.
  const artistLink = el.closest("[data-drag-artist-name]");
  if (artistLink) {
    const payload = lib.artistDragPayload({
      id: artistLink.dataset.dragArtistId,
      name: artistLink.dataset.dragArtistName,
      thumbnail: artistLink.dataset.dragArtistThumb ||
        cachedArtistThumbnail(artistLink.dataset.dragArtistId),
    });
    if (!payload) return false;
    openMenu(payload.item, anchor, {}, point);
    return true;
  }
  if (el.closest("#expanded-cover-wrap, .expanded-top")) {
    if (!currentTrack()) return false;
    openOptionsMenu(expandedPlayerMenuOptions(), anchor, currentTrack(), point);
    return true;
  }
  if (el.closest("#player-track, #now, #now-panel-cover-wrap, #now-panel-text, .now-panel-head")) {
    if (!currentTrack()) return false;
    openOptionsMenu(playerMenuOptions(), anchor, currentTrack(), point);
    return true;
  }
  if (el.closest("[data-library-header]")) {
    openOptionsMenu(libraryHeaderMenuOptions(), anchor, null, point);
    return true;
  }
  const libraryRow = el.closest(".library-row");
  if (libraryRow?.dataset.libraryKind) {
    openOptionsMenu(libraryMenuOptions(libraryRow.dataset.libraryKind, libraryRow.dataset.libraryId), anchor, null, point);
    return true;
  }
  const queueRow = el.closest("[data-drag-queue]");
  if (queueRow) {
    const index = Number(queueRow.dataset.dragQueue);
    openMenu(store.queue[index], anchor, { queueIndex: index }, point);
    return true;
  }
  const dragEl = el.closest("[data-drag-idx]");
  if (dragEl) {
    const item = items[Number(dragEl.dataset.dragIdx)];
    if (!item) return false;
    const entry = currentEntry();
    const context = entry.kind === "local-playlist" && item.type === "track"
      ? { playlistId: entry.playlistId, playlistIndex: pageContext.tracks.findIndex((t) => t.videoId === item.videoId) }
      : {};
    if (dragEl.dataset.highlight) context.highlight = true;
    openMenu(item, anchor, context, point);
    return true;
  }
  if (el.closest(".page-head") && pageContext.item) {
    openOptionsMenu(pageMenuOptions(), anchor,
      pageContext.item?.title ? pageContext.item : null, point);
    return true;
  }
  return false;
}
// Botões de play têm prioridade sobre arrastar/menu: apertar neles
// sempre toca/pausa, nunca inicia drag HTML5, arrastar por toque,
// pressão longa, menu de contexto ou rolagem da prateleira.
// Arrastar continua valendo agarrando fora do play (título, capa do
// card, área do item). Vale linhas, cards, tiles, herói, biblioteca,
// recomendações, fila e player.
const PLAY_SELECTOR =
  ".card-play, .highlight-play, .hero-play, .row-cover, .row-number, .play-btn, .library-play, .queue-cover-btn, " +
  "[data-action='play'], [data-action='card-play'], [data-action='highlight-play'], [data-action='library-play'], " +
  "[data-action='play-all'], [data-action='track-play'], [data-play-toggle], [data-t='play']";
const CONTEXT_SELECTOR =
  "[data-drag-artist-name], [data-drag-idx], [data-drag-library], [data-drag-queue], .library-row, [data-library-header], .page-head, #player-track, #expanded-cover-wrap, #now, .expanded-top, #now-panel-cover-wrap, #now-panel-text, .now-panel-head";
let lastLongPressMenuAt = 0;
document.addEventListener("contextmenu", (ev) => {
  if (ev.target.closest("input, textarea, [contenteditable]")) return;
  if (ev.target.closest(PLAY_SELECTOR)) return; // play primeiro, sem menu
  // O Android dispara contextmenu junto da pressão longa: não duplicar.
  if (Date.now() - lastLongPressMenuAt < 900) { ev.preventDefault(); return; }
  const el = ev.target.closest(CONTEXT_SELECTOR);
  if (el && openContextMenuFor(el, { x: ev.clientX, y: ev.clientY })) {
    ev.preventDefault();
  }
});

function closeMenu() {
  const menu = $("#menu");
  if (!menu.hidden) {
    consumeOverlay("menu");
    menu.hidden = true;
    menu.classList.remove("is-sheet", "is-dragging-sheet", "is-closing-sheet", "is-user-menu");
    $("#menu-backdrop").style.opacity = "";
    menuForceFloating = false;
    $$("#top-user, #mobile-user, #expanded-menu-btn").forEach((b) => b.setAttribute("aria-expanded", "false"));
    menu.style.transform = "";
    $("#menu-backdrop").hidden = true;
    menuAnchor = null;
  }
}
// Cliques dentro do menu nunca são "clique fora" (o submenu repinta o
// conteúdo durante o clique; ver paintMenu).
$("#menu").addEventListener("click", (ev) => ev.stopPropagation());
document.addEventListener("click", (ev) => {
  if (!ev.target.closest("#menu") &&
      !ev.target.closest("#sleep-btn, #rate-btn, #top-user, #mobile-user, #expanded-menu-btn")) {
    closeMenu();
  }
});
$("#menu").addEventListener("keydown", (ev) => {
  const buttons = $$("[data-opt]", ev.currentTarget);
  const idx = buttons.indexOf(document.activeElement);
  if (ev.key === "ArrowDown") { ev.preventDefault(); buttons[(idx + 1) % buttons.length]?.focus(); }
  else if (ev.key === "ArrowUp") { ev.preventDefault(); buttons[(idx - 1 + buttons.length) % buttons.length]?.focus(); }
  else if (ev.key === "Escape") { const a = menuAnchor; closeMenu(); a?.focus?.(); }
});
window.addEventListener("resize", closeMenu);
$("#menu-backdrop").addEventListener("click", closeMenu);
// Arrastar para baixo fecha qualquer bottom sheet/menu (menu de
// opções, fila/letra, modal no mobile), seguindo o dedo, com limiar
// ou flick e animação de saída; abaixo do limiar volta suave. A
// rolagem interna continua: o arrasto só assume com a lista no topo
// (ou agarrando alça/cabeçalho). Play, campos e itens arrastáveis da
// fila nunca iniciam o gesto — play tem prioridade.
function resetSheetDrag(el, backdrop) {
  if (!el) return;
  el.classList.remove("is-dragging-sheet", "is-closing-sheet");
  el.style.transform = "";
  if (backdrop) backdrop.style.opacity = "";
}
function attachSheetDrag(el, { enabled, scrollEl = el, backdrop = null,
  close, handleSelector = "" } = {}) {
  if (!el) return;
  let candidate = false, dragging = false, force = false;
  let startX = 0, startY = 0, dx = 0, dy = 0, samples = [];
  let suppressClick = false, closeToken = 0;
  const reduced = () => document.body.classList.contains("a11y-reduce-motion") ||
    document.body.classList.contains("pref-no-anim") ||
    matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  const begin = (x, y, target) => {
    closeToken += 1; // reabrir cancela um fechamento animado pendente
    candidate = dragging = false;
    if (!enabled() || el.hidden) return false;
    // Botão/link no cabeçalho (fechar, configurações) recebe o
    // clique: capturar o ponteiro para arrastar roubaria o clique.
    if (target.closest?.(`${PLAY_SELECTOR}, input, textarea, select,
      button, a, [contenteditable], [data-drag-queue]`)) return false;
    force = Boolean(handleSelector && target.closest?.(handleSelector));
    startX = x; startY = y; dx = 0; dy = 0;
    samples = [{ y, t: performance.now() }];
    candidate = true;
    return true;
  };
  const move = (x, y) => {
    if (!candidate) return false;
    dx = x - startX; dy = y - startY;
    const now = performance.now();
    samples.push({ y, t: now });
    samples = samples.filter((s) => now - s.t <= 120);
    if (!dragging) {
      if (dy < 8 || dy <= Math.abs(dx) * 1.2) {
        // Rolando para cima/lado ou lista fora do topo: é rolagem.
        if (dy < -8 || Math.abs(dx) > 14 ||
            (!force && scrollEl.scrollTop > 0 && dy > 8)) candidate = false;
        return false;
      }
      if (!force && scrollEl.scrollTop > 0) { candidate = false; return false; }
      dragging = true;
      el.classList.add("is-dragging-sheet");
    }
    const pull = Math.max(0, dy);
    el.style.transform = `translateY(${pull}px)`;
    if (backdrop) {
      const h = el.offsetHeight || 1;
      backdrop.style.opacity = String(Math.max(0.15, 1 - (pull / h) * 0.85));
    }
    return true;
  };
  const finish = (cancelled = false) => {
    if (!candidate) return;
    const wasDragging = dragging;
    candidate = dragging = false;
    if (!wasDragging) return;
    el.classList.remove("is-dragging-sheet");
    suppressClick = true;
    setTimeout(() => { suppressClick = false; }, 350);
    const first = samples[0], last = samples[samples.length - 1];
    const velocity = last && first && last.t > first.t
      ? (last.y - first.y) / (last.t - first.t) : 0;
    if (!cancelled && sheetDragShouldClose(dy, dx, velocity, el.offsetHeight)) {
      if (reduced()) { resetSheetDrag(el, backdrop); close(); return; }
      const token = ++closeToken;
      el.classList.add("is-closing-sheet");
      el.style.transform = "translateY(105%)";
      if (backdrop) backdrop.style.opacity = "0";
      setTimeout(() => {
        if (token !== closeToken) return;
        resetSheetDrag(el, backdrop);
        close();
      }, 230);
    } else {
      el.style.transform = ""; // volta suave (transition no CSS)
      if (backdrop) backdrop.style.opacity = "";
    }
    dy = 0; dx = 0;
  };
  el.addEventListener("click", (ev) => {
    if (!suppressClick) return;
    suppressClick = false;
    ev.preventDefault();
    ev.stopPropagation();
  }, true);
  // Touch direto: o pointermove é cancelado pela rolagem nativa.
  el.addEventListener("touchstart", (ev) => {
    const t = ev.touches[0];
    begin(t.clientX, t.clientY, ev.target);
  }, { passive: true });
  el.addEventListener("touchmove", (ev) => {
    const t = ev.touches[0];
    if (move(t.clientX, t.clientY)) ev.preventDefault();
  }, { passive: false });
  el.addEventListener("touchend", () => finish());
  el.addEventListener("touchcancel", () => finish(true));
  el.addEventListener("pointerdown", (ev) => {
    if (ev.pointerType === "touch") return;
    if (begin(ev.clientX, ev.clientY, ev.target) && force) {
      el.setPointerCapture?.(ev.pointerId);
    }
  });
  el.addEventListener("pointermove", (ev) => {
    if (ev.pointerType === "touch") return;
    if (move(ev.clientX, ev.clientY)) ev.preventDefault();
  });
  el.addEventListener("pointerup", (ev) => {
    if (ev.pointerType !== "touch") finish();
  });
  el.addEventListener("pointercancel", (ev) => {
    if (ev.pointerType !== "touch") finish(true);
  });
}
attachSheetDrag($("#menu"), {
  enabled: () => $("#menu").classList.contains("is-sheet"),
  backdrop: $("#menu-backdrop"),
  close: closeMenu,
  handleSelector: ".sheet-handle, .menu-head",
});
attachSheetDrag($("#drawer"), {
  enabled: () => isMobileLayout(),
  scrollEl: $("#drawer-body"),
  backdrop: $("#drawer-backdrop"),
  close: closeDrawer,
  handleSelector: ".drawer-head, #lyrics-foot",
});
for (const btn of $$("[data-listen-open]")) {
  btn.addEventListener("click", openListenSheet);
}
$("#listen-sheet-close")?.addEventListener("click", closeListenSheet);
$("#listen-sheet-settings")?.addEventListener("click", () => {
  closeListenSheet();
  settingsSection = "listen";
  goToView("settings");
});
$("#listen-sheet-backdrop")?.addEventListener("click", (ev) => {
  if (ev.target === ev.currentTarget) closeListenSheet();
});
attachSheetDrag($("#listen-sheet"), {
  // Arrastar para fechar só no celular; no PC é modal centralizado.
  enabled: () => isMobileLayout() && !$("#listen-sheet-backdrop").hidden,
  scrollEl: $("#listen-sheet-body"),
  close: closeListenSheet,
  handleSelector: ".listen-sheet-handle, .listen-sheet-head",
});
attachSheetDrag($("#modal"), {
  enabled: () => isMobileLayout() && !$("#modal-backdrop").hidden,
  // Sem backdrop: ele é o pai do modal, esmaeceria o próprio modal.
  close: closeModal,
  handleSelector: ".modal-head",
});


// ---------- Fila e reprodução ----------
// Motor principal: <audio> próprio tocando o link temporário de stream
// (api.fetchStreamUrl, 1 requisição ao tocar). Se o YouTube recusar o
// link (sem login pode recusar conforme o IP), o stream falhar ou o
// codec não tocar, cai automaticamente para o iframe incorporado oculto
// (#yt-host no CSS), na mesma posição. A interface é sempre a do Muux.
let ytPlayer = null;
let ytReady = false;
let ytMode = null; // "api" (iframe_api) | "direct" (iframe + postMessage)
let ytApiState = "idle"; // idle|loading|ready|script-error|timeout
const directEmbed = { frame: null, state: -1, time: 0, duration: 0, at: 0, heard: false, host: EMBED_HOST };
let engine = "none"; // "audio" (próprio) | "iframe" (fallback) | "none"
let pendingIframe = null; // {videoId, position} aguardando o iframe
let embedVideoId = null; // faixa carregada no incorporado (ENDED velho não avança)
let loadToken = 0; // invalida respostas de stream de faixas trocadas
let streamRetried = false;
// Diagnóstico do player alimenta Configurações → Bugs (todas as
// ferramentas): lista curta que
// ACUMULA (últimas 8 linhas com horário), sem sobrescrever — na
// Um slot único esconderia o que houve com o
// stream antes da última linha. Sem URL completa nem token.
const diagLog = createDiagLog(8);
// Motivo de cada pausa em Bugs: quem chamou pause. Pausa sem
// comando do app (evento pause sem nota recente) é do sistema —
// foco de áudio roubado, por exemplo — e fica registrada assim.
let lastPauseNoteAt = 0;
function notePause(reason) {
  lastPauseNoteAt = Date.now();
  playerDiag(`pausa: ${reason} em “${currentTrack()?.title || "?"}”`);
}
function playerDiag(text) {
  diagLog.push(text);
  const level = /falh|erro|recus|não tocou|não começou|sem resposta|onError/i.test(text)
    ? "erro"
    : /caindo|plano B|acima do teto|repetindo/i.test(text) ? "aviso" : "info";
  reportBug("player", text, level);
  const eng = $("#settings-engine");
  if (eng) eng.textContent = engine === "audio" ? "Próprio" : engine === "iframe" ? "Incorporado (fallback)" : "—";
}
// Metadados da fonte atual do <audio> (sem URL): via direto/proxy,
// host, itag e mime, para a linha de erro ser legível.
let currentAudioMeta = null;
let lastMotorLogged = null; // "audio:<videoId>" | "iframe:<videoId>"
function logMotorFinal(kind, track) {
  if (!track) return;
  const key = `${kind}:${track.videoId}`;
  if (lastMotorLogged === key) return;
  lastMotorLogged = key;
  playerDiag(kind === "audio"
    ? `motor final: próprio (${currentAudioMeta?.via || "direto"}) em “${track.title}”`
    : `motor final: incorporado (${ytMode || "?"}) em “${track.title}”`);
}
// Watchdogs: nenhum motor pode travar em silêncio. Se o <audio> não
// começar a tocar em 6s, cai para o incorporado; se o incorporado
// não tocar em 8s, avisa com o motivo em vez de ficar mudo.
let audioWatchdog = null;
let iframeWatchdog = null;
function clearWatchdogs() {
  if (audioWatchdog) { clearTimeout(audioWatchdog); audioWatchdog = null; }
  if (iframeWatchdog) { clearTimeout(iframeWatchdog); iframeWatchdog = null; }
}
// Carregando para tocar: o botão play/pause vira spinner até a
// faixa começar (ou pausar/falhar), para o usuário saber que o
// toque foi aceito e a música está a caminho.
let playLoading = false;
let playStartedAt = 0; // mede clique -> som, para o diagnóstico
let lastPlaybackReason = null; // motivo enxuto da última falha
function playbackErrorToast(reason, suffix = "") {
  const motivo = reason || lastPlaybackReason;
  toast(`Não foi possível reproduzir a música${motivo ? `: ${motivo}` : ""}.${suffix}`);
}
function setPlayLoading(value) {
  if (playLoading === value) return;
  playLoading = value;
  updatePlayerUi();
}
// Elementos de áudio: o atual e um pool em espera (standby) com a
// janela de pré-carga — 3 faixas à frente e 1 atrás da atual —
// mais um reserva para a intenção do usuário (item sob o dedo).
// Na troca, o elemento já bufferizado vira o atual e o play sai
// do buffer pronto, sem esperar metadata/primeiro byte; o que
// estava tocando entra no pool como a faixa de trás, então
// voltar também é instantâneo. Pool fixo: memória limitada.
const STANDBY_POOL_SIZE = 5; // +1, +2, +3, -1 e intenção
let audioEl = new Audio();
let standbyPool = Array.from({ length: STANDBY_POOL_SIZE }, () => new Audio());
for (const el of [audioEl, ...standbyPool]) el.preload = "auto";
const findStandby = (videoId) =>
  standbyPool.find((el) => el.dataset.videoId === videoId) || null;
function bindAudio(el) {
el.addEventListener("playing", () => {
  if (el !== audioEl || engine !== "audio") return;
  if (playStartedAt) {
    playerDiag(`tempo até tocar: ${Date.now() - playStartedAt} ms em “${currentTrack()?.title || "?"}”`);
    playStartedAt = 0;
  }
  playLoading = false;
  clearWatchdogs();
  logMotorFinal("audio", currentTrack());
  consecutiveErrors = 0;
  triedIndices.clear();
  recordPlayback(currentTrack());
  scheduleCacheTrack(currentTrack());
  applyRate();
  updatePlayerUi();
  scheduleDiscordSync();
  afterAudioStarted(currentTrack());
});
el.addEventListener("pause", () => {
  if (el !== audioEl || engine !== "audio" || !currentTrack()) return;
  if (Date.now() - lastPauseNoteAt > 1500 && !audioEl.ended) {
    lastPauseNoteAt = Date.now();
    playerDiag(`pausa sem comando do app (sistema/foco de áudio) em “${currentTrack().title}”`);
  }
  if (audioEl.dataset.videoId === currentTrack().videoId && audioEl.readyState > 0) {
    playLoading = false;
  }
  // Pausa da faixa anterior durante a troca não grava a posição
  // dela na faixa nova (era o bug: nova começava em 1:40).
  if (audioEl.dataset.videoId === currentTrack().videoId) {
    store.position = Math.floor(audioEl.currentTime || 0);
    save();
  }
  updatePlayerUi();
  scheduleDiscordSync();
});
el.addEventListener("ended", () => {
  if (el !== audioEl || engine !== "audio") return;
  // Fim velho de elemento reaproveitado não avança a fila.
  if (el.dataset.videoId !== currentTrack()?.videoId) {
    playerDiag(`fim ignorado: evento de outra faixa (${el.dataset.videoId || "?"})`);
    return;
  }
  onEnded("audio");
});
el.addEventListener("error", () => { if (el === audioEl && engine === "audio") handleAudioError(); });
// Buffer no meio da faixa também mostra o spinner no play/pause.
el.addEventListener("waiting", () => {
  if (el === audioEl && engine === "audio" && !audioEl.paused) setPlayLoading(true);
});
}
bindAudio(audioEl);
for (const el of standbyPool) bindAudio(el);

// Desbloqueio do <audio> no gesto do clique: play() silencioso
// síncrono, antes de qualquer await (stream/proxy demoram e o
// navegador pode recusar o play() tardio com NotAllowedError —
// no desktop a autoplayPolicy já é liberada, aqui é inofensivo).
// Só quando o elemento está sem fonte: nunca interrompe a faixa
// atual nem briga com a fonte real (a pausa só acontece se a fonte
// ainda for o silêncio).
const SILENT_WAV = "data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=";
let audioUnlocked = false;
function unlockAudio() {
  if (audioUnlocked) return;
  try {
    if (audioEl.src && !audioEl.src.startsWith("data:audio")) return;
    if (!audioEl.src) audioEl.src = SILENT_WAV;
    const attempt = audioEl.play();
    if (attempt?.then) {
      attempt.then(() => {
        audioUnlocked = true;
        if (audioEl.src.startsWith("data:audio")) audioEl.pause();
      }).catch(() => { audioUnlocked = false; });
    }
  } catch { /* sem gesto/sem suporte: o play real registra o motivo */ }
}

// Proxy de áudio: capacidade opcional exposta pelo ambiente web
// (muuxDesktop.fetchAudioChunk). A URL do googlevideo é assinada
// com o IP de quem pediu; num proxy quem pede é o servidor e quem
// toca é o navegador do usuário (403). Então o servidor busca as
// fatias do mesmo IP e o cliente monta um Blob local — a URL
// assinada nunca chega aqui. Desktop/Android/web não expõem a
// capacidade e seguem com a URL direta, sem mudança.
const fetchAudioChunkCap = () =>
  typeof globalThis.muuxDesktop?.fetchAudioChunk === "function"
    ? globalThis.muuxDesktop.fetchAudioChunk
    : null;
const blobCache = new Map(); // videoId -> { url, mime, itag, total }
// Download da faixa que está tocando (ranges/MSE ou Blob), por
// videoId. Pré-carga da próxima, cache aos 10s e intenção NÃO
// baixam em paralelo com ele: dois downloads completos ao mesmo
// tempo estouram o teto de ritmo do googlevideo por IP e a faixa
// atual morre no meio com 403, caindo no incorporado bloqueado.
const foregroundDownloads = new Map();
function trackForegroundDownload(videoId, promise) {
  foregroundDownloads.set(videoId, promise);
  promise.catch(() => {}).finally(() => {
    if (foregroundDownloads.get(videoId) === promise) {
      foregroundDownloads.delete(videoId);
    }
  });
  return promise;
}
// Teto cobre atual + janela (3 à frente, 1 atrás) + intenção:
// acima disso o mais antigo sai, sem revogar URL ainda em uso
// por algum elemento (revogar derrubaria o buffer pronto).
const BLOB_CACHE_MAX = 6;
function cacheBlob(videoId, entry) {
  blobCache.delete(videoId);
  blobCache.set(videoId, entry);
  while (blobCache.size > BLOB_CACHE_MAX) {
    const oldest = blobCache.keys().next().value;
    if (oldest === videoId) break;
    const evicted = blobCache.get(oldest);
    blobCache.delete(oldest);
    const inUse = evicted?.url && [audioEl, ...standbyPool]
      .some((el) => el.src === evicted.url);
    if (evicted?.url && !inUse) URL.revokeObjectURL(evicted.url);
  }
}
function chunkWithTimeout(promise, ms) {
  return Promise.race([
    promise,
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error("tempo esgotado na fatia")), ms)),
  ]);
}
// Download pelo proxy em andamento por faixa: cache, pré-carga e
// play da mesma faixa reaproveitam o mesmo download em vez de
// baixar o arquivo inteiro duas ou três vezes em paralelo.
const proxyInFlight = new Map();
function fetchProxyBlob(track, token, options = {}) {
  const running = proxyInFlight.get(track.videoId);
  if (running) return running;
  const promise = fetchProxyBlobInner(track, token, options)
    .finally(() => {
      if (proxyInFlight.get(track.videoId) === promise) {
        proxyInFlight.delete(track.videoId);
      }
    });
  proxyInFlight.set(track.videoId, promise);
  return promise;
}
async function fetchProxyBlobInner(track, token, { prefetch = false, onChunk = null } = {}) {
  const fetchChunk = fetchAudioChunkCap();
  const cached = blobCache.get(track.videoId);
  if (cached) {
    playerDiag(`proxy: cache local (${Math.round(cached.total / 1024)} KB) em “${track.title}”`);
    return cached;
  }
  const startedAt = Date.now();
  const fetchOne = async (offset, knownTotal) => {
    let lastError = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const raw = await chunkWithTimeout(
          fetchChunk(track.videoId, offset, AUDIO_CHUNK_BYTES), 20000);
        const bytes = decodeBase64Chunk(raw?.data);
        const candidate = { ...raw, byteLength: bytes.length };
        const valid = validateAudioChunk(candidate, offset);
        if (!valid.ok) throw new Error(valid.reason);
        if (knownTotal !== null && candidate.total !== knownTotal) {
          throw new Error("total mudou");
        }
        return { ...candidate, bytes };
      } catch (error) {
        lastError = error;
        if (attempt === 0) {
          playerDiag(`proxy: fatia ${offset} falhou (${error?.name || "erro"}: ${error?.message || error}); repetindo`);
        }
      }
    }
    throw lastError || new Error("fatia falhou");
  };

  // Primeiras fatias em paralelo: a de offset 0 revela total/mime
  // e alimenta o primeiro buffer (MSE); as seguintes já vêm a
  // caminho em vez de esperar a primeira voltar (troca manual para
  // faixa não pré-carregada começa e completa mais rápido). Fatia
  // especulativa além do total é descartada sem erro.
  if (!prefetch && token !== loadToken) throw new Error("troca de faixa");
  const speculative = [1, 2, 3].map((i) =>
    fetchOne(i * AUDIO_CHUNK_BYTES, null).catch(() => null));
  const first = await fetchOne(0, null);
  const total = first.total;
  // Teto provado do link sem poToken: acima de 1 MiB a fatia
  // seguinte volta 403. Desiste já na primeira fatia — salvo se o
  // servidor marcar que entrega o arquivo completo.
  if (total > 1048576 && !first.fullAudio) {
    playerDiag(`proxy: total ${Math.round(total / 1024)} KB passa do teto de 1 MiB; incorporado direto`);
    throw new Error("proxy acima do teto de 1 MiB");
  }
  const mime = first.mime;
  const itag = first.itag ?? null;
  const client = first.client || null;
  const parts = [{ offset: 0, bytes: first.bytes }];
  if (onChunk) await onChunk(first, total, mime);

  // Fatias especulativas que cabem no total entram na ordem.
  const ready = new Map();
  for (const chunk of await Promise.all(speculative)) {
    if (chunk && chunk.offset < total && chunk.total === total) {
      ready.set(chunk.offset, chunk);
    }
  }
  // Restantes em paralelo (lotes de 4), entregues em ordem.
  const offsets = [];
  for (let o = first.bytes.length; o < total; o += AUDIO_CHUNK_BYTES) offsets.push(o);
  for (const offset of offsets.slice(0, 3)) {
    const chunk = ready.get(offset);
    if (!chunk) break;
    parts.push({ offset: chunk.offset, bytes: chunk.bytes });
    if (onChunk) await onChunk(chunk, total, mime);
    offsets.shift();
  }
  for (let i = 0; i < offsets.length; i += 4) {
    if (!prefetch && token !== loadToken) throw new Error("troca de faixa");
    const batch = await Promise.all(
      offsets.slice(i, i + 4).map((offset) => fetchOne(offset, total)));
    for (const chunk of batch) {
      parts.push({ offset: chunk.offset, bytes: chunk.bytes });
      if (onChunk) await onChunk(chunk, total, mime);
    }
  }
  const merged = assembleAudioParts(parts, total);
  const blob = new Blob([merged], { type: mime });
  const entry = {
    url: URL.createObjectURL(blob), blob,
    mime, itag, total,
  };
  cacheBlob(track.videoId, entry);
  lastStreamSummary = `${client || "proxy"}: OK`;
  playerDiag(`proxy OK: ${parts.length} fatias, ${Math.round(total / 1024)} KB, itag ${itag ?? "—"}, ${String(mime).split(";")[0]}, ${Date.now() - startedAt} ms`);
  return entry;
}

// Toca pelo proxy começando no primeiro buffer (MediaSource):
// não espera o download completo. Se MSE não suportar o formato,
// devolve false e o caminho do Blob assume.
async function playProxyStreaming(track, token, position) {
  if (typeof MediaSource === "undefined" || blobCache.has(track.videoId)) {
    return false;
  }
  let mediaSource = null;
  let sourceBuffer = null;
  let started = false;
  const appendQueue = [];
  let appending = false;
  const pump = async () => {
    if (appending || !sourceBuffer) return;
    appending = true;
    while (appendQueue.length) {
      const bytes = appendQueue.shift();
      await new Promise((resolve, reject) => {
        const done = () => {
          sourceBuffer.removeEventListener("updateend", done);
          sourceBuffer.removeEventListener("error", failed);
          resolve();
        };
        const failed = () => {
          sourceBuffer.removeEventListener("updateend", done);
          sourceBuffer.removeEventListener("error", failed);
          reject(new Error("MediaSource recusou o trecho de áudio"));
        };
        sourceBuffer.addEventListener("updateend", done);
        sourceBuffer.addEventListener("error", failed);
        try { sourceBuffer.appendBuffer(bytes); }
        catch (error) { failed(); }
      });
    }
    appending = false;
  };
  let entry;
  try {
    entry = await fetchProxyBlob(track, token, {
    onChunk: async (chunk, total, mime) => {
      if (!mediaSource) {
        if (!MediaSource.isTypeSupported(mime)) {
          throw new Error("MSE não suporta o formato");
        }
        mediaSource = new MediaSource();
        const url = URL.createObjectURL(mediaSource);
        const opened = new Promise((resolve) =>
          mediaSource.addEventListener("sourceopen", resolve, { once: true }));
        // playAudioSource define src e chama play(); o play só
        // destrava quando o primeiro buffer entrar.
        const playing = playAudioSource(track, position, token, {
          src: url, via: "proxy-mse", host: "proxy",
          itag: chunk.itag ?? null, mime,
        });
        playing.catch(() => {});
        await opened;
        sourceBuffer = mediaSource.addSourceBuffer(mime);
        started = true;
      }
      appendQueue.push(chunk.bytes);
      await pump();
    },
    });
  } catch (error) {
    if (!started) return false; // MSE/formato: Blob assume
    throw error;
  }
  if (mediaSource?.readyState === "open") {
    try { mediaSource.endOfStream(); } catch { /* ok */ }
  }
  return started && Boolean(entry);
}

// Reprodução no PC/Android/web: a URL direta no <audio>
// recebe 403 do googlevideo (Range aberto/grande, qualquer
// cliente — provado), mas ranges de 256 KiB com UA
// fiel entregam a faixa inteira, como no download. Então toca
// enquanto baixa: cada range entra no MediaSource na ordem e o
// play começa no primeiro. Falhou antes de começar, devolve
// false e o Blob/incorporado assumem; falhou no meio, lança e o
// chamador resgata sem pular a faixa em silêncio.
async function playRangeStreaming(track, token, position) {
  if (typeof MediaSource === "undefined" || blobCache.has(track.videoId)) {
    return false;
  }
  let mediaSource = null;
  let sourceBuffer = null;
  let started = false;
  let playing = null;
  const appendQueue = [];
  let appending = false;
  const pump = async () => {
    if (appending || !sourceBuffer) return;
    appending = true;
    while (appendQueue.length) {
      const bytes = appendQueue.shift();
      await new Promise((resolve, reject) => {
        const done = () => {
          sourceBuffer.removeEventListener("updateend", done);
          sourceBuffer.removeEventListener("error", failed);
          resolve();
        };
        const failed = () => {
          sourceBuffer.removeEventListener("updateend", done);
          sourceBuffer.removeEventListener("error", failed);
          reject(new Error("MediaSource recusou o trecho de áudio"));
        };
        sourceBuffer.addEventListener("updateend", done);
        sourceBuffer.addEventListener("error", failed);
        try { sourceBuffer.appendBuffer(bytes); }
        catch (error) { failed(); }
      });
    }
    appending = false;
  };
  let fetched;
  try {
    fetched = await trackForegroundDownload(track.videoId, fetchDirectAudio({
      resolve: (clientName) => api.fetchStreamUrlForClient(track.videoId, clientName),
      fetchRange: fetchAudioRange,
      initial: partialDownloads.get(track.videoId) || null,
      onChunk: async (chunk) => {
        if (token !== loadToken) throw new Error("troca de faixa");
        if (!mediaSource) {
          if (!MediaSource.isTypeSupported(chunk.mime)) {
            throw new Error("MSE não suporta o formato");
          }
          mediaSource = new MediaSource();
          const url = URL.createObjectURL(mediaSource);
          const opened = new Promise((resolve) =>
            mediaSource.addEventListener("sourceopen", resolve, { once: true }));
          playing = playAudioSource(track, position, token, {
            src: url, via: "direto-mse", host: "direto",
            itag: chunk.itag ?? null, mime: chunk.mime,
          });
          playing.catch(() => {});
          await opened;
          // Sem fixar mediaSource.duration nos metadados: duração
          // menor que o áudio real encerrava a faixa antes do fim.
          sourceBuffer = mediaSource.addSourceBuffer(chunk.mime);
          started = true;
          playerDiag(`ranges: tocando “${track.title}” enquanto baixa (${Math.round(chunk.total / 1024)} KB)`);
        }
        appendQueue.push(chunk.bytes);
        await pump();
      },
    }));
  } catch (error) {
    if (error?.partial) partialDownloads.set(track.videoId, error.partial);
    if (!started) {
      playerDiag(`ranges não começaram em “${track.title}”: ${error?.message || error}`);
      return false;
    }
    throw error;
  }
  partialDownloads.delete(track.videoId);
  if (mediaSource?.readyState === "open") {
    try {
      const bufferedEnd = sourceBuffer?.buffered?.length
        ? sourceBuffer.buffered.end(sourceBuffer.buffered.length - 1) : 0;
      const realDuration = Math.max(bufferedEnd, track.durationSeconds || 0);
      if (realDuration > 0) mediaSource.duration = realDuration;
    } catch { /* ok */ }
    try { mediaSource.endOfStream(); } catch { /* ok */ }
  }
  // O arquivo inteiro também fica no cache de blobs: voltar para
  // esta faixa toca do aparelho, sem baixar de novo.
  if (fetched?.buffer) {
    const blob = new Blob([fetched.buffer], { type: fetched.mime || "audio/mp4" });
    cacheBlob(track.videoId, {
      url: URL.createObjectURL(blob), blob,
      mime: fetched.mime, itag: null, total: fetched.expectedBytes,
    });
  }
  return started && Boolean(await playing);
}
function ytState() {
  if (!ytReady) return -1;
  if (ytMode === "direct") return directEmbed.state;
  try { return ytPlayer?.getPlayerState?.() ?? -1; } catch { return -1; }
}
function ytTime() {
  if (!ytReady) return store.position || 0;
  if (ytMode === "direct") {
    const drift = directEmbed.state === 1 ? (Date.now() - directEmbed.at) / 1000 : 0;
    return Math.max(0, directEmbed.time + drift);
  }
  try { return ytPlayer?.getCurrentTime?.() || 0; } catch { return store.position || 0; }
}
function ytDuration() {
  if (ytReady && ytMode === "direct") return directEmbed.duration || 0;
  if (ytReady) { try { return ytPlayer?.getDuration?.() || 0; } catch { /* segue */ } }
  return 0;
}
function directCommand(func, args = []) {
  // O iframe nocookie pode redirecionar para youtube.com; mandar
  // para os dois origins (o que não casar é descartado em silêncio).
  for (const origin of ["https://www.youtube-nocookie.com", "https://www.youtube.com"]) {
    try {
      directEmbed.frame?.contentWindow?.postMessage(embedCommand(func, args), origin);
    } catch { /* iframe ainda carregando */ }
  }
}
function directListening() {
  for (const origin of ["https://www.youtube-nocookie.com", "https://www.youtube.com"]) {
    try {
      directEmbed.frame?.contentWindow?.postMessage(embedListening(), origin);
    } catch { /* origem ainda não pronta */ }
  }
}
function ytPlay() {
  if (ytMode === "direct") directCommand("playVideo");
  else try { ytPlayer?.playVideo?.(); } catch { /* sem player ainda */ }
}
function ytPause() {
  if (ytMode === "direct") directCommand("pauseVideo");
  else try { ytPlayer?.pauseVideo?.(); } catch { /* sem player ainda */ }
}
function ytStop() {
  if (ytMode === "direct") directCommand("stopVideo");
  else try { ytPlayer?.stopVideo?.(); } catch { /* sem player ainda */ }
}
const engineTime = () => engine === "audio" ? (audioEl.currentTime || 0)
  : engine === "iframe" && ytReady ? ytTime() : (store.position || 0);
const engineDuration = () => engine === "audio" ? (Number.isFinite(audioEl.duration) ? audioEl.duration : 0)
  : engine === "iframe" && ytReady ? (ytDuration() || currentTrack()?.durationSeconds || 0)
  : (currentTrack()?.durationSeconds || 0);
function engineSeek(time) {
  if (!Number.isFinite(time)) return;
  if (engine === "audio") { try { audioEl.currentTime = Math.max(0, time); } catch { /* sem metadata ainda */ } }
  else if (engine === "iframe" && ytReady) {
    if (ytMode === "direct") {
      directEmbed.time = Math.max(0, time);
      directEmbed.at = Date.now();
      directCommand("seekTo", [Math.max(0, time), true]);
    } else ytPlayer.seekTo(Math.max(0, time), true);
  }
  else store.position = Math.max(0, Math.floor(time));
  scheduleDiscordSync();
  publishListenStateSoon();
}
function enginePlay() {
  unlockAudio();
  setPlayLoading(true);
  if (engine === "audio") {
    audioEl.play().catch((error) => {
      playerDiag(`play() recusado: ${error?.name || "erro"}: ${error?.message || error}`);
      handleAudioError();
    });
  }
  else if (engine === "iframe" && ytReady) ytPlay();
  else loadCurrent(true);
  refreshWakeLock();
  publishListenStateSoon();
}
function enginePause(reason = "app") {
  notePause(reason);
  playLoading = false;
  if (engine === "audio") audioEl.pause();
  else if (engine === "iframe") ytPause();
  updatePlayerUi();
  refreshWakeLock();
  publishListenStateSoon();
}
function engineStop() {
  playLoading = false;
  clearWatchdogs();
  engine = "none";
  currentAudioMeta = null;
  pendingIframe = null;
  clearStandby(audioEl); // pausa, limpa fonte e dataset
  ytStop();
  scheduleDiscordSync();
}
// Stream caiu no meio: renova a URL 1 vez e retoma na posição;
// persistindo, fallback para o iframe na mesma posição. Sem loop.
async function handleAudioError(reason = "erro de reprodução") {
  const track = currentTrack();
  if (!track || engine !== "audio") return;
  clearWatchdogs(); // resgate em andamento: watchdog não pode cair p/ iframe no meio
  playerDiag(`erro <audio> em “${track.title}”: ${describeAudioError({
    code: audioEl.error?.code ?? null,
    message: audioEl.error?.message || reason,
    networkState: audioEl.networkState,
    readyState: audioEl.readyState,
    host: currentAudioMeta?.host,
    itag: currentAudioMeta?.itag,
    mime: currentAudioMeta?.mime,
    via: currentAudioMeta?.via,
  })}`);
  lastPlaybackReason = playbackErrorReason({ offline: navigator.onLine === false })
    || (audioEl.error?.code === 2 ? "falha de rede ao carregar o áudio"
      : audioEl.error?.code === 3 ? "áudio corrompido"
      : audioEl.error?.code === 4 ? "formato de áudio não suportado"
      : lastPlaybackReason);
  const position = Math.floor(audioEl.currentTime || store.position || 0);
  if (position > 0) { store.position = position; save(); }
  // Via proxy o Blob é local: renovar URL de stream não ajuda (e a
  // URL seria de outro IP). Cai direto para o incorporado.
  if (currentAudioMeta?.via === "offline" || currentAudioMeta?.via === "cache") {
    // Arquivo do aparelho falhou: avisa, sem gastar rede no
    // incorporado por cima de uma música que era para ser local.
    playLoading = false;
    playbackErrorToast("o arquivo guardado neste aparelho não tocou");
    updatePlayerUi();
    return;
  }
  if (!streamRetried && position <= 2 &&
      !["proxy", "direto-mse", "direto-blob"].includes(currentAudioMeta?.via)) {
    streamRetried = true;
    try {
      const fresh = await api.fetchStreamUrl(track.videoId, {
        force: true, lowQuality: dataSaverActive(),
        // A URL que acabou de falhar veio de um cliente específico:
        // renovar pelos outros, não repetir a mesma rota (a URL do
        // ANDROID_VR/IOS/ANDROID dá 403 no <audio> em faixa
        // explícita; a do VISIONOS toca).
        skipClients: currentAudioMeta?.client ? [currentAudioMeta.client] : [],
        excludePrimary: !currentAudioMeta?.client });
      lastStreamSummary = summarizeAttempts(fresh?.attempts) || lastStreamSummary;
      playerDiag(`renovação stream: ${lastStreamSummary || fresh?.status || "sem link"}`);
      if (fresh?.ok && currentTrack()?.videoId === track.videoId && engine === "audio") {
        currentAudioMeta = {
          via: "direto", host: streamHostOf(fresh.url),
          itag: fresh.itag ?? null, mime: fresh.mimeType || null,
          client: fresh.client || null,
        };
        audioEl.src = fresh.url;
        audioEl.currentTime = position;
        await audioEl.play();
        return;
      }
    } catch (error) {
      playerDiag(`renovação falhou: ${error?.name || "erro"}: ${error?.message || error}`);
    }
  }
  if (currentTrack()?.videoId !== track.videoId) return;
  // Ranges ainda baixando (MSE morreu no meio): espera o download
  // que já está a caminho e toca do arquivo completo na posição.
  // Baixar de novo em paralelo estourava o teto de ritmo e a
  // faixa acabava pulada (relato , "BOLANDO UM PLANO").
  const foreground = foregroundDownloads.get(track.videoId);
  if (foreground && !directBlobInFlight.has(track.videoId)) {
    playerDiag(`resgate: aguardando download em andamento de “${track.title}” p/ retomar em ${position}s`);
    await foreground.catch(() => {});
    if (currentTrack()?.videoId !== track.videoId) return;
    const blob = blobCache.get(track.videoId);
    if (blob && await playAudioSource(track, position, loadToken, {
      src: blob.url, via: "direto-blob", host: "direto",
      itag: blob.itag ?? null, mime: blob.mime,
    })) return;
  }
  if (await playDirectBlob(track, position)) return;
  if (await retryDirectBlobOnce(track, position)) return;
  if (currentTrack()?.videoId === track.videoId) fallbackIframe(track, position);
}
// Última rota antes de desistir da faixa: baixar o áudio inteiro
// pelo link direto multi-cliente (a mesma rota do download) e
// tocar do Blob local. É o que faz faixa explícita/oficial tocar
// quando o stream é recusado e o incorporado é bloqueado pelo
// dono (erro 101/150) — sem isso, ela era pulada. Uma tentativa
// por faixa e sequência; falhou, o chamador segue o fluxo normal.
const prematureEndRecoveries = new Map(); // videoId -> tentativas
const directBlobTried = new Set();
const directBlobRetried = new Set();
const finalRescueTried = new Set();
// Última tentativa antes do incorporado/pular: se o download
// direto já falhou uma vez (teto de ritmo momentâneo), espera e
// tenta de novo uma única vez por sequência.
async function retryDirectBlobOnce(track, position = 0) {
  if (!track?.videoId || directBlobRetried.has(track.videoId)) return false;
  directBlobRetried.add(track.videoId);
  playerDiag(`download direto: última tentativa em “${track.title}” após espera`);
  await new Promise((resolve) => setTimeout(resolve, 2000));
  if (currentTrack()?.videoId !== track.videoId) return false;
  directBlobTried.delete(track.videoId);
  return playDirectBlob(track, position);
}
const directBlobInFlight = new Map(); // videoId -> Promise<boolean>
function playDirectBlob(track, position = 0) {
  if (!track?.videoId) return Promise.resolve(false);
  // Já baixando esta faixa: quem chamou depois (ex.: erro do
  // incorporado) espera o mesmo download em vez de pular a faixa
  // enquanto o resgate ainda está a caminho.
  const running = directBlobInFlight.get(track.videoId);
  if (running) return running;
  if (directBlobTried.has(track.videoId)) return Promise.resolve(false);
  const promise = trackForegroundDownload(track.videoId, (async () => {
    const token = loadToken;
    // O download leva segundos: nenhum watchdog pode derrubar a
    // faixa para o incorporado (bloqueado) no meio do resgate.
    clearWatchdogs();
    try {
      playerDiag(`tentando download direto p/ tocar “${track.title}”`);
      let fetched;
      try {
        fetched = await fetchDirectAudio({
          resolve: (clientName) => api.fetchStreamUrlForClient(track.videoId, clientName),
          fetchRange: fetchAudioRange,
          initial: partialDownloads.get(track.videoId) || null,
        });
      } catch (error) {
        if (error?.partial) partialDownloads.set(track.videoId, error.partial);
        // Teto de 1 MiB em todos os clientes: variante HLS do
        // VISIONOS (segmentos com ratebypass) antes de desistir.
        playerDiag(`download direto falhou em “${track.title}” (${error?.message || error}); tentando HLS`);
        fetched = await fetchHlsTrack(track);
      }
      partialDownloads.delete(track.videoId);
      if (token !== loadToken || currentTrack()?.videoId !== track.videoId) return true;
      const blob = new Blob([fetched.buffer], { type: fetched.mime || "audio/mp4" });
      const entry = {
        url: URL.createObjectURL(blob), blob,
        mime: fetched.mime, itag: fetched.itag ?? null,
        total: fetched.expectedBytes,
      };
      cacheBlob(track.videoId, entry);
      const played = await playAudioSource(track, position, token, {
        src: entry.url, via: "direto-blob",
        host: "direto", itag: entry.itag, mime: fetched.mime,
      });
      if (!played) directBlobTried.add(track.videoId);
      return played;
    } catch (error) {
      directBlobTried.add(track.videoId);
      playerDiag(`download direto p/ tocar falhou em “${track.title}”: ${error?.message || error}`);
      return false;
    } finally {
      directBlobInFlight.delete(track.videoId);
    }
  })());
  directBlobInFlight.set(track.videoId, promise);
  return promise;
}
function fallbackIframe(track, position = 0) {
  if (position > 0) { store.position = Math.floor(position); save(); }
  playerDiag(`caindo p/ incorporado em “${track.title}” · ytMode ${ytMode || "—"} · origem ${location.origin || location.protocol}`);
  engine = "iframe";
  audioEl.pause();
  clearWatchdogs();
  ensureEmbedLoading();
  armIframeWatchdog(track, position);
  if (!ytReady) { pendingIframe = { videoId: track.videoId, position }; return; }
  ytLoad(track.videoId, position);
}
function armIframeWatchdog(track, position) {
  iframeWatchdog = setTimeout(() => {
    iframeWatchdog = null;
    if (engine !== "iframe" || currentTrack()?.videoId !== track.videoId) return;
    if (ytReady && ytState() === 1) return;
    // Resgate pelo download direto a caminho: espera ele decidir,
    // sem avisar erro nem pular a faixa no meio.
    if (directBlobInFlight.has(track.videoId)) {
      armIframeWatchdog(track, position);
      return;
    }
    // API pronta mas muda: plano B assume uma vez e tenta de novo,
    // em vez de só avisar (direct é terminal, sem loop).
    if (ytMode === "api") {
      playerDiag(`incorporado api não tocou em 8s em “${track.title}”; forçando iframe direto`);
      pendingIframe = {
        videoId: track.videoId,
        position: Math.floor(engineTime() || position || 0),
      };
      startDirectEmbed("api-not-playing");
      armIframeWatchdog(track, pendingIframe?.position || position);
      return;
    }
    const motivo = !ytReady
      ? `o player incorporado nem carregou (estado da API: ${ytApiState})`
      : "o iframe direto do YouTube não começou a tocar em 8s";
    playerDiag(`incorporado não tocou: ${motivo} em “${track.title}” · ytMode ${ytMode || "—"} · stream ${lastStreamSummary || "sem tentativa"}`);
    playLoading = false;
    playbackErrorToast(lastPlaybackReason
      || playbackErrorReason({ offline: navigator.onLine === false })
      || (!ytReady ? "o serviço de música não respondeu"
        : "ela não começou a tocar"));
    updatePlayerUi();
  }, 8000);
}
let lastStreamSummary = null;
let consecutiveErrors = 0;
const triedIndices = new Set(); // faixas bloqueadas já tentadas nesta sequência

const cleanTrack = (t) => ({
  type: "track",
  videoId: t.videoId,
  title: t.title,
  subtitle: t.subtitle || "",
  artists: t.artists || [],
  album: t.album || null,
  thumbnail: t.thumbnail || "",
  durationText: t.durationText || "",
  durationSeconds: t.durationSeconds || null,
  year: t.year || "",
  explicit: Boolean(t.explicit),
  videoType: t.videoType || "",
  downloaded: Boolean(t.downloaded),
  sourceVideoId: t.sourceVideoId || "",
});

// ---------- Player incorporado (fallback) ----------
// Causa do "nem carregou": o index.html carregava
// www.youtube.com/iframe_api num <script> clássico, que injeta o
// widgetapi de forma assíncrona; ele podia disparar
// onYouTubeIframeAPIReady ANTES de o módulo do app executar e
// definir o callback — o evento se perdia e o incorporado nunca
// ficava pronto. Agora o app define o callback primeiro e só então
// injeta o script, na primeira tentativa de play (em paralelo com
// o pedido de stream, sem atrasar nada). Se o script falhar ou
// demorar mais de 6s, entra o iframe direto youtube-nocookie
// controlado por postMessage (app/embed.js) — mesmo protocolo,
// sem depender do script.
let embedLoadStarted = false;
function ensureEmbedLoading() {
  if (embedLoadStarted || ytReady) return;
  embedLoadStarted = true;
  ytApiState = "loading";
  if (globalThis.YT?.Player) { initApiPlayer(); return; }
  globalThis.onYouTubeIframeAPIReady = () => initApiPlayer();
  const script = document.createElement("script");
  script.src = "https://www.youtube.com/iframe_api";
  script.onerror = () => startDirectEmbed("script-error");
  document.head.appendChild(script);
  // Se nem o script nem o onReady chegarem, o plano B assume —
  // inclusive com ytMode="api" (na 0.4.2 isso voltava na hora e o
  // incorporado ficava preso para sempre).
  setTimeout(() => { if (!ytReady) startDirectEmbed("script-timeout"); }, 6000);
}

function flushPendingIframe() {
  applyVolume();
  applyRate();
  if (pendingIframe && engine === "iframe") {
    const { videoId, position } = pendingIframe;
    pendingIframe = null;
    ytLoad(videoId, position);
  } else {
    // Fila restaurada fica pausada onde parou, sem requisição:
    // o stream só é pedido quando o usuário aperta play.
    updatePlayerUi();
  }
}

let ytApiReadyTimer = null;
function initApiPlayer() {
  if (ytMode) return; // direct é terminal; api já construindo/pronta
  ytMode = "api";
  ytApiState = "loading";
  const host = $("#yt-host");
  if (!host) { startDirectEmbed("api-construct-error"); return; }
  host.innerHTML = "";
  // Iframe manual com allow/referrerPolicy ANTES da navegação,
  // passado ao YT.Player (na 0.4.2 os atributos só entravam depois
  // do onReady, tarde demais para autoplay/referer). Tamanho real
  // 200x200 fora da viewport (ver #yt-host no CSS): 1x1/opacity 0
  // pode fazer o YouTube recusar/pausar a reprodução.
  const frame = document.createElement("iframe");
  frame.id = "yt-player";
  frame.width = "200";
  frame.height = "200";
  frame.referrerPolicy = "strict-origin-when-cross-origin";
  frame.allow = "autoplay; encrypted-media; picture-in-picture";
  frame.setAttribute("aria-hidden", "true");
  const params = new URLSearchParams({
    enablejsapi: "1", autoplay: "0", controls: "0", rel: "0", playsinline: "1", mute: "1",
    ...(/^https?:$/.test(location.protocol) ? { origin: location.origin } : {}),
  });
  frame.src = `https://www.youtube.com/embed?${params}`;
  host.appendChild(frame);
  try {
    ytPlayer = new YT.Player(frame, {
      width: 200,
      height: 200,
      playerVars: {
        autoplay: 0, controls: 0, rel: 0, playsinline: 1, enablejsapi: 1, mute: 1,
        ...(/^https?:$/.test(location.protocol) ? { origin: location.origin } : {}),
      },
      events: {
        onReady: () => {
          const plan = planEmbedTransition(
            { mode: ytMode, ready: ytReady }, "api-ready");
          if (plan.action !== "flush") return; // direct já assumiu
          if (ytApiReadyTimer) { clearTimeout(ytApiReadyTimer); ytApiReadyTimer = null; }
          ytReady = true;
          ytApiState = "ready";
          playerDiag(`incorporado onReady (api) · origem ${location.origin || location.protocol}`);
          flushPendingIframe();
        },
        onStateChange: (ev) => { if (ytMode === "api") onEmbedState(ev.data); },
        onError: (ev) => { if (ytMode === "api") onEmbedError(ev?.data); },
      },
    });
  } catch (error) {
    playerDiag(`incorporado api não construiu: ${error?.name || "erro"}: ${error?.message || error}`);
    startDirectEmbed("api-construct-error");
    return;
  }
  // onReady com prazo: sem ele em ~4s, destrói o player da API e
  // força o iframe direto — nunca mais preso esperando.
  ytApiReadyTimer = setTimeout(() => {
    ytApiReadyTimer = null;
    if (!ytReady && ytMode === "api") startDirectEmbed("api-ready-timeout");
  }, EMBED_API_READY_TIMEOUT_MS);
}

// Plano B: iframe direto + postMessage. Aceita a transição
// api -> direct quando o player da API nunca ficou pronto
// (destrói o player, limpa o host e reseta o estado, para os
// próximos plays irem direto ao plano B sem ficar presos).
function startDirectEmbed(reason) {
  const plan = planEmbedTransition({ mode: ytMode, ready: ytReady }, reason);
  if (plan.action !== "start-direct") return;
  if (ytApiReadyTimer) { clearTimeout(ytApiReadyTimer); ytApiReadyTimer = null; }
  if (plan.destroyApi) {
    try { ytPlayer?.destroy?.(); } catch { /* já destruído */ }
  }
  ytPlayer = null;
  ytMode = "direct";
  ytApiState = reason;
  ytReady = true;
  directEmbed.frame = null;
  directEmbed.state = -1;
  directEmbed.time = 0;
  directEmbed.duration = 0;
  directEmbed.at = 0;
  const host = $("#yt-host");
  if (host) host.innerHTML = "";
  playerDiag(`incorporado: plano B iframe direto (${reason}) · origem ${location.origin || location.protocol}`);
  flushPendingIframe();
}

function ytLoad(videoId, position = 0, host = EMBED_HOST) {
  embedVideoId = videoId;
  if (ytMode === "direct") {
    const host = $("#yt-host");
    if (!host) return;
    host.innerHTML = "";
    const frame = document.createElement("iframe");
    frame.id = "yt-player";
    frame.width = "200";
    frame.height = "200";
    frame.referrerPolicy = "strict-origin-when-cross-origin";
    frame.allow = "autoplay; encrypted-media; picture-in-picture";
    frame.setAttribute("aria-hidden", "true");
    frame.src = buildEmbedUrl(videoId, {
      origin: /^https?:$/.test(location.protocol) ? location.origin : null,
      start: position || 0,
      autoplay: true,
      host,
    });
    directEmbed.frame = frame;
    directEmbed.host = host;
    directEmbed.heard = false;
    directEmbed.state = -1;
    directEmbed.time = position || 0;
    directEmbed.duration = 0;
    directEmbed.at = Date.now();
    frame.addEventListener("load", () => {
      playerDiag(`incorporado iframe carregou (direct, ${new URL(host).hostname}) · origem ${location.origin || location.protocol}`);
      directListening();
      ytPlay();
    });
    // Handshake repetido até o player responder (onReady/estado):
    // uma única mensagem no load pode chegar antes de o widget
    // estar escutando e se perder para sempre.
    let listeningTries = 0;
    const listeningTimer = setInterval(() => {
      listeningTries += 1;
      if (directEmbed.frame !== frame || directEmbed.state >= 0 || listeningTries > 24) {
        clearInterval(listeningTimer);
        return;
      }
      directListening();
      if (engine === "iframe") ytPlay();
    }, 500);
    host.appendChild(frame);
    // Carregou mas nunca respondeu (sem onReady/estado): o host
    // pode estar bloqueado no ambiente (Shields/CSP do iframe
    // aninhado). Troca de host uma vez, sem esperar o watchdog.
    setTimeout(() => {
      if (directEmbed.frame !== frame || directEmbed.heard) return;
      if (engine !== "iframe" || currentTrack()?.videoId !== videoId) return;
      const alt = nextEmbedHost(host);
      if (!alt) return;
      playerDiag(`incorporado sem resposta de ${new URL(host).hostname} em 4,5s; tentando ${new URL(alt).hostname}`);
      ytLoad(videoId, Math.floor(directEmbed.time || position || 0), alt);
    }, 4500);
    return;
  }
  ytPlayer?.loadVideoById({ videoId, startSeconds: position || 0 });
}

// Mensagens do iframe direto (só do próprio YouTube).
window.addEventListener("message", (event) => {
  if (ytMode !== "direct" || !isYouTubeOrigin(event.origin)) return;
  const message = parseEmbedMessage(event.data);
  if (!message) return;
  if (!directEmbed.heard) {
    directEmbed.heard = true;
    playerDiag(`incorporado respondeu: ${message.event} de ${event.origin}`);
  }
  if (message.event === "onReady") {
    playerDiag(`incorporado onReady (direct) · origem ${location.origin || location.protocol}`);
    directListening();
    applyVolume();
    applyRate();
    if (engine === "iframe") ytPlay();
  } else if (message.event === "onStateChange") {
    onEmbedState(message.info);
  } else if (message.event === "onError") {
    onEmbedError(message.info);
  } else if (message.event === "infoDelivery" && message.info) {
    if (Number.isFinite(message.info.currentTime)) {
      directEmbed.time = message.info.currentTime;
      directEmbed.at = Date.now();
    }
    if (Number.isFinite(message.info.duration)) {
      directEmbed.duration = message.info.duration;
    }
    if (Number.isFinite(message.info.playerState)
        && message.info.playerState !== directEmbed.state) {
      onEmbedState(message.info.playerState);
    }
  }
});

function onEmbedState(state) {
  if (ytMode === "direct") {
    directEmbed.state = state;
    directEmbed.at = Date.now();
  }
  if (state === 3 && engine === "iframe") setPlayLoading(true); // BUFFERING
  if (state === 1) { // PLAYING
    playLoading = false;
    // Nasceu mudo para o autoplay ser aceito; agora desmuta com o
    // volume do usuário (respeitando mudo escolhido por ele).
    if (!store.muted) {
      if (ytMode === "direct") directCommand("unMute");
      else try { ytPlayer?.unMute?.(); } catch { /* ok */ }
      applyVolume();
    }
    clearWatchdogs();
    if (engine === "iframe") logMotorFinal("iframe", currentTrack());
    consecutiveErrors = 0;
    triedIndices.clear();
    recordPlayback(currentTrack());
    scheduleCacheTrack(currentTrack());
    applyRate();
    afterAudioStarted(currentTrack());
  }
  if (state === 2 && currentTrack()) { // PAUSED
    playLoading = false;
    store.position = Math.floor(ytTime() || 0);
    save();
  }
  if (state === 0 && engine === "iframe") {
    // ENDED da faixa anterior (troca rápida) não avança a fila.
    const apiVideoId = ytMode === "api"
      ? (() => { try { return ytPlayer?.getVideoData?.()?.video_id; } catch { return null; } })()
      : embedVideoId;
    if ((apiVideoId && apiVideoId !== currentTrack()?.videoId) ||
        (embedVideoId && embedVideoId !== currentTrack()?.videoId)) {
      playerDiag(`fim ignorado: ENDED de outra faixa no incorporado (${apiVideoId || embedVideoId || "?"})`);
    } else onEnded("incorporado");
  }
  updatePlayerUi();
  scheduleDiscordSync();
}

function onEmbedError(code) {
  if (engine !== "iframe") return;
  // 153: embed recusado por referer/origem inválida — é erro de
  // configuração do ambiente, não da faixa. Não varre a fila:
  // para e avisa com clareza.
  playerDiag(`incorporado onError ${code} (${ytMode || "?"}) em “${currentTrack()?.title || "?"}” · stream ${lastStreamSummary || "sem tentativa"}`);
  // Recusa do embed no caminho da API (configuração/origem): tenta o
  // iframe direto uma vez antes de desistir da faixa.
  if (ytMode === "api" && [2, 5, 153].includes(code) && currentTrack()) {
    const track = currentTrack();
    pendingIframe = {
      videoId: track.videoId,
      position: Math.floor(engineTime() || store.position || 0),
    };
    startDirectEmbed(`api-error-${code}`);
    armIframeWatchdog(track, pendingIframe?.position || 0);
    return;
  }
  if (code === 153) {
    clearWatchdogs();
    playLoading = false;
    playbackErrorToast(playbackErrorReason({ code }));
    updatePlayerUi();
    scheduleDiscordSync();
    return;
  }
  // 100/101/150: incorporação bloqueada pelo dono do vídeo
  // (comum em faixa explícita/oficial). Antes de pular, tenta o
  // download direto p/ tocar do Blob — a música toca igual às
  // outras, com ou sem selo E.
  if ([100, 101, 150].includes(code) && currentTrack() &&
      (!directBlobTried.has(currentTrack().videoId) ||
       !directBlobRetried.has(currentTrack().videoId))) {
    const track = currentTrack();
    const attempt = directBlobTried.has(track.videoId)
      ? retryDirectBlobOnce(track, Math.floor(store.position || 0))
      : playDirectBlob(track, Math.floor(store.position || 0));
    attempt.then((ok) => {
      if (!ok && currentTrack()?.videoId === track.videoId) onEmbedError(code);
    });
    return;
  }
  if (currentTrack() && !finalRescueTried.has(currentTrack().videoId)) {
    const track = currentTrack();
    finalRescueTried.add(track.videoId);
    const position = Math.floor(store.position || 0);
    playerDiag(`última tentativa em “${track.title}” em ${position}s antes de pular`);
    setPlayLoading(true);
    (async () => {
      await new Promise((resolve) => setTimeout(resolve, 5000));
      if (currentTrack()?.videoId !== track.videoId) return;
      directBlobTried.delete(track.videoId);
      const ok = await playDirectBlob(track, position);
      if (!ok && currentTrack()?.videoId === track.videoId) onEmbedError(code);
    })();
    return;
  }
  consecutiveErrors += 1;
  triedIndices.add(store.queueIndex);
  const blocked = [100, 101, 150].includes(code);
  const nextIndex = nextPlayableIndex(store.queue.length, store.queueIndex, triedIndices);
  if (nextIndex >= 0) {
    logQueueAdvance(currentTrack(), store.queue[nextIndex],
      `incorporado onError ${code} sem recuperação`);
    playbackErrorToast(
      playbackErrorReason({ code, offline: navigator.onLine === false }),
      " Pulando para a próxima…");
    setTimeout(() => {
      store.queueIndex = nextIndex;
      applyQueueHistoryLimit();
      triedIndices.clear();
      store.position = 0;
      save();
      loadCurrent(true);
    }, 700);
  } else {
    playerDiag(`fila: sem próxima tocável após onError ${code} em “${currentTrack()?.title || "?"}”; parou sem avançar`);
    playLoading = false;
    playbackErrorToast(
      playbackErrorReason({ code, offline: navigator.onLine === false }));
    updatePlayerUi();
  }
}

// Item de playlist às vezes vem sem capa, sem id do artista ou sem
// álbum (foi o caso de "Você Viverá (Ao Vivo)" na Reino Gospel:
// capa quebrada e "Sobre o artista" só com o nome). Ao tocar, se
// faltar algum desses dados, completa com a página da faixa — uma
// requisição, só porque o usuário deu play e a faixa está na tela.
const enrichingTracks = new Set();
async function ensureTrackDetails(track) {
  if (!track?.videoId || enrichingTracks.has(track.videoId)) return track;
  // Economia de dados: completar capa/artista é requisição
  // dispensável — a cadeia de reserva da capa cobre o visual.
  if (dataSaverActive()) return track;
  const missing = !track.thumbnail || !track.album || !track.videoType ||
    !(track.artists || []).some((a) => a.id);
  if (!missing) return track;
  enrichingTracks.add(track.videoId);
  try {
    const data = await trackData(track.videoId);
    const full = data?.track;
    if (!full || full.videoId !== track.videoId) return track;
    if (full.videoType) track.videoType = full.videoType;
    if (!track.thumbnail && full.thumbnail) track.thumbnail = full.thumbnail;
    if (!track.album && full.album) track.album = full.album;
    if (!(track.artists || []).some((a) => a.id) && full.artists?.length) {
      track.artists = full.artists;
    }
    if (!track.durationSeconds && full.durationSeconds) {
      track.durationSeconds = full.durationSeconds;
      track.durationText = full.durationText || track.durationText;
    }
    save();
    if (currentTrack()?.videoId === track.videoId) {
      updatePlayerUi();
      // "Sobre o artista" pode ter desistido sem id: libera de novo.
      if (expandedSectionsState.artistLoaded &&
          (track.artists || []).some((a) => a.id)) {
        expandedSectionsState.artistLoaded = false;
        if (playerSectionsVisible()) loadArtistSection();
      }
    }
  } catch { /* sem rede: a cadeia de capa já cobre o visual */ }
  finally { enrichingTracks.delete(track.videoId); }
  return track;
}

// ---------- Preferência pela versão áudio ----------
// Faixa tipo vídeo pode ter diálogo no início/meio/fim e a letra
// dessincroniza: existindo a mesma música em versão áudio, é ela
// que toca. A troca é só na reprodução (faixa da fila/download em
// cópia): playlist, curtidas e histórico salvos não mudam, e
// baixada toca do arquivo local como está (offline não quebra).
// Sem versão áudio correspondente, toca o áudio do vídeo mesmo.
const audioVersionMiss = new Set(); // sem correspondente nesta sessão
const audioVersionInflight = new Map(); // id vídeo -> promessa da busca

function rememberAudioVersion(fromId, candidate) {
  store.audioVersions[fromId] = {
    videoId: candidate.videoId,
    videoType: candidate.videoType || "MUSIC_VIDEO_TYPE_ATV",
    durationSeconds: candidate.durationSeconds || null,
    durationText: candidate.durationText || "",
    explicit: Boolean(candidate.explicit),
    album: candidate.album || null,
    artists: candidate.artists || [],
  };
  const keys = Object.keys(store.audioVersions);
  for (const key of keys.slice(0, Math.max(0, keys.length - 300))) {
    delete store.audioVersions[key];
  }
  save();
}

// Busca a versão áudio uma vez por faixa (pedidos simultâneos
// dividem a mesma busca). Erro de rede não vira "não existe":
// a próxima tentativa busca de novo.
function findAudioVersion(track) {
  const fromId = track.videoId;
  const known = store.audioVersions[fromId];
  if (known) return Promise.resolve(known);
  if (audioVersionMiss.has(fromId)) return Promise.resolve(null);
  if (!audioVersionInflight.has(fromId)) {
    const query = audioVersionQuery(track);
    const promise = (async () => {
      try {
        const sections = await api.search(query, "songs");
        const items = (sections || []).flatMap((sec) => sec.items || []);
        const found = pickAudioVersion(track, items);
        if (found) rememberAudioVersion(fromId, found);
        else {
          audioVersionMiss.add(fromId);
          playerDiag(`versão áudio: nenhuma correspondente para “${track.title}”; toca a versão vídeo`);
        }
        return found;
      } catch (error) {
        playerDiag(`versão áudio: busca falhou em “${track.title}” (${error?.message || error}); toca a versão vídeo desta vez`);
        return null;
      } finally {
        audioVersionInflight.delete(fromId);
      }
    })();
    audioVersionInflight.set(fromId, promise);
  }
  return audioVersionInflight.get(fromId);
}

// Troca a faixa (da fila ou cópia) para a versão áudio, se
// houver. Espera no máximo 5s: busca lenta não segura o play —
// toca a versão vídeo desta vez e o mapa fica pronto para a
// próxima. Retorna true se trocou.
async function resolveAudioVersion(track) {
  if (!track?.videoId || track.downloaded ||
      downloadedIds.has(track.videoId)) return false;
  if (!isVideoItem(track)) return false;
  if (navigator.onLine === false && !store.audioVersions[track.videoId]) {
    return false;
  }
  const fromId = track.videoId;
  const fromDuration = track.durationSeconds || null;
  const found = await Promise.race([
    findAudioVersion(track),
    new Promise((resolve) => setTimeout(() => resolve(undefined), 5000)),
  ]);
  if (found === undefined) {
    playerDiag(`versão áudio: busca demorou em “${track.title}”; toca a versão vídeo desta vez`);
    return false;
  }
  if (!found || track.videoId !== fromId) return false;
  if (!applyAudioVersion(track, found)) return false;
  playerDiag(`versão áudio preferida em “${track.title}”: vídeo ${fromId} -> áudio ${track.videoId}${fromDuration && track.durationSeconds ? ` · duração ${fromDuration}s -> ${track.durationSeconds}s` : ""}`);
  save();
  return true;
}

// Aquecimento sem trocar nada (intenção do dedo/foco): só deixa o
// mapa pronto para o clique tocar a versão áudio sem espera.
function warmAudioVersion(item) {
  if (!item?.videoId || item.downloaded ||
      downloadedIds.has(item.videoId)) return;
  if (!isVideoItem(item) || navigator.onLine === false) return;
  findAudioVersion(item).catch(() => {});
}

// Clique/play na música que já é a atual: não reinicia,
// não remonta a fila e não mexe na posição. Tocando ou carregando,
// não acontece nada; pausada, só retoma de onde parou (faixa
// restaurada sem motor carrega na posição guardada). Retorna true
// quando o clique foi absorvido aqui.
function keepCurrentPlaying(item) {
  if (!isCurrentItem(item)) return false;
  if (isBlockedItem(currentTrack())) return false;
  if (isPlaying() || playLoading) return true;
  if (listenInRoom() && listenLocalPaused && listenRoomPlaying()) {
    resumeListenLocally();
    return true;
  }
  if (listenIsGuest() && !listenRoomPlaying()) {
    sendListenControl("play"); // sala parada: play para todos
  }
  const cur = currentTrack();
  if (engine === "audio" && audioEl.dataset.videoId === cur.videoId &&
      audioEl.src && !audioEl.ended) {
    enginePlay();
  } else if (engine === "iframe" && ytReady && ytState() !== 0) {
    enginePlay();
  } else {
    // Sem motor vivo (restaurada/terminada): carrega a mesma faixa;
    // posição guardada vale, salvo se ela já tinha terminado.
    if ((engine === "audio" && audioEl.ended) ||
        (engine === "iframe" && ytReady && ytState() === 0)) store.position = 0;
    lastLoadedVideoId = cur.videoId;
    loadCurrent(true);
  }
  updatePlayerUi();
  return true;
}

function playQueue(tracks, index, source = null,
  { force = false, startPosition = 0, autoplay = true } = {}) {
  // Faixa alvo é a que já toca: clique repetido não faz nada
  // (pausada, retoma). force é só para intenções que não são
  // "tocar esta faixa": rádio e sincronia do ouvir junto.
  if (!force && tracks?.length) {
    const target = tracks[Math.min(Math.max(index, 0), tracks.length - 1)];
    if (keepCurrentPlaying(target)) return;
  }
  // Ouvir junto: trocar de música vale para a sala toda. O
  // convidado manda a fila (janela de 100 em volta do alvo) e já
  // toca no aparelho dele; o anfitrião aplica e publica.
  if (listenIsGuest() && !applyingListenState && tracks?.length) {
    const targetIndex = Math.min(Math.max(index, 0), tracks.length - 1);
    const start = Math.max(0, Math.min(targetIndex - 20,
      Math.max(0, tracks.length - 100)));
    sendListenControl("play-queue", {
      queue: tracks.slice(start, start + 100)
        .map((t) => lib.normalizeTrack(t)).filter(Boolean),
      queueIndex: targetIndex - start,
      startPosition: Math.max(0, startPosition || 0),
    });
  }
  if (listenClient?.isHost && listenLocalPaused && autoplay) {
    syncListenRoomClock(startPosition || 0, true);
  }
  unlockAudio();
  const all = (tracks || []).filter((t) => t?.videoId);
  // Bloqueadas não entram na fila; faixa tipo vídeo entra e
  // reproduz o áudio (tocar tudo, aleatório e rádio inclusive),
  // com capa quadrada e sem layout de vídeo.
  const fromDownloads = source?.kind === "downloads" ||
    all.every((t) => t.downloaded);
  const queue = (fromDownloads ? all : visible(all)).map(cleanTrack);
  if (!queue.length) {
    toast(all.length ? "Todas essas músicas estão bloqueadas." : "Nenhuma música disponível agora.");
    return;
  }
  triedIndices.clear();
  directBlobTried.clear(); directBlobRetried.clear(); finalRescueTried.clear(); prematureEndRecoveries.clear();
  shuffleAhead = [];
  store.queue = queue;
  // Índice pedido pode cair numa bloqueada: começa na próxima tocável.
  const targetId = all[Math.min(Math.max(index, 0), all.length - 1)]?.videoId;
  let start = queue.findIndex((t) => t.videoId === targetId);
  if (start < 0) {
    const after = all.slice(Math.max(index, 0))
      .find((t) => !isBlockedItem(t));
    start = after ? queue.findIndex((t) => t.videoId === after.videoId) : 0;
  }
  store.queueIndex = start;
  applyQueueHistoryLimit();
  store.queueSource = normalizeQueueSource(source);
  store.position = Math.max(0, Math.floor(startPosition) || 0);
  loadCurrent(autoplay, store.position);
  save();
  if (queueLyricsOpen()) renderDrawer();
}

function insertInQueue(track, at) {
  if (!track?.videoId) return;
  if (isBlockedItem(track)) { toast("Música bloqueada não entra na fila."); return; }
  if (listenIsGuest() && !applyingListenControl) {
    sendListenControl("queue-add", {
      track: lib.normalizeTrack(track),
      where: at <= store.queueIndex + 1 && store.queue.length
        ? "next" : "end",
    });
  }
  const wasEmpty = store.queue.length === 0;
  const pos = Math.max(0, Math.min(at, store.queue.length));
  store.queue.splice(pos, 0, cleanTrack(track));
  if (wasEmpty) {
    store.queueIndex = 0;
    loadCurrent(false);
  } else if (pos <= store.queueIndex) {
    store.queueIndex += 1;
  }
  save();
  updatePlayerUi();
  queueChanged();
  if (queueLyricsTabVisible("queue")) renderDrawer();
}

function removeFromQueue(index) {
  if (index < 0 || index >= store.queue.length) return;
  if (listenIsGuest() && !applyingListenControl) {
    sendListenControl("queue-remove",
      { index, videoId: store.queue[index]?.videoId });
  }
  const wasCurrent = index === store.queueIndex;
  const wasPlaying = isPlaying();
  store.queue.splice(index, 1);
  if (!store.queue.length) store.queueSource = null;
  if (index < store.queueIndex) store.queueIndex -= 1;
  if (store.queueIndex >= store.queue.length) store.queueIndex = store.queue.length - 1;
  save();
  if (wasCurrent && currentTrack()) loadCurrent(wasPlaying);
  else if (!currentTrack()) { engineStop(); updatePlayerUi(); }
  else updatePlayerUi();
  if (queueLyricsTabVisible("queue")) renderQueue();
  if (queueLyricsTabVisible("lyrics") && !currentTrack()) renderLyrics();
  queueChanged();
  toast("Removida da fila.");
}

let lastRecordedVideoId = null;
let lastRecordedAt = 0;
function recordPlayback(track) {
  // Mesma faixa de novo (repetir uma, tocar de novo depois) conta
  // outra vez; só evita contar duas vezes o mesmo início.
  if (!track) return;
  if (lastRecordedVideoId === track.videoId &&
      Date.now() - lastRecordedAt < 30000) return;
  lastRecordedVideoId = track.videoId;
  lastRecordedAt = Date.now();
  store.history = lib.recordHistory(store.history, track);
  lib.recordPlay(store.stats, track);
  store.listenLog = insights.recordListenEvent(store.listenLog, track, Date.now());
  const archived = insights.archivePastMonths(
    store.listenLog, store.insightsArchive, Date.now());
  store.insightsArchive = archived.archive;
  save();
  notifyTrack(track);
}

// Toca uma fonte no motor próprio (<audio>): URL direta de stream
// (desktop/Android) ou Blob local montado via proxy.
// Watchdog mantido: play() pendurado sem erro nem som cai para o
// incorporado em 6s, com o estado do elemento no diagnóstico.
async function playAudioSource(track, position, token, source) {
  engine = "audio";
  pendingIframe = null;
  ytStop();
  const previousVia = currentAudioMeta?.via;
  currentAudioMeta = {
    via: source.via, host: source.host,
    itag: source.itag ?? null, mime: source.mime || null,
    client: source.client || null,
  };
  // Buffer pronto no pool para esta faixa: troca os elementos e
  // toca do que já está bufferizado (troca quase instantânea).
  // Mesmo src ainda carregando também troca: reaproveita o
  // download em andamento em vez de começar outro.
  const slot = findStandby(track.videoId);
  const buffered = slot && slot.src && source.via !== "proxy-mse" && source.via !== "direto-mse" &&
    (slot.readyState >= 2 || slot.src === source.src);
  if (buffered) {
    const old = audioEl;
    const oldVia = previousVia;
    old.pause();
    audioEl = slot;
    standbyPool = standbyPool.filter((el) => el !== slot);
    // O que tocava vira standby (é a faixa de trás ao avançar, a
    // da frente ao voltar): voltar/pular de novo sai do buffer.
    // Fonte MediaSource não sobrevive à troca: limpa o elemento.
    if (!old.dataset.videoId || !old.src || oldVia === "proxy-mse" || oldVia === "direto-mse") {
      clearStandby(old);
    }
    standbyPool.push(old);
    if (intentionVideoId === track.videoId) intentionVideoId = null;
    playerDiag(`buffer: troca instantânea em “${track.title}” (readyState ${audioEl.readyState})`);
  } else {
    audioEl.src = source.src;
  }
  audioEl.dataset.videoId = track.videoId;
  audioEl.volume = (store.muted ? 0 : store.volume) / 100;
  audioEl.playbackRate = store.rate;
  if (position > 0) {
    const seekOnce = () => { try { audioEl.currentTime = position; } catch { /* ok */ } };
    if (audioEl.readyState >= 1) seekOnce();
    else audioEl.addEventListener("loadedmetadata", seekOnce, { once: true });
  } else if (audioEl.currentTime > 0) {
    // Nova faixa sempre do zero, mesmo em elemento reaproveitado.
    try { audioEl.currentTime = 0; } catch { /* ok */ }
    if (audioEl.readyState < 1) {
      audioEl.addEventListener("loadedmetadata", () => {
        if (token === loadToken && audioEl.dataset.videoId === track.videoId) {
          try { audioEl.currentTime = 0; } catch { /* ok */ }
        }
      }, { once: true });
    }
  }
  audioWatchdog = setTimeout(() => {
    audioWatchdog = null;
    if (token !== loadToken || engine !== "audio") return;
    if (!audioEl.paused && audioEl.currentTime > 0) return;
    playerDiag(`próprio não começou em 6s em “${track.title}”: ${describeAudioError({
      code: audioEl.error?.code ?? null,
      message: audioEl.error?.message || "",
      networkState: audioEl.networkState,
      readyState: audioEl.readyState,
      host: currentAudioMeta?.host,
      itag: currentAudioMeta?.itag,
      mime: currentAudioMeta?.mime,
      via: currentAudioMeta?.via,
    })} · stream ${lastStreamSummary || "?"}`);
    if (source.via === "offline" || source.via === "cache") {
      playLoading = false;
      playbackErrorToast("o arquivo guardado neste aparelho não tocou");
      updatePlayerUi();
    } else if (source.via === "direto-blob") fallbackIframe(track, position);
    else if (source.via === "direto-mse" && foregroundDownloads.has(track.videoId)) {
      // Os ranges ainda estão baixando: iniciar o Blob agora seria
      // um segundo download completo da mesma faixa em paralelo
      // (teto de ritmo por IP). Espera mais 6s e só resgata se o
      // download tiver acabado sem a faixa começar.
      playerDiag(`watchdog: ranges ainda baixando em “${track.title}”, aguardando sem duplicar o download`);
      audioWatchdog = setTimeout(() => {
        audioWatchdog = null;
        if (token !== loadToken || engine !== "audio") return;
        if (!audioEl.paused && audioEl.currentTime > 0) return;
        if (foregroundDownloads.has(track.videoId)) return;
        playDirectBlob(track, position).then((ok) => {
          if (!ok && token === loadToken) fallbackIframe(track, position);
        });
      }, 6000);
    } else if (source.via === "direto-mse") {
      // Ranges não começaram a tocar: Blob inteiro e, se preciso,
      // incorporado — nunca pular em silêncio.
      playDirectBlob(track, position).then((ok) => {
        if (!ok && token === loadToken) fallbackIframe(track, position);
      });
    }
    // Stream direto não começou (403 do googlevideo no <audio>,
    // comum em explícita): resgate completo — renovar por outro
    // cliente e, se preciso, download direto p/ tocar do Blob —
    // em vez de cair no incorporado bloqueado pelo dono.
    else handleAudioError("não começou em 6s");
  }, 6000);
  try {
    await audioEl.play();
  } catch (error) {
    if (token === loadToken && engine === "audio") {
      playerDiag(`play() recusado em “${track.title}”: ${error?.name || "erro"}: ${error?.message || error}`);
      if (source.via === "offline" || source.via === "cache") {
        playLoading = false;
        playbackErrorToast("o arquivo guardado neste aparelho não tocou");
        updatePlayerUi();
      } else if (source.via === "direto-blob") fallbackIframe(track, position);
      else if (source.via === "direto-mse") { /* quem chamou tenta o Blob */ }
      else handleAudioError(error?.message || "play recusado");
    }
    return false;
  }
  updatePlayerUi();
  scheduleDiscordSync();
  schedulePrefetchWindow();
  return true;
}

// Janela de pré-carga deslizante: sempre 3 faixas à frente e 1
// atrás da atual bufferizadas no pool, para pular duas (ou
// voltar uma) e a faixa já estar pronta. A carga é sequencial
// por prioridade (+1, +2, +3, -1) para não competir com a faixa
// atual nem entre si; a intenção do usuário fura a fila. Nada
// fora da janela é buscado — só a continuidade da fila.
const prefetching = new Set();
let desiredWindow = []; // faixas da janela, em ordem de prioridade
let intentionVideoId = null;
let prefetchTimer = null;
let prefetchQueue = [];
let prefetchWorking = false;
// No aleatório, os próximos são decididos já na pré-carga (e
// next() toca nessa ordem): sortear só na troca tornava a
// pré-carga inútil. O plano guarda 3 índices à frente.
let shuffleAhead = [];

function clearStandby(el) {
  const owned = el.dataset.ownedUrl;
  el.pause();
  el.removeAttribute("src");
  delete el.dataset.videoId;
  delete el.dataset.ownedUrl;
  el.load();
  // Object URL de arquivo local criado só para este slot: libera.
  // URL do blobCache não é owned e continua válida para reuso.
  if (owned && ![audioEl, ...standbyPool].some((other) => other.src === owned)) {
    URL.revokeObjectURL(owned);
  }
}
// Slots fora da janela (e que não são a intenção) são liberados
// para a janela nova: é o que faz a janela deslizar sem vazar
// memória nem segurar faixa que já ficou para trás.
function pruneStandby() {
  const keep = new Set(desiredWindow.map((t) => t.videoId));
  if (intentionVideoId) keep.add(intentionVideoId);
  for (const el of standbyPool) {
    if (el.dataset.videoId && !keep.has(el.dataset.videoId)) clearStandby(el);
  }
}
function claimStandby(track, urgent) {
  const existing = findStandby(track.videoId);
  if (existing) return existing;
  const free = standbyPool.find((el) => !el.dataset.videoId);
  if (free) return free;
  const keep = new Set(desiredWindow.map((t) => t.videoId));
  if (intentionVideoId) keep.add(intentionVideoId);
  const stale = standbyPool.find((el) => !keep.has(el.dataset.videoId));
  if (stale) return stale;
  if (!urgent) return null;
  // Intenção do usuário vale mais que o slot menos prioritário
  // da janela (o -1, último da ordem); a janela se recompõe no
  // próximo schedulePrefetchWindow.
  const last = desiredWindow[desiredWindow.length - 1];
  return (last && findStandby(last.videoId)) || standbyPool[standbyPool.length - 1];
}

async function prefetchTrack(track, { urgent = false, buffer = true } = {}) {
  if (!track?.videoId || prefetching.has(track.videoId)) return;
  if (audioEl.dataset.videoId === track.videoId) return;
  // Próxima tipo vídeo já troca para a versão áudio na pré-carga:
  // ao avançar, ela está bufferizada e sem diálogo.
  if (isVideoItem(track)) {
    const resolvingId = track.videoId;
    prefetching.add(resolvingId);
    try { await resolveAudioVersion(track); }
    finally { prefetching.delete(resolvingId); }
    if (audioEl.dataset.videoId === track.videoId) return;
    if (prefetching.has(track.videoId)) return;
  }
  const ready = findStandby(track.videoId);
  if (ready?.src && !ready.error) return; // já bufferizando/pronto
  prefetching.add(track.videoId);
  try {
    let src = null;
    let ownedUrl = null;
    const local = await localEntryFor(track);
    if (local?.entry?.blob) {
      src = URL.createObjectURL(local.entry.blob);
      ownedUrl = src;
    } else if (dataSaverActive()) {
      // Economia: nada de pré-carregar pela rede — só arquivo
      // local entra na janela; o resto busca ao realmente tocar.
      return;
    } else if (fetchAudioChunkCap()) {
      // Só a próxima faixa baixa o arquivo inteiro; +2/+3 pelo
      // proxy competiriam com o áudio atual pela mesma banda.
      if (!buffer && !blobCache.has(track.videoId)) return;
      // proxyInFlight/blobCache: play, cache e pré-carga da mesma
      // faixa reaproveitam um único download, sem duplicar.
      const blob = blobCache.get(track.videoId) ||
        await fetchProxyBlob(track, loadToken, { prefetch: true });
      src = blob?.url || null;
    } else if (buffer) {
      // Próxima faixa: baixa inteira por ranges para o blobCache
      // (standby com a URL direta recebia 403 do googlevideo e
      // não bufferizava nada). Ao avançar, toca do aparelho.
      let fetched;
      try {
        fetched = await fetchDirectAudio({
          resolve: (clientName) => api.fetchStreamUrlForClient(track.videoId, clientName),
          fetchRange: fetchAudioRange,
          initial: partialDownloads.get(track.videoId) || null,
        });
      } catch (error) {
        if (error?.partial) partialDownloads.set(track.videoId, error.partial);
        fetched = await fetchHlsTrack(track);
      }
      partialDownloads.delete(track.videoId);
      const blob = new Blob([fetched.buffer], { type: fetched.mime || "audio/mp4" });
      const entry = {
        url: URL.createObjectURL(blob), blob,
        mime: fetched.mime, itag: null, total: fetched.expectedBytes,
      };
      cacheBlob(track.videoId, entry);
      src = entry.url;
    } else {
      // +2/+3: só o link resolvido fica em cache — baixar o áudio
      // das três ao mesmo tempo roubava banda da faixa atual e
      // do próximo play.
      await api.fetchStreamUrl(track.videoId, {
        lowQuality: dataSaverActive() });
      return;
    }
    if (!src) return;
    // A janela pode ter deslizado durante a busca: só ocupa slot
    // quem continua nela (ou é a intenção); o Blob baixado fica
    // no blobCache e serve se o usuário voltar para a faixa.
    const stillWanted = urgent && intentionVideoId === track.videoId ||
      desiredWindow.some((t) => t.videoId === track.videoId);
    if (!stillWanted || audioEl.dataset.videoId === track.videoId) {
      if (ownedUrl) URL.revokeObjectURL(ownedUrl);
      return;
    }
    const el = claimStandby(track, urgent);
    if (!el) {
      if (ownedUrl) URL.revokeObjectURL(ownedUrl);
      return;
    }
    if (el.dataset.videoId !== track.videoId) clearStandby(el);
    el.dataset.videoId = track.videoId;
    if (ownedUrl) el.dataset.ownedUrl = ownedUrl;
    else delete el.dataset.ownedUrl;
    el.src = src;
    el.preload = "auto";
    el.load();
  } catch { /* prefetch é oportunista */ }
  finally { prefetching.delete(track.videoId); }
}

// Trabalhador sequencial da janela: uma faixa por vez, na ordem
// de prioridade, pulando o que a janela já deixou para trás.
async function runPrefetchQueue() {
  if (prefetchWorking) return;
  prefetchWorking = true;
  try {
    while (prefetchQueue.length) {
      const track = prefetchQueue.shift();
      const at = desiredWindow.findIndex((t) => t.videoId === track.videoId);
      if (at < 0) continue;
      // A faixa atual ainda está baixando para tocar: a pré-carga
      // da próxima espera, para não disputar o teto de ritmo do
      // googlevideo com dois downloads completos em paralelo.
      while (at === 0 && foregroundDownloads.size &&
             !foregroundDownloads.has(track.videoId) &&
             desiredWindow.some((t) => t.videoId === track.videoId)) {
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      if (!desiredWindow.some((t) => t.videoId === track.videoId)) continue;
      // Buffer de áudio só para a próxima (+1); o resto resolve link.
      await prefetchTrack(track, { buffer: at === 0 });
    }
  } finally { prefetchWorking = false; }
}

function blockedQueueIndices() {
  const blocked = [];
  store.queue.forEach((track, index) => {
    if (isBlockedItem(track)) blocked.push(index);
  });
  return blocked;
}
function ensureShuffleAhead() {
  shuffleAhead = planShuffleAhead({
    queueLength: store.queue.length,
    queueIndex: store.queueIndex,
    blockedIndices: blockedQueueIndices(),
    existing: shuffleAhead,
  });
  return shuffleAhead;
}
function upcomingIndex() {
  if (store.shuffle && store.queue.length > 1) {
    return ensureShuffleAhead()[0] ?? null;
  }
  shuffleAhead = [];
  const window = preloadWindowIndices({
    queueLength: store.queue.length,
    queueIndex: store.queueIndex,
    blockedIndices: blockedQueueIndices(),
  });
  return window.find((entry) => entry.offset === 1)?.index ?? null;
}
function schedulePrefetchWindow() {
  if (!store.queue.length || store.queueIndex < 0) return;
  const indices = preloadWindowIndices({
    queueLength: store.queue.length,
    queueIndex: store.queueIndex,
    blockedIndices: blockedQueueIndices(),
    shuffleAhead: store.shuffle ? ensureShuffleAhead() : null,
  });
  desiredWindow = indices.map((entry) => store.queue[entry.index])
    .filter((track) => track?.videoId);
  pruneStandby();
  if (prefetchTimer) clearTimeout(prefetchTimer);
  // 600ms: não compete com o buffer inicial da faixa atual.
  prefetchTimer = setTimeout(() => {
    prefetchQueue = [...desiredWindow];
    runPrefetchQueue();
  }, 600);
}
// Fila mudou (inserir/remover/reordenar/aleatório): índices do
// plano do aleatório não valem mais; a janela se recompõe se
// estiver tocando (sem play, nenhuma requisição nova).
function queueChanged() {
  shuffleAhead = [];
  if (isPlaying()) schedulePrefetchWindow();
  publishListenStateSoon();
}
// Intenção do usuário: apertar/focar um item na tela já resolve e
// bufferiza aquela faixa no slot reserva, ganhando o tempo até
// o clique soltar. Só item visível sob o dedo/foco — nenhuma
// seção fora da tela. Em economia de dados, só arquivo local.
for (const eventName of ["pointerdown", "focusin"]) {
  document.addEventListener(eventName, (ev) => {
    const item = ev.target.closest?.("[data-video-id]");
    const videoId = item?.dataset.videoId;
    if (videoId && videoId !== audioEl.dataset.videoId && !playLoading) {
      intentionVideoId = videoId;
      // Faixa tipo vídeo: aquece a busca da versão áudio para o
      // clique já tocar a versão certa, sem resolver link do
      // vídeo à toa.
      const known = item.dataset.dragIdx !== undefined
        ? items[Number(item.dataset.dragIdx)]
        : item.dataset.dragQueue !== undefined
          ? store.queue[Number(item.dataset.dragQueue)] : null;
      if (known && isVideoItem(known)) warmAudioVersion(known);
      else {
        // Intenção só resolve o link: baixar a faixa inteira aqui
        // competia com o play por ranges que vem logo em seguida.
        prefetchTrack({ videoId, title: "" }, { urgent: true, buffer: false });
      }
    }
  }, { passive: true });
}

let lastLoadedVideoId = null;
// Áudio é prioridade absoluta: letra, detalhes da faixa e
// pré-carga só depois que o som já
// começou — nada compete com o carregamento da música.
let afterAudioStartedId = null;
function afterAudioStarted(track) {
  if (!track?.videoId || afterAudioStartedId === track.videoId) return;
  afterAudioStartedId = track.videoId;
  ensureTrackDetails(track);
  if (queueLyricsTabVisible("lyrics")) loadLyrics();
  schedulePrefetchWindow();
}
async function loadCurrent(autoplay, startPositionOverride = null) {
  // Pausado só neste aparelho: troca de faixa da sala prepara a
  // interface, mas não toca aqui até a pessoa dar play.
  if (autoplay && listenInRoom() && listenLocalPaused) autoplay = false;
  const track = currentTrack();
  const token = ++loadToken;
  // Troca de faixa: progresso volta a 0:00 na hora, sem mostrar a
  // posição da faixa anterior enquanto a nova carrega.
  const trackChanged = Boolean(track && track.videoId !== lastLoadedVideoId);
  // Ouvir junto: convidado entra na faixa do anfitrião já na
  // posição dele, não do zero.
  const forcedPosition = Number.isFinite(startPositionOverride)
    ? Math.max(0, startPositionOverride) : null;
  if (trackChanged) {
    lastLoadedVideoId = track.videoId;
    // Vídeo/capa animada da anterior morrem já: enquanto a nova
    // carrega, quem aparece é a capa dela, nunca o clipe antigo.
    store.position = forcedPosition || 0;
    if (engine === "audio" && audioEl.dataset.videoId !== track.videoId) {
      audioEl.pause();
    }
    setProgressUi(store.position, track.durationSeconds || 0);
  }
  // Desbloqueio síncrono ainda no gesto do clique, antes dos awaits.
  if (autoplay) unlockAudio();
  if (autoplay && track) lastPlaybackReason = null;
  playLoading = Boolean(autoplay && track);
  if (autoplay && track) playStartedAt = Date.now();
  updatePlayerUi();
  if (track && audioEl.dataset.videoId !== track.videoId) {
    setProgressUi(forcedPosition || 0, track.durationSeconds || 0);
  }
  updatePlayingRows();
  if (!track) { engineStop(); return; }
  if ("mediaSession" in navigator) {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: track.title,
      artist: artistNames(track),
      album: track.album?.name || "",
      artwork: [96, 192, 384, 512].map((n) => ({
        src: track.thumbnail ? bigThumb(track.thumbnail, n) : videoThumb(track.videoId),
        sizes: `${n}x${n}`, type: "image/jpeg",
      })),
    });
  }
  if (queueLyricsTabVisible("queue")) renderDrawer();
  // Letra/detalhes esperam o áudio tocar (afterAudioStarted);
  // sem autoplay, nada de rede além da interface.
  if (!autoplay) {
    // Só prepara a interface; nenhuma requisição de stream sem play.
    if (engine !== "none" && audioEl.dataset.videoId !== track.videoId) engineStop();
    updatePlayerUi();
    scheduleDiscordSync();
    return;
  }
  // Posição capturada já: eventos da faixa anterior durante os
  // awaits não podem contaminar o início da nova.
  let startPosition = forcedPosition !== null ? forcedPosition
    : trackChanged ? 0 : (store.position || 0);
  streamRetried = false;
  clearWatchdogs();
  // Preferência pela versão áudio: faixa tipo vídeo troca
  // para a mesma música em áudio antes de cache/stream — vale
  // clique, tocar tudo, aleatório, fila, rádio, relacionadas e
  // busca, porque tudo passa por aqui. Baixada não troca (arquivo
  // local); sem correspondente, toca o áudio do vídeo.
  if (await resolveAudioVersion(track)) {
    if (token !== loadToken) return;
    lastLoadedVideoId = track.videoId;
    if (track.durationSeconds && startPosition > track.durationSeconds) {
      startPosition = 0;
      store.position = 0;
    }
    setProgressUi(startPosition, track.durationSeconds || 0);
    updatePlayerUi();
    updatePlayingRows();
    if (queueLyricsTabVisible("queue")) renderDrawer();
  }
  if (token !== loadToken) return;
  // Baixada ou em cache toca do aparelho, sem consumir dados —
  // conferido direto no IndexedDB, antes de qualquer rede.
  const local = await localEntryFor(track);
  if (local?.entry?.blob && token === loadToken) {
    if (local.via === "cache") {
      // LRU: ouvir de novo renova a faixa no cache.
      local.entry.lastPlayedAt = Date.now();
      dl.putCache(local.entry).catch(() => {});
    }
    playerDiag(`local (${local.via}) em “${track.title}”, sem rede`);
    await playAudioSource(track, startPosition, token, {
      src: URL.createObjectURL(local.entry.blob), via: local.via,
      host: "offline", itag: null, mime: local.entry.mime,
    });
    return;
  }
  if (token !== loadToken) return;
  const position = startPosition; // incorporado só se o áudio falhar
  playerDiag(`play “${track.title}” · origem ${location.origin || location.protocol} · ytMode ${ytMode || "—"} · via ${fetchAudioChunkCap() ? "proxy" : "direto"}`);
  // Espaço: proxy de áudio em fatias -> Blob local (a URL assinada
  // é do IP do servidor e daria 403 no navegador). Se o proxy
  // falhar, cai para o incorporado com o motivo registrado.
  if (fetchAudioChunkCap()) {
    try {
      if (await playProxyStreaming(track, token, position)) return;
      const blob = await fetchProxyBlob(track, token);
      if (token !== loadToken || currentTrack()?.videoId !== track.videoId) return;
      await playAudioSource(track, position, token, {
        src: blob.url, via: "proxy", host: "proxy",
        itag: blob.itag, mime: blob.mime,
      });
    } catch (error) {
      if (token !== loadToken || currentTrack()?.videoId !== track.videoId) return;
      playerDiag(`proxy falhou em “${track.title}”: ${error?.name || "erro"}: ${error?.message || error}`);
      lastPlaybackReason = playbackErrorReason({ offline: navigator.onLine === false })
        || "falha de rede ao carregar o áudio";
      fallbackIframe(track, position);
      updatePlayerUi();
      scheduleDiscordSync();
    }
    return;
  }
  // Desktop/Android/web: ranges de 256 KiB tocando via
  // MediaSource (a URL direta no <audio> dá 403 — ver
  // playRangeStreaming). Economia de dados mantém a URL direta em
  // baixa qualidade, sem baixar a faixa inteira.
  if (!dataSaverActive()) {
    const cachedBlob = blobCache.get(track.videoId);
    if (cachedBlob) {
      await playAudioSource(track, position, token, {
        src: cachedBlob.url, via: "direto-blob", host: "direto",
        itag: cachedBlob.itag ?? null, mime: cachedBlob.mime,
      });
      return;
    }
    try {
      if (await playRangeStreaming(track, token, position)) return;
    } catch (error) {
      if (token !== loadToken || currentTrack()?.videoId !== track.videoId) return;
      playerDiag(`ranges falharam no meio de “${track.title}”: ${error?.message || error}`);
    }
    if (token !== loadToken || currentTrack()?.videoId !== track.videoId) return;
    // Falhou no meio: o resgate retoma da posição atual, não do zero.
    const resumeAt = Math.floor(audioEl.currentTime || position);
    if (await playDirectBlob(track, resumeAt)) return;
    if (token !== loadToken || currentTrack()?.videoId !== track.videoId) return;
    if (resumeAt > 2) {
      if (await retryDirectBlobOnce(track, resumeAt)) return;
      if (token !== loadToken || currentTrack()?.videoId !== track.videoId) return;
      fallbackIframe(track, resumeAt);
      updatePlayerUi();
      return;
    }
  }
  // Reserva: URL direta no <audio> (economia de dados ou quando
  // ranges/Blob não entregaram), sequência curta de clientes.
  let stream = null;
  try {
    stream = await api.fetchStreamUrl(track.videoId, {
      lowQuality: dataSaverActive() });
    lastStreamSummary = summarizeAttempts(stream?.attempts);
  } catch (error) {
    stream = null;
    lastStreamSummary = summarizeAttempts(error?.attempts) || `transporte: ${error?.message || error}`;
  }
  if (token !== loadToken || currentTrack()?.videoId !== track.videoId) return;
  playerDiag(`stream em “${track.title}”: ${lastStreamSummary || stream?.status || "sem link"}${stream?.ok ? ` · host ${streamHostOf(stream.url)} · itag ${stream.itag ?? "—"}` : ""}`);
  if (stream?.ok && stream.url) {
    await playAudioSource(track, position, token, {
      src: stream.url, via: "direto", host: streamHostOf(stream.url),
      itag: stream.itag ?? null, mime: stream.mimeType || null,
      client: stream.client || null,
    });
    return;
  }
  // Sem link (LOGIN_REQUIRED etc.): download direto p/ tocar do
  // Blob antes do incorporado — faixa explícita/oficial costuma
  // ser bloqueada no incorporado pelo dono e era pulada.
  if (await playDirectBlob(track, position)) return;
  if (token !== loadToken || currentTrack()?.videoId !== track.videoId) return;
  lastPlaybackReason = playbackErrorReason({
    status: stream?.status, offline: navigator.onLine === false,
  }) || lastPlaybackReason;
  fallbackIframe(track, position);
  updatePlayerUi();
  scheduleDiscordSync();
}

// Todo avanço de fila registra o motivo exato em Bugs:
// se pular de novo, a captura mostra de onde para onde e por quê.
function logQueueAdvance(fromTrack, toTrack, reason) {
  playerDiag(`fila: avançou de “${fromTrack?.title || "?"}” para “${toTrack?.title || "?"}” · motivo: ${reason}`);
}

// Fim prematuro (buffer truncado, MSE encerrado cedo, ENDED
// velho): recupera na MESMA faixa e posição — download direto/
// HLS do Blob, última tentativa com espera, incorporado — e só
// avança depois de esgotar, avisando. No máximo 2 recuperações
// por faixa e sequência, para não entrar em laço.
async function recoverPrematureEnd(track, position) {
  clearWatchdogs();
  setPlayLoading(true);
  directBlobTried.delete(track.videoId);
  if (await playDirectBlob(track, position)) return true;
  if (currentTrack()?.videoId !== track.videoId) return true;
  if (await retryDirectBlobOnce(track, position)) return true;
  if (currentTrack()?.videoId !== track.videoId) return true;
  if (engine === "iframe") {
    ytLoad(track.videoId, position);
    armIframeWatchdog(track, position);
  } else {
    fallbackIframe(track, position);
  }
  return true;
}

function onEnded(source = "audio") {
  const track = currentTrack();
  if (!track) return;
  const position = Math.floor(engineTime() || 0);
  const duration = Math.floor(engineDuration() || 0);
  const expected = Math.floor(track.durationSeconds || 0);
  if (!isRealTrackEnd({ position, duration, expected })) {
    const tries = prematureEndRecoveries.get(track.videoId) || 0;
    playerDiag(`fim prematuro ignorado em “${track.title}”: posição ${position}s, duração do motor ${duration || "?"}s, esperada ${expected || "?"}s, via ${currentAudioMeta?.via || source}, motor ${source}`);
    if (tries >= 2) {
      prematureEndRecoveries.delete(track.videoId);
      playbackErrorToast("a música terminou antes do fim", " Pulando para a próxima…");
      next(false, `fim prematuro repetido em ${position}s de ${expected || duration || "?"}s, sem recuperação`);
      return;
    }
    prematureEndRecoveries.set(track.videoId, tries + 1);
    recoverPrematureEnd(track, position);
    return;
  }
  prematureEndRecoveries.delete(track.videoId);
  if (sleepAtTrackEnd) {
    sleepAtTrackEnd = false;
    updateSleepUi();
    enginePause();
    toast("Timer para dormir: pausado no fim da faixa.");
    updatePlayerUi();
    return;
  }
  if (store.repeat === "one") {
    playerDiag(`fila: repetindo “${track.title}” · motivo: fim da faixa em ${position}s, repetir uma`);
    engineSeek(0);
    enginePlay();
    return;
  }
  next(false, `fim da faixa em ${position}s de ${expected || duration || "?"}s (${source})`);
}

const isSkippedInQueue = (track) => isBlockedItem(track) ||
  Boolean(settings.prefs.skipExplicit && track?.explicit);

function next(manual, reason = manual ? "manual (botão/tecla/gesto)" : "automático") {
  if (!store.queue.length) return;
  if (manual && listenIsGuest() && !applyingListenControl) {
    sendListenControl("next");
  }
  if (manual) { triedIndices.clear(); directBlobTried.clear(); directBlobRetried.clear(); finalRescueTried.clear(); prematureEndRecoveries.clear(); }
  const fromTrack = currentTrack();
  let index;
  if (store.shuffle && store.queue.length > 1) {
    index = upcomingIndex(); // a mesma que foi pré-carregada
    shuffleAhead = shuffleAhead.slice(1);
  } else {
    index = store.queueIndex + 1;
    if (index >= store.queue.length) {
      if (store.repeat === "all" || manual) index = 0;
      else if (settings.prefs.autoplayRadio && currentTrack()) {
        playerDiag(`fila: fim da fila em “${fromTrack?.title || "?"}” · motivo: ${reason}; montando rádio`);
        startRadio(currentTrack()); return;
      } else {
        playerDiag(`fila: fim da fila em “${fromTrack?.title || "?"}” · motivo: ${reason}; parou sem avançar`);
        updatePlayerUi(); return;
      }
    }
  }
  // Pula bloqueadas que já estavam na fila.
  let skipped = 0;
  for (let step = 0; step < store.queue.length && isSkippedInQueue(store.queue[index]); step += 1) {
    index = (index + 1) % store.queue.length;
    skipped += 1;
    if (!manual && store.repeat !== "all" && index === 0 && step > 0) {
      playerDiag(`fila: só restam bloqueadas/explícitas após “${fromTrack?.title || "?"}” · motivo: ${reason}; parou sem avançar`);
      updatePlayerUi(); return;
    }
  }
  if (isSkippedInQueue(store.queue[index])) {
    playerDiag(`fila: nenhuma tocável após “${fromTrack?.title || "?"}” · motivo: ${reason}; parou sem avançar`);
    updatePlayerUi(); return;
  }
  logQueueAdvance(fromTrack, store.queue[index],
    skipped ? `${reason}; pulou ${skipped} bloqueada(s)/explícita(s)` : reason);
  store.queueIndex = index;
  applyQueueHistoryLimit();
  store.position = 0;
  syncListenRoomClock(0, true);
  loadCurrent(true);
  save();
}

function prev() {
  if (!store.queue.length) return;
  if (listenIsGuest() && !applyingListenControl) {
    sendListenControl("prev");
  }
  triedIndices.clear();
  const roomPosition = listenClient?.isHost && listenLocalPaused
    ? listen.expectedPosition(listenRoomClock) : engineTime();
  if (roomPosition > 4) {
    if (listenClient?.isHost && listenLocalPaused) {
      syncListenRoomClock(0, true);
      publishListenStateSoon();
    }
    engineSeek(0);
    return;
  }
  const fromTrack = currentTrack();
  let index = store.queueIndex;
  for (let step = 0; step < store.queue.length; step += 1) {
    index = (index - 1 + store.queue.length) % store.queue.length;
    if (!isSkippedInQueue(store.queue[index])) break;
  }
  if (isSkippedInQueue(store.queue[index])) return;
  logQueueAdvance(fromTrack, store.queue[index], "manual (anterior)");
  store.queueIndex = index;
  store.position = 0;
  syncListenRoomClock(0, true);
  loadCurrent(true);
  save();
}

function togglePlay() {
  if (!currentTrack()) return toast("Escolha uma música para começar.");
  if (isBlockedItem(currentTrack())) { next(true, "faixa atual bloqueada"); return; }
  if (listenInRoom()) {
    const plan = listen.listenTogglePlan({
      inRoom: true, localPaused: listenLocalPaused,
      roomPlaying: listenRoomPlaying(),
    });
    if (plan === "local-pause") { pauseListenLocally(); return; }
    if (plan === "local-resume") { resumeListenLocally(); return; }
    // Sala parada: play vale para todos (convidado avisa o
    // anfitrião) e já toca aqui.
    if (listenIsGuest()) sendListenControl("play");
    listenLocalPaused = false;
    listenRoomClock = null;
  }
  // Apertar de novo enquanto carrega cancela: volta a play e a
  // resposta tardia do stream é descartada pelo token.
  if (playLoading && !isPlaying()) {
    loadToken += 1;
    clearWatchdogs();
    engineStop();
    updatePlayerUi();
    return;
  }
  if (engine === "audio") {
    if (audioEl.paused) enginePlay(); else enginePause("botão play/pause");
  } else if (engine === "iframe" && ytReady) {
    const state = ytState();
    if (state === 1) ytPause();
    else if (state === -1 || state === 5 || state === 0) loadCurrent(true);
    else ytPlay();
  } else {
    // Play manual de novo: o resgate pelo download direto pode
    // tentar outra vez, mesmo se falhou na sequência anterior.
    directBlobTried.delete(currentTrack().videoId);
    directBlobRetried.delete(currentTrack().videoId);
    loadCurrent(true);
  }
}

async function startRadio(track) {
  if (!track?.videoId) return;
  toast("Montando rádio…");
  try {
    // Rádio nasce da versão áudio quando houver, numa
    // cópia: o item salvo/clicado não muda.
    const seed = { ...track };
    await resolveAudioVersion(seed);
    const queue = await api.radio(seed.videoId);
    if (!queue?.length) return toast("O rádio não retornou faixas.");
    playQueue(queue, Math.max(0, queue.findIndex((t) => t.videoId === seed.videoId)), null, { force: true });
    toast("Rádio iniciado.");
  } catch (err) {
    bugError("catalogo", "montar o rádio falhou", err);
    beginRender();
    view.innerHTML = errorHtml(err);
  }
}

function showLyricsFor(track) {
  if (!isCurrentItem(track)) playQueue([track], 0);
  openDrawer("lyrics");
}

// ---------- Interface do player ----------
const isPlaying = () => engine === "audio" ? (!audioEl.paused && !audioEl.ended)
  : engine === "iframe" && ytReady && ytState() === 1;

function updatePlayingRows() {
  const cur = currentTrack();
  uiPlaying = isPlaying();
  uiPlayLoading = playLoading && !uiPlaying && Boolean(cur);
  $$(".track-row[data-video-id]").forEach((row) => {
    const isCurrent = Boolean(cur) && (row.dataset.videoId === cur.videoId ||
      row.dataset.videoId === cur.sourceVideoId);
    row.classList.toggle("is-current", isCurrent);
    row.classList.toggle("is-playing", isCurrent && uiPlaying);
  });
  // Botões play/pause das listas/cards/biblioteca/fila acompanham
  // o estado na hora, sem recarregar a página.
  refreshPlayButtons();
  requestAnimationFrame(applyMarquees);
}

// Segundo plano / tela desligada / controles do sistema:
// - Web: MediaSession (metadata + estado + posição + ações).
// - Android: plugin nativo sobe serviço em primeiro plano
//   (mediaPlayback) + MediaSession + notificação com controles;
//   é isso que mantém o áudio vivo fora do app e mostra a
//   música no visualizador do aparelho. Sem faixa, encerra.
let lastMediaKey = "";
let lastNativeMediaAt = 0;
function syncMediaSession() {
  const track = currentTrack();
  const playing = isPlaying();
  const position = Math.max(0, engineTime() || 0);
  const duration = Math.max(0, engineDuration() || track?.durationSeconds || 0);
  if ("mediaSession" in navigator) {
    try {
      navigator.mediaSession.playbackState = !track ? "none"
        : playing ? "playing" : "paused";
      if (track && duration > 0 && position <= duration) {
        navigator.mediaSession.setPositionState({
          duration, position, playbackRate: store.rate || 1 });
      }
    } catch { /* navegador sem suporte completo */ }
  }
  const plugin = globalThis.Capacitor?.Plugins?.MuuxLogin;
  if (!plugin?.mediaUpdate) return;
  const key = track
    ? `${track.videoId}|${playing}|${Math.floor(position / 10)}` : "none";
  const now = Date.now();
  if (key === lastMediaKey && now - lastNativeMediaAt < 10000) return;
  lastMediaKey = key;
  lastNativeMediaAt = now;
  plugin.mediaUpdate(track ? {
    title: track.title || "", artist: artistNames(track),
    album: track.album?.name || "",
    artwork: track.thumbnail ? bigThumb(track.thumbnail, 512) : "",
    // Capa da próxima faixa: o serviço de mídia pré-carrega para
    // a notificação não ficar sem imagem na troca (nº 7).
    nextArtwork: (() => {
      const next = store.queue[store.queueIndex + 1];
      return next?.thumbnail ? bigThumb(next.thumbnail, 512) : "";
    })(),
    playing, position, duration,
  } : { playing: false }).catch(() => {});
}

function updatePlayerUi() {
  const track = currentTrack();
  const playing = isPlaying();
  document.body.classList.toggle("has-track", Boolean(track));
  $("#player").classList.toggle("is-empty", !track);
  const marqueeText = `${track?.videoId || ""}|${track?.title || ""}|${track ? artistNames(track) : ""}`;
  if (updatePlayerUi.lastMarqueeText !== marqueeText) {
    updatePlayerUi.lastMarqueeText = marqueeText;
    marqueeSignature = "";
    // Texto novo nasce alinhado à esquerda: cancela qualquer rolagem
    // da faixa anterior antes de trocar o conteúdo.
    $$("#mini-title .marquee-inner, #mini-artist .marquee-inner, #now-title .marquee-inner, #now-artist .marquee-inner, #now-panel-title .marquee-inner, #now-panel-artist .marquee-inner")
      .forEach((inner) => {
        inner.getAnimations?.().forEach((a) => a.cancel());
        inner.classList.remove("is-marquee");
        inner.style.transform = "";
      });
  }

  const sourceBtn = $("#expanded-source");
  if (sourceBtn) {
    const src = track && matchMedia("(max-width: 1023px)").matches ? store.queueSource : null;
    sourceBtn.textContent = src ? src.title : "Tocando agora";
    sourceBtn.disabled = !src;
    sourceBtn.title = src ? src.title : "";
    sourceBtn.setAttribute("aria-label", src ? `Abrir ${src.title}` : "Tocando agora");
  }
  $("#mini-title .marquee-inner").textContent = track?.title || "Nada tocando";
  $("#lyrics-foot-title").textContent = track?.title || "Nada tocando";
  $("#lyrics-foot-artist").textContent = track ? artistNames(track) : "";
  setCoverImg($("#lyrics-foot-cover"), track, 120);
  $("#now-title .marquee-inner").textContent = track?.title || "Nada tocando";
  $("#now-panel-title .marquee-inner").textContent = track?.title || "Nada tocando";
  const artists = track ? artistLinksHtml(track) : "";
  const artistFallback = track ? esc(cleanSubtitle(track) || artistNames(track)) : "Escolha uma música para começar";
  $("#mini-artist .marquee-inner").innerHTML = artists || artistFallback;
  $("#now-artist .marquee-inner").innerHTML = artists || artistFallback;
  $("#now-panel-artist .marquee-inner").innerHTML = artists || artistFallback;
  $("#now-panel-empty").hidden = Boolean(track);
  $("#now-panel-track").hidden = !track;
  requestAnimationFrame(applyMarquees);
  resetExpandedSections(track);
  syncLyricsAvailability();

  setCoverImg($("#mini-cover"), track, 120, $("#mini-cover-fallback"));

  applyPlayerCoverAndColor(track);
  preloadNextCover();
  syncMediaSession();

  if (!track) {
    $("#mini-progress-fill").style.width = "0";
    setProgressUi(0, 0);
  }
  const loading = playLoading && !playing && Boolean(track);
  uiPlaying = playing;
  uiPlayLoading = loading;
  refreshPlayButtons();
  $$("[data-play-icon]").forEach((el) => {
    el.innerHTML = loading
      ? icon("loader-circle", 24, "play-spinner")
      : icon(playing ? "pause" : "play", 24);
  });
  $$('[data-t="play"]').forEach((b) => {
    b.setAttribute("aria-label", loading ? "Carregando música" : playing ? "Pausar" : "Tocar");
    b.setAttribute("aria-busy", String(loading));
    b.classList.toggle("is-loading", loading);
  });
  $$('[data-t="shuffle"]').forEach((b) => b.setAttribute("aria-pressed", String(store.shuffle)));
  $$('[data-t="repeat"]').forEach((b) => {
    b.setAttribute("aria-pressed", String(store.repeat !== "off"));
    b.setAttribute("aria-label",
      store.repeat === "one" ? "Repetir esta faixa (ativado)"
      : store.repeat === "all" ? "Repetir tudo (ativado)"
      : "Repetir desligado");
    const slot = $("[data-repeat-icon]", b);
    if (slot) slot.innerHTML = icon(store.repeat === "one" ? "repeat-1" : "repeat", 24);
  });
  document.title = track ? `${track.title} • Muux` : "Muux";
  $$(".queue-row").forEach((row) =>
    row.classList.toggle("is-playing",
      Number(row.dataset.dragQueue) === store.queueIndex && playing));
  updatePlayingRows();
}

// Título/artista longos rolam só quando estouram a largura real, em
// pares sincronizados (mini, expandido e linha atual): mesma velocidade
// em px/s, mesmo início e mesmo ciclo; quem tem menos caminho espera.
let marqueeSignature = "";
function applyMarquees() {
  if (matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
  const groups = [
    [$("#mini-title .marquee-inner"), $("#mini-artist .marquee-inner")],
    [$("#now-title .marquee-inner"), $("#now-artist .marquee-inner")],
    [$("#now-panel-title .marquee-inner"), $("#now-panel-artist .marquee-inner")],
  ];
  const currentRow = $(".track-row.is-current");
  if (currentRow) {
    groups.push([
      $(".track-title .marquee-inner", currentRow),
      $(".track-sub .marquee-inner", currentRow),
    ]);
  }
  const measured = groups.map((group) => group.map((inner) => {
    if (!inner?.parentElement) return { inner, overflow: 0 };
    // Pai oculto (painel/expandido fora de cena) não mede nem rola:
    // sem isso a animação nasce deslocada quando ele aparece.
    if (!inner.parentElement.clientWidth || !inner.getClientRects().length) {
      inner.getAnimations?.().forEach((a) => a.cancel());
      inner.style.transform = "";
      return { inner, overflow: 0 };
    }
    const overflow = inner.scrollWidth - inner.parentElement.clientWidth;
    return { inner, overflow: marqueeNeeded(inner.scrollWidth, inner.parentElement.clientWidth) ? overflow : 0 };
  }));
  const signature = measured.flat()
    .map(({ inner, overflow }) => `${inner?.textContent || ""}:${Math.round(overflow)}`)
    .join("|");
  if (signature === marqueeSignature) return; // já rodando sincronizado
  marqueeSignature = signature;
  for (const group of measured) {
    const plan = marqueePlan(group.map(({ overflow }) => overflow));
    group.forEach(({ inner }, i) => {
      if (!inner) return;
      inner.getAnimations?.().forEach((a) => a.cancel());
      inner.classList.remove("is-marquee");
      inner.style.removeProperty("--marquee-shift");
      inner.style.removeProperty("--marquee-duration");
      const line = plan.lines[i];
      if (!line || !inner.animate) return;
      const at = (offset, x) => ({ offset, transform: `translateX(${x}px)` });
      inner.animate([
        at(0, 0),
        at(plan.hold / plan.duration, 0),
        at(line.arriveAt, -line.shift),
        at(line.returnStartAt, -line.shift),
        at(line.returnEndAt, 0),
        at(1, 0),
      ], {
        duration: plan.duration * 1000,
        iterations: Infinity,
        easing: "linear", // velocidade constante e igual no par
      });
      inner.classList.add("is-marquee");
    });
  }
}
window.addEventListener("resize", () => {
  marqueeSignature = "";
  requestAnimationFrame(applyMarquees);
});

function setProgressUi(current, duration) {
  const pct = duration > 0 ? (current / duration) * 100 : 0;
  for (const id of ["#progress", "#bar-progress-input", "#lyrics-progress-input"]) {
    const input = $(id);
    if (!input) continue;
    if (document.activeElement !== input) input.value = String(pct);
    input.style.setProperty("--fill", `${pct}%`);
  }
  $("#mini-progress-fill").style.width = `${pct}%`;
  $("#lyrics-time-current").textContent = fmt(current);
  $("#lyrics-time-total").textContent = fmt(duration);
  $("#time-current").textContent = fmt(current);
  $("#bar-time-current").textContent = fmt(current);
  $("#time-total").textContent = fmt(duration);
  $("#bar-time-total").textContent = fmt(duration);
}

// ---------- Timer para dormir e velocidade ----------
let sleepEndAt = null;
let sleepAtTrackEnd = false;
const rateLabel = () => `${String(store.rate).replace(".", ",")}×`;
function applyRate() {
  audioEl.playbackRate = store.rate;
  try {
    if (ytMode === "direct") directCommand("setPlaybackRate", [store.rate]);
    else ytPlayer?.setPlaybackRate?.(store.rate);
  } catch { /* motor sem suporte */ }
  const btn = $("#rate-btn");
  if (btn) btn.textContent = rateLabel();
}
function sleepLabel() {
  if (sleepAtTrackEnd) return "Timer: fim da faixa";
  if (sleepEndAt) return `Timer: ${lib.formatCountdown(lib.sleepRemainingMs(sleepEndAt))}`;
  return "Timer para dormir";
}
function updateSleepUi() {
  const badge = $("#sleep-countdown");
  const btn = $("#sleep-btn");
  const active = Boolean(sleepEndAt || sleepAtTrackEnd);
  if (badge) {
    badge.hidden = !active;
    badge.textContent = sleepAtTrackEnd
      ? "fim da faixa"
      : sleepEndAt ? lib.formatCountdown(lib.sleepRemainingMs(sleepEndAt)) : "";
  }
  btn?.classList.toggle("is-active", active);
  $("#expanded-menu-btn")?.classList.toggle("is-active", active);
  btn?.setAttribute("aria-label", sleepLabel());
}
function setSleepTimer(minutes) {
  sleepAtTrackEnd = false;
  sleepEndAt = minutes ? Date.now() + minutes * 60000 : null;
  updateSleepUi();
  toast(minutes ? `Timer para dormir: ${minutes} min.` : "Timer para dormir desligado.");
}
function sleepSubmenu() {
  return [
    ...lib.SLEEP_OPTIONS.map((m) => ["timer", `${m} minutos`, () => setSleepTimer(m)]),
    ["music-2", "No fim desta faixa", () => {
      sleepEndAt = null; sleepAtTrackEnd = true; updateSleepUi();
      toast("Timer para dormir: pausa no fim desta faixa.");
    }],
    ["x", "Desligar timer", () => { sleepAtTrackEnd = false; setSleepTimer(0); }],
  ];
}
function rateSubmenu() {
  return [0.75, 1, 1.25, 1.5].map((rate) => [
    rate === store.rate ? "check" : "gauge",
    `${String(rate).replace(".", ",")}×${rate === 1 ? " (normal)" : ""}`,
    () => { store.rate = rate; save(); applyRate(); toast(`Velocidade ${rateLabel()}.`); },
  ]);
}

let tickCount = 0;
setInterval(() => {
  if (sleepEndAt) {
    if (lib.sleepRemainingMs(sleepEndAt) <= 0) {
      sleepEndAt = null;
      enginePause();
      toast("Timer para dormir: reprodução pausada.");
      updatePlayerUi();
    }
    updateSleepUi();
  }
  if (activeView === "settings" && tickCount % 4 === 0) paintDiscordPreview();
  if (!currentTrack() || engine === "none") return;
  if (engine === "audio" && audioEl.dataset.videoId !== currentTrack().videoId) {
    setProgressUi(0, currentTrack().durationSeconds || 0);
    return;
  }
  const duration = engineDuration();
  const current = engineTime();
  if (duration > 0) setProgressUi(current, duration);
  tickCount += 1;
  if (isPlaying()) {
    store.stats.seconds += 0.25;
    insights.addListenSeconds(
      store.listenLog, currentTrack()?.videoId, 0.25, Date.now());
  }
  if (tickCount % 20 === 0 && isPlaying() && !playLoading) {
    store.position = Math.floor(current);
    save();
  }
  updateLyricsHighlight(current);
}, 250);
// Destaque da letra em ritmo de tela (melhoria nº 9): o tick de
// 250ms quantizava a troca de linha em degraus de até 1/4 de
// segundo — ora atrasava, ora adiantava. Com requestAnimationFrame
// a linha troca no instante certo enquanto a letra está visível.
(function lyricsFrameLoop() {
  requestAnimationFrame(lyricsFrameLoop);
  if (!currentTrack() || engine === "none" || !isPlaying()) return;
  if (!lyricsState.synced?.length) return;
  if (!queueLyricsTabVisible("lyrics")
      && !expandedOpen() && !isNowPanelLayout()) return;
  updateLyricsHighlight(engineTime());
})();

// Volume (barra do PC e player expandido compartilham o estado).
function applyVolume() {
  const value = store.muted ? 0 : store.volume;
  audioEl.volume = value / 100;
  if (ytMode === "direct") directCommand("setVolume", [value]);
  else try { ytPlayer?.setVolume?.(value); } catch { /* sem player ainda */ }
  for (const id of ["#volume", "#bar-volume"]) {
    const input = $(id);
    input.value = String(store.volume);
    input.style.setProperty("--fill", `${store.volume}%`);
  }
  $$("[data-volume-icon]").forEach((el) => {
    el.innerHTML = icon(
      store.muted || store.volume === 0 ? "volume-x"
      : store.volume <= 50 ? "volume-1" : "volume-2", 24);
  });
  for (const id of ["#bar-mute", "#expanded-mute"]) {
    $(id)?.setAttribute("aria-label", store.muted ? "Ativar som" : "Silenciar");
  }
}
function setVolume(value) {
  store.volume = Math.max(0, Math.min(100, value));
  if (store.volume > 0) store.muted = false;
  save();
  applyVolume();
}

// Player expandido. No PC com painel direito ele não abre: clicar no
// mini/barra só destaca e rola o painel "Tocando agora" para o topo.
// Seções do player só existem na tela com o expandido aberto
// (mobile/PC estreito) ou o painel direito visível sem Fila/Letra por
// cima (PC largo). Fora disso, nada de requisição nem de capa grande.
function playerSectionsVisible() {
  return isNowPanelLayout() ? !sideView : expandedOpen();
}
function applyPlayerCoverAndColor(track = currentTrack()) {
  const expandedCover = $("#expanded-cover");
  const panelCover = $("#now-panel-cover");
  const hasCover = coverCandidates(track).length > 0;
  const showExpanded = hasCover && expandedOpen();
  const showPanel = hasCover && isNowPanelLayout();
  if (showExpanded) setCoverImg(expandedCover, track, 720, $("#expanded-cover-fallback"));
  else { expandedCover.hidden = true; $("#expanded-cover-fallback").hidden = hasCover; }
  if (showPanel) setCoverImg(panelCover, track, 720, $("#now-panel-cover-fallback"));
  else { panelCover.hidden = true; $("#now-panel-cover-fallback").hidden = hasCover; }
  const expanded = $("#expanded-player");
  const panel = $("#now-panel");
  const playerBar = $("#player");
  const drawer = $("#drawer");
  expanded.style.removeProperty("--player-color");
  panel.style.removeProperty("--player-color");
  playerBar.style.removeProperty("--player-color");
  drawer.style.removeProperty("--player-color");
  // Miniplayer mobile tem fundo na cor da capa: extrai mesmo com o
  // expandido fechado (a capa está na tela, no miniplayer).
  const mobileBar = hasCover
    && window.matchMedia("(max-width: 1023px)").matches;
  if (hasCover && (showExpanded || showPanel || mobileBar)) {
    const videoId = track.videoId;
    extractCoverColor(coverCandidates(track, 120)[0]).then((color) => {
      if (color && currentTrack()?.videoId === videoId) {
        const grad = gradientColor(color).css;
        expanded.style.setProperty("--player-color", grad);
        panel.style.setProperty("--player-color", grad);
        playerBar.style.setProperty("--player-color", grad);
        drawer.style.setProperty("--player-color", grad);
      }
    });
  }
}

function setExpanded(open) {
  if (open && isNowPanelLayout()) {
    if (sideView) closeDrawer(); // volta da fila/letra ao Tocando agora
    const panel = $("#now-panel");
    $("#now-panel-scroll").scrollTo({ top: 0, behavior: "smooth" });
    panel.classList.remove("is-highlight");
    void panel.offsetWidth; // reinicia a animação de destaque
    panel.classList.add("is-highlight");
    return;
  }
  if (open && !expandedOpen()) pushOverlay("expanded");
  if (!open) consumeOverlay("expanded");
  const el = $("#expanded-player");
  el.classList.toggle("is-open", open);
  el.setAttribute("aria-hidden", String(!open));
  el.inert = !open;
  $("#mini-open").setAttribute("aria-expanded", String(open));
  if (open) {
    $("#btn-collapse").focus({ preventScroll: true });
    applyPlayerCoverAndColor();
    observeExpandedSections();
    // Linha da letra acima do título está na tela: busca a letra.
    loadLyrics();
  } else {
    expandedObserver?.disconnect();
  }
}
const expandedOpen = () => $("#expanded-player").classList.contains("is-open");

// ---------- Seções do expandido (lazy: só quando visíveis) ----------
const expandedSectionsState = { videoId: null, lyricsLoaded: false, artistLoaded: false, relatedLoaded: false };
let expandedObserver = null;

// Enquanto letra/artista/sugestões carregam, a seção mostra skeleton
// no lugar do conteúdo (nada de espaço vazio no painel); ao chegar,
// o conteúdo substitui. Sem conteúdo confirmado, a seção some.
const PLAYER_SECTION_BOX = {
  "#section-lyrics-preview": "#lyrics-preview",
  "#section-artist": "#artist-section",
  "#section-related": "#related-section",
};
function playerSectionSkeletonHtml(id) {
  if (id === "#section-artist") {
    return `<div class="sk sk-photo" aria-hidden="true"></div>
      <div class="sk sk-line" style="width:55%" aria-hidden="true"></div>
      <div class="sk sk-line" style="width:85%" aria-hidden="true"></div>
      <div class="sk sk-line" style="width:70%" aria-hidden="true"></div>`;
  }
  if (id === "#section-related") {
    return `<div class="sk sk-row" aria-hidden="true"></div>`.repeat(4);
  }
  return `<div class="sk sk-line" style="width:80%" aria-hidden="true"></div>
    <div class="sk sk-line" style="width:95%" aria-hidden="true"></div>
    <div class="sk sk-line" style="width:65%" aria-hidden="true"></div>`;
}
function showPlayerSectionSkeleton(id) {
  const el = $(id);
  const box = $(PLAYER_SECTION_BOX[id]);
  if (!el || !box) return;
  el.hidden = false;
  el.classList.add("is-skeleton");
  el.classList.remove("is-ready");
  el.setAttribute("aria-busy", "true");
  box.innerHTML = playerSectionSkeletonHtml(id);
}
function revealPlayerSection(id) {
  const el = $(id);
  if (!el) return;
  const wasHidden = el.hidden;
  el.hidden = false;
  el.classList.remove("is-skeleton");
  el.removeAttribute("aria-busy");
  if (wasHidden || !el.classList.contains("is-ready")) {
    el.classList.remove("is-ready");
    void el.offsetWidth;
    el.classList.add("is-ready");
  }
}
function hidePlayerSection(id) {
  const el = $(id);
  if (!el) return;
  el.hidden = true;
  el.classList.remove("is-ready", "is-skeleton");
  el.removeAttribute("aria-busy");
  const box = $(PLAYER_SECTION_BOX[id]);
  if (box) box.innerHTML = "";
}
function hidePlayerSections() {
  for (const id of Object.keys(PLAYER_SECTION_BOX)) hidePlayerSection(id);
}

function resetExpandedSections(track) {
  const id = track?.videoId || null;
  if (expandedSectionsState.videoId === id) return;
  expandedSectionsState.videoId = id;
  expandedSectionsState.lyricsLoaded = false;
  expandedSectionsState.artistLoaded = false;
  expandedSectionsState.relatedLoaded = false;
  hidePlayerSections();
  paintExpandedLyricLine(-1);
  // Letra e sobre o artista (e sugestões) buscam já na troca da
  // faixa, em paralelo ao áudio — sem esperar reproduzir nem rolar
  // o painel. Fora da tela (expandido fechado/painel coberto), nada.
  observeExpandedSections();
}

function observeExpandedSections() {
  expandedObserver?.disconnect();
  // Expandido fechado / painel coberto pela Fila/Letra: nenhuma
  // busca fora da tela. Com o painel/expandido visível, carrega já
  // (skeleton no lugar), sem depender de rolagem nem do play;
  // artista vai em prioridade baixa, sem competir com o áudio.
  if (!playerSectionsVisible() || !currentTrack()) return;
  if (!expandedSectionsState.lyricsLoaded) showPlayerSectionSkeleton("#section-lyrics-preview");
  if (!expandedSectionsState.artistLoaded) showPlayerSectionSkeleton("#section-artist");
  if (!expandedSectionsState.relatedLoaded) showPlayerSectionSkeleton("#section-related");
  loadLyricsPreviewSection();
  loadArtistSection();
  loadRelatedSection();
}

// As seções (letra/artista/sugestões) são as mesmas nos dois lugares:
// só mudam de pai. Estado, cache e lazy continuam únicos, sem
// requisição duplicada ao redimensionar.
function syncNowPanelLayout() {
  const sections = $("#expanded-sections");
  if (isNowPanelLayout()) {
    $("#now-panel-sections").appendChild(sections);
    if (expandedOpen()) {
      const hadFocus = $("#expanded-player").contains(document.activeElement);
      setExpanded(false); // consome a camada do histórico
      if (hadFocus) document.activeElement?.blur?.();
    }
  } else {
    $(".expanded-inner").appendChild(sections);
  }
  $("#mini-open").setAttribute("aria-label",
    isNowPanelLayout() ? "Ver tocando agora" : "Abrir player expandido");
  applyPlayerCoverAndColor();
  observeExpandedSections();
  syncQueueLyricsLayout();
  marqueeSignature = "";
  requestAnimationFrame(applyMarquees);
}
nowPanelQuery.addEventListener?.("change", syncNowPanelLayout);

// Cruzar 1280px com fila/letra aberta: o conteúdo muda de casa
// (drawer <-> coluna direita) mantendo aba e camada do histórico.
function syncQueueLyricsLayout() {
  if (isNowPanelLayout() && !$("#drawer").hidden) {
    sideView = drawerTab;
    $("#drawer").hidden = true;
    $("#drawer-backdrop").hidden = true;
    syncSidePanelVisibility();
    renderDrawer();
  } else if (!isNowPanelLayout() && sideView) {
    drawerTab = sideView;
    sideView = null;
    syncSidePanelVisibility();
    $("#drawer").hidden = false;
    $("#drawer-backdrop").hidden = false;
    renderDrawer();
  }
}

function loadLyricsPreviewSection() {
  if (expandedSectionsState.lyricsLoaded) return;
  if (!playerSectionsVisible()) return; // fora da tela: sem requisição
  expandedSectionsState.lyricsLoaded = true;
  // Economia de dados: prévia não busca pela rede — sem skeleton eterno.
  if (dataSaverActive() && !lyricsCache.get(currentTrack()?.videoId)) {
    hidePlayerSection("#section-lyrics-preview");
    return;
  }
  paintLyricsPreview();
  loadLyrics();
}

async function loadArtistSection() {
  if (expandedSectionsState.artistLoaded) return;
  if (!playerSectionsVisible()) return; // fora da tela: sem requisição
  expandedSectionsState.artistLoaded = true;
  const track = currentTrack();
  const box = $("#artist-section");
  const artist = track?.artists?.find((a) => a.id) || track?.artists?.[0];
  if (!track || !artist) { hidePlayerSection("#section-artist"); return; }
  if (!artist.id) {
    // Sem id no item da playlist: completa a faixa e tenta de novo
    // antes de desistir para o cartão só com o nome.
    await ensureTrackDetails(track);
    if (currentTrack()?.videoId !== track.videoId) return;
    const enriched = track.artists?.find((a) => a.id);
    if (!enriched) {
      box.innerHTML = `<div class="about-artist"><div class="about-artist-body"><h3>${esc(artist.name)}</h3></div></div>`;
      revealPlayerSection("#section-artist");
      return;
    }
    expandedSectionsState.artistLoaded = false;
    return loadArtistSection();
  }
  try {
    const data = await browseData(artist.id, { priority: 2 });
    if (currentTrack()?.videoId !== track.videoId) return;
    const header = data.header || {};
    const name = header.title || artist.name;
    const followed = lib.isArtistFollowed(library(), artist.id);
    const description = (header.description || "").trim();
    // Foto larga do cabeçalho (a API manda até 1440x600): mantém a
    // proporção, sem o corte quadrado do bigThumb.
    const photo = wideThumb(header.thumbnail || "", 816, 510);
    const dragAttrs = `draggable="true" data-drag-artist-id="${esc(artist.id)}" data-drag-artist-name="${esc(name)}" data-drag-artist-thumb="${esc(header.thumbnail || "")}"`;
    box.innerHTML = `
      <div class="about-artist">
        ${photo ? `<button type="button" class="about-artist-photo" data-action="artist" data-id="${esc(artist.id)}" data-name="${esc(name)}" ${dragAttrs} aria-label="Abrir página de ${esc(name)}"><img src="${esc(photo)}" alt="" draggable="false" data-fb1="${esc(normalizeThumb(header.thumbnail || ""))}" onerror="if(this.dataset.fb1&&this.src!==this.dataset.fb1){this.src=this.dataset.fb1;this.dataset.fb1=''}else{this.closest('button').remove()}"></button>` : ""}
        <div class="about-artist-body">
          <h3><button type="button" class="artist-link" data-action="artist" data-id="${esc(artist.id)}" data-name="${esc(name)}" ${dragAttrs}>${esc(name)}</button></h3>
          <div class="about-artist-row">
            ${header.audience ? `<p class="about-artist-audience">${esc(header.audience)}</p>` : "<span></span>"}
            <button type="button" class="btn-ghost${followed ? " is-saved" : ""}" data-action="follow-artist-section"
              data-id="${esc(artist.id)}" data-name="${esc(name)}"
              data-thumb="${esc(header.thumbnail || "")}" aria-pressed="${followed}">
              ${icon(followed ? "check" : "user-plus", 20)}${followed ? "Seguindo" : "Seguir"}
            </button>
          </div>
          ${description ? `<p class="about-artist-description is-clamped">${esc(description)}</p>` : ""}
        </div>
      </div>`;
    revealPlayerSection("#section-artist");
  } catch (error) {
    bugError("catalogo", "carregar o artista no player falhou", error);
    box.innerHTML = `<p class="muted">Não foi possível carregar o artista agora.</p>`;
    revealPlayerSection("#section-artist");
  }
}

// trackRowHtml registra em `items` com índice estável; nas seções do
// expandido/painel e nos resultados de busca só acrescentamos, sem
// podar — a poda dos itens da tela principal é do beginRender, que
// preserva os de fora do #view (ver reg/beginRender).
function beginRenderKeepItems() { /* registro é aditivo de propósito */ }

async function loadRelatedSection() {
  if (expandedSectionsState.relatedLoaded) return;
  if (!playerSectionsVisible()) return; // fora da tela: sem requisição
  expandedSectionsState.relatedLoaded = true;
  const track = currentTrack();
  const box = $("#related-section");
  if (!track) { hidePlayerSection("#section-related"); return; }
  try {
    const data = await trackData(track.videoId);
    if (currentTrack()?.videoId !== track.videoId) return;
    const related = visible((data?.queue || [])
      .filter((t) => t.videoId && t.videoId !== track.videoId))
      .slice(0, 20);
    if (!related.length) { hidePlayerSection("#section-related"); return; }
    const first = related.slice(0, 8);
    const rest = related.slice(8);
    // "Mostrar mais" no fim da seção, depois das músicas.
    box.innerHTML = `<div class="rows">${first.map((t) => trackRowHtml(t)).join("")}
      ${rest.map((t) => `<div hidden data-extra="related-extra">${trackRowHtml(t)}</div>`).join("")}</div>
      ${rest.length ? `<button type="button" class="show-more related-more" data-action="expand-section" data-target="related-extra">Mostrar mais</button>` : ""}`;
    revealPlayerSection("#section-related");
    updatePlayingRows();
  } catch (error) {
    bugError("catalogo", "carregar sugestões no player falhou", error);
    box.innerHTML = `<p class="muted">Não foi possível carregar sugestões agora.</p>`;
    revealPlayerSection("#section-related");
  }
}

// ---------- Fila e letra (drawer ou coluna direita) ----------
// Abaixo de 1280px (mobile e PC estreito) fila/letra abrem no drawer
// sobre a tela. No PC largo elas ocupam a coluna direita, no lugar do
// "Tocando agora": fechar (X, Esc ou voltar) retorna a ele, e alternar
// Fila/Letra só troca o conteúdo da coluna, sem fechar. Nos dois casos
// é uma camada no histórico (overlay "drawer").
let drawerTab = "queue";
let sideView = null; // "queue" | "lyrics" | null (só PC >= 1280px)
let drawerReturnFocus = null;

const queueLyricsOpen = () => sideView !== null || !$("#drawer").hidden;
const queueLyricsTabVisible = (tab) =>
  sideView === tab || (!$("#drawer").hidden && drawerTab === tab);
const queueLyricsBody = () =>
  sideView ? $("#now-panel-side-body") : $("#drawer-body");

function syncSidePanelVisibility() {
  $("#now-panel-side").hidden = !sideView;
  $("#now-panel-scroll").hidden = Boolean(sideView);
}
function syncQueueLyricsTabs() {
  const tab = sideView || drawerTab;
  $("#drawer").dataset.tab = tab;
  const label = tab === "lyrics" ? "Letra" : "Fila";
  const dt = $("#drawer-title"); if (dt) dt.textContent = label;
  const st = $("#now-panel-side-title"); if (st) st.textContent = label;
  $("#now-panel-side").dataset.tab = tab;
  $("#drawer").setAttribute("aria-label", label);
  $$("[data-open-drawer]").forEach((b) => {
    const active = queueLyricsOpen() && b.dataset.openDrawer === tab;
    b.classList.toggle("is-active", active);
    b.setAttribute("aria-pressed", String(active));
  });
}

function openDrawer(tab = "queue") {
  drawerTab = tab;
  if (isNowPanelLayout()) {
    if (!sideView) {
      drawerReturnFocus = document.activeElement;
      pushOverlay("drawer");
    }
    sideView = tab;
    $("#drawer").hidden = true;
    $("#drawer-backdrop").hidden = true;
    syncSidePanelVisibility();
    expandedObserver?.disconnect(); // Tocando agora coberto: sem buscar seções
    renderDrawer({ scrollToCurrent: tab === "queue" });
    $("#now-panel-side-close").focus({ preventScroll: true });
    return;
  }
  sideView = null;
  syncSidePanelVisibility();
  if ($("#drawer").hidden) {
    drawerReturnFocus = document.activeElement;
    pushOverlay("drawer");
  }
  $("#drawer").hidden = false;
  $("#drawer-backdrop").hidden = false;
  renderDrawer({ scrollToCurrent: tab === "queue" });
  $("#drawer-close").focus({ preventScroll: true });
}
function closeDrawer() {
  consumeOverlay("drawer");
  resetSheetDrag($("#drawer"), $("#drawer-backdrop"));
  $$("[data-open-drawer]").forEach((b) => {
    b.classList.remove("is-active");
    b.setAttribute("aria-pressed", "false");
  });
  const wasSide = Boolean(sideView);
  sideView = null;
  syncSidePanelVisibility();
  $("#drawer").hidden = true;
  $("#drawer-backdrop").hidden = true;
  drawerReturnFocus?.focus?.({ preventScroll: true });
  drawerReturnFocus = null;
  // De volta ao "Tocando agora": marquee recalcula com a coluna visível
  // e as seções voltam a poder carregar ao entrar na tela.
  if (wasSide) {
    marqueeSignature = "";
    requestAnimationFrame(applyMarquees);
    applyPlayerCoverAndColor();
    observeExpandedSections();
  }
}

function renderDrawer({ scrollToCurrent = false } = {}) {
  if (!queueLyricsOpen()) return;
  syncQueueLyricsTabs();
  if ((sideView || drawerTab) === "lyrics") renderLyrics();
  else renderQueue({ scrollToCurrent });
}

// ---------- Fila ----------
// Linha limpa: capa, título, artistas, duração e só os três pontos
// (exceção à remoção geral). Remover/mover/limpar moram no menu dos
// três pontos, que também abre por clique direito/clique prolongado.
// Clicar na linha toca; arrastar a linha reordena (ver arrastar abaixo).
function playQueueIndex(index) {
  if (index < 0 || index >= store.queue.length) return;
  if (isBlockedItem(store.queue[index])) { toast("Música bloqueada."); return; }
  if (index === store.queueIndex) { keepCurrentPlaying(store.queue[index]); renderQueue(); return; }
  if (listenIsGuest() && !applyingListenControl) {
    const start = Math.max(0, Math.min(index - 20,
      Math.max(0, store.queue.length - 100)));
    sendListenControl("play-queue", {
      queue: store.queue.slice(start, start + 100)
        .map((t) => lib.normalizeTrack(t)).filter(Boolean),
      queueIndex: index - start, startPosition: 0,
    });
  }
  syncListenRoomClock(0, true);
  store.queueIndex = index;
  applyQueueHistoryLimit();
  store.position = 0;
  save();
  loadCurrent(true);
  renderQueue();
}
function clearQueue() {
  if (listenIsGuest() && !applyingListenControl) {
    sendListenControl("queue-clear");
  }
  syncListenRoomClock(0, false);
  desiredWindow = [];
  shuffleAhead = [];
  intentionVideoId = null;
  for (const el of standbyPool) clearStandby(el);
  store.queue = [];
  store.queueIndex = -1;
  store.queueSource = null;
  store.position = 0;
  save();
  engineStop();
  updatePlayerUi();
  if (queueLyricsTabVisible("queue")) renderQueue();
  if (queueLyricsTabVisible("lyrics")) renderLyrics();
  toast("Fila limpa.");
}
function applyQueueReorder(from, insertAt) {
  const result = reorderQueue(store.queue, store.queueIndex, from, insertAt);
  if (!result.moved) return false;
  if (listenIsGuest() && !applyingListenControl) {
    sendListenControl("queue-reorder", {
      queue: result.queue.slice(0, 100)
        .map((t) => lib.normalizeTrack(t)).filter(Boolean),
      queueIndex: result.queueIndex,
    });
  }
  store.queue = result.queue;
  store.queueIndex = result.queueIndex;
  save(); // ordem nova persiste com a fila
  queueChanged();
  if (queueLyricsTabVisible("queue")) renderQueue();
  updatePlayingRows();
  return true;
}

function renderQueue({ scrollToCurrent = false } = {}) {
  const body = queueLyricsBody();
  const scrollTop = body.scrollTop;
  if (!store.queue.length) {
    body.innerHTML = emptyHtml("Fila vazia", "Toque uma música ou adicione faixas pelo menu de cada música.", "list-music");
    return;
  }
  const labelFor = (i) =>
    i === 0 && store.queueIndex > 0 ? "Anteriores"
    : i === store.queueIndex ? "Tocando agora"
    : i === store.queueIndex + 1 ? "A seguir" : "";
  body.innerHTML = `
    <p class="queue-count">${store.queue.length} ${store.queue.length === 1 ? "faixa" : "faixas"} · arraste pela alça para reordenar</p>
    <div class="rows queue-list">${store.queue.map((t, i) => `
      ${labelFor(i) ? `<p class="drawer-section-title">${labelFor(i)}</p>` : ""}
      <div class="track-row queue-row${i === store.queueIndex ? " is-current" : ""}${i === store.queueIndex && isPlaying() ? " is-playing" : ""}${isBlockedItem(t) ? " is-blocked" : ""}" data-video-id="${esc(t.videoId)}" draggable="true" data-drag-queue="${i}">
        ${i === store.queueIndex
          ? `<button type="button" class="queue-cover queue-cover-btn is-current-play-btn"${playBtnAttrs(trackPlayKey(t), 20, t.title)} aria-label="${esc(playBtnLabel(true, t.title))}">${coverHtml(t)}<span class="queue-cover-overlay">${playBtnIconHtml(true, 20)}</span></button>`
          : `<span class="queue-cover">${coverHtml(t)}<span class="queue-cover-eq">${eqHtml}</span></span>`}
        <div class="track-main">
          <span class="track-title" data-drag-handle><span class="marquee-inner">${esc(t.title)}</span></span>
          ${trackSubHtml(t)}
        </div>
        ${isBlockedItem(t) ? `<span class="blocked-badge">${icon("ban", 14)}Bloqueada</span>` : ""}
        ${t.durationText || t.durationSeconds ? `<span class="track-duration">${esc(t.durationText || fmt(t.durationSeconds))}</span>` : ""}
        <button type="button" class="icon-btn queue-menu-btn" data-queue-menu="${i}" aria-label="Opções de ${esc(t.title)}" aria-haspopup="menu">${icon("ellipsis-vertical", 20)}</button>
        <button type="button" class="icon-btn queue-handle" data-queue-handle="${i}" draggable="false" aria-label="Arrastar para reordenar ${esc(t.title)}" title="Arrastar para reordenar">${icon("grip-vertical", 20)}</button>
      </div>`).join("")}
    </div>`;

  // Artistas clicáveis dentro da fila também navegam (e fecham o
  // painel, voltando ao Tocando agora no PC).
  body.querySelectorAll('[data-action="artist"]').forEach((b) =>
    b.addEventListener("click", (ev) => {
      ev.stopPropagation();
      closeDrawer();
      setExpanded(false);
      openArtist(b.dataset.id, b.dataset.name);
    }));
  body.querySelectorAll(".queue-row").forEach((row) =>
    row.addEventListener("click", (ev) => {
      if (ev.target.closest("[data-queue-menu], [data-queue-handle], [data-action='artist']")) return;
      // Botão sobre a capa da atual pausa/retoma; clicar
      // no resto da linha atual continua sem fazer nada.
      if (ev.target.closest("[data-play-toggle]")) { togglePlay(); return; }
      playQueueIndex(Number(row.dataset.dragQueue));
    }));
  body.querySelectorAll("[data-queue-menu]").forEach((btn) =>
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation(); // senão o clique global fecha o menu ao abrir
      const index = Number(btn.dataset.queueMenu);
      openMenu(store.queue[index], btn, { queueIndex: index });
    }));
  if (scrollToCurrent) {
    body.querySelector(".queue-row.is-current")
      ?.scrollIntoView({ block: "center" });
  } else {
    body.scrollTop = scrollTop;
  }
  updatePlayingRows();
}

// ---------- Letra sincronizada ----------
// status: idle | loading | ready | empty (ausência confirmada) |
// error (falha ao carregar; explicação só nesse caso). "empty" fica
// em cache de sessão: botão de letra do player bloqueado e "Ver
// letra" some, sem buscar de novo. A verificação só acontece com a
// aba/seção visível — fora da tela nada busca só para desabilitar;
// ao trocar de faixa, o botão reabilita até nova verificação.
let lyricsState = { videoId: null, status: "idle", synced: null, plain: "", source: "", activeIndex: -1 };
let lyricsToken = 0;
let lyricsManualScrollAt = 0;
const lyricsCache = new Map(); // por videoId, sessão (ready/empty)

function lyricsUnavailableFor(track = currentTrack()) {
  return Boolean(track) && lyricsCache.get(track.videoId)?.status === "empty";
}
function syncLyricsAvailability() {
  const unavailable = lyricsUnavailableFor();
  $$("[data-lyrics-btn]").forEach((btn) => {
    // aria-disabled (não disabled) para o tooltip continuar aparecendo.
    btn.setAttribute("aria-disabled", String(unavailable));
    btn.classList.toggle("is-unavailable", unavailable);
    btn.title = unavailable ? "Letra indisponível" : "Letra";
    btn.setAttribute("aria-label", unavailable ? "Letra indisponível" : "Abrir letra");
  });
  const verLetra = $(".lyrics-open-btn");
  if (verLetra) verLetra.hidden = unavailable;
}

function renderLyrics() {
  const track = currentTrack();
  const body = queueLyricsBody();
  if (!track) {
    body.innerHTML = emptyHtml("Nada tocando", "Toque uma música para ver a letra dela aqui.", "mic");
    return;
  }
  if (lyricsState.videoId !== track.videoId ||
      lyricsState.status === "idle" || lyricsState.status === "error") {
    loadLyrics();
    return;
  }
  paintLyrics();
}

// Busca a letra da faixa: sincronizada (LRCLIB) e, sem ela, texto
// simples do catálogo. hadError separa falha de ausência confirmada.
// Linhas vazias do LRC marcam respiro/pausa (melhoria nº 9): se
// ficarem na lista, o destaque "cai" nelas durante a pausa — nada
// acende, a prévia some e a próxima linha cantada parece demorar.
// Fora da lista, o destaque fica na última linha cantada e o
// indicador de pausa instrumental cuida do intervalo.
const sungLinesOnly = (lines) => Array.isArray(lines)
  ? lines.filter((line) => String(line?.text || "").trim()) : lines;
async function fetchLyricsData(track) {
  const cached = lyricsCache.get(track.videoId);
  if (cached?.status === "ready") {
    return { synced: cached.synced, plain: cached.plain, source: cached.source, hadError: false };
  }
  let synced = null;
  let plain = "";
  let source = "";
  let hadError = false;
  try {
    const args = {
      artist: track.artists?.[0]?.name || artistNames(track),
      title: track.title,
      durationSeconds: durationSecondsOf(track) ||
        (currentTrack()?.videoId === track.videoId
          ? Math.round(engineDuration()) : null) || null,
    };
    let result = null;
    if (api.fetchSyncedLyricsDetailed) {
      ({ result, hadError } = await api.fetchSyncedLyricsDetailed(args));
    } else {
      result = await api.fetchSyncedLyrics?.(args);
    }
    if (result?.synced?.length) synced = sungLinesOnly(result.synced);
    if (result?.plain) plain = result.plain;
    if (result?.source) source = result.source;
  } catch { hadError = true; }
  if (!synced && !plain) {
    try {
      const fallback = await api.lyricsFor?.(track.videoId);
      if (fallback?.lyrics) {
        plain = fallback.lyrics;
        source = fallback.source || "";
      }
    } catch { hadError = true; }
  }
  return { synced, plain, source, hadError };
}

// Letra guardada com o download ou com o cache (sem rede).
async function readDownloadLyrics(track) {
  try {
    const local = await localEntryFor(track);
    const stored = dl.storedLyrics(local?.entry);
    return stored?.status === "ready" ? stored : null;
  } catch { return null; }
}

// Download antigo (sem o campo lyrics): busca e guarda a letra.
// Só com rede; quem chama garante que a faixa está na tela/em uso.
async function completeDownloadLyrics(track, knownData = null) {
  if (navigator.onLine === false && !knownData) return null;
  if (dataSaverActive() && !knownData) return null;
  const entry = await dl.getDownload(track.videoId).catch(() => null);
  if (!entry) return null;
  const stored = dl.storedLyrics(entry);
  if (stored?.status === "ready") return stored;
  if (!dl.downloadNeedsLyrics(entry) && !knownData) return stored;
  const data = knownData || await fetchLyricsData(track);
  if (data.hadError && !data.synced && !data.plain) return null; // tenta de novo depois
  entry.lyrics = dl.normalizeDownloadLyrics({
    ...data, status: data.hadError ? "error" : "empty",
  });
  delete entry.lyricsCheckedAt;
  await dl.putDownload(entry);
  return dl.storedLyrics(entry);
}

async function loadLyrics() {
  const track = currentTrack();
  if (!track) return;
  const cached = lyricsCache.get(track.videoId);
  if (cached) {
    lyricsState = { ...cached, activeIndex: -1 };
    syncLyricsAvailability();
    if (queueLyricsTabVisible("lyrics")) paintLyrics();
    paintLyricsPreview();
    return;
  }
  if (lyricsState.videoId === track.videoId && lyricsState.status === "loading") return;
  // Baixada com letra guardada: vem do aparelho, sem rede — letra e
  // prévia funcionam offline.
  if (downloadedIds.has(track.videoId) || cachedIds.has(track.videoId)) {
    const local = await readDownloadLyrics(track);
    if (local && currentTrack()?.videoId === track.videoId) {
      lyricsState = {
        videoId: track.videoId, status: "ready",
        synced: sungLinesOnly(local.synced) || null, plain: local.plain || "",
        source: local.source || "", activeIndex: -1,
      };
      lyricsCache.set(track.videoId, lyricsState);
      syncLyricsAvailability();
      if (queueLyricsTabVisible("lyrics")) paintLyrics();
      paintLyricsPreview();
      return;
    }
  }
  // Fora da tela (expandido fechado, painel coberto, aba de fila):
  // não busca letra. Cache de sessão acima já retornou sem rede.
  if (!queueLyricsTabVisible("lyrics") &&
      !(expandedSectionsState.lyricsLoaded && playerSectionsVisible()) &&
      !expandedOpen()) return;
  // Economia: prévia automática não busca letra pela rede; abrir
  // a tela de letra é pedido explícito e busca normalmente.
  if (dataSaverActive() && !queueLyricsTabVisible("lyrics")) return;
  // Baixada/cache sem letra guardada e sem rede: indisponível.
  if ((downloadedIds.has(track.videoId) || cachedIds.has(track.videoId)) &&
      navigator.onLine === false) {
    lyricsState = { videoId: track.videoId, status: "empty", synced: null, plain: "", source: "", activeIndex: -1 };
    syncLyricsAvailability();
    if (queueLyricsTabVisible("lyrics")) paintLyrics();
    paintLyricsPreview();
    return;
  }
  const token = ++lyricsToken;
  lyricsState = { videoId: track.videoId, status: "loading", synced: null, plain: "", source: "", activeIndex: -1 };
  paintLyrics();

  const { synced, plain, source, hadError } = await fetchLyricsData(track);
  if (hadError && !synced && !plain) {
    reportBug("letra", `buscar a letra de “${track.title}” falhou`);
  }

  if (token !== lyricsToken || currentTrack()?.videoId !== track.videoId) return;
  lyricsState = {
    videoId: track.videoId,
    status: synced || plain ? "ready" : hadError ? "error" : "empty",
    synced, plain, source, activeIndex: -1,
  };
  // Erro não entra no cache: reabrir a aba tenta de novo.
  if (lyricsState.status !== "error") lyricsCache.set(track.videoId, lyricsState);
  // Tocando baixada antiga: a letra buscada fica guardada nela.
  if (downloadedIds.has(track.videoId) && lyricsState.status === "ready") {
    completeDownloadLyrics(track, { synced, plain, source }).catch(() => {});
  }
  syncLyricsAvailability();
  if (queueLyricsTabVisible("lyrics")) paintLyrics();
  paintLyricsPreview();
}

function paintLyrics() {
  const track = currentTrack();
  const body = queueLyricsBody();
  if (!track || !queueLyricsTabVisible("lyrics")) return;
  const head = `<div class="lyrics-head"><strong>${esc(track.title)}</strong><span>${esc(artistNames(track) || cleanSubtitle(track))}</span></div>`;
  if (lyricsState.status === "loading") {
    body.innerHTML = head + infinityLoadingHtml("Buscando a letra…");
    return;
  }
  if (lyricsState.status === "empty") {
    // Sem letra: só a mensagem, sem explicação.
    body.innerHTML = head + `<p class="lyrics-unavailable" role="status">Letra indisponível</p>`;
    return;
  }
  if (lyricsState.status === "error") {
    body.innerHTML = head + emptyHtml(
      "Não foi possível carregar a letra",
      "Algo falhou ao buscar a letra desta faixa. Feche e abra a aba para tentar de novo.",
      "circle-alert");
    return;
  }
  if (lyricsState.synced?.length) {
    body.innerHTML = `${head}
      <div class="lyrics-lines">
        ${lyricsState.synced.map((line, i) =>
          `<button type="button" class="lyric-line" data-line="${i}" data-time="${line.time}" title="Ir para este trecho"><span class="lyric-text">${esc(line.text) || "&nbsp;"}</span></button>`).join("")}
      </div>
      <button type="button" class="lyrics-resume" hidden>${icon("arrow-down", 18)}Voltar à linha atual</button>
      ${lyricsState.source ? `<p class="lyrics-source">${esc(lyricsState.source)}</p>` : ""}`;
    body.querySelectorAll(".lyric-line").forEach((el) =>
      el.addEventListener("click", () => seekToLyric(Number(el.dataset.time))));
    body.querySelector(".lyrics-resume")?.addEventListener("click", () => {
      lyricsManualScrollAt = 0;
      scrollActiveLine(true);
    });
    lyricsState.activeIndex = -1;
    updateLyricsHighlight(engineTime(), true);
    return;
  }
  body.innerHTML = `${head}
    <div class="lyrics-plain">${esc(lyricsState.plain)}</div>
    ${lyricsState.source ? `<p class="lyrics-source">${esc(lyricsState.source)}</p>` : ""}`;
}

function activeLineIndex(lines, time) {
  if (api.findActiveLineIndex) return api.findActiveLineIndex(lines, time);
  let lo = 0, hi = lines.length - 1, found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].time <= time) { found = mid; lo = mid + 1; }
    else hi = mid - 1;
  }
  return found;
}

// Pausa instrumental: loading circular branco de 0 a 100% até a
// próxima linha cantada, centralizado, sem texto explicativo.
const gapHtml = () => `
  <span class="gap-ring" aria-hidden="true"><svg viewBox="0 0 44 44">
    <circle class="gap-ring-track" cx="22" cy="22" r="19"></circle>
    <circle class="gap-ring-fill" cx="22" cy="22" r="19"></circle>
  </svg></span>`;
function paintGapProgress(gap) {
  const pct = Math.round((gap?.progress || 0) * 100);
  $$(".lyric-gap").forEach((el) => {
    el.style.setProperty("--gap-progress", `${pct}%`);
    el.style.setProperty("--gap-offset", String(119.4 * (1 - pct / 100)));
  });
}

function seekToLyric(time) {
  if (!Number.isFinite(time) || !currentTrack()) return;
  if (listenInRoom()) { userSeek(time, { play: true }); }
  else if (engine === "none") { store.position = Math.floor(time); loadCurrent(true); }
  else { engineSeek(time); if (!isPlaying()) enginePlay(); }
  lyricsManualScrollAt = 0;
  updateLyricsHighlight(time, true);
}

// Preenchimento karaokê da linha atual (aba completa e prévia): só
// atualiza a variável CSS no tick, sem re-render.
function paintLyricFill(time, idx) {
  const fill = `${(lyricLineProgress(lyricsState.synced, idx, time,
    engineDuration()) * 100).toFixed(1)}%`;
  $$(".lyric-line.is-active .lyric-text, .preview-line.is-active .lyric-text")
    .forEach((el) => el.style.setProperty("--lyric-fill", fill));
}

// Antecipação da letra (melhoria nº 9): o cantor parecia adiantado
// e a letra atrasada. O destaque roda 0,35s à frente do relógio —
// cobre o tick de 250ms da tela e a latência de saída de áudio,
// sem adiantar a ponto de trocar de linha antes da voz.
const LYRICS_LEAD_SEC = 0.4;
function updateLyricsHighlight(rawTime, force = false) {
  const lines = lyricsState.synced;
  if (!lines?.length || lyricsState.videoId !== currentTrack()?.videoId) return;
  const time = rawTime + LYRICS_LEAD_SEC;
  const idx = activeLineIndex(lines, time);
  const gap = instrumentalGap(lines, time, 5);
  if (queueLyricsTabVisible("lyrics")) {
    const container = $(".lyrics-lines", queueLyricsBody());
    if (container) {
      if (idx !== lyricsState.activeIndex || force) {
        $$(".lyric-line", container).forEach((el, i) => {
          el.classList.toggle("is-active", i === idx);
          el.classList.toggle("is-past", i < idx);
          el.classList.toggle("is-near", Math.abs(i - idx) === 1);
        });
        const resume = $(".lyrics-resume", queueLyricsBody());
        const userScrolling = Date.now() - lyricsManualScrollAt < 5000;
        if (resume) resume.hidden = !userScrolling;
        if (!userScrolling) scrollActiveLine();
      }
      // Indicador de pausa instrumental antes da próxima linha cantada.
      let gapEl = $(".lyric-gap-full", container);
      if (gap) {
        gapEl?.classList.remove("is-leaving");
        if (!gapEl) {
          gapEl = document.createElement("div");
          gapEl.className = "lyric-gap lyric-gap-full";
          gapEl.setAttribute("role", "status");
        }
        if (!gapEl.innerHTML) gapEl.innerHTML = gapHtml();
        paintGapProgress(gap);
        const target = container.querySelector(`[data-line="${gap.nextIndex}"]`);
        if (target && gapEl.nextSibling !== target) container.insertBefore(gapEl, target);
      } else if (gapEl && !gapEl.classList.contains("is-leaving")) {
        // Sai com transição (fade + encolhe), não some de uma vez.
        gapEl.classList.add("is-leaving");
        const leaving = gapEl;
        setTimeout(() => { if (leaving.classList.contains("is-leaving")) leaving.remove(); }, 340);
      }
    }
  }
  const gapNext = gap ? gap.nextIndex : -1;
  if (idx !== lyricsState.activeIndex || force || gapNext !== lyricsState.gapNext) {
    paintLyricsPreview(idx, gap);
    paintExpandedLyricLine(idx);
  }
  if (gap) paintGapProgress(gap);
  lyricsState.gapNext = gapNext;
  lyricsState.activeIndex = idx;
  paintLyricFill(time, idx);
}

// Linha atual da letra acima do título (player expandido mobile).
// Sem letra sincronizada ou fora do trecho: some, sem texto vazio.
function paintExpandedLyricLine(idx = lyricsState.activeIndex) {
  const el = $("#expanded-lyric-line");
  if (!el) return;
  const line = lyricsState.synced?.[idx];
  const text = line?.text?.trim() || "";
  const prevText = el.dataset.text || "";
  if (prevText === text) { el.hidden = !text; return; }
  el.dataset.text = text;
  const animate = Boolean(prevText) &&
    !document.body.classList.contains("pref-no-anim") &&
    !matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  // Rolagem: a linha antiga desliza para cima e sai enquanto a
  // nova entra por baixo, no mesmo espaço fixo reservado.
  el.querySelectorAll(".lyric-roll-out").forEach((n) => n.remove());
  const old = el.querySelector(".lyric-roll");
  if (old && animate) {
    old.classList.add("lyric-roll-out");
    old.setAttribute("aria-hidden", "true");
    const done = () => {
      old.remove();
      if (!el.dataset.text) el.hidden = true;
    };
    old.animate(
      [{ transform: "translateY(0)", opacity: 1 },
       { transform: "translateY(-110%)", opacity: 0 }],
      { duration: 380, easing: "cubic-bezier(0.32, 0.72, 0.24, 1)" })
      .onfinish = done;
    setTimeout(done, 500);
  } else if (old) {
    old.remove();
  }
  el.hidden = false;
  if (text) {
    const roll = document.createElement("span");
    roll.className = "lyric-roll";
    roll.textContent = text;
    el.append(roll);
    if (animate) {
      roll.animate(
        [{ transform: "translateY(110%)", opacity: 0 },
         { transform: "translateY(0)", opacity: 1 }],
        { duration: 380, easing: "cubic-bezier(0.32, 0.72, 0.24, 1)" });
    }
  } else if (!el.querySelector(".lyric-roll-out")) {
    el.hidden = true;
  }
}

// Prévia de 3 linhas no player expandido (anterior/atual/próxima).
function paintLyricsPreview(idx = lyricsState.activeIndex, gap = null) {
  const box = $("#lyrics-preview");
  if (!box || !expandedSectionsState.lyricsLoaded) return;
  const track = currentTrack();
  if (!track) { box.innerHTML = ""; return; }
  if (lyricsState.videoId !== track.videoId || lyricsState.status === "loading") {
    if (!box.querySelector(".sk")) showPlayerSectionSkeleton("#section-lyrics-preview");
    return;
  }
  // Sem letra (ou erro ao carregar): a seção Letra não aparece.
  if (!lyricsState.synced?.length && !lyricsState.plain) {
    hidePlayerSection("#section-lyrics-preview");
    return;
  }
  revealPlayerSection("#section-lyrics-preview");
  if (lyricsState.synced?.length) {
    const lines = lyricsState.synced;
    const at = idx >= 0 ? idx : 0;
    const shown = [at - 1, at, at + 1].filter((i) => i >= 0 && i < lines.length);
    const rows = shown
      .map((i) => `<button type="button" class="preview-line${i === idx ? " is-active" : ""}" data-time="${lines[i].time}" title="Ir para este trecho"><span class="lyric-text">${esc(lines[i].text) || "&nbsp;"}</span></button>`);
    // Pontinhos antes da próxima linha cantada (no início, antes da 1ª).
    if (gap) {
      const pos = shown.findIndex((i) => i >= gap.nextIndex);
      rows.splice(pos < 0 ? rows.length : pos, 0,
        `<div class="lyric-gap" aria-hidden="true">${gapHtml()}</div>`);
    }
    const changed = paintLyricsPreview.lastIdx !== undefined &&
      paintLyricsPreview.lastIdx !== idx;
    paintLyricsPreview.lastIdx = idx;
    const animate = changed &&
      !document.body.classList.contains("pref-no-anim") &&
      !matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    // Rolagem: guarda as linhas antigas para deslizarem para cima
    // e saírem enquanto as novas entram por baixo.
    box.querySelectorAll(".preview-roll-out").forEach((n) => n.remove());
    const oldHtml = animate && box.querySelector(".preview-line")
      ? box.innerHTML : "";
    box.innerHTML = rows.join("");
    if (animate) {
      box.classList.remove("is-rolling");
      void box.offsetWidth;
      box.classList.add("is-rolling");
      if (oldHtml) {
        const out = document.createElement("div");
        out.className = "preview-roll-out";
        out.setAttribute("aria-hidden", "true");
        out.innerHTML = oldHtml;
        box.append(out);
        const done = () => out.remove();
        out.animate(
          [{ transform: "translateY(0)", opacity: 1 },
           { transform: "translateY(-28px)", opacity: 0 }],
          { duration: 380, easing: "cubic-bezier(0.32, 0.72, 0.24, 1)" })
          .onfinish = done;
        setTimeout(done, 500);
      }
    }
    return;
  }
  if (lyricsState.plain) {
    const first = lyricsState.plain.split(/\n+/).filter(Boolean).slice(0, 3);
    // Sem sincronia não há linha atual de verdade: a primeira entra
    // em destaque para o cartão não parecer quebrado/apagado.
    box.innerHTML = first.map((line, i) =>
      `<p class="preview-line${i === 0 ? " is-active" : ""}">${esc(line)}</p>`).join("");
    return;
  }
  hidePlayerSection("#section-lyrics-preview");
}

function scrollActiveLine(smooth = true) {
  const body = queueLyricsBody();
  const active = $(".lyric-line.is-active", body);
  if (!active) return;
  const target = active.offsetTop - body.clientHeight / 2 + active.offsetHeight / 2;
  if (body.scrollTo) body.scrollTo({ top: Math.max(0, target), behavior: smooth ? "smooth" : "auto" });
  else body.scrollTop = Math.max(0, target);
}
$("#lyrics-preview")?.addEventListener("click", (ev) => {
  const el = ev.target.closest?.("[data-time]");
  if (el) seekToLyric(Number(el.dataset.time));
});
for (const body of [$("#drawer-body"), $("#now-panel-side-body")]) {
  body.addEventListener("wheel", () => { lyricsManualScrollAt = Date.now(); }, { passive: true });
  body.addEventListener("touchmove", () => { lyricsManualScrollAt = Date.now(); }, { passive: true });
}

// ---------- Ações da tela (delegação) ----------
function handleActionClick(ev) {
  const el = ev.target.closest("[data-action]");
  if (!el) return;
  // Botão da faixa/coleção que já toca (ícone pause) pausa; pausada
  // (ícone play) retoma de onde parou — nunca reinicia.
  if (el.dataset.playToggle && isActivePlayKey(el.dataset.playToggle)) {
    togglePlay();
    return;
  }
  const action = el.dataset.action;
  const item = el.dataset.idx !== undefined ? items[Number(el.dataset.idx)] : null;
  switch (action) {
    case "play": openItem(item); break;
    case "open": openItem(item); break;
    case "title": openTitle(item); break;
    case "card-play":
      if (item.type === "track") openItem(item);
      else playBrowseItem(item);
      break;
    case "highlight-open": openHighlight(item); break;
    case "home-chip":
      if (homeChip !== el.dataset.filter) { homeChip = el.dataset.filter; renderHome(); }
      break;
    case "highlight-play": playHighlight(item); break;
    case "library-open": openLibraryEntry(el.dataset.kind, el.dataset.id); break;
    case "library-play": playLibraryEntry(el.dataset.kind, el.dataset.id, el.dataset.title); break;
    case "library-filter":
      store.libraryFilter = lib.toggleLibraryFilter(store.libraryFilter, el.dataset.filter);
      save();
      renderSidebarLibrary();
      if (activeView === "library") renderLibraryPage();
      break;
    case "create-playlist": createPlaylistFlow(); break;
    case "unblock": {
      lib.unblockItem(library(), el.dataset.kind, el.dataset.id);
      saveLibrary();
      toast("Desbloqueado.");
      renderBlockedPage();
      break;
    }
    case "rename-playlist": {
      const playlist = library().playlists.find((pl) => pl.id === el.dataset.id);
      if (playlist) promptPlaylistName({
        title: "Renomear playlist", initial: playlist.name, submitLabel: "Salvar",
        onSubmit: (name) => {
          lib.renamePlaylist(library(), playlist.id, name);
          if (store.queueSource?.kind === "local-playlist" && store.queueSource.playlistId === playlist.id) store.queueSource.title = name;
          saveLibrary(); renderLocalPlaylistPage(playlist.id);
        },
      });
      break;
    }
    case "save-page": {
      const item = pageContext.item;
      const browseId = browseIdOf(item) || item?.browseId;
      if (!item || !browseId) break;
      if (item.type === "artist") {
        if (lib.isArtistFollowed(library(), browseId)) { lib.removeArtist(library(), browseId); toast("Artista removido da biblioteca."); }
        else { followArtistWithPhoto({ ...item, browseId, thumbnail: pageContext.header?.thumbnail || item.thumbnail }); toast("Artista salvo na biblioteca."); }
      } else if (item.type === "playlist") {
        if (lib.isPlaylistSaved(library(), browseId)) { lib.removeSavedPlaylist(library(), browseId); toast("Playlist removida da biblioteca."); }
        else { lib.savePlaylist(library(), { ...item, browseId, title: pageContext.header?.title || item.title, thumbnail: pageContext.header?.thumbnail || item.thumbnail }); toast("Playlist salva na biblioteca."); }
      } else {
        if (lib.isAlbumSaved(library(), browseId)) { lib.removeAlbum(library(), browseId); toast("Álbum removido da biblioteca."); }
        else { lib.saveAlbum(library(), { ...item, browseId, thumbnail: pageContext.header?.thumbnail || item.thumbnail }); toast("Álbum salvo na biblioteca."); }
      }
      saveLibrary();
      renderEntry(currentEntry());
      break;
    }
    case "follow-artist-section": {
      const id = el.dataset.id;
      if (!id) break;
      if (lib.isArtistFollowed(library(), id)) {
        lib.removeArtist(library(), id);
        toast("Artista removido da biblioteca.");
      } else {
        followArtistWithPhoto({
          browseId: id, title: el.dataset.name, thumbnail: el.dataset.thumb || "",
        });
        toast("Artista salvo na biblioteca.");
      }
      saveLibrary();
      expandedSectionsState.artistLoaded = false;
      loadArtistSection();
      break;
    }
    case "artist": openArtist(el.dataset.id, el.dataset.name); break;
    case "album": openAlbum(el.dataset.id, el.dataset.name); break;
    case "goto": el.dataset.viewTarget === "search" ? openExplore() : goToView(el.dataset.viewTarget); break;
    case "back": goBack(); break;
    case "retry": renderEntry(currentEntry(), { force: true }); break;
    case "load-more": loadMoreSection(el.dataset.target, el); break;
    case "open-discography": {
      const target = discographyTargets.get(el.dataset.target);
      if (target) navigate({
        kind: "discography", browseId: target.browseId, params: target.params || "",
        item: { type: "discography", title: target.title, browseId: target.browseId, params: target.params || "" },
      });
      break;
    }
    case "shelf-prev":
    case "shelf-next": {
      const shelf = document.getElementById(el.dataset.target);
      if (shelf) {
        const dir = el.dataset.action === "shelf-next" ? 1 : -1;
        shelf.scrollBy({ left: dir * Math.max(240, shelf.clientWidth * 0.8), behavior: "smooth" });
      }
      break;
    }
    case "expand-section": {
      $$(`[data-extra="${el.dataset.target}"]`).forEach((row) => { row.hidden = false; });
      $$(`[data-after-expand="${el.dataset.target}"]`).forEach((btn) => { btn.hidden = false; });
      el.remove();
      break;
    }
    case "about-page": openAboutModal(); break;
    case "play-all": playQueue(pageContext.tracks, 0, queueSourceFromPage()); break;
    case "shuffle-all": {
      if (!pageContext.tracks.length) break;
      store.shuffle = true;
      save();
      updatePlayerUi();
      playQueue(pageContext.tracks, Math.floor(Math.random() * pageContext.tracks.length), queueSourceFromPage());
      break;
    }
    case "radio-first": if (pageContext.tracks[0]) startRadio(pageContext.tracks[0]); break;
    case "share-page": shareItem(pageContext.item); break;
    case "track-play": playQueue(pageContext.tracks, 0); break;
    case "track-next": insertInQueue(item, store.queueIndex + 1); toast("Vai tocar a seguir."); break;
    case "track-add": insertInQueue(item, store.queue.length); toast("Adicionada à fila."); break;
    case "track-radio": startRadio(item); break;
    case "track-lyrics": showLyricsFor(item); break;
    case "charts-country": {
      chartsCountry = el.dataset.country || "BR";
      const body = $("#charts-body");
      if (body) {
        $$(".charts-chips .chip").forEach((c) => {
          const active = c.dataset.country === chartsCountry;
          c.classList.toggle("is-active", active);
          c.setAttribute("aria-pressed", String(active));
        });
        body.innerHTML = lazyCatalogHtml(`charts:${chartsCountry}`);
        observeLazyCatalog();
      }
      break;
    }
    case "chip":
      searchFilter = el.dataset.filter || null;
      renderSearch();
      break;
    case "recent": submitSearch(el.dataset.term); break;
    case "recent-remove":
      store.recentSearches = (store.recentSearches || []).filter((t) => t !== el.dataset.term);
      save();
      renderSearch();
      break;
    case "clear-recent":
      store.recentSearches = [];
      save();
      renderSearch();
      break;
  }
}
view.addEventListener("click", handleActionClick);
view.addEventListener("input", (ev) => {
  if (ev.target.id !== "collection-filter") return;
  collectionState.query = ev.target.value;
  paintCollectionList();
});
view.addEventListener("change", (ev) => {
  if (ev.target.id !== "collection-sort") return;
  collectionState.sort = ev.target.value;
  paintCollectionList();
});
$("#expanded-sections").addEventListener("click", (ev) => {
  if (ev.target.closest('[data-open-drawer]')) return; // tratado global
  handleActionClick(ev);
});

// Artistas/álbum clicáveis no mini player e no expandido.
for (const root of [$("#player"), $("#expanded-player"), $("#now-panel")]) {
  root.addEventListener("click", (ev) => {
    // Miniplayer mobile: tocar no artista (como capa/título/área
    // vazia) expande o player; página do artista fica no expandido,
    // no painel e nas listas. Segurar e mover continua arrastando
    // o artista para a biblioteca (clique suprimido ao soltar).
    if (root.id === "player" && isMobileLayout()) return;
    const artist = ev.target.closest('[data-action="artist"]');
    const album = ev.target.closest('[data-action="album"]');
    if (artist) { setExpanded(false); openArtist(artist.dataset.id, artist.dataset.name); }
    else if (album) { setExpanded(false); openAlbum(album.dataset.id, album.dataset.name); }
  });
}
// Miniplayer mobile: capa, título, artista ou área vazia expandem.
// Play continua só play; arrastar (swipe/título/artista) e pressão
// longa suprimem o clique ao soltar, então não expandem sem querer.
$("#player").addEventListener("click", (ev) => {
  if (!isMobileLayout() || !currentTrack()) return;
  if (ev.target.closest('[data-t="play"], #bar-add, #mini-add-playlist, [data-listen-open]')) return;
  setExpanded(true);
});

// ---------- Ligações fixas da interface ----------
$$("[data-view]").forEach((b) => b.addEventListener("click", () => b.dataset.view === "search" ? openExplore() : goToView(b.dataset.view)));
// Botão de baixar o aplicativo na barra superior: só na web, ao
// lado do ícone de usuário (PC e mobile). No app de PC/Android
// ele nem aparece — quem já está no aplicativo não precisa dele.
if (!window.muuxDesktop && !window.Capacitor) {
  document.body.classList.add("is-web");
  // Cria o botão se ele não estiver no HTML (ex.: página antiga
  // vinda do cache do service worker com o JS já novo).
  for (const [id, userId] of [["top-download", "#top-user"],
      ["mobile-download", "#mobile-user"]]) {
    let el = document.getElementById(id);
    if (!el) {
      el = document.createElement("a");
      el.id = id;
      el.className = "nav-download";
      el.href = "https://github.com/Felippedouglas/Muux/releases";
      el.rel = "noopener";
      el.setAttribute("aria-label", "Baixar o aplicativo Muux");
      el.title = "Baixar o aplicativo";
      el.innerHTML = `${icon("download", 20)}<span>Baixar app</span>`;
      $(userId)?.before(el);
    }
    el.hidden = false;
    el.addEventListener("click", (ev) => {
      ev.preventDefault();
      openDownloadAppModal();
    });
  }
}

// Modal "Baixar app" (só web): identifica a plataforma, busca a
// release mais recente no GitHub e baixa o instalador direto
// (.exe/.apk/.AppImage/.deb), sem o usuário precisar ir ao GitHub.
// Abaixo do botão principal ficam o link do GitHub e as outras
// plataformas disponíveis na mesma release.
const DOWNLOAD_PLATFORMS = [
  { key: "windows", label: "Windows", detail: "Instalador .exe" },
  { key: "android", label: "Android", detail: "Arquivo .apk" },
  { key: "linux-appimage", label: "Linux (AppImage)", detail: "Arquivo .AppImage" },
  { key: "linux-deb", label: "Linux (Debian/Ubuntu)", detail: "Pacote .deb" },
];
function detectedDownloadPlatform() {
  const ua = navigator.userAgent || "";
  if (/android/i.test(ua)) return "android";
  if (/windows/i.test(ua)) return "windows";
  if (/linux/i.test(ua)) return "linux-appimage";
  return null; // macOS/iOS/outros: sem aplicativo por enquanto
}
const formatDownloadSize = (bytes) => bytes
  ? `${(bytes / 1024 / 1024).toFixed(1).replace(".", ",")} MB` : "";
// Ícones de cada sistema (Android/Linux: Simple Icons, CC0;
// Windows: as quatro janelas desenhadas aqui).
const OS_ICON_PATHS = {
  windows:
    "M3 5.5 10.8 4.4v6.9H3zM12 4.25 21 3v8.3h-9zM3 12.7h7.8v6.9L3 18.5zM12 12.7h9V21l-9-1.25z",
  android: "M18.4395 5.5586c-.675 1.1664-1.352 2.3318-2.0274 3.498-.0366-.0155-.0742-.0286-.1113-.043-1.8249-.6957-3.484-.8-4.42-.787-1.8551.0185-3.3544.4643-4.2597.8203-.084-.1494-1.7526-3.021-2.0215-3.4864a1.1451 1.1451 0 0 0-.1406-.1914c-.3312-.364-.9054-.4859-1.379-.203-.475.282-.7136.9361-.3886 1.5019 1.9466 3.3696-.0966-.2158 1.9473 3.3593.0172.031-.4946.2642-1.3926 1.0177C2.8987 12.176.452 14.772 0 18.9902h24c-.119-1.1108-.3686-2.099-.7461-3.0683-.7438-1.9118-1.8435-3.2928-2.7402-4.1836a12.1048 12.1048 0 0 0-2.1309-1.6875c.6594-1.122 1.312-2.2559 1.9649-3.3848.2077-.3615.1886-.7956-.0079-1.1191a1.1001 1.1001 0 0 0-.8515-.5332c-.5225-.0536-.9392.3128-1.0488.5449zm-.0391 8.461c.3944.5926.324 1.3306-.1563 1.6503-.4799.3197-1.188.0985-1.582-.4941-.3944-.5927-.324-1.3307.1563-1.6504.4727-.315 1.1812-.1086 1.582.4941zM7.207 13.5273c.4803.3197.5506 1.0577.1563 1.6504-.394.5926-1.1038.8138-1.584.4941-.48-.3197-.5503-1.0577-.1563-1.6504.4008-.6021 1.1087-.8106 1.584-.4941z",
  linux: "M12.504 0c-.155 0-.315.008-.48.021-4.226.333-3.105 4.807-3.17 6.298-.076 1.092-.3 1.953-1.05 3.02-.885 1.051-2.127 2.75-2.716 4.521-.278.832-.41 1.684-.287 2.489a.424.424 0 00-.11.135c-.26.268-.45.6-.663.839-.199.199-.485.267-.797.4-.313.136-.658.269-.864.68-.09.189-.136.394-.132.602 0 .199.027.4.055.536.058.399.116.728.04.97-.249.68-.28 1.145-.106 1.484.174.334.535.47.94.601.81.2 1.91.135 2.774.6.926.466 1.866.67 2.616.47.526-.116.97-.464 1.208-.946.587-.003 1.23-.269 2.26-.334.699-.058 1.574.267 2.577.2.025.134.063.198.114.333l.003.003c.391.778 1.113 1.132 1.884 1.071.771-.06 1.592-.536 2.257-1.306.631-.765 1.683-1.084 2.378-1.503.348-.199.629-.469.649-.853.023-.4-.2-.811-.714-1.376v-.097l-.003-.003c-.17-.2-.25-.535-.338-.926-.085-.401-.182-.786-.492-1.046h-.003c-.059-.054-.123-.067-.188-.135a.357.357 0 00-.19-.064c.431-1.278.264-2.55-.173-3.694-.533-1.41-1.465-2.638-2.175-3.483-.796-1.005-1.576-1.957-1.56-3.368.026-2.152.236-6.133-3.544-6.139zm.529 3.405h.013c.213 0 .396.062.584.198.19.135.33.332.438.533.105.259.158.459.166.724 0-.02.006-.04.006-.06v.105a.086.086 0 01-.004-.021l-.004-.024a1.807 1.807 0 01-.15.706.953.953 0 01-.213.335.71.71 0 00-.088-.042c-.104-.045-.198-.064-.284-.133a1.312 1.312 0 00-.22-.066c.05-.06.146-.133.183-.198.053-.128.082-.264.088-.402v-.02a1.21 1.21 0 00-.061-.4c-.045-.134-.101-.2-.183-.333-.084-.066-.167-.132-.267-.132h-.016c-.093 0-.176.03-.262.132a.8.8 0 00-.205.334 1.18 1.18 0 00-.09.4v.019c.002.089.008.179.02.267-.193-.067-.438-.135-.607-.202a1.635 1.635 0 01-.018-.2v-.02a1.772 1.772 0 01.15-.768c.082-.22.232-.406.43-.533a.985.985 0 01.594-.2zm-2.962.059h.036c.142 0 .27.048.399.135.146.129.264.288.344.465.09.199.14.4.153.667v.004c.007.134.006.2-.002.266v.08c-.03.007-.056.018-.083.024-.152.055-.274.135-.393.2.012-.09.013-.18.003-.267v-.015c-.012-.133-.04-.2-.082-.333a.613.613 0 00-.166-.267.248.248 0 00-.183-.064h-.021c-.071.006-.13.04-.186.132a.552.552 0 00-.12.27.944.944 0 00-.023.33v.015c.012.135.037.2.08.334.046.134.098.2.166.268.01.009.02.018.034.024-.07.057-.117.07-.176.136a.304.304 0 01-.131.068 2.62 2.62 0 01-.275-.402 1.772 1.772 0 01-.155-.667 1.759 1.759 0 01.08-.668 1.43 1.43 0 01.283-.535c.128-.133.26-.2.418-.2zm1.37 1.706c.332 0 .733.065 1.216.399.293.2.523.269 1.052.468h.003c.255.136.405.266.478.399v-.131a.571.571 0 01.016.47c-.123.31-.516.643-1.063.842v.002c-.268.135-.501.333-.775.465-.276.135-.588.292-1.012.267a1.139 1.139 0 01-.448-.067 3.566 3.566 0 01-.322-.198c-.195-.135-.363-.332-.612-.465v-.005h-.005c-.4-.246-.616-.512-.686-.71-.07-.268-.005-.47.193-.6.224-.135.38-.271.483-.336.104-.074.143-.102.176-.131h.002v-.003c.169-.202.436-.47.839-.601.139-.036.294-.065.466-.065zm2.8 2.142c.358 1.417 1.196 3.475 1.735 4.473.286.534.855 1.659 1.102 3.024.156-.005.33.018.513.064.646-1.671-.546-3.467-1.089-3.966-.22-.2-.232-.335-.123-.335.59.534 1.365 1.572 1.646 2.757.13.535.16 1.104.021 1.67.067.028.135.06.205.067 1.032.534 1.413.938 1.23 1.537v-.043c-.06-.003-.12 0-.18 0h-.016c.151-.467-.182-.825-1.065-1.224-.915-.4-1.646-.336-1.77.465-.008.043-.013.066-.018.135-.068.023-.139.053-.209.064-.43.268-.662.669-.793 1.187-.13.533-.17 1.156-.205 1.869v.003c-.02.334-.17.838-.319 1.35-1.5 1.072-3.58 1.538-5.348.334a2.645 2.645 0 00-.402-.533 1.45 1.45 0 00-.275-.333c.182 0 .338-.03.465-.067a.615.615 0 00.314-.334c.108-.267 0-.697-.345-1.163-.345-.467-.931-.995-1.788-1.521-.63-.4-.986-.87-1.15-1.396-.165-.534-.143-1.085-.015-1.645.245-1.07.873-2.11 1.274-2.763.107-.065.037.135-.408.974-.396.751-1.14 2.497-.122 3.854a8.123 8.123 0 01.647-2.876c.564-1.278 1.743-3.504 1.836-5.268.048.036.217.135.289.202.218.133.38.333.59.465.21.201.477.335.876.335.039.003.075.006.11.006.412 0 .73-.134.997-.268.29-.134.52-.334.74-.4h.005c.467-.135.835-.402 1.044-.7zm2.185 8.958c.037.6.343 1.245.882 1.377.588.134 1.434-.333 1.791-.765l.211-.01c.315-.007.577.01.847.268l.003.003c.208.199.305.53.391.876.085.4.154.78.409 1.066.486.527.645.906.636 1.14l.003-.007v.018l-.003-.012c-.015.262-.185.396-.498.595-.63.401-1.746.712-2.457 1.57-.618.737-1.37 1.14-2.036 1.191-.664.053-1.237-.2-1.574-.898l-.005-.003c-.21-.4-.12-1.025.056-1.69.176-.668.428-1.344.463-1.897.037-.714.076-1.335.195-1.814.12-.465.308-.797.641-.984l.045-.022zm-10.814.049h.01c.053 0 .105.005.157.014.376.055.706.333 1.023.752l.91 1.664.003.003c.243.533.754 1.064 1.189 1.637.434.598.77 1.131.729 1.57v.006c-.057.744-.48 1.148-1.125 1.294-.645.135-1.52.002-2.395-.464-.968-.536-2.118-.469-2.857-.602-.369-.066-.61-.2-.723-.4-.11-.2-.113-.602.123-1.23v-.004l.002-.003c.117-.334.03-.752-.027-1.118-.055-.401-.083-.71.043-.94.16-.334.396-.4.69-.533.294-.135.64-.202.915-.47h.002v-.002c.256-.268.445-.601.668-.838.19-.201.38-.336.663-.336zm7.159-9.074c-.435.201-.945.535-1.488.535-.542 0-.97-.267-1.28-.466-.154-.134-.28-.268-.373-.335-.164-.134-.144-.333-.074-.333.109.016.129.134.199.2.096.066.215.2.36.333.292.2.68.467 1.167.467.485 0 1.053-.267 1.398-.466.195-.135.445-.334.648-.467.156-.136.149-.267.279-.267.128.016.034.134-.147.332a8.097 8.097 0 01-.69.468zm-1.082-1.583V5.64c-.006-.02.013-.042.029-.05.074-.043.18-.027.26.004.063 0 .16.067.15.135-.006.049-.085.066-.135.066-.055 0-.092-.043-.141-.068-.052-.018-.146-.008-.163-.065zm-.551 0c-.02.058-.113.049-.166.066-.047.025-.086.068-.14.068-.05 0-.13-.02-.136-.068-.01-.066.088-.133.15-.133.08-.031.184-.047.259-.005.019.009.036.03.03.05v.02h.003z",
};
function osIcon(platformId, size = 20) {
  const key = String(platformId || "").startsWith("linux") ? "linux" : platformId;
  const d = OS_ICON_PATHS[key];
  if (!d) return "";
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="${d}"/></svg>`;
}
async function openDownloadAppModal() {
  const detected = detectedDownloadPlatform();
  const detectedInfo = DOWNLOAD_PLATFORMS.find((p) => p.key === detected);
  openModal("Baixar o aplicativo", `
    <div class="download-app">
      <div class="download-app-hero">
        <img src="symbol.svg" alt="" class="download-app-logo" draggable="false">
        <h3>Muux no seu aparelho</h3>
        <div class="download-app-chips">
          <span>${icon("download", 15)} Ouvir offline</span>
          <span>${icon("audio-lines", 15)} Conectar ao discord</span>
          <span>${icon("users", 15)} Ouvir junto</span>
        </div>
      </div>
      <div class="download-app-main" id="download-app-main">
        <p class="download-app-status" role="status">Procurando a versão mais recente…</p>
      </div>
      <div class="download-app-others" id="download-app-others"></div>
      <a class="download-app-github" href="${updater.RELEASES_PAGE_URL}"
        target="_blank" rel="noopener">Ver todas as versões no GitHub</a>
    </div>`);
  $("#modal")?.classList.add("is-download-app");
  if (!$("#modal .download-app-particles")) {
    const layer = document.createElement("div");
    layer.className = "download-app-particles";
    layer.setAttribute("aria-hidden", "true");
    $("#modal")?.prepend(layer);
  }
  const main = $("#download-app-main");
  const others = $("#download-app-others");
  let release = null;
  try {
    const response = await fetch(updater.UPDATE_API_URL, {
      headers: { Accept: "application/vnd.github+json" },
    });
    if (response.ok) release = await response.json();
  } catch { /* cai no aviso abaixo, com o link do GitHub */ }
  if (!main.isConnected) return; // modal fechado enquanto buscava
  const version = updater.formatVersion(updater.parseVersion(release?.tag_name));
  const assets = new Map(DOWNLOAD_PLATFORMS.map((p) =>
    [p.key, release ? updater.pickAsset(release, p.key) : null]));
  const mainAsset = detected ? assets.get(detected) : null;
  if (mainAsset) {
    main.innerHTML = `
      <a class="btn-primary download-app-button"
        href="${esc(mainAsset.browser_download_url)}">
        ${osIcon(detected, 20)}
        <span>Baixar para ${esc(detectedInfo.label)}</span>
      </a>
      <p class="download-app-meta">${version ? `Muux ${esc(version)} · ` : ""}${esc(detectedInfo.detail)}${mainAsset.size ? ` · ${formatDownloadSize(mainAsset.size)}` : ""}</p>`;
  } else if (detectedInfo) {
    main.innerHTML = `
      <p class="download-app-status">Não encontrei o instalador para
      ${esc(detectedInfo.label)} na versão mais recente. Use o link
      do GitHub abaixo para baixar manualmente.</p>`;
  } else {
    main.innerHTML = `
      <p class="download-app-status">Ainda não há aplicativo do Muux
      para esta plataforma. Veja as plataformas disponíveis abaixo.</p>`;
  }
  // A área das outras plataformas aparece sempre: com download
  // direto quando o instalador está na release, ou levando à página
  // de versões quando não está (ex.: busca da release falhou).
  const otherRows = DOWNLOAD_PLATFORMS
    .filter((p) => p.key !== detected)
    .map((p) => {
      const asset = assets.get(p.key);
      const href = asset ? asset.browser_download_url : updater.RELEASES_PAGE_URL;
      return `<a class="download-app-card" href="${esc(href)}"${asset ? "" : ' target="_blank" rel="noopener"'}>
        <span class="download-app-row-text">
          <strong>${osIcon(p.key, 18)} ${esc(p.label)}</strong>
          <span>${esc(p.detail)}${asset?.size ? ` · ${formatDownloadSize(asset.size)}` : ""}</span>
        </span>
        ${icon("download", 19)}
      </a>`;
    }).join("");
  others.innerHTML =
    `<h3>Outras plataformas</h3><div class="download-app-grid">${otherRows}</div>`;
}
$("#top-user")?.addEventListener("click", (ev) => openUserMenu(ev.currentTarget));
$("#mobile-user")?.addEventListener("click", (ev) => openUserMenu(ev.currentTarget));
// Busca do topo (PC) e pílula da home (mobile): a barra NÃO é
// botão — clicar, focar e digitar não navegam. Digitar mostra
// sugestões locais em dropdown (debounce, sem rede); Enter ou
// clicar numa sugestão busca e abre a página Explorar com os
// resultados. Quem leva ao Explorar sem buscar é o botão de
// arquivo dentro da pílula.
wireSearchField({
  form: $("#top-search"), input: $("#top-search-input"),
  clear: $("#top-search-clear"), box: $("#topnav #search-suggestions"),
});
// Sugestões da nav ficam fora do #view: o clique nelas é ligado
// aqui (o do #view cobre as da home e da página Explorar).
$("#topnav #search-suggestions")?.addEventListener("click", (ev) => {
  const row = ev.target.closest('[data-action="recent"]');
  if (row) submitSearch(row.dataset.term);
});
$("#sidebar-create-playlist")?.addEventListener("click", () => createPlaylistFlow());
$("#sidebar-library")?.addEventListener("click", handleActionClick);
// Título da faixa (painel direito, barra/mini e expandido): abre a
// página do álbum ou da música, como o título nas listas — destacar
// o painel/expandir fica para a capa.
$("#now-panel-title")?.addEventListener("click", () => openTitle(currentTrack()));
$("#now-panel-search")?.addEventListener("click", () => goToView("search"));
$("#lyrics-sleep-btn")?.addEventListener("click", (ev) => {
  ev.stopPropagation();
  openMenu(sleepSubmenu(), ev.currentTarget);
});
$("#sleep-btn")?.addEventListener("click", (ev) =>
  openOptionsMenu(sleepSubmenu(), ev.currentTarget));
$("#rate-btn")?.addEventListener("click", (ev) =>
  openOptionsMenu(rateSubmenu(), ev.currentTarget));
$("#modal-close").addEventListener("click", closeModal);
$("#modal-backdrop").addEventListener("click", (ev) => {
  if (ev.target === ev.currentTarget) closeModal();
});
document.addEventListener("click", (ev) => {
  const transport = ev.target.closest("[data-t]");
  if (transport) {
    const action = transport.dataset.t;
    if (action === "play") togglePlay();
    else if (action === "next") next(true);
    else if (action === "prev") prev();
    else if (action === "shuffle") {
      store.shuffle = !store.shuffle;
      save();
      updatePlayerUi();
      queueChanged();
      toast(store.shuffle ? "Aleatório ligado." : "Aleatório desligado.");
    } else if (action === "repeat") {
      store.repeat = store.repeat === "off" ? "all" : store.repeat === "all" ? "one" : "off";
      save();
      updatePlayerUi();
      toast(store.repeat === "all" ? "Repetir tudo." : store.repeat === "one" ? "Repetir esta faixa." : "Repetir desligado.");
    }
    return;
  }
  const drawerBtn = ev.target.closest("[data-open-drawer]");
  if (drawerBtn) {
    const tab = drawerBtn.dataset.openDrawer;
    // Alterna: clicar de novo na mesma aba fecha.
    if (queueLyricsTabVisible(tab)) { closeDrawer(); return; }
    if (drawerBtn.hasAttribute("data-lyrics-btn") && lyricsUnavailableFor()) return;
    openDrawer(tab);
  }
});

$("#mini-open").addEventListener("click", () => setExpanded(true));
// Título na barra: no PC abre álbum/música; no miniplayer mobile o
// toque simples expande (ver clique no #player abaixo).
$("#mini-title").addEventListener("click", () => {
  if (isMobileLayout()) return; // expandido pelo handler do miniplayer
  openTitle(currentTrack());
});
// "+" da barra: adicionar a faixa atual (curtir/playlist), sem coração.
$("#bar-add")?.addEventListener("click", (ev) => {
  ev.stopPropagation();
  const track = currentTrack();
  if (!track) return toast("Escolha uma música para começar.");
  const liked = lib.isLiked(library(), track.videoId);
  openOptionsMenu([
    ["heart", liked ? "Remover das curtidas" : "Curtir", () => toggleLike(track)],
    ["list-music", "Adicionar à playlist", null, () => playlistSubmenu(track)],
    ["plus", "Adicionar à fila", () => { insertInQueue(track, store.queue.length); toast("Adicionada à fila."); }],
  ], ev.currentTarget, track);
});
// Miniplayer mobile: "+" à esquerda do play abre direto as
// playlists (existentes + nova), sem expandir o player.
$("#expanded-add-playlist")?.addEventListener("click", (ev) => {
  ev.stopPropagation();
  const track = currentTrack();
  if (!track) return toast("Escolha uma música para começar.");
  openOptionsMenu(playlistSubmenu(track), ev.currentTarget, track);
});
$("#mini-add-playlist")?.addEventListener("click", (ev) => {
  ev.stopPropagation();
  const track = currentTrack();
  if (!track) return toast("Escolha uma música para começar.");
  openOptionsMenu(playlistSubmenu(track), ev.currentTarget, track);
});
// Dispositivos: sem função real ainda — bloqueado com opacity.
for (const id of ["#expanded-devices"]) {
  const btn = $(id);
  if (btn) { btn.disabled = true; btn.classList.add("is-unavailable"); }
}
$("#expanded-share")?.addEventListener("click", () => {
  const track = currentTrack();
  if (track) shareItem(track);
});
$("#expanded-source")?.addEventListener("click", openQueueSource);
$("#expanded-menu-btn")?.addEventListener("click", (ev) => {
  ev.stopPropagation();
  const btn = ev.currentTarget;
  if (!$("#menu").hidden && menuAnchor === btn) { closeMenu(); return; }
  openOptionsMenu(expandedPlayerMenuOptions(), btn, currentTrack());
  btn.setAttribute("aria-expanded", "true");
});
$("#btn-collapse").addEventListener("click", () => setExpanded(false));
$("#now-title").addEventListener("click", () => {
  if (!currentTrack()) return;
  setExpanded(false);
  openTitle(currentTrack());
});

for (const id of ["#progress", "#bar-progress-input", "#lyrics-progress-input"]) {
  $(id)?.addEventListener("input", (ev) => {
    const duration = engineDuration();
    if (duration) {
      const target = (Number(ev.target.value) / 100) * duration;
      userSeek(target);
      setProgressUi(target, duration);
    }
  });
}
for (const id of ["#volume", "#bar-volume"]) {
  $(id).addEventListener("input", (ev) => setVolume(Number(ev.target.value)));
}
for (const id of ["#bar-mute", "#expanded-mute"]) {
  $(id).addEventListener("click", () => {
    store.muted = !store.muted;
    save();
    applyVolume();
  });
}

$("#drawer-close").addEventListener("click", closeDrawer);
$("#lyrics-close")?.addEventListener("click", closeDrawer);
$("#drawer-backdrop").addEventListener("click", closeDrawer);
$("#now-panel-side-close").addEventListener("click", closeDrawer);


// ---------- Arrastar e soltar para a biblioteca ----------
// Mouse: HTML5 drag. Toque: pressão longa com fantasma seguindo o dedo.
// Regras por tipo em library.js (canDrop); alvo válido acende, inválido
// mostra proibido e explica o motivo ao soltar.
let dragPayload = null; // {kind, item}
let invalidDropToastAt = 0;

function payloadFromElement(el) {
  if (!el) return null;
  // Nome do artista agarrado dentro de faixa/card/herói/player/fila:
  // payload de artista, nunca o da música que contém o nome.
  if (el.dataset.dragArtistName !== undefined) {
    return lib.artistDragPayload({
      id: el.dataset.dragArtistId,
      name: el.dataset.dragArtistName,
      thumbnail: el.dataset.dragArtistThumb ||
        cachedArtistThumbnail(el.dataset.dragArtistId),
    });
  }
  if (el.dataset.dragCurrent !== undefined ||
      el.matches?.("#player-track, #now, #now-panel-text, .now-panel-head, #expanded-cover-wrap, #now-panel-cover-wrap")) {
    return lib.dragPayloadForItem(currentTrack());
  }
  if (el.dataset.dragQueue !== undefined) {
    return lib.dragPayloadForItem(store.queue[Number(el.dataset.dragQueue)]);
  }
  if (el.dataset.dragLibrary) {
    const [kind, id] = el.dataset.dragLibrary.split(/:(.+)/).filter(Boolean);
    if (kind === "playlist") {
      const pl = library().playlists.find((x) => x.id === id);
      return pl ? lib.dragPayloadForItem({ type: "playlist", id: pl.id, title: pl.name, local: true }) : null;
    }
    if (kind === "saved-playlist") {
      const saved = (library().savedPlaylists || []).find((p) => p.browseId === id);
      return saved ? lib.dragPayloadForItem({ ...saved, type: "playlist" }) : null;
    }
    const item = kind === "album"
      ? library().albums.find((a) => a.browseId === id)
      : library().artists.find((a) => a.browseId === id);
    return item ? lib.dragPayloadForItem({ ...item, type: kind }) : null;
  }
  if (el.dataset.dragIdx !== undefined) {
    const item = items[Number(el.dataset.dragIdx)];
    if (item?.type === "local-playlist" || item?.type === "liked") {
      return lib.dragPayloadForItem({
        type: "playlist", id: item.id, title: item.title, thumbnail: item.thumbnail || "", local: true,
      });
    }
    return lib.dragPayloadForItem(item);
  }
  if (el.dataset.dragPage) {
    const { item, header } = pageContext;
    if (!item) return null;
    return lib.dragPayloadForItem({
      ...item,
      type: el.dataset.dragPage,
      browseId: item.browseId || currentEntry().browseId || item.id,
      title: header?.title || item.title,
      thumbnail: header?.thumbnail || item.thumbnail || "",
    });
  }
  return null;
}

function dropTargetOf(el) {
  const target = el?.closest?.("[data-drop]");
  if (!target) return null;
  const raw = target.dataset.drop;
  if (raw.startsWith("playlist:")) return { el: target, kind: "playlist", id: raw.slice(9) };
  return { el: target, kind: raw, id: null };
}

function applyDrop(payload, target) {
  const verdict = lib.dropVerdict(payload, target.kind);
  if (!verdict.ok) {
    toast(verdict.reason);
    return false;
  }
  if (verdict.action === "add-to-playlist") addToPlaylistFlow(payload.item, target.id);
  else if (verdict.action === "download") downloadTrack(payload.item);
  else if (verdict.action === "like") {
    if (lib.isLiked(library(), payload.item.videoId)) toast("Já está nas curtidas.");
    else toggleLike(payload.item);
  } else if (verdict.action === "save-album") {
    const result = lib.saveAlbum(library(), payload.item);
    if (result === "saved") { saveLibrary(); toast("Álbum salvo na biblioteca."); }
    else if (result === "duplicate") toast("Esse álbum já está na biblioteca.");
  } else if (verdict.action === "save-playlist") {
    const result = lib.savePlaylist(library(), payload.item);
    if (result === "saved") { saveLibrary(); toast("Playlist salva na biblioteca."); }
    else if (result === "duplicate") toast("Essa playlist já está na biblioteca.");
  } else if (verdict.action === "follow-artist") {
    const result = followArtistWithPhoto(payload.item);
    if (result === "saved") { saveLibrary(); toast("Artista salvo na biblioteca."); }
    else if (result === "duplicate") toast("Esse artista já está na biblioteca.");
  }
  if (activeView === "library") renderLibraryPage();
  return true;
}

function clearDropMarks() {
  $$(".is-drop-ok, .is-drop-no").forEach((el) => el.classList.remove("is-drop-ok", "is-drop-no"));
}
// destino que não aceita o item arrastado fica esmaecido
// durante todo o arrastar (ex.: arrastar álbum/playlist apaga as
// playlists e Baixadas da Biblioteca) — sem isso o usuário não
// entendia por que não conseguia soltar ali. A área geral da
// Biblioteca não apaga: é ela que recebe álbum/playlist/artista.
function markInvalidDropTargets(payload) {
  clearInvalidDropTargets();
  if (!payload) return;
  $$("[data-drop]").forEach((el) => {
    const target = dropTargetOf(el);
    if (!target || target.kind === "library") return;
    if (!lib.dropVerdict(payload, target.kind).ok) el.classList.add("is-drop-invalid");
  });
}
function clearInvalidDropTargets() {
  $$(".is-drop-invalid").forEach((el) => el.classList.remove("is-drop-invalid"));
}
// nenhum cartão fantasma sobrevive ao fim do arrastar, em
// nenhum desfecho (soltar fora de destino, Esc, sair da janela).
// Limpa TODOS os fantasmas do DOM, não só o da referência atual:
// referência perdida (soltar fora da janela, novo arrastar) deixava
// cartões presos e acumulando na tela.
function clearDragGhosts() {
  $$(".drag-ghost").forEach((el) => el.remove());
}
function endDragState() {
  clearDragGhosts();
  clearDropMarks();
  clearInvalidDropTargets();
  dragPayload = null;
  document.body.classList.remove("is-dragging", "is-touch-dragging");
}
function markDropTarget(target) {
  clearDropMarks();
  if (!target || !dragPayload) return null;
  const verdict = lib.dropVerdict(dragPayload, target.kind);
  target.el.classList.add(verdict.ok ? "is-drop-ok" : "is-drop-no");
  return verdict;
}

function makeDragGhost(payload) {
  clearDragGhosts();
  const ghost = document.createElement("div");
  ghost.className = "drag-ghost";
  const item = payload.item;
  const sub = artistNames(item) || TYPE_LABEL[payload.kind] || "";
  ghost.innerHTML = `
    ${(item.thumbnail || item.videoId) ? `<img src="${esc(item.thumbnail ? bigThumb(item.thumbnail, 96) : videoThumb(item.videoId))}" alt="" draggable="false"${imgFallbackAttrs([normalizeThumb(item.thumbnail), videoThumb(item.videoId)])}>`
      : `<span class="drag-ghost-fallback">${icon(payload.kind === "artist" ? "user" : payload.kind === "album" ? "disc-3" : "music-2", 22)}</span>`}
    <span class="drag-ghost-text"><strong>${esc(item.title || "")}</strong>${sub ? `<span>${esc(sub)}</span>` : ""}</span>`;
  return ghost;
}

// Botões dentro de área arrastável (herói, cards) continuam só
// clicáveis: segurar o mouse neles desliga o draggable do ancestral
// até soltar, para o clique não virar arrastar do item. Exceção: as
// alças marcadas data-drag-handle (título da música/card/tile, capa
// do card/linha, linha da biblioteca) e o nome do artista — agarrar
// por elas arrasta o item; clique simples continua abrindo.
document.addEventListener("pointerdown", (ev) => {
  if (ev.pointerType !== "mouse") return;
  const btn = ev.target.closest?.("button, a, input, select, textarea");
  if (!btn) return;
  // Alça arrasta (capa/título da música inclusive); clique sem
  // mover continua sendo play/abrir. Botão de play sem alça
  // (card-play etc.) nunca vira arrastar.
  if (btn.matches("[data-drag-artist-name], [data-drag-handle]")) return;
  const host = btn.closest?.("[data-drag-page], [data-drag-idx], [data-drag-queue], [data-drag-library]");
  if (!host) return;
  const hosts = [host, ...host.querySelectorAll("[data-drag-page]")];
  hosts.forEach((el) => { el.dataset.dragSuspended = "1"; el.draggable = false; });
  const restore = () => {
    hosts.forEach((el) => { delete el.dataset.dragSuspended; el.draggable = true; });
    removeEventListener("pointerup", restore);
    removeEventListener("pointercancel", restore);
  };
  addEventListener("pointerup", restore);
  addEventListener("pointercancel", restore);
});

// Reordenar a fila arrastando a linha: dentro da lista o gesto é
// reordenar (indicador na posição de soltar); arrastar para fora,
// até a biblioteca, continua valendo como antes.
let queueDragFrom = null;
let queueDropAt = null;
function clearQueueDropMarks() {
  $$(".queue-row.drop-before, .queue-row.drop-after")
    .forEach((el) => el.classList.remove("drop-before", "drop-after"));
  queueDropAt = null;
}
function markQueueDrop(list, clientY) {
  const rows = $$(".queue-row", list);
  if (!rows.length) return null;
  let at = rows.length;
  let row = rows.at(-1);
  let before = false;
  for (const r of rows) {
    const rect = r.getBoundingClientRect();
    if (clientY < rect.top + rect.height / 2) {
      at = Number(r.dataset.dragQueue);
      row = r;
      before = true;
      break;
    }
  }
  $$(".queue-row.drop-before, .queue-row.drop-after", list)
    .forEach((el) => el.classList.remove("drop-before", "drop-after"));
  row.classList.add(before ? "drop-before" : "drop-after");
  queueDropAt = at;
  return at;
}
const queueListOf = (el) => {
  const list = el?.closest?.(".queue-list");
  if (list) return list;
  const body = el?.closest?.("#drawer-body, #now-panel-side-body");
  return body?.querySelector(".queue-list") || null;
};
function endQueueDrag() {
  queueDragFrom = null;
  clearQueueDropMarks();
  $$(".queue-row.is-drag-source")
    .forEach((el) => el.classList.remove("is-drag-source"));
}

document.addEventListener("dragstart", (ev) => {
  // A alça da fila reordena pelo pointer, não pelo drag HTML5.
  if (ev.target.closest?.("[data-queue-handle]")) { ev.preventDefault(); return; }
  // Apertar no play nunca vira arrastar.
  if (ev.target.closest?.(PLAY_SELECTOR)) { ev.preventDefault(); return; }
  // Imagem/link nativo nunca é a origem: só elementos marcados.
  if (ev.target.closest?.("img, a") && !ev.target.closest?.("[data-drag-page], [data-drag-idx], [data-drag-artist-name], [data-drag-library], [data-drag-queue], [data-drag-current]")) {
    ev.preventDefault();
    return;
  }
  const source = ev.target.closest?.("[draggable='true']");
  dragPayload = payloadFromElement(source);
  if (!dragPayload) {
    // Agarrado sem identificação (ex.: nome de artista sem id): não
    // deixa o arrastar cair no contêiner e virar a faixa.
    if (source) {
      ev.preventDefault();
      toast(source.dataset.dragArtistName !== undefined
        ? "Não dá para seguir este artista: ele veio sem identificação."
        : "Não dá para arrastar este item.");
    }
    return;
  }
  queueDragFrom = source.dataset.dragQueue !== undefined
    ? Number(source.dataset.dragQueue) : null;
  if (queueDragFrom !== null) source.classList.add("is-drag-source");
  document.body.classList.add("is-dragging");
  markInvalidDropTargets(dragPayload);
  try {
    ev.dataTransfer.effectAllowed = queueDragFrom !== null ? "copyMove" : "copy";
    ev.dataTransfer.setData("text/plain", dragPayload.item.title || "Muux");
    const ghost = makeDragGhost(dragPayload);
    ghost.classList.add("is-native");
    document.body.appendChild(ghost);
    ev.dataTransfer.setDragImage(ghost, 28, 28);
    setTimeout(() => ghost.remove(), 0);
  } catch { /* alguns navegadores limitam */ }
});
document.addEventListener("dragover", (ev) => {
  if (!dragPayload) return;
  if (queueDragFrom !== null) {
    const list = queueListOf(ev.target);
    if (list) {
      ev.preventDefault();
      clearDropMarks();
      markQueueDrop(list, ev.clientY);
      try { ev.dataTransfer.dropEffect = "move"; } catch { /* ok */ }
      return;
    }
    clearQueueDropMarks(); // saiu da fila: volta a valer a biblioteca
  }
  const target = dropTargetOf(ev.target);
  if (!target) { clearDropMarks(); return; }
  ev.preventDefault(); // também no inválido, para poder explicar ao soltar
  const verdict = markDropTarget(target);
  try { ev.dataTransfer.dropEffect = verdict?.ok ? "copy" : "none"; } catch { /* ok */ }
});
document.addEventListener("dragleave", (ev) => {
  if (!ev.relatedTarget) clearDropMarks();
});
document.addEventListener("drop", (ev) => {
  if (!dragPayload) { endDragState(); return; }
  const list = queueDragFrom !== null ? queueListOf(ev.target) : null;
  if (list) {
    ev.preventDefault();
    applyQueueReorder(queueDragFrom, queueDropAt ?? markQueueDrop(list, ev.clientY));
  } else {
    const target = dropTargetOf(ev.target);
    if (target) {
      ev.preventDefault();
      applyDrop(dragPayload, target);
    }
  }
  endQueueDrag();
  endDragState();
});
document.addEventListener("dragend", () => {
  // Soltar o arrastar não vira clique no título (abrir álbum/música).
  suppressNextClick = true;
  setTimeout(() => { suppressNextClick = false; }, 350);
  endQueueDrag();
  endDragState();
});

// Toque (mobile): sem sistema de arrastar — ele competia com a
// rolagem e consumia recurso à toa. Restam dois gestos:
// - segurar parado (550ms) abre o menu de opções (bottom sheet);
//   mover de imediato é rolagem e cancela na hora;
// - na fila, pressionar a alça da direita e arrastar reordena.
// No PC o arrastar HTML5 para a biblioteca continua igual.
(() => {
  let timer = null;
  let startX = 0, startY = 0;
  let activePointer = null;
  let sourceEl = null;
  // Reordenar pela alça da fila.
  let handleFrom = null, handlePointer = null, handleGhost = null;
  let lastY = 0, autoScroll = null;

  const cancelTimer = () => { clearTimeout(timer); timer = null; };
  const stopAutoScroll = () => { clearInterval(autoScroll); autoScroll = null; };
  const endHandleDrag = (apply) => {
    stopAutoScroll();
    handleGhost?.remove();
    handleGhost = null;
    if (apply && handleFrom !== null && queueDropAt !== null) {
      applyQueueReorder(handleFrom, queueDropAt);
    }
    handleFrom = null;
    handlePointer = null;
    endQueueDrag();
    document.body.classList.remove("is-dragging", "is-touch-dragging");
  };
  const paintHandleDrag = (x, y) => {
    lastY = y;
    if (handleGhost) {
      handleGhost.style.left = `${x}px`;
      handleGhost.style.top = `${y}px`;
    }
    const list = document.querySelector(".queue-list");
    if (list) markQueueDrop(list, y);
  };

  document.addEventListener("pointerdown", (ev) => {
    // Alça da fila: pressionar e arrastar reordena (toque e mouse).
    const handle = ev.target.closest?.("[data-queue-handle]");
    if (handle) {
      const row = handle.closest("[data-drag-queue]");
      if (!row) return;
      ev.preventDefault();
      handleFrom = Number(handle.dataset.queueHandle);
      handlePointer = ev.pointerId;
      row.classList.add("is-drag-source");
      document.body.classList.add("is-dragging", "is-touch-dragging");
      const item = store.queue[handleFrom];
      if (item) {
        handleGhost = makeDragGhost({ item, kind: "track" });
        document.body.appendChild(handleGhost);
      }
      paintHandleDrag(ev.clientX, ev.clientY);
      navigator.vibrate?.(15);
      // Perto das bordas, a lista rola junto para alcançar o destino.
      stopAutoScroll();
      autoScroll = setInterval(() => {
        if (handleFrom === null) return;
        const body = queueLyricsBody();
        const rect = body.getBoundingClientRect();
        if (lastY < rect.top + 64) body.scrollTop -= 14;
        else if (lastY > rect.bottom - 64) body.scrollTop += 14;
        else return;
        const list = document.querySelector(".queue-list");
        if (list) markQueueDrop(list, lastY);
      }, 30);
      return;
    }
    if (ev.pointerType === "mouse") return;
    const source = ev.target.closest?.(CONTEXT_SELECTOR);
    if (!source || ev.target.closest(".icon-btn") || ev.target.closest(PLAY_SELECTOR)) return;
    // Botões do herói (play, Seguir, Sobre…) são só clique:
    // segurar neles não abre menu.
    const heroBtn = ev.target.closest(".page-head button, .page-head a, .page-head input, .page-head select");
    if (heroBtn && !heroBtn.matches("[data-drag-artist-name]")) return;
    sourceEl = source;
    startX = ev.clientX; startY = ev.clientY;
    activePointer = ev.pointerId;
    cancelTimer();
    timer = setTimeout(() => {
      timer = null;
      if (!sourceEl) return;
      lastLongPressMenuAt = Date.now();
      suppressNextClick = true;
      setTimeout(() => { suppressNextClick = false; }, 400);
      navigator.vibrate?.(15);
      openContextMenuFor(sourceEl);
      sourceEl = null;
      activePointer = null;
    }, 550);
  }, { passive: false });

  document.addEventListener("pointermove", (ev) => {
    if (handleFrom !== null && ev.pointerId === handlePointer) {
      ev.preventDefault();
      paintHandleDrag(ev.clientX, ev.clientY);
      return;
    }
    if (ev.pointerId !== activePointer || !timer) return;
    // Moveu: é rolagem. Cancela e sai do caminho do gesto.
    if (Math.hypot(ev.clientX - startX, ev.clientY - startY) > 14) {
      cancelTimer(); sourceEl = null; activePointer = null;
    }
  }, { passive: false });
  // Com a alça ativa, a rolagem nativa não rouba o gesto.
  document.addEventListener("touchmove", (ev) => {
    if (handleFrom !== null) ev.preventDefault();
  }, { passive: false });

  document.addEventListener("pointerup", (ev) => {
    cancelTimer();
    if (handleFrom !== null && ev.pointerId === handlePointer) {
      suppressNextClick = true;
      setTimeout(() => { suppressNextClick = false; }, 350);
      endHandleDrag(true);
    } else if (ev.pointerId === activePointer) {
      sourceEl = null; activePointer = null;
    }
  });
  document.addEventListener("pointercancel", () => {
    cancelTimer();
    if (handleFrom !== null) endHandleDrag(false);
    sourceEl = null; activePointer = null;
  });
})();


// Prateleiras: setas acompanham rolagem/redimensionamento/conteúdo novo;
// arrastar com o mouse rola para o lado. Movimento horizontal cancela o
// arrastar nativo do item (que continua valendo na diagonal/vertical,
// rumo à biblioteca) e o clique ao soltar é suprimido. Toque: rolagem
// nativa, sem interferência.
document.addEventListener("scroll", (ev) => {
  if (ev.target?.classList?.contains?.("shelf")) refreshShelfNav(ev.target);
}, true);
window.addEventListener("resize", refreshAllShelfNavs);
let shelfNavQueued = false;
new MutationObserver((records) => {
  // Só interessa prateleira entrando/saindo: sem isso, toda mutação
  // do DOM forçava leitura de layout (scrollWidth) e travava o toque.
  const touchesShelf = records.some((r) =>
    [...r.addedNodes, ...r.removedNodes].some((n) =>
      n.nodeType === 1 && (n.classList?.contains("shelf") ||
        n.querySelector?.(".shelf"))));
  if (!touchesShelf || shelfNavQueued) return;
  shelfNavQueued = true;
  requestAnimationFrame(() => { shelfNavQueued = false; refreshAllShelfNavs(); });
}).observe(document.body, { childList: true, subtree: true });

(() => {
  let shelf = null, startX = 0, startY = 0, startScroll = 0, scrolling = false, pointerId = null;
  let sourceEl = null, canConvert = false, ghost = null;
  document.addEventListener("pointerdown", (ev) => {
    if (ev.pointerType !== "mouse" || ev.button !== 0) return;
    if (ev.target.closest?.(PLAY_SELECTOR)) return; // play primeiro
    const el = ev.target.closest?.(".shelf");
    if (!el) return;
    // No PC, arrastar item da prateleira é arrastar de verdade
    // (para a biblioteca), não rolagem: a rolagem fica nas setas
    // e na roda do mouse. No mobile, o toque rola como sempre.
    if (isDesktopLayout()) return;
    shelf = el; startX = ev.clientX; startY = ev.clientY;
    startScroll = el.scrollLeft; scrolling = false; pointerId = ev.pointerId;
    sourceEl = ev.target.closest?.("[data-drag-idx], [data-drag-artist-name]");
    canConvert = Boolean(sourceEl) && (!ev.target.closest?.("button, a, input, select, textarea")
      || Boolean(ev.target.closest?.("[data-drag-handle], [data-drag-artist-name]")));
    ghost?.remove();
    ghost = null;
  });
  // Se o gesto é horizontal, é rolagem da prateleira, não arrastar item.
  document.addEventListener("dragstart", (ev) => {
    if (!shelf || scrolling) return;
    if (!ev.target.closest?.(".shelf")) return;
    const dx = ev.clientX - startX, dy = ev.clientY - startY;
    if (Math.abs(dx) > Math.abs(dy)) {
      ev.preventDefault();
      ev.stopPropagation();
      scrolling = true;
      shelf.classList.add("is-drag-scrolling");
    } else {
      shelf = null; pointerId = null;
    }
  }, true);
  document.addEventListener("pointermove", (ev) => {
    if (!shelf || ev.pointerId !== pointerId) return;
    const dx = ev.clientX - startX, dy = ev.clientY - startY;
    if (!scrolling && Math.abs(dx) > 6 && Math.abs(dx) > Math.abs(dy)) {
      scrolling = true;
      shelf.classList.add("is-drag-scrolling");
    }
    if (ghost) {
      ev.preventDefault();
      ghost.style.left = `${ev.clientX}px`;
      ghost.style.top = `${ev.clientY}px`;
      markDropTarget(dropTargetOf(document.elementFromPoint(ev.clientX, ev.clientY)));
      return;
    }
    if (scrolling) {
      ev.preventDefault();
      // Saiu da prateleira (rumo à biblioteca): vira arrastar do item,
      // com o mesmo fantasma/alvos do arrastar por toque.
      const rect = shelf.getBoundingClientRect();
      const leftShelf = ev.clientY < rect.top - 24 || ev.clientY > rect.bottom + 24
        || ev.clientX < rect.left - 24 || dx < -24 || dy > 32;
      if (leftShelf && canConvert) {
        dragPayload = payloadFromElement(sourceEl);
        if (dragPayload) {
          shelf.scrollLeft = startScroll;
          shelf.classList.remove("is-drag-scrolling");
          document.body.classList.add("is-dragging", "is-touch-dragging");
          markInvalidDropTargets(dragPayload);
          ghost = makeDragGhost(dragPayload);
          document.body.appendChild(ghost);
          ghost.style.left = `${ev.clientX}px`;
          ghost.style.top = `${ev.clientY}px`;
          return;
        }
      }
      shelf.scrollLeft = startScroll - dx;
    }
  });
  const finish = (ev) => {
    if (!ghost && (!shelf || ev.pointerId !== pointerId)) return;
    if (ghost) {
      if (ev.type === "pointerup" && dragPayload) {
        const target = dropTargetOf(document.elementFromPoint(ev.clientX, ev.clientY));
        if (target) applyDrop(dragPayload, target);
      }
      ghost.remove(); ghost = null;
      endDragState();
      suppressNextClick = true;
      setTimeout(() => { suppressNextClick = false; }, 350);
    } else if (scrolling) {
      suppressNextClick = true;
      setTimeout(() => { suppressNextClick = false; }, 350);
      shelf.classList.remove("is-drag-scrolling");
      refreshShelfNav(shelf);
    }
    shelf = null; scrolling = false; pointerId = null; sourceEl = null; canConvert = false;
  };
  document.addEventListener("pointerup", finish);
  document.addEventListener("pointercancel", finish);
})();

// Arrastar com o mouse por ponteiro (PC): o drag HTML5 nativo
// nativo falhava de forma intermitente (não começava a partir
// da capa, soltava sem drop, fantasma preso) e não dava para
// arrastar para a Biblioteca. O gesto é do
// app, igual ao da prateleira: apertar numa alça/item arrastável,
// mover >7px cria o cartão fantasma seguindo o mouse, o alvo sob
// o cursor acende e soltar aplica (playlist adiciona, Baixadas
// baixa, fora de destino não adiciona a nada). Clique sem mover
// continua play/abrir. Alça da fila tem gesto próprio acima.
// item de prateleira também arrasta por aqui — antes ele
// caía no drag nativo (a prateleira só convertia o gesto depois
// de sair dela) e às vezes o cartão nem aparecia. Na prateleira,
// movimento horizontal continua sendo rolagem dela; vertical ou
// diagonal vira arrastar do item, com cartão desde o início.
(() => {
  let candidate = null; // {pointerId, startX, startY, sourceEl}
  let active = null; // {pointerId, ghost, queueFrom}
  const SOURCE_SELECTOR =
    "[data-drag-artist-name], [data-drag-idx], [data-drag-library], " +
    "[data-drag-queue], [data-drag-page], [data-drag-current]";
  const cleanup = () => {
    candidate = null;
    if (active) { active.ghost?.remove(); active = null; }
    endQueueDrag();
    endDragState();
  };
  document.addEventListener("pointerdown", (ev) => {
    if (ev.pointerType !== "mouse" || ev.button !== 0 || active) return;
    if (ev.target.closest?.("[data-queue-handle], input, select, textarea")) return;
    const btn = ev.target.closest?.("button, a");
    if (btn && !btn.matches("[data-drag-handle], [data-drag-artist-name], [data-drag-current]")) return;
    const sourceEl = ev.target.closest?.(SOURCE_SELECTOR);
    if (!sourceEl) return;
    candidate = {
      pointerId: ev.pointerId, startX: ev.clientX, startY: ev.clientY, sourceEl,
      inShelf: Boolean(ev.target.closest?.(".shelf")),
    };
  });
  // Com gesto por ponteiro a caminho, o drag nativo não assume.
  document.addEventListener("dragstart", (ev) => {
    if (candidate || active) { ev.preventDefault(); ev.stopPropagation(); }
  }, true);
  document.addEventListener("pointermove", (ev) => {
    if (active && ev.pointerId === active.pointerId) {
      ev.preventDefault();
      active.ghost.style.left = `${ev.clientX}px`;
      active.ghost.style.top = `${ev.clientY}px`;
      const under = document.elementFromPoint(ev.clientX, ev.clientY);
      const list = active.queueFrom !== null ? queueListOf(under) : null;
      if (list) { clearDropMarks(); markQueueDrop(list, ev.clientY); }
      else {
        if (active.queueFrom !== null) clearQueueDropMarks();
        markDropTarget(dropTargetOf(under));
      }
      return;
    }
    if (!candidate || ev.pointerId !== candidate.pointerId) return;
    const dx = ev.clientX - candidate.startX;
    const dy = ev.clientY - candidate.startY;
    // Na prateleira, horizontal é rolagem dela (o gesto de cima
    // cuida, inclusive converter se sair da prateleira).
    if (!isDesktopLayout() && candidate.inShelf && Math.abs(dx) > 6 && Math.abs(dx) > Math.abs(dy)) {
      candidate = null;
      return;
    }
    if (Math.hypot(dx, dy) < 7) return;
    const payload = payloadFromElement(candidate.sourceEl);
    if (!payload) {
      toast(candidate.sourceEl.dataset.dragArtistName !== undefined
        ? "Não dá para seguir este artista: ele veio sem identificação."
        : "Não dá para arrastar este item.");
      candidate = null;
      return;
    }
    dragPayload = payload;
    const queueFrom = candidate.sourceEl.dataset.dragQueue !== undefined
      ? Number(candidate.sourceEl.dataset.dragQueue) : null;
    queueDragFrom = queueFrom;
    if (queueFrom !== null) candidate.sourceEl.classList.add("is-drag-source");
    const ghost = makeDragGhost(payload);
    document.body.appendChild(ghost);
    ghost.style.left = `${ev.clientX}px`;
    ghost.style.top = `${ev.clientY}px`;
    document.body.classList.add("is-dragging", "is-touch-dragging");
    markInvalidDropTargets(payload);
    active = { pointerId: ev.pointerId, ghost, queueFrom };
    candidate = null;
    ev.preventDefault();
  }, { passive: false });
  document.addEventListener("pointerup", (ev) => {
    if (candidate && ev.pointerId === candidate.pointerId) candidate = null;
    if (!active || ev.pointerId !== active.pointerId) return;
    const under = document.elementFromPoint(ev.clientX, ev.clientY);
    const list = active.queueFrom !== null ? queueListOf(under) : null;
    if (list) {
      applyQueueReorder(active.queueFrom, queueDropAt ?? markQueueDrop(list, ev.clientY));
    } else if (dragPayload) {
      const target = dropTargetOf(under);
      if (target) applyDrop(dragPayload, target);
    }
    suppressNextClick = true;
    setTimeout(() => { suppressNextClick = false; }, 350);
    cleanup();
  });
  document.addEventListener("pointercancel", cleanup);
  window.addEventListener("blur", cleanup);
  document.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") cleanup();
  });
})();

document.addEventListener("pointerup", () => {
  clearDragGhosts();
  clearDropMarks();
  document.body.classList.remove("is-dragging", "is-touch-dragging");
});
document.addEventListener("pointercancel", endDragState);
window.addEventListener("blur", endDragState);
document.addEventListener("keydown", (ev) => {
  if (ev.key === "Escape") endDragState();
});

// ---------- Gestos ----------
let suppressNextClick = false;
document.addEventListener("click", (ev) => {
  if (suppressNextClick) { suppressNextClick = false; ev.preventDefault(); ev.stopPropagation(); }
}, true);

// Arrastar para o lado na área capa/título/artista troca de música,
// com a capa+título+artista acompanhando o dedo (desliza, encolhe e
// apaga um pouco) para mostrar a interação. Passou do limiar: o
// conteúdo sai pelo lado do gesto e a nova faixa entra do lado
// oposto. Soltou antes: volta suave. Mouse fica com o HTML5 drag.
function attachSwipe(el, movers) {
  if (!el) return;
  const reduced = () =>
    matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  let startX = 0, startY = 0, dx = 0, dy = 0;
  let tracking = false, active = false, pointerId = null;
  const paint = (x, animateMs = 0) => {
    if (reduced()) return;
    const fade = Math.min(Math.abs(x) / 420, 0.45);
    const scale = 1 - Math.min(Math.abs(x) / 1400, 0.05);
    for (const mover of movers) {
      if (!mover) continue;
      mover.style.transition = animateMs
        ? `transform ${animateMs}ms cubic-bezier(0.22, 0.8, 0.32, 1), opacity ${animateMs}ms ease`
        : "none";
      mover.style.transform = x
        ? `translateX(${Math.round(x)}px) scale(${scale.toFixed(3)})` : "";
      mover.style.opacity = x ? String(1 - fade) : "";
    }
  };
  const clearPaint = (delay = 0) => {
    setTimeout(() => {
      if (active) return;
      for (const mover of movers) {
        if (!mover) continue;
        mover.style.transition = "";
        mover.style.transform = "";
        mover.style.opacity = "";
      }
      el.classList.remove("is-swiping");
    }, delay);
  };
  el.addEventListener("pointerdown", (ev) => {
    if (ev.pointerType === "mouse") return;
    if (ev.target.closest?.('[data-t="play"], #bar-add, #mini-add-playlist, [data-listen-open]')) return;
    startX = ev.clientX; startY = ev.clientY; dx = 0; dy = 0;
    tracking = true; active = false; pointerId = ev.pointerId;
  });
  el.addEventListener("pointermove", (ev) => {
    if (!tracking || ev.pointerId !== pointerId) return;
    if (document.body.classList.contains("is-touch-dragging")) {
      // Virou arrastar para a biblioteca: desfaz o swipe.
      tracking = false; active = false; paint(0, 180); clearPaint(200);
      return;
    }
    dx = ev.clientX - startX;
    dy = ev.clientY - startY;
    if (!active) {
      if (Math.abs(dx) < 10 || Math.abs(dx) < Math.abs(dy) * 1.2) return;
      active = true;
      el.classList.add("is-swiping");
    }
    ev.preventDefault();
    paint(dx * 0.92);
  }, { passive: false });
  const finish = (ev, cancelled = false) => {
    if (!tracking || ev.pointerId !== pointerId) return;
    tracking = false;
    const wasActive = active;
    active = false;
    if (!wasActive) return;
    suppressNextClick = true;
    setTimeout(() => { suppressNextClick = false; }, 400);
    const dir = cancelled ? 0 : swipeDirection(dx, dy);
    if (!dir || !currentTrack() ||
        document.body.classList.contains("is-touch-dragging")) {
      paint(0, 240); // não passou do limiar: volta suave
      clearPaint(260);
      return;
    }
    // Sai pelo lado do gesto; troca a faixa; entra do lado oposto.
    const outX = Math.sign(dx) * Math.max(240, innerWidth * 0.62);
    paint(outX, 200);
    setTimeout(() => {
      if (dir === 1) next(true); else prev();
      if (reduced()) { clearPaint(0); return; }
      for (const mover of movers) {
        if (!mover) continue;
        mover.style.transition = "none";
        mover.style.transform = `translateX(${-Math.sign(dx) * 72}px)`;
        mover.style.opacity = "0.35";
      }
      requestAnimationFrame(() => requestAnimationFrame(() => {
        paint(0, 280);
        clearPaint(300);
      }));
    }, reduced() ? 0 : 205);
  };
  el.addEventListener("pointerup", (ev) => finish(ev));
  el.addEventListener("pointercancel", (ev) => finish(ev, true));
}
attachSwipe($("#player-track"), [$("#player-track")]);
attachSwipe($("#expanded-cover-wrap"),
  [$("#expanded-cover-wrap"), $("#now")]);

// Arrastar para baixo minimiza: de qualquer ponto do player
// expandido, mas só com a rolagem no topo. No topo, a classe
// is-at-top troca o touch-action para pan-down: o navegador
// continua dono da rolagem (dedo sobe, conteúdo desce) e o puxar
// para baixo chega aqui pelo pointermove. Fora do topo volta
// pan-y e puxar para baixo rola de volta normalmente — rolagem
// nunca quebra.
(() => {
  const player = $("#expanded-player");
  const inner = $(".expanded-inner");
  let startY = 0, startX = 0, startT = 0, dy = 0, dx = 0;
  let tracking = false, dragging = false, pointerId = null;
  const syncTop = () => player.classList.toggle("is-at-top", player.scrollTop <= 0);
  player.addEventListener("scroll", syncTop, { passive: true });
  syncTop();
  const reset = (animate = true) => {
    inner.style.transition = animate
      ? "transform 0.28s cubic-bezier(0.32,0.72,0.24,1)" : "none";
    inner.style.transform = "";
    player.style.opacity = "";
  };
  player.addEventListener("pointerdown", (ev) => {
    syncTop();
    if (!expandedOpen() || player.scrollTop > 0) return;
    // Só controles com gesto próprio ficam de fora (slider etc.);
    // botão/capa/título/linha também arrastam, clique é suprimido.
    if (ev.target.closest("input, select, textarea, [data-queue-handle]")) return;
    startX = ev.clientX; startY = ev.clientY; startT = performance.now();
    dx = 0; dy = 0; tracking = true; dragging = false; pointerId = ev.pointerId;
  });
  player.addEventListener("pointermove", (ev) => {
    if (!tracking || ev.pointerId !== pointerId) return;
    dx = ev.clientX - startX;
    dy = ev.clientY - startY;
    if (!dragging) {
      if (dy < -6 || Math.abs(dx) > Math.abs(dy) + 6) { tracking = false; return; }
      if (dy <= 8 || dy <= Math.abs(dx)) return;
      dragging = true;
    }
    if (player.scrollTop > 0) { tracking = false; dragging = false; reset(); return; }
    inner.style.transition = "none";
    inner.style.transform = `translateY(${Math.round(dy * 0.85)}px)`;
    player.style.opacity = String(Math.max(0.55, 1 - dy / 900));
  });
  const finish = (ev, cancelled = false) => {
    if (!tracking || ev.pointerId !== pointerId) return;
    tracking = false;
    if (!dragging) return;
    dragging = false;
    const velocity = dy / Math.max(1, performance.now() - startT);
    reset();
    suppressNextClick = true;
    setTimeout(() => { suppressNextClick = false; }, 350);
    if (!cancelled && (pullDownShouldClose(dy, dx, 90) ||
        (dy > 36 && velocity > 0.5 && dy > Math.abs(dx) * 1.4))) {
      setExpanded(false);
    }
    dy = 0; dx = 0;
  };
  player.addEventListener("pointerup", (ev) => finish(ev));
  player.addEventListener("pointercancel", (ev) => finish(ev, true));
})();

// ---------- Teclado e sessão de mídia ----------
document.addEventListener("keydown", (ev) => {
  const tag = document.activeElement?.tagName || "";
  if (ev.key === "Escape") {
    if (!$("#modal-backdrop").hidden) closeModal();
    else if (!$("#listen-sheet-backdrop").hidden) closeListenSheet();
    else if (!$("#menu").hidden) { const a = menuAnchor; closeMenu(); a?.focus?.(); }
    else if (queueLyricsOpen()) closeDrawer();
    else if (expandedOpen()) setExpanded(false);
    return;
  }
  if (/INPUT|TEXTAREA|SELECT/.test(tag) || document.activeElement?.isContentEditable) return;
  if (ev.code === "Space" && tag !== "BUTTON") { ev.preventDefault(); togglePlay(); }
  else if (ev.key === "n") next(true);
  else if (ev.key === "p") prev();
  else if (ev.key === "q") openDrawer("queue");
  else if (ev.key === "l") { const t = currentTrack(); if (t) toggleLike(t); }
  else if (ev.key === "s") {
    store.shuffle = !store.shuffle; save(); updatePlayerUi();
    queueChanged();
    toast(store.shuffle ? "Aleatório ligado." : "Aleatório desligado.");
  }
  else if (ev.key === "r") {
    store.repeat = store.repeat === "off" ? "all" : store.repeat === "all" ? "one" : "off";
    save(); updatePlayerUi();
    toast(store.repeat === "all" ? "Repetir tudo." : store.repeat === "one" ? "Repetir esta faixa." : "Repetir desligado.");
  }
  else if (ev.key === "?") openShortcutsModal();
  else if (ev.key === "m") { store.muted = !store.muted; save(); applyVolume(); }
  else if (ev.key === "/") {
    // Foca a busca sem navegar (PC: nav; mobile na home: pílula;
    // mobile fora da home: leva ao Explorar e foca o campo dela).
    ev.preventDefault();
    if (isDesktopLayout() || $("#hero-search-input") || $("#search-box-input")) focusSearchInput();
    else { goToView("search"); setTimeout(focusSearchInput, 60); }
  } else if (ev.key === "ArrowRight" && currentTrack()) {
    userSeek(engineTime() + 5);
  } else if (ev.key === "ArrowLeft" && currentTrack()) {
    userSeek(Math.max(0, engineTime() - 5));
  } else if (ev.key === "ArrowUp") { ev.preventDefault(); setVolume(store.volume + 5); }
  else if (ev.key === "ArrowDown") { ev.preventDefault(); setVolume(store.volume - 5); }
});

if ("mediaSession" in navigator) {
  const on = (action, fn) => {
    try { navigator.mediaSession.setActionHandler(action, fn); }
    catch { /* nem todo navegador suporta */ }
  };
  on("play", () => userPlay());
  on("pause", () => userPause("MediaSession do sistema"));
  on("nexttrack", () => next(true));
  on("previoustrack", prev);
  on("seekto", (d) => { if (d.seekTime != null) userSeek(d.seekTime); });
  on("seekbackward", (d) => userSeek(engineTime() - (d.seekOffset || 10)));
  on("seekforward", (d) => userSeek(engineTime() + (d.seekOffset || 10)));
  on("stop", () => userPause("MediaSession do sistema (parar)"));
}
// Controles da notificação/MediaSession do Android chegam aqui.
globalThis.Capacitor?.Plugins?.MuuxLogin?.addListener?.("mediaAction", (ev) => {
  if (ev?.action === "play") userPlay();
  else if (ev?.action === "pause") userPause("notificação/controles do Android");
  else if (ev?.action === "next") next(true);
  else if (ev?.action === "prev") prev();
  else if (ev?.action === "seek" && Number.isFinite(ev.position)) userSeek(ev.position);
});
const persistPlayback = () => {
  if (currentTrack() && engine !== "none" && !playLoading &&
      !(engine === "audio" && audioEl.dataset.videoId !== currentTrack().videoId)) {
    store.position = Math.floor(engineTime());
  }
  save();
};
window.addEventListener("beforeunload", persistPlayback);
window.addEventListener("pagehide", persistPlayback);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") persistPlayback();
});
// Em desenvolvimento (?muux-dev=1, só no npm start) não registra
// o service worker: o cache da interface esconderia as alterações
// recém-salvas no recarregamento automático.
const IS_DEV_PAGE = new URLSearchParams(location.search).has("muux-dev");
if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
  if (IS_DEV_PAGE) {
    navigator.serviceWorker.getRegistrations()
      .then((regs) => regs.forEach((reg) => reg.unregister()))
      .catch(() => {});
  } else {
    navigator.serviceWorker.register("sw.js").catch((error) =>
      bugError("sistema", "registrar o modo offline falhou", error));
  }
}

// ---------- Inicialização ----------
$$("[data-icon]").forEach((el) => { el.innerHTML = icon(el.dataset.icon, 24); });
// Já estava mostrando na sessão anterior: reconecta sozinho ao
// abrir (silencioso se o Discord estiver fechado).
// Adiada para depois da primeira pintura: a abertura do app nunca
// depende do Discord responder.
if (discordAvailable() && settings.discord.enabled) {
  setTimeout(() => connectDiscord({ quiet: true }), 1500);
}
// Discord aberto depois (ou reaberto): reconecta sozinho, sem
// travar nada se ele estiver fechado.
setInterval(async () => {
  const bridge = discordBridge();
  if (!bridge) return;
  // O evento de status pode não chegar na origem remota do Tauri:
  // confere o estado real no processo nativo (READY confirmado lá).
  try {
    const native = await bridge.discordStatus?.();
    noteDiscordNative(native);
    if (native?.status === "connected" && discordStatus !== "connected" &&
        !discordUserDisconnected) {
      discordStatus = "connected";
      discordConnectError = "";
      paintDiscordStatus();
      scheduleDiscordSync(true);
    } else if (native && native.status !== "connected" &&
        discordStatus === "connected") {
      discordStatus = "disconnected";
      paintDiscordStatus();
    }
  } catch { /* sem consulta: vale o último estado conhecido */ }
  if (settings.discord.enabled && !discordUserDisconnected &&
      discordStatus === "disconnected" &&
      Date.now() >= discordNextReconnectAt) {
    connectDiscord({ quiet: true });
  }
}, 15000);
window.muuxDesktop?.onDiscordStatus?.((payload) => {
  const status = typeof payload === "string" ? payload : payload?.status;
  if (status === "connected" && discordUserDisconnected) return;
  const wasConnected = discordStatus === "connected";
  discordStatus = status === "connected" ? "connected"
    : status === "connecting" ? "connecting" : "disconnected";
  if (discordStatus === "connected") {
    noteDiscordNative(payload);
    // Só a TRANSIÇÃO para conectado publica. Cada resposta do
    // Discord emite este evento: republicar aqui criava o ciclo
    // essencial -> capa/botão -> essencial a cada poucos
    // segundos, e a exibição nunca estabilizava (logs 15:03).
    if (!wasConnected) scheduleDiscordSync(true);
  } else {
    discordPresenceError = "";
    paintDiscordStatus();
  }
});
document.documentElement.dataset.theme = "dark"; // só tema escuro
applyVolume();
applyRate();
updateSleepUi();
syncSearchFields();
renderSidebarLibrary();
{ const v = $("#app-version"); if (v) v.textContent = `Muux ${MUUX_VERSION}`; }
syncNowPanelLayout();
updatePlayerUi();
history.replaceState({ muux: 0, depth: 0 }, "");
renderEntry(currentEntry());
// visitorData pronto antes do primeiro play (idle, sem competir
// com a primeira tela): tira o guide do caminho crítico.
if (typeof requestIdleCallback === "function") {
  requestIdleCallback(() => api.prewarmStream(), { timeout: 2000 });
} else {
  setTimeout(() => api.prewarmStream(), 800);
}

// Link do Discord (?sala=1234): entra na sala sozinho ao abrir.
{
  const sala = new URLSearchParams(location.search).get("sala") || "";
  if (/^\d{4}$/.test(sala) && !globalThis.muuxDesktop) {
    setTimeout(() => { startListenSession("join", sala).catch(() => {}); }, 800);
  }
}
