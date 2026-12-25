// Downloads para ouvir offline: áudio e letra guardados no aparelho
// (IndexedDB, vale Android/desktop/web), sem servidor. A letra mora
// no mesmo registro da música: apagar o download apaga os dois.
//
// Honestidade do arquivo: sem login, o googlevideo pode servir só
// os primeiros 1 MiB. Uma faixa só é marcada como baixada depois de
// conferir o tamanho recebido contra o tamanho esperado do formato
// (e guardar o SHA-256); arquivo truncado é descartado com aviso,
// nunca fingido como sucesso.

export const ONE_MIB = 1048576;

export function verifyDownload({ receivedBytes, expectedBytes }) {
  if (!receivedBytes || receivedBytes <= 0) {
    return { ok: false, reason: "Nenhum áudio recebido." };
  }
  if (expectedBytes && receivedBytes !== expectedBytes) {
    return {
      ok: false,
      reason: receivedBytes < expectedBytes
        ? "Download incompleto (o YouTube limitou o arquivo sem login). Nada foi guardado."
        : "Tamanho inesperado do arquivo. Nada foi guardado.",
    };
  }
  if (!expectedBytes && receivedBytes === ONE_MIB) {
    return {
      ok: false,
      reason: "Arquivo parou no limite de 1 MiB sem login. Nada foi guardado.",
    };
  }
  return { ok: true };
}

export function formatBytes(bytes) {
  if (!bytes) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes, unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit += 1; }
  return `${value >= 100 ? Math.round(value) : value.toFixed(1).replace(".", ",")} ${units[unit]}`;
}

// Espaço ocupado inclui a letra guardada junto.
export const totalBytes = (list) =>
  (list || []).reduce((acc, item) =>
    acc + (item.bytes || 0) + (item.lyrics?.bytes || 0), 0);

// ---------- Letra do download ----------
// Formato guardado: { status: "ready"|"empty", synced: [{time,text}]|null,
// plain: string, source: string, fetchedAt, bytes }. "empty" é ausência
// confirmada (não busca de novo); sem o campo (download antigo) ou com
// status "error", completa quando houver rede. Falha ao buscar a letra
// nunca derruba o download da música.
export function normalizeDownloadLyrics(lyrics, fetchedAt = Date.now()) {
  if (!lyrics || typeof lyrics !== "object") return null;
  const synced = Array.isArray(lyrics.synced)
    ? lyrics.synced
      .filter((line) => Number.isFinite(line?.time))
      .map((line) => ({ time: line.time, text: String(line.text || "") }))
    : null;
  const plain = typeof lyrics.plain === "string" ? lyrics.plain : "";
  const status = synced?.length || plain.trim()
    ? "ready"
    : lyrics.status === "empty" ? "empty" : null;
  if (!status) return null;
  const stored = {
    status,
    synced: synced?.length ? synced : null,
    plain,
    source: String(lyrics.source || ""),
    fetchedAt,
  };
  stored.bytes = new TextEncoder().encode(JSON.stringify(stored)).length;
  return stored;
}

// Download ainda sem letra resolvida (antigo ou busca que falhou).
export const downloadNeedsLyrics = (entry) =>
  Boolean(entry) && entry.lyrics?.status !== "ready" &&
  entry.lyrics?.status !== "empty";

// Letra guardada pronta para a tela/prévia, ou null se não houver.
export function storedLyrics(entry) {
  const lyrics = entry?.lyrics;
  if (lyrics?.status !== "ready" && lyrics?.status !== "empty") return null;
  return {
    status: lyrics.status,
    synced: lyrics.synced?.length ? lyrics.synced : null,
    plain: lyrics.plain || "",
    source: lyrics.source || "",
  };
}

export async function sha256Hex(buffer) {
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0")).join("");
}

// ---------- IndexedDB ----------
// Dois cofres separados: downloads explícitos (nunca apagados
// sozinhos) e cache de músicas ouvidas (LRU até o limite das
// Configurações; limpar o cache não toca nos downloads).
const DB_NAME = "muux-downloads";
const STORE = "tracks";
const CACHE_STORE = "cache";

// Conexão única reaproveitada: abrir/fechar o banco a cada
// operação colocava 2 aberturas em série no caminho do play
// (download + cache). Agora abre uma vez por sessão.
let dbPromise = null;
function openDb() {
  dbPromise ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 2);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: "videoId" });
      }
      if (!db.objectStoreNames.contains(CACHE_STORE)) {
        db.createObjectStore(CACHE_STORE, { keyPath: "videoId" });
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => { db.close(); dbPromise = null; };
      resolve(db);
    };
    request.onerror = () => { dbPromise = null; reject(request.error); };
  });
  return dbPromise;
}

async function tx(store, mode, run) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(store, mode);
    const request = run(transaction.objectStore(store));
    transaction.oncomplete = () => resolve(request?.result);
    transaction.onerror = () => reject(transaction.error);
  });
}

export const putDownload = (entry) => tx(STORE, "readwrite", (s) => s.put(entry));
export const getDownload = (videoId) => tx(STORE, "readonly", (s) => s.get(videoId));
export const deleteDownload = (videoId) => tx(STORE, "readwrite", (s) => s.delete(videoId));
export const listDownloads = async () =>
  (await tx(STORE, "readonly", (s) => s.getAll())) || [];

export const putCache = (entry) => tx(CACHE_STORE, "readwrite", (s) => s.put(entry));
export const getCache = (videoId) => tx(CACHE_STORE, "readonly", (s) => s.get(videoId));
export const deleteCache = (videoId) => tx(CACHE_STORE, "readwrite", (s) => s.delete(videoId));
export const listCache = async () =>
  (await tx(CACHE_STORE, "readonly", (s) => s.getAll())) || [];
export const clearCache = () => tx(CACHE_STORE, "readwrite", (s) => s.clear());
