// Página inicial rica: lógica pura (sem DOM/rede), testável.
// Mistura o que a pessoa realmente ouviu (estatísticas, histórico,
// curtidas e biblioteca locais) com o catálogo (home/explorar/paradas e
// relacionadas do artista mais ouvido, buscadas sob demanda pela tela).
// Sem dados suficientes, os rótulos são honestos: nada de fingir
// personalização. Itens não se repetem entre seções.

const arr = (v) => (Array.isArray(v) ? v : []);
const str = (v) => (typeof v === "string" ? v : "");
const normName = (v) => str(v).trim().toLowerCase();

// Só áudio: clipe/UGC fora da home inteira, inclusive histórico
// antigo sem videoType (reconhecido pela capa larga/ytimg).
export function isVideoTrack(item, sectionTitle = "") {
  if (!item || item.downloaded || (item.type && item.type !== "track")) return false;
  const t = str(item.videoType);
  if (t.includes("OMV") || t.includes("UGC")) return true;
  if (t) return false;
  if (/v[ií]deo/i.test(sectionTitle || item._section || "")) return true;
  const thumb = str(item.thumbnail);
  if (/i\.ytimg\.com\/vi\//.test(thumb)) return true;
  const m = thumb.match(/=w(\d+)-h(\d+)/);
  return Boolean(m && Number(m[1]) > Number(m[2]) * 1.3);
}

export function itemKey(item) {
  if (!item) return "";
  if (item.type === "track" && item.videoId) return `track:${item.videoId}`;
  const id = item.browseId || item.id || item.album?.id;
  if (id) return `${item.type || "item"}:${id}`;
  return item.title ? `${item.type || "item"}:${normName(item.title)}` : "";
}

// Todas as faixas locais conhecidas, com peso por fonte.
function localTracks({ history = [], stats = null, library = null } = {}) {
  const byId = new Map();
  const add = (track, weight) => {
    if (!track?.videoId || !track?.title || isVideoTrack(track)) return;
    const prev = byId.get(track.videoId);
    if (prev) prev.weight += weight;
    else byId.set(track.videoId, { track: { ...track, type: "track" }, weight });
  };
  for (const entry of Object.values(stats?.tracks || {})) {
    add(entry?.track || entry, 3 + Math.min(12, Number(entry?.plays) || 0) * 2);
  }
  arr(history).forEach((t, i) => add(t, Math.max(1, 8 - i * 0.4)));
  for (const t of arr(library?.liked)) add(t, 5);
  for (const p of arr(library?.playlists)) for (const t of arr(p.tracks)) add(t, 2);
  return [...byId.values()].sort((a, b) => b.weight - a.weight);
}

// Artistas conforme o quanto ouviu: plays contam mais, histórico recente
// pesa, seguir/curtir/playlist somam. Id e foto vêm da biblioteca, do
// catálogo (mesmo nome) ou, por último, da capa da faixa mais ouvida.
export function personalArtists({ history = [], stats = null, library = null, catalogItems = [] } = {}, limit = 12) {
  const byName = new Map();
  const ensure = (name) => {
    const key = normName(name);
    if (!key) return null;
    if (!byName.has(key)) {
      byName.set(key, { type: "artist", title: str(name).trim(), browseId: "", thumbnail: "", score: 0, plays: 0 });
    }
    return byName.get(key);
  };
  for (const [name, plays] of Object.entries(stats?.artists || {})) {
    const a = ensure(name);
    if (a) { a.plays += Number(plays) || 0; a.score += (Number(plays) || 0) * 3; }
  }
  arr(history).forEach((t, i) => {
    for (const artist of arr(t.artists)) {
      const a = ensure(artist?.name);
      if (!a) continue;
      a.score += Math.max(1, 8 - i * 0.4);
      if (!a.browseId && artist.id) a.browseId = String(artist.id);
    }
  });
  for (const t of arr(library?.liked)) {
    for (const artist of arr(t.artists)) {
      const a = ensure(artist?.name);
      if (!a) continue;
      a.score += 4;
      if (!a.browseId && artist.id) a.browseId = String(artist.id);
    }
  }
  for (const p of arr(library?.playlists)) {
    for (const t of arr(p.tracks)) {
      for (const artist of arr(t.artists)) {
        const a = ensure(artist?.name);
        if (!a) continue;
        a.score += 1.5;
        if (!a.browseId && artist.id) a.browseId = String(artist.id);
        }
    }
  }
  for (const saved of arr(library?.artists)) {
    const a = ensure(saved?.title);
    if (!a) continue;
    a.score += 6;
    if (saved.browseId) a.browseId = String(saved.browseId);
    if (saved.thumbnail) a.thumbnail = saved.thumbnail;
  }
  // Catálogo completa id/foto de quem já é pessoal (não cria pessoal novo).
  for (const item of arr(catalogItems)) {
    if (item?.type !== "artist") continue;
    const a = byName.get(normName(item.title));
    if (!a) continue;
    if (!a.browseId && (item.browseId || item.id)) a.browseId = String(item.browseId || item.id);
    if (item.thumbnail) a.thumbnail = item.thumbnail;
  }
  return [...byName.values()]
    .filter((a) => a.browseId && a.score > 0)
    .sort((a, b) => b.score - a.score || b.plays - a.plays)
    .slice(0, limit);
}

// Álbuns pessoais: salvos primeiro, depois os das faixas mais ouvidas.
export function personalAlbums({ history = [], stats = null, library = null } = {}, limit = 12) {
  const byId = new Map();
  const add = (album, weight, track = null) => {
    const id = album?.browseId || album?.id;
    const title = album?.title || album?.name;
    if (!id || !title) return;
    const prev = byId.get(String(id));
    if (prev) { prev.score += weight; return; }
    byId.set(String(id), {
      type: "album", browseId: String(id), title: str(title),
      thumbnail: str(album.thumbnail || track?.thumbnail),
      artists: arr(album.artists?.length ? album.artists : track?.artists),
      year: str(album.year || track?.year), score: weight,
    });
  };
  for (const a of arr(library?.albums)) add(a, 10);
  for (const { track, weight } of localTracks({ history, stats, library })) {
    if (track.album?.id) add(track.album, weight, track);
  }
  return [...byId.values()].sort((a, b) => b.score - a.score).slice(0, limit);
}

// "Feito para você" só com escuta de verdade: faixas distintas
// ouvidas (histórico + estatísticas). Salvar/curtir sem ouvir não
// basta para fingir que conhece o gosto.
export function hasListeningHistory({ history = [], stats = null } = {}) {
  const heard = new Set();
  for (const t of arr(history)) if (t?.videoId) heard.add(t.videoId);
  for (const [id, e] of Object.entries(stats?.tracks || {})) {
    if ((Number(e?.plays) || 0) > 0) heard.add(e?.track?.videoId || id);
  }
  const plays = Object.values(stats?.tracks || {})
    .reduce((acc, e) => acc + (Number(e?.plays) || 0), 0);
  return heard.size >= 5 || plays >= 8;
}

// Afinidade local: artistas ouvidos/curtidos/seguindo pesam; serve
// para ordenar recomendações do catálogo pelo gosto, sem rede nova.
function tasteWeights({ history = [], stats = null, library = null } = {}) {
  const w = new Map();
  const add = (name, weight) => {
    const k = normName(name);
    if (k) w.set(k, (w.get(k) || 0) + weight);
  };
  for (const [name, plays] of Object.entries(stats?.artists || {})) add(name, (Number(plays) || 0) * 3);
  arr(history).forEach((t, i) => arr(t.artists).forEach((a) => add(a?.name, Math.max(1, 8 - i * 0.4))));
  for (const t of arr(library?.liked)) arr(t.artists).forEach((a) => add(a?.name, 5));
  for (const a of arr(library?.artists)) add(a?.title, 6);
  return w;
}
function byTaste(items, weights) {
  if (!weights.size) return arr(items);
  const score = (item) => {
    let total = 0;
    for (const a of arr(item?.artists)) total += weights.get(normName(a?.name)) || 0;
    if (item?.type === "artist") total += weights.get(normName(item.title)) || 0;
    if (item?.type === "playlist") {
      const title = normName(item.title);
      for (const [name, weight] of weights) if (name && title.includes(name)) total += weight * 0.5;
    }
    return total;
  };
  return arr(items).map((item, i) => ({ item, i, s: score(item) }))
    .sort((a, b) => b.s - a.s || a.i - b.i).map(({ item }) => item);
}

export function hasPersonalData({ history = [], stats = null, library = null } = {}) {
  const plays = Object.values(stats?.tracks || {})
    .reduce((acc, e) => acc + (Number(e?.plays) || 0), 0);
  return arr(history).length >= 3 || plays >= 3 ||
    arr(library?.liked).length >= 2 ||
    arr(library?.artists).length >= 1 ||
    arr(library?.albums).length >= 1 ||
    arr(library?.playlists).some((p) => arr(p.tracks).length >= 2);
}

// Intercala listas mantendo a ordem interna de cada uma (mix local +
// recomendações sem um bloco só de um tipo).
export function interleave(lists, limit = 18) {
  const out = [];
  const queues = lists.map((l) => [...arr(l)]);
  while (out.length < limit && queues.some((q) => q.length)) {
    for (const q of queues) {
      if (q.length && out.length < limit) out.push(q.shift());
    }
  }
  return out;
}

// Artistas do catálogo: itens de artista valem mais, mas os
// artistas das faixas também entram — SEM foto: a capa da faixa
// nunca é foto do artista (colaboradores da mesma música
// dividiam a mesma imagem). A foto real é buscada ao entrar na
// tela; até lá, genérico/loading. Sem isso, a seção de artistas e a 2ª linha de destaques
// dependiam de Explorar/Paradas estarem frescos no cache — e a
// home alternava de layout quando o cache vencia.
export function catalogArtists(catalogItems = [], limit = 24) {
  const byId = new Map();
  const ensure = (id, title, thumbnail) => {
    if (!id || !title) return null;
    const key = String(id);
    if (!byId.has(key)) {
      byId.set(key, {
        type: "artist", browseId: key, title: str(title).trim(),
        thumbnail: str(thumbnail), score: 0, order: byId.size,
      });
    }
    const a = byId.get(key);
    if (!a.thumbnail && thumbnail) a.thumbnail = str(thumbnail);
    return a;
  };
  for (const item of arr(catalogItems)) {
    if (item?.type === "artist") {
      const a = ensure(item.browseId || item.id, item.title, item.thumbnail);
      if (a) a.score += 10;
    } else if (item?.type === "track") {
      for (const artist of arr(item.artists)) {
        const a = ensure(artist?.id, artist?.name, "");
        if (a) a.score += 1;
      }
    }
  }
  const artists = [...byId.values()];
  // Mesma imagem em artistas distintos = dado errado (capa de
  // faixa vazada): limpa de todos, nunca foto de outro.
  const thumbOwners = new Map();
  for (const a of artists) {
    if (a.thumbnail) thumbOwners.set(a.thumbnail, (thumbOwners.get(a.thumbnail) || 0) + 1);
  }
  for (const a of artists) if (thumbOwners.get(a.thumbnail) > 1) a.thumbnail = "";
  return artists
    .sort((a, b) => b.score - a.score || a.order - b.order)
    .slice(0, limit);
}

// Destaques do topo: grade mista (músicas, playlists locais/do
// catálogo, álbuns e artistas) pelo que a pessoa mais ouve. Cada tipo
// entra em rodízio para a grade não virar um bloco só de faixas; sem
// dado pessoal, o catálogo (em alta) preenche. `dismissed` são chaves
// removidas pelo usuário ("Remover do destaque"): ficam fora de forma
// persistente e o próximo candidato ocupa o lugar, sem apagar nada da
// biblioteca/histórico.
export function highlightItems({
  history = [], stats = null, library = null,
  catalogSections = [], dismissed = [], reserve = 0,
} = {}, limit = 8) {
  const catalogItems = [];
  const catalogSeen = new Set();
  for (const section of arr(catalogSections)) {
    for (const item of arr(section?.items)) {
      const key = itemKey(item);
      if (!key || catalogSeen.has(key) || isVideoTrack(item, section?.title)) continue;
      catalogSeen.add(key);
      catalogItems.push(item);
    }
  }
  const catalogOf = (type) => catalogItems.filter((i) => i.type === type);
  const local = localTracks({ history, stats, library });
  const weightOf = new Map(local.map(({ track, weight }) => [track.videoId, weight]));
  const thumbsOf = (tracks) => [...new Set(arr(tracks).map((t) => t.thumbnail).filter(Boolean))];

  const localPlaylists = arr(library?.playlists)
    .filter((p) => arr(p.tracks).length)
    .map((p) => ({
      type: "local-playlist", id: p.id, title: p.name, tracks: p.tracks,
      thumbnail: thumbsOf(p.tracks)[0] || "", thumbnails: thumbsOf(p.tracks),
      score: arr(p.tracks).reduce((acc, t) => acc + (weightOf.get(t.videoId) || 0), 0),
    }))
    .sort((a, b) => b.score - a.score);
  const liked = arr(library?.liked);
  if (liked.length) {
    localPlaylists.push({
      type: "liked", id: "liked", title: "Músicas curtidas", tracks: liked,
      thumbnail: thumbsOf(liked)[0] || "", thumbnails: thumbsOf(liked),
      score: liked.reduce((acc, t) => acc + (weightOf.get(t.videoId) || 0), 0),
    });
    localPlaylists.sort((a, b) => b.score - a.score);
  }

  // Pessoal e catálogo intercalados em cada fila: sem isso os
  // destaques consumiam justamente os itens pessoais e a seção
  // correspondente abaixo ("Seus artistas" etc.) sumia.
  const queues = [
    interleave([localPlaylists, catalogOf("playlist")], 48),
    interleave([local.map(({ track }) => track), catalogOf("track")], 48),
    interleave([personalAlbums({ history, stats, library }, 24), catalogOf("album")], 48),
    interleave([
      personalArtists({ history, stats, library, catalogItems }, 24),
      catalogArtists(catalogItems),
    ], 48),
  ];
  const dismissedSet = new Set(arr(dismissed));
  // Reserva: com poucos candidatos de um tipo, os destaques não
  // esvaziam a seção correspondente abaixo (sem duplicar, mas sem
  // fazer "Seus artistas"/"Músicas em alta" sumirem).
  const caps = queues.map((q) => {
    const usable = new Set(q.map(itemKey).filter((k) => k && !dismissedSet.has(k))).size;
    return Math.min(2, reserve && usable <= 6 ? Math.max(0, usable - reserve) : limit);
  });
  const counts = queues.map(() => 0);
  const seen = new Set();
  const out = [];
  const fill = (limits) => {
    while (out.length < limit && queues.some((q, i) => q.length && counts[i] < limits[i])) {
      for (let i = 0; i < queues.length; i++) {
        const queue = queues[i];
        if (counts[i] >= limits[i]) continue;
        while (queue.length) {
          const item = queue.shift();
          const key = itemKey(item);
          if (!key || seen.has(key) || dismissedSet.has(key)) continue;
          seen.add(key);
          counts[i] += 1;
          out.push(item);
          break;
        }
        if (out.length >= limit) break;
      }
    }
  };
  fill(caps);
  // Segunda passada: sem um dos tipos, a grade ficava com 1 linha
  // só e a home mudava de cara conforme o cache. Tipos com
  // candidatos de sobra (>10) podem passar de 2 até fechar a grade,
  // sem esvaziar a seção correspondente abaixo.
  if (out.length < limit) {
    const relaxed = queues.map((q, i) => {
      const usable = new Set(
        [...q.map(itemKey)].filter((k) => k && !seen.has(k) && !dismissedSet.has(k))).size
        + counts[i];
      return usable > 16 ? limit : usable > 10 ? Math.max(caps[i], 4) : caps[i];
    });
    fill(relaxed);
  }
  return out;
}

// Monta as seções da inicial. `catalogSections` são as seções cruas de
// home/explorar/paradas; `relatedTracks`/`relatedAlbums` vêm do artista
// mais ouvido (cache/lazy na tela). Retorna também o artista principal
// para a tela buscar relacionadas sob demanda, se ainda não tiver.
export function buildHomeFeed({
  history = [], stats = null, library = null,
  catalogSections = [], relatedTracks = [], relatedAlbums = [],
  dismissedHighlights = [],
} = {}) {
  const catalogItems = [];
  const catalogSeen = new Set();
  for (const section of arr(catalogSections)) {
    for (const item of arr(section?.items)) {
      const key = itemKey(item);
      if (!key || catalogSeen.has(key) || isVideoTrack(item, section?.title)) continue;
      catalogSeen.add(key);
      catalogItems.push({ ...item, _section: section?.title || "", _icon: section?._icon || "" });
    }
  }
  const weights = tasteWeights({ history, stats, library });
  const catalogOf = (type) => byTaste(catalogItems.filter((i) => i.type === type), weights);
  const personalized = hasPersonalData({ history, stats, library });
  const listened = hasListeningHistory({ history, stats });
  const artists = personalArtists({ history, stats, library, catalogItems });
  const albums = personalAlbums({ history, stats, library });
  const local = localTracks({ history, stats, library });

  // Destaques primeiro: o que entra na grade não repete nas seções.
  const highlights = highlightItems(
    { history, stats, library, catalogSections, dismissed: dismissedHighlights, reserve: 2 }, 8);
  const seen = new Set(highlights.map(itemKey));
  // Mesma música com outro id (versão/clipe) também é repetição:
  // título+artista normalizados entram no conjunto.
  const softKey = (item) => item?.type === "track"
    ? `song:${normName(item.title)}:${normName(item.artists?.[0]?.name)}` : "";
  for (const h of highlights) { const k = softKey(h); if (k) seen.add(k); }
  const take = (items, limit) => {
    const out = [];
    const perArtist = new Map();
    for (const item of arr(items)) {
      if (isVideoTrack(item)) continue;
      const key = itemKey(item);
      const soft = softKey(item);
      if (!key || seen.has(key) || (soft && seen.has(soft))) continue;
      // Variedade: no máximo 2 do mesmo artista por seção.
      const artist = normName(item.artists?.[0]?.name || (item.type === "artist" ? item.title : ""));
      if (artist && (perArtist.get(artist) || 0) >= 2) continue;
      if (artist) perArtist.set(artist, (perArtist.get(artist) || 0) + 1);
      seen.add(key);
      if (soft) seen.add(soft);
      out.push(item);
      if (out.length >= limit) break;
    }
    return out;
  };

  const sections = [];
  const push = (title, icon, items, kind) => {
    if (items.length) sections.push({ title, _icon: icon, items, kind });
  };
  // Personalizada só com dados suficientes para preencher a
  // prateleira; com 1-4 itens ela quebra o layout (muito espaço
  // vazio) e não diz nada. Espiar sem consumir: se não entrar,
  // os itens seguem disponíveis para as seções do catálogo.
  const MIN_PERSONAL = 5;
  const peek = (items, limit = 12) => {
    const out = []; const localSeen = new Set();
    for (const item of arr(items)) {
      if (isVideoTrack(item)) continue;
      const key = itemKey(item);
      if (!key || seen.has(key) || localSeen.has(key)) continue;
      localSeen.add(key); out.push(item);
      if (out.length >= limit) break;
    }
    return out;
  };
  // Mixes misturam catálogo: basta o total pessoal ser suficiente,
  // mesmo que destaques/seções anteriores já tenham usado parte.
  const personalEnough = (items) =>
    new Set(arr(items).map(itemKey).filter(Boolean)).size >= MIN_PERSONAL;
  const pushPersonal = (title, icon, items, kind) => {
    const ready = peek(items);
    if (ready.length < MIN_PERSONAL) return false;
    push(title, icon, take(ready, 12), kind);
    return true;
  };

  // Ouvir de novo: histórico recente, na ordem em que ouviu.
  pushPersonal("Ouvir de novo", "history",
    arr(history).map((t) => ({ ...t, type: "track" })), "again");

  // Música primeiro: Feito para você / Músicas em alta logo após
  // Ouvir de novo — faixa toca na hora, artista é navegação.
  // Feito para você: relacionadas do artista mais ouvido + mais tocadas/
  // curtidas locais + catálogo, intercalados. Sem pessoal, vira catálogo
  // com nome honesto.
  const localMix = local.map(({ track }) => track);
  const personalMix = listened
    && personalEnough([...arr(relatedTracks).filter((t) => !isVideoTrack(t)), ...localMix]);
  const mix = personalMix
    ? interleave([arr(relatedTracks).filter((t) => !isVideoTrack(t)), localMix, catalogOf("track")], 24)
    : catalogOf("track");
  push(personalMix ? "Feito para você" : "Músicas em alta",
    personalMix ? "sparkles" : "trending-up", take(mix, 18), "mix");

  // Seus artistas (só com dado pessoal suficiente) ou artistas do
  // catálogo com rótulo honesto.
  if (!pushPersonal("Seus artistas", "user", artists, "artists")
      && catalogArtists(catalogItems).length >= 2) {
    // Música primeiro prende: artistas vêm depois das faixas.
    push("Artistas em alta", "trending-up", take(byTaste(catalogArtists(catalogItems), weights), 18), "artists");
  }

  // Álbuns para você: salvos/ouvidos + relacionadas + catálogo.
  const personalAlbumMix = listened
    && personalEnough([...albums, ...arr(relatedAlbums)]);
  const albumMix = personalAlbumMix
    ? interleave([albums, arr(relatedAlbums), catalogOf("album")], 24)
    : catalogOf("album");
  push(personalAlbumMix ? "Álbuns para você" : "Álbuns em alta",
    "disc-3", take(albumMix, 18), "albums");

  // Em alta: o que sobrou das paradas/explorar, preservando a prateleira
  // original mais forte (playlists e faixas que ainda não apareceram).
  const trendingSections = arr(catalogSections)
    .filter((s) => s?._icon === "trending-up" || /parada|em alta|top/i.test(s?.title || ""));
  const trendingItems = [];
  for (const section of trendingSections) {
    for (const item of arr(section.items)) {
      if (["track", "playlist", "album", "artist"].includes(item.type) &&
          !isVideoTrack(item, section?.title)) trendingItems.push(item);
    }
  }
  push("Em alta", "trending-up", take(byTaste(trendingItems, weights), 18), "trending");

  // Restante do catálogo (novidades, gêneros etc.), poucas prateleiras,
  // sem repetir o que já entrou nas seções acima.
  let extraShelves = 0;
  for (const section of arr(catalogSections)) {
    if (extraShelves >= 3) break;
    if (trendingSections.includes(section)) continue;
    const items = take(arr(section?.items)
      .filter((i) => ["track", "album", "artist", "playlist", "category", "browse"].includes(i.type) &&
        !isVideoTrack(i, section?.title)), 12);
    if (items.length >= 2 && section?.title) {
      sections.push({ title: section.title, _icon: section._icon || "compass", items, kind: "catalog" });
      extraShelves += 1;
    }
  }

  return { personalized, highlights, sections, topArtist: artists[0] || null, seenKeys: seen };
}
