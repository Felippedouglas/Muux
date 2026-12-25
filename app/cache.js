// Cache persistente de respostas do catálogo (home, explorar, busca,
// artista, álbum, faixa): lógica pura com TTL, testável sem DOM.
// Estratégia: dentro do TTL usa o guardado sem rede; vencido, entrega o
// guardado na hora e revalida em segundo plano (stale-while-revalidate),
// para a tela nunca esperar a mesma coisa duas vezes.

export const TTL = {
  home: 30 * 60 * 1000,
  // Explorar/lançamentos/paradas/podcasts/momentos mudam pouco:
  // cache longo (persistente) abre na hora; vencido revalida na tela.
  explore: 12 * 60 * 60 * 1000,
  discovery: 24 * 60 * 60 * 1000,
  charts: 6 * 60 * 60 * 1000,
  search: 15 * 60 * 1000,
  browse: 6 * 60 * 60 * 1000,
  track: 60 * 60 * 1000,
};

export function makeEntry(value, ttl, now = Date.now()) {
  return { at: now, ttl, value };
}

export const isFresh = (entry, now = Date.now()) =>
  Boolean(entry) && Number.isFinite(entry.at) && Number.isFinite(entry.ttl) &&
  now - entry.at < entry.ttl;

// Remove as entradas mais antigas até caber no limite. Retorna novo objeto.
export function pruneEntries(entries, maxEntries = 48) {
  const list = Object.entries(entries || {})
    .filter(([, e]) => e && Number.isFinite(e.at));
  if (list.length <= maxEntries) return Object.fromEntries(list);
  list.sort((a, b) => b[1].at - a[1].at);
  return Object.fromEntries(list.slice(0, maxEntries));
}

// storage: {getItem, setItem, removeItem} (localStorage ou fake de teste).
export function createPersistentCache(storage, key = "muux.cache.v1", { maxEntries = 48 } = {}) {
  let entries = {};
  try {
    const raw = storage?.getItem(key);
    if (raw) entries = pruneEntries(JSON.parse(raw), maxEntries);
  } catch { entries = {}; }

  const persist = () => {
    // Em cota estourada, descarta metade das entradas mais antigas e tenta
    // de novo; cache é otimização, nunca pode quebrar o app.
    let current = entries;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        storage?.setItem(key, JSON.stringify(current));
        entries = current;
        return;
      } catch {
        const keys = Object.keys(current);
        if (!keys.length) return;
        current = pruneEntries(current, Math.max(1, Math.floor(keys.length / 2)));
      }
    }
  };

  return {
    get(name) {
      const entry = entries[name];
      return entry ? { value: entry.value, fresh: isFresh(entry), at: entry.at } : null;
    },
    set(name, value, ttl) {
      entries[name] = makeEntry(value, ttl);
      entries = pruneEntries(entries, maxEntries);
      persist();
    },
    delete(name) {
      if (name in entries) { delete entries[name]; persist(); }
    },
    clear() {
      entries = {};
      try { storage?.removeItem(key); } catch { /* ok */ }
    },
    get size() { return Object.keys(entries).length; },
  };
}

// Busca com cache: fresco = sem rede; vencido = entrega o guardado e
// revalida em segundo plano chamando onRevalidate(valorNovo) — mas só
// quando quem chamou confirma que o conteúdo está na tela
// (revalidate: false entrega o guardado sem tocar na rede, para seção
// fora da tela nunca disparar requisição). Sem nada guardado (ou
// force), espera a rede. Chamadas simultâneas à mesma chave dividem
// uma única requisição (dedupe). Erro de revalidação é silencioso.
const inflightByCache = new WeakMap();
function inflightFor(cache) {
  let map = inflightByCache.get(cache);
  if (!map) { map = new Map(); inflightByCache.set(cache, map); }
  return map;
}
export async function cachedFetch(cache, name, ttl, loader,
  { force = false, onRevalidate = null, revalidate = true } = {}) {
  const hit = force ? null : cache.get(name);
  if (hit?.fresh) return hit.value;
  if (hit && !revalidate) return hit.value;
  const inflight = inflightFor(cache);
  let pending = inflight.get(name);
  if (!pending) {
    pending = (async () => {
      const value = await loader();
      if (value != null) cache.set(name, value, ttl);
      return value;
    })();
    inflight.set(name, pending);
    pending.catch(() => {}).finally(() => {
      if (inflight.get(name) === pending) inflight.delete(name);
    });
  }
  if (hit) {
    pending
      .then((value) => { if (value != null) onRevalidate?.(value); })
      .catch(() => { /* mantém o guardado */ });
    return hit.value;
  }
  return pending;
}
