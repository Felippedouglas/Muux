// Economia de dados + cache de músicas ouvidas (lógica pura).
//
// Economia: manual (preferência do usuário) ou automática ao
// detectar dados móveis / rede medida / saveData. No Wi-Fi a
// automática desliga sozinha; a manual só o usuário desliga.
// Em economia o app NÃO baixa para o cache (seria gastar os dados
// que ele quer poupar), não pré-carrega a próxima pela rede, usa
// qualidade menor e capas menores.
//
// Cache: músicas ouvidas guardadas no aparelho até o limite
// configurado (padrão 200 MB), apagando as menos ouvidas
// recentemente (LRU) ao passar do limite. Download explícito é
// outra coisa: nunca entra no LRU nem é apagado pelo cache.

export const DEFAULT_CACHE_LIMIT_MB = 200;
// Teto do cache: 2 GB. Mais que isso é exagero para músicas
// ouvidas (download explícito continua sem esse limite) e o
// slider ainda limita pelo espaço livre do aparelho.
export const MAX_CACHE_LIMIT_MB = 2048; // 2 GB
export const CACHE_LIMIT_STEP_MB = 10;
const MB = 1024 * 1024;

export function normalizeCacheLimitMb(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return DEFAULT_CACHE_LIMIT_MB;
  return Math.min(Math.round(n), MAX_CACHE_LIMIT_MB);
}

export const cacheLimitBytes = (limitMb) =>
  normalizeCacheLimitMb(limitMb) * MB;

// Máximo do slider: o menor entre o teto de 2 GB e o que cabe
// no aparelho (espaço livre + o que o próprio cache já ocupa,
// senão o limite encolheria abaixo do uso atual). Sem leitura
// do espaço livre, vale só o teto. Arredonda para baixo no
// passo do slider para o máximo ser alcançável de verdade.
export function cacheSliderMaxMb({ freeBytes = null, cacheBytes = 0 } = {}) {
  if (freeBytes == null) return MAX_CACHE_LIMIT_MB;
  const free = Number(freeBytes);
  if (!Number.isFinite(free) || free < 0) return MAX_CACHE_LIMIT_MB;
  const roomMb = Math.floor((free + Math.max(0, Number(cacheBytes) || 0)) / MB);
  const stepped = Math.floor(roomMb / CACHE_LIMIT_STEP_MB) * CACHE_LIMIT_STEP_MB;
  return Math.max(0, Math.min(MAX_CACHE_LIMIT_MB, stepped));
}

// Valor do slider já preso ao teto/espaço livre e no passo de
// 10 MB (0 = desligado continua 0).
export function snapCacheLimitMb(value, storage = {}) {
  const max = cacheSliderMaxMb(storage);
  const snapped = Math.round(normalizeCacheLimitMb(value) / CACHE_LIMIT_STEP_MB)
    * CACHE_LIMIT_STEP_MB;
  return Math.max(0, Math.min(max, snapped));
}

// Rótulo do limite: "Desligado", "200 MB", "1,5 GB", "2 GB".
export function formatCacheLimitMb(limitMb) {
  const mb = normalizeCacheLimitMb(limitMb);
  if (mb <= 0) return "Desligado";
  if (mb < 1024) return `${mb} MB`;
  const gb = mb / 1024;
  return `${Number.isInteger(gb) ? gb : gb.toFixed(2).replace(/0$/, "").replace(".", ",")} GB`;
}

// Classifica a conexão a partir do que a plataforma informa:
// navigator.connection (type/effectiveType/saveData), plugin
// Android (type wifi/cellular/ethernet + metered) e online/offline.
// effectiveType lento (2g/3g) sem type conhecido conta como rede
// medida: é o sinal que o navegador dá em dados móveis.
export function classifyConnection(info = {}) {
  const type = String(info.type || "").toLowerCase();
  const effective = String(info.effectiveType || "").toLowerCase();
  if (info.online === false || type === "none") {
    return { kind: "offline", metered: false, slow: false };
  }
  const slow = ["slow-2g", "2g", "3g"].includes(effective);
  if (type === "wifi" || type === "ethernet") {
    return { kind: type, metered: Boolean(info.metered) || Boolean(info.saveData), slow };
  }
  if (type === "cellular" || type === "wimax") {
    return { kind: "cellular", metered: true, slow };
  }
  if (info.saveData || info.metered || slow) {
    return { kind: "cellular", metered: true, slow };
  }
  return { kind: "unknown", metered: false, slow };
}

// Estado efetivo da economia: manual manda; sem manual, a
// automática segue a conexão (dados móveis/rede medida liga,
// Wi-Fi/ethernet desliga).
export function resolveDataSaver({ manual = false, connection = {} } = {}) {
  const classified = classifyConnection(connection);
  if (manual) return { active: true, source: "manual", connection: classified };
  const auto = classified.metered && classified.kind !== "offline";
  return {
    active: auto,
    source: auto ? "auto" : null,
    connection: classified,
  };
}

// Aviso na tela só quando a automática liga/desliga sozinha.
// Manual ligando/desligando já é ação do usuário (sem aviso), e
// manual ativo no Wi-Fi não gera "desativada" falso.
export function dataSaverNotice(previous, next) {
  if (!previous || !next) return null;
  if (next.source === "auto" && !previous.active) return "enabled-auto";
  if (previous.source === "auto" && !next.active) return "disabled-auto";
  return null;
}

// Pode guardar esta faixa no cache? Em economia, nunca: baixar
// para o cache gastaria justamente os dados móveis. Baixada
// explícita também não (já está no aparelho, fora do LRU).
export function shouldCacheTrack({
  dataSaver = false, limitMb = DEFAULT_CACHE_LIMIT_MB,
  bytes = 0, downloaded = false, online = true,
} = {}) {
  if (dataSaver || downloaded || !online) return false;
  const limit = cacheLimitBytes(limitMb);
  if (limit <= 0) return false;
  if (bytes && bytes > limit) return false; // maior que o cache todo
  return true;
}

const entryBytes = (entry) =>
  (entry?.bytes || 0) + (entry?.lyrics?.bytes || 0);
const entryUsedAt = (entry) =>
  Number(entry?.lastPlayedAt || entry?.cachedAt || 0);

// LRU: devolve os videoIds a apagar (menos ouvidos recentemente
// primeiro) até o cache caber no limite. `keepVideoId` (faixa
// tocando) nunca é apagado nesta rodada.
export function planCacheEviction(entries, limitMb, keepVideoId = null) {
  const limit = cacheLimitBytes(limitMb);
  const list = (Array.isArray(entries) ? entries : [])
    .filter((e) => e?.videoId);
  let total = list.reduce((acc, e) => acc + entryBytes(e), 0);
  if (total <= limit) return [];
  const oldestFirst = [...list].sort((a, b) => entryUsedAt(a) - entryUsedAt(b));
  const evict = [];
  for (const entry of oldestFirst) {
    if (total <= limit) break;
    if (entry.videoId === keepVideoId) continue;
    evict.push(entry.videoId);
    total -= entryBytes(entry);
  }
  return evict;
}

export const cacheUsageBytes = (entries) =>
  (Array.isArray(entries) ? entries : [])
    .reduce((acc, e) => acc + entryBytes(e), 0);
