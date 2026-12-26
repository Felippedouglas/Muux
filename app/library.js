// Biblioteca local do Muux: lógica pura (sem DOM), testável.
// Playlists criadas pelo usuário, álbuns salvos, artistas seguidos e
// músicas curtidas vivem no aparelho (localStorage), sem servidor.

export const emptyLibrary = () => ({
  playlists: [], // {id, name, tracks, createdAt, updatedAt}
  // Playlists do catálogo salvas como atalho: só a
  // referência, igual ao álbum salvo — abrir busca no catálogo.
  savedPlaylists: [], // {browseId, title, thumbnail, subtitle, addedAt}
  albums: [], // {browseId, title, thumbnail, artists, year, addedAt}
  artists: [], // {browseId, title, thumbnail, addedAt}
  liked: [], // faixas curtidas (com likedAt)
  // Bloqueados pelo usuário: somem das listas e são pulados na fila.
  blocked: { tracks: [], albums: [], artists: [] },
});

const str = (v) => (typeof v === "string" ? v : "");
const arr = (v) => (Array.isArray(v) ? v : []);

export function normalizeTrack(t) {
  if (!t?.videoId || !t?.title) return null;
  // Faixa vinda do Top resultados/player pode não trazer duração
  // nem artistas separados: recupera do subtítulo ("Música • 3:32",
  // "Artista • Álbum") para a playlist não ficar com buracos.
  const sub = str(t.subtitle);
  const durMatch = sub.match(/(\d+:\d{2}(?::\d{2})?)\s*$/);
  const durationText = str(t.durationText) || (durMatch ? durMatch[1] : "");
  let artists = arr(t.artists).filter((a) => a?.name);
  if (!artists.length && sub && !/^(Música|Vídeo|Episódio)\b/i.test(sub)) {
    const name = sub.split("•")[0].trim();
    if (name) artists = [{ name, id: null }];
  }
  return {
    type: "track",
    videoId: String(t.videoId),
    title: str(t.title),
    subtitle: str(t.subtitle),
    artists: artists
      .map((a) => ({ name: str(a.name), id: a.id ? String(a.id) : null })),
    album: t.album?.id
      ? { id: String(t.album.id), name: str(t.album.name) }
      : null,
    thumbnail: str(t.thumbnail),
    durationText,
    durationSeconds: Number.isFinite(t.durationSeconds) ? t.durationSeconds : null,
    year: str(t.year),
    explicit: Boolean(t.explicit),
    videoType: str(t.videoType),
    downloaded: Boolean(t.downloaded),
    // Id da versão vídeo quando a faixa trocou para a versão
    // áudio na reprodução; "" quando nunca trocou.
    sourceVideoId: str(t.sourceVideoId),
  };
}

export function normalizeAlbum(item) {
  const browseId = item?.browseId || item?.album?.id || item?.id;
  const title = item?.title || item?.album?.name;
  if (!browseId || !title) return null;
  return {
    type: "album",
    browseId: String(browseId),
    title: str(title),
    thumbnail: str(item.thumbnail),
    artists: arr(item.artists)
      .filter((a) => a?.name)
      .map((a) => ({ name: str(a.name), id: a.id ? String(a.id) : null })),
    year: str(item.year),
    subtitle: str(item.subtitle),
  };
}

// Chave de playlist do catálogo sem o prefixo VL: o mesmo item
// chega como "PL..." no card e "VLPL..." na página — é a mesma
// playlist, não pode duplicar na biblioteca.
export const playlistKey = (browseId) =>
  str(browseId).replace(/^VL(?=PL|OLAK|RD|UU|LL)/, "");

export function normalizeSavedPlaylist(item) {
  const browseId = item?.browseId || item?.id;
  const title = item?.title || item?.name;
  if (!browseId || !title) return null;
  return {
    type: "playlist",
    browseId: String(browseId),
    title: str(title),
    thumbnail: str(item.thumbnail),
    subtitle: str(item.subtitle),
  };
}

export function normalizeArtist(item) {
  const browseId = item?.browseId || item?.id;
  const title = item?.title || item?.name;
  if (!browseId || !title) return null;
  return {
    type: "artist",
    browseId: String(browseId),
    title: str(title),
    thumbnail: str(item.thumbnail),
    subtitle: str(item.subtitle),
  };
}

// Garante o formato mesmo vindo de backup antigo ou dado corrompido.
export function normalizeLibrary(raw) {
  const lib = emptyLibrary();
  if (!raw || typeof raw !== "object") return lib;
  lib.playlists = arr(raw.playlists)
    .filter((p) => p?.id && p?.name)
    .map((p) => ({
      id: String(p.id),
      name: str(p.name),
      tracks: arr(p.tracks).map(normalizeTrack).filter(Boolean),
      sourceKey: str(p.sourceKey),
      createdAt: Number(p.createdAt) || 0,
      updatedAt: Number(p.updatedAt) || 0,
    }));
  lib.savedPlaylists = arr(raw.savedPlaylists)
    .map((p) => {
      const clean = normalizeSavedPlaylist(p);
      return clean ? { ...clean, addedAt: Number(p.addedAt) || 0 } : null;
    })
    .filter(Boolean);
  lib.albums = arr(raw.albums).map(normalizeAlbum).filter(Boolean)
    .map((a, i) => ({ ...a, addedAt: Number(raw.albums[i]?.addedAt) || 0 }));
  lib.artists = arr(raw.artists).map(normalizeArtist).filter(Boolean)
    .map((a, i) => ({ ...a, addedAt: Number(raw.artists[i]?.addedAt) || 0 }));
  lib.liked = arr(raw.liked).map(normalizeTrack).filter(Boolean)
    .map((t, i) => ({ ...t, likedAt: Number(raw.liked[i]?.likedAt) || 0 }));
  // Sem duplicados por chave.
  const dedupe = (list, key) => {
    const seen = new Set();
    return list.filter((i) => (seen.has(key(i)) ? false : (seen.add(key(i)), true)));
  };
  lib.savedPlaylists = dedupe(lib.savedPlaylists, (p) => playlistKey(p.browseId));
  lib.albums = dedupe(lib.albums, (a) => a.browseId);
  lib.artists = dedupe(lib.artists, (a) => a.browseId);
  lib.liked = dedupe(lib.liked, (t) => t.videoId);
  const blocked = raw.blocked && typeof raw.blocked === "object" ? raw.blocked : {};
  lib.blocked = {
    tracks: dedupe(arr(blocked.tracks).map(normalizeTrack).filter(Boolean)
      .map((t, i) => ({ ...t, blockedAt: Number(blocked.tracks[i]?.blockedAt) || 0 })), (t) => t.videoId),
    albums: dedupe(arr(blocked.albums).map(normalizeAlbum).filter(Boolean)
      .map((a, i) => ({ ...a, blockedAt: Number(blocked.albums[i]?.blockedAt) || 0 })), (a) => a.browseId),
    artists: dedupe(arr(blocked.artists).map(normalizeArtist).filter(Boolean)
      .map((a, i) => ({ ...a, blockedAt: Number(blocked.artists[i]?.blockedAt) || 0 })), (a) => a.browseId),
  };
  return lib;
}

// ---------- Regras de arrastar e soltar ----------
// dragKind: track | album | artist | playlist
// targetKind: library (área geral) | playlist | album | artist | liked
export function canDrop(dragKind, targetKind) {
  const no = (reason) => ({ ok: false, reason });
  const yes = (action) => ({ ok: true, action });
  if (!dragKind || !targetKind) return no("Não dá para soltar aqui.");
  if (targetKind === "album") {
    return no("Álbum salvo não recebe músicas nem artistas dentro dele.");
  }
  if (targetKind === "artist") {
    return no("Artista não recebe itens dentro dele.");
  }
  if (targetKind === "saved-playlist") {
    return no("Playlist salva é um atalho e não recebe itens dentro dela.");
  }
  if (targetKind === "playlist") {
    if (dragKind === "track") return yes("add-to-playlist");
    if (dragKind === "album") return no("Álbum não entra dentro de playlist. Solte na biblioteca para salvar.");
    if (dragKind === "artist") return no("Artista não entra dentro de playlist. Solte na biblioteca para seguir.");
    return no("Playlist não entra dentro de outra playlist.");
  }
  if (targetKind === "liked") {
    if (dragKind === "track") return yes("like");
    if (dragKind === "artist") return no("Artista não entra nas curtidas. Solte na biblioteca para seguir.");
    if (dragKind === "album") return no("Álbum não entra nas curtidas. Solte na biblioteca para salvar.");
    return no("Só músicas vão para as curtidas.");
  }
  if (targetKind === "downloads") {
    // soltar em Baixadas baixa a música.
    if (dragKind === "track") return yes("download");
    return no("Só músicas baixam ao soltar em Baixadas.");
  }
  if (targetKind === "library") {
    // música solta na biblioteca em geral não vai para
    // playlist nenhuma (nem curtidas): só sobre uma playlist
    // específica ou em Baixadas.
    if (dragKind === "track") {
      return no("Solte sobre uma playlist específica ou em Baixadas.");
    }
    if (dragKind === "album") return yes("save-album");
    if (dragKind === "artist") return yes("follow-artist");
    // playlist do catálogo solta na biblioteca vira atalho
    // salvo, igual ao álbum. Playlist local já está lá (dropVerdict
    // barra antes, pelo item.local).
    if (dragKind === "playlist") return yes("save-playlist");
    return no("Não dá para soltar aqui.");
  }
  return no("Não dá para soltar aqui.");
}

// Filtros da biblioteca: só Playlists/Álbuns/Artistas. Sem filtro
// (null) mostra tudo — não existe botão "Tudo" nem "Curtidas" (as
// curtidas são a playlist padrão, fixa no topo da lista). Valores
// antigos ("all"/"liked") viram null na migração.
export const LIBRARY_FILTER_VALUES = ["playlists", "albums", "artists"];
export function normalizeLibraryFilter(filter) {
  return LIBRARY_FILTER_VALUES.includes(filter) ? filter : null;
}
// Clicar no filtro ativo limpa e volta a mostrar tudo.
export function toggleLibraryFilter(current, clicked) {
  const next = normalizeLibraryFilter(clicked);
  return next && next === normalizeLibraryFilter(current) ? null : next;
}

// Payload de arrastar a partir do item agarrado: o tipo do payload é
// sempre o tipo do elemento, nunca o do contêiner (arrastar pelo nome
// do artista dentro de uma linha de música carrega o artista, não a
// faixa). Sem identificação suficiente, retorna null.
export function dragPayloadForItem(item) {
  if (!item || typeof item !== "object") return null;
  if (item.type === "track") {
    return item.videoId ? { kind: "track", item } : null;
  }
  if (item.type === "album" || item.type === "artist" || item.type === "playlist") {
    const browseId = item.browseId || item.id;
    return browseId ? { kind: item.type, item: { ...item, browseId: String(browseId) } } : null;
  }
  return null;
}

// Payload ao agarrar o nome do artista (link dentro de faixa, card,
// herói ou player): artista de verdade, com id próprio.
export function artistDragPayload(artist) {
  const browseId = artist?.browseId || artist?.id;
  const title = str(artist?.title || artist?.name);
  if (!browseId || !title) return null;
  return {
    kind: "artist",
    item: { type: "artist", browseId: String(browseId), title, thumbnail: str(artist.thumbnail) },
  };
}

// Um payload só vale se o tipo declarado bate com o item e ele tem
// identificação: payload de artista carregando uma faixa (ou sem id)
// é rejeitado antes de qualquer ação no drop.
export function isValidDragPayload(payload) {
  if (!payload || !payload.item || payload.item.type !== payload.kind) return false;
  return dragPayloadForItem(payload.item)?.kind === payload.kind;
}

// Veredito completo do drop: valida o payload e depois as regras por
// tipo. Artista/álbum nunca entram em curtidas/playlist.
export function dropVerdict(payload, targetKind) {
  // Playlist criada no aparelho já está na biblioteca: arrastar ela
  // para a área geral não salva atalho duplicado.
  if (payload?.kind === "playlist" && payload.item?.local && targetKind === "library") {
    return { ok: false, reason: "Essa playlist já está na sua biblioteca." };
  }
  if (!isValidDragPayload(payload)) {
    return {
      ok: false,
      reason: payload?.kind === "artist"
        ? "Não dá para seguir este artista: ele veio sem identificação."
        : "Não dá para soltar este item aqui.",
    };
  }
  return canDrop(payload.kind, targetKind);
}

// ---------- CRUD ----------
let seq = 0;
export function createPlaylist(lib, name, tracks = [], now = Date.now(), sourceKey = "") {
  const clean = str(name).trim() || "Nova playlist";
  const playlist = {
    id: `pl-${now.toString(36)}-${(++seq).toString(36)}`,
    name: clean,
    tracks: arr(tracks).map(normalizeTrack).filter(Boolean),
    sourceKey: str(sourceKey),
    createdAt: now,
    updatedAt: now,
  };
  lib.playlists.unshift(playlist);
  return playlist;
}

export function renamePlaylist(lib, id, name, now = Date.now()) {
  const p = lib.playlists.find((x) => x.id === id);
  const clean = str(name).trim();
  if (!p || !clean) return null;
  p.name = clean;
  p.updatedAt = now;
  return p;
}

export function deletePlaylist(lib, id) {
  const before = lib.playlists.length;
  lib.playlists = lib.playlists.filter((p) => p.id !== id);
  return lib.playlists.length !== before;
}

// Retorna "added" | "duplicate" | null
export function addTrackToPlaylist(lib, playlistId, track, now = Date.now()) {
  const p = lib.playlists.find((x) => x.id === playlistId);
  const clean = normalizeTrack(track);
  if (!p || !clean) return null;
  if (p.tracks.some((t) => t.videoId === clean.videoId)) return "duplicate";
  p.tracks.push(clean);
  p.updatedAt = now;
  return "added";
}

export function removeTrackFromPlaylist(lib, playlistId, videoId, now = Date.now()) {
  const p = lib.playlists.find((x) => x.id === playlistId);
  if (!p) return false;
  const before = p.tracks.length;
  p.tracks = p.tracks.filter((t) => t.videoId !== videoId);
  if (p.tracks.length !== before) p.updatedAt = now;
  return p.tracks.length !== before;
}

export function moveTrackInPlaylist(lib, playlistId, from, to, now = Date.now()) {
  const p = lib.playlists.find((x) => x.id === playlistId);
  if (!p || from < 0 || to < 0 || from >= p.tracks.length || to >= p.tracks.length) return false;
  const [item] = p.tracks.splice(from, 1);
  p.tracks.splice(to, 0, item);
  p.updatedAt = now;
  return true;
}

export const isLiked = (lib, videoId) => lib.liked.some((t) => t.videoId === videoId);

// Retorna true se curtiu, false se descurtiu, null se inválido.
export function toggleLiked(lib, track, now = Date.now()) {
  const clean = normalizeTrack(track);
  if (!clean) return null;
  if (isLiked(lib, clean.videoId)) {
    lib.liked = lib.liked.filter((t) => t.videoId !== clean.videoId);
    return false;
  }
  lib.liked.unshift({ ...clean, likedAt: now });
  return true;
}

export const isAlbumSaved = (lib, browseId) =>
  lib.albums.some((a) => a.browseId === browseId);
export const isArtistFollowed = (lib, browseId) =>
  lib.artists.some((a) => a.browseId === browseId);

// Retorna "saved" | "duplicate" | null
export function saveAlbum(lib, item, now = Date.now()) {
  const album = normalizeAlbum(item);
  if (!album) return null;
  if (isAlbumSaved(lib, album.browseId)) return "duplicate";
  lib.albums.unshift({ ...album, addedAt: now });
  return "saved";
}
export const isPlaylistSaved = (lib, browseId) =>
  (lib.savedPlaylists || []).some((p) => playlistKey(p.browseId) === playlistKey(browseId));

// Retorna "saved" | "duplicate" | null. Atalho, sem copiar faixas.
export function savePlaylist(lib, item, now = Date.now()) {
  const playlist = normalizeSavedPlaylist(item);
  if (!playlist) return null;
  if (!lib.savedPlaylists) lib.savedPlaylists = [];
  if (isPlaylistSaved(lib, playlist.browseId)) return "duplicate";
  lib.savedPlaylists.unshift({ ...playlist, addedAt: now });
  return "saved";
}
export function removeSavedPlaylist(lib, browseId) {
  const before = (lib.savedPlaylists || []).length;
  lib.savedPlaylists = (lib.savedPlaylists || [])
    .filter((p) => playlistKey(p.browseId) !== playlistKey(browseId));
  return lib.savedPlaylists.length !== before;
}

export function removeAlbum(lib, browseId) {
  const before = lib.albums.length;
  lib.albums = lib.albums.filter((a) => a.browseId !== browseId);
  return lib.albums.length !== before;
}

export function followArtist(lib, item, now = Date.now()) {
  const artist = normalizeArtist(item);
  if (!artist) return null;
  const existing = lib.artists.find((a) => a.browseId === artist.browseId);
  if (existing) {
    // Já seguido sem foto (ex.: arrastado pelo nome no player): a
    // foto que chegar depois completa a entrada, sem duplicar.
    if (!existing.thumbnail && artist.thumbnail) existing.thumbnail = artist.thumbnail;
    if (!existing.title && artist.title) existing.title = artist.title;
    return "duplicate";
  }
  lib.artists.unshift({ ...artist, addedAt: now });
  return "saved";
}
// Completa a foto (e o nome) de um artista já salvo quando a página/
// cache dele carrega. Retorna true só se algo mudou.
export function updateArtistThumbnail(lib, browseId, thumbnail, title = "") {
  const artist = lib.artists.find((a) => a.browseId === browseId);
  if (!artist) return false;
  // Cabeçalho de outro nome (browse compartilhado entre
  // colaboradores): a foto não é deste artista, não guarda.
  const norm = (v) => str(v).trim().toLowerCase()
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const a = norm(artist.title); const b = norm(title);
  if (a && b && a !== b && !a.includes(b) && !b.includes(a)) return false;
  let changed = false;
  if (thumbnail && !artist.thumbnail) { artist.thumbnail = str(thumbnail); changed = true; }
  if (title && !artist.title) { artist.title = str(title); changed = true; }
  return changed;
}
export function removeArtist(lib, browseId) {
  const before = lib.artists.length;
  lib.artists = lib.artists.filter((a) => a.browseId !== browseId);
  return lib.artists.length !== before;
}

// Capas do mosaico 2×2: as 4 primeiras capas distintas das músicas.
export function mosaicCovers(tracks, limit = 4) {
  const seen = new Set();
  const covers = [];
  for (const t of arr(tracks)) {
    const src = str(t?.thumbnail);
    if (!src || seen.has(src)) continue;
    seen.add(src);
    covers.push(src);
    if (covers.length >= limit) break;
  }
  return covers;
}

// Limpa o meta cru do catálogo para a linha de informações do herói:
// fora contagem ("25 itens"), duração em qualquer formato ("1 hora e
// 33 minutos", "1:33:47", "mais de 1 hora"), tipo ("Playlist"), ano e
// artista já exibidos — a tela mostra uma contagem e uma duração,
// calculadas das faixas. O que sobra (ex.: "Atualizado hoje",
// visualizações) é mantido, sem duplicar.
export function cleanHeroMeta(meta, { year = "", artistNames = [], title = "" } = {}) {
  const drop = new Set(
    [year, title, ...artistNames].map((v) => str(v).trim().toLowerCase()).filter(Boolean));
  const isCount = (p) => /^\d[\d.]*\s*(itens?|faixas?|músicas?|musicas?|songs?|vídeos?|videos?)$/i.test(p);
  const isClock = (p) => /^\d{1,3}:\d{2}(:\d{2})?$/.test(p);
  const isDuration = (p) =>
    /^(mais de\s+|cerca de\s+|aprox\.?\s*)?(\d+\s*(h|hora|horas|min|minuto|minutos|segundo|segundos|s)\b[\s,e]*)+$/i.test(p);
  const isType = (p) => /^(álbum|album|playlist|artista|artist|single|ep|música|musica|song)$/i.test(p);
  const seen = new Set();
  return str(meta).split("•").map((p) => p.trim()).filter((p) => {
    if (!p) return false;
    const key = p.toLowerCase();
    if (seen.has(key) || drop.has(key)) return false;
    if (isCount(p) || isClock(p) || isDuration(p) || isType(p)) return false;
    seen.add(key);
    return true;
  });
}

// Lista unificada para exibição. "Músicas curtidas" é a playlist
// padrão: sempre existe e fica fixa no topo (sem filtro e no filtro
// Playlists; fora de Álbuns/Artistas, que são de outro tipo). O resto
// vem do mais recente para o mais antigo. Sem filtro, mostra tudo.
export function libraryItems(lib, filter = null) {
  const active = normalizeLibraryFilter(filter);
  const items = [];
  if (!active || active === "playlists") {
    items.push({
      kind: "liked", id: "liked", title: "Músicas curtidas",
      subtitle: `Playlist • ${lib.liked.length} ${lib.liked.length === 1 ? "música" : "músicas"}`,
      thumbnail: lib.liked[0]?.thumbnail || "",
      thumbnails: mosaicCovers(lib.liked),
      at: lib.liked[0]?.likedAt || 0, pinned: true,
    });
    for (const p of lib.playlists) {
      items.push({
        kind: "playlist", id: p.id, title: p.name,
        subtitle: `Playlist • ${p.tracks.length} ${p.tracks.length === 1 ? "música" : "músicas"}`,
        thumbnail: p.tracks[0]?.thumbnail || "",
        thumbnails: mosaicCovers(p.tracks),
        at: p.updatedAt || p.createdAt || 0, playlist: p,
      });
    }
    for (const p of lib.savedPlaylists || []) {
      items.push({
        kind: "saved-playlist", id: p.browseId, title: p.title,
        subtitle: "Playlist",
        thumbnail: p.thumbnail, at: p.addedAt || 0, savedPlaylist: p,
      });
    }
  }
  if (!active || active === "albums") {
    for (const a of lib.albums) {
      items.push({
        kind: "album", id: a.browseId, title: a.title,
        subtitle: `Álbum${a.artists?.[0] ? ` • ${a.artists[0].name}` : ""}`,
        thumbnail: a.thumbnail, at: a.addedAt || 0, album: a,
      });
    }
  }
  if (!active || active === "artists") {
    for (const a of lib.artists) {
      items.push({
        kind: "artist", id: a.browseId, title: a.title, subtitle: "Artista",
        thumbnail: a.thumbnail, at: a.addedAt || 0, artist: a,
      });
    }
  }
  return items.sort((a, b) =>
    (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || b.at - a.at);
}

// Busca e ordenação dentro de playlist/curtidas (só exibição; a ordem
// guardada não muda). Modos: original | title | artist | duration.
export function filterTracks(tracks, query) {
  const q = str(query).trim().toLowerCase();
  const list = arr(tracks);
  if (!q) return [...list];
  return list.filter((t) => {
    const hay = [t?.title, ...(arr(t?.artists).map((a) => a?.name)), t?.album?.name]
      .map((v) => str(v).toLowerCase()).join(" ");
    return hay.includes(q);
  });
}

const trackSeconds = (t) => {
  if (Number.isFinite(t?.durationSeconds)) return t.durationSeconds;
  const parts = str(t?.durationText).split(":").map(Number);
  return parts.length && parts.every(Number.isFinite)
    ? parts.reduce((acc, n) => acc * 60 + n, 0)
    : Number.POSITIVE_INFINITY;
};

export function sortTracks(tracks, mode = "original") {
  const list = [...arr(tracks)];
  const byText = (get) => (a, b) =>
    str(get(a)).localeCompare(str(get(b)), "pt-BR", { sensitivity: "base" });
  if (mode === "title") list.sort(byText((t) => t?.title));
  else if (mode === "artist") {
    list.sort((a, b) =>
      byText((t) => t?.artists?.[0]?.name)(a, b) || byText((t) => t?.title)(a, b));
  } else if (mode === "duration") {
    list.sort((a, b) => trackSeconds(a) - trackSeconds(b));
  }
  return list;
}

// ---------- Histórico e estatísticas (locais, dados reais) ----------
export function recordHistory(history, track, now = Date.now(), cap = 60) {
  const clean = normalizeTrack(track);
  if (!clean) return arr(history);
  const list = arr(history).filter((h) => h?.videoId !== clean.videoId);
  list.unshift({ ...clean, playedAt: now });
  return list.slice(0, cap);
}

export const emptyStats = () => ({ seconds: 0, tracks: {}, artists: {} });

export function normalizeStats(raw) {
  const stats = emptyStats();
  if (!raw || typeof raw !== "object") return stats;
  stats.seconds = Math.max(0, Number(raw.seconds) || 0);
  for (const [id, v] of Object.entries(raw.tracks || {})) {
    const track = normalizeTrack(v?.track || v);
    if (track) stats.tracks[id] = { track, plays: Math.max(0, Number(v?.plays) || 0) };
  }
  for (const [name, plays] of Object.entries(raw.artists || {})) {
    stats.artists[name] = Math.max(0, Number(plays) || 0);
  }
  return stats;
}

export function recordPlay(stats, track) {
  const clean = normalizeTrack(track);
  if (!clean) return stats;
  const entry = stats.tracks[clean.videoId] || { track: clean, plays: 0 };
  entry.track = clean;
  entry.plays += 1;
  stats.tracks[clean.videoId] = entry;
  for (const a of clean.artists) {
    stats.artists[a.name] = (stats.artists[a.name] || 0) + 1;
  }
  return stats;
}

export const topTracks = (stats, limit = 10) =>
  Object.values(stats?.tracks || {})
    .sort((a, b) => b.plays - a.plays)
    .slice(0, limit);

export const topArtists = (stats, limit = 10) =>
  Object.entries(stats?.artists || {})
    .map(([name, plays]) => ({ name, plays }))
    .sort((a, b) => b.plays - a.plays)
    .slice(0, limit);

export function formatListeningTime(seconds) {
  const s = Math.max(0, Math.floor(seconds || 0));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const rest = m % 60;
  return rest ? `${h}h ${rest}min` : `${h}h`;
}

// ---------- Timer para dormir ----------
export const SLEEP_OPTIONS = [5, 15, 30, 60];
export function sleepRemainingMs(endAt, now = Date.now()) {
  if (!endAt) return null;
  return Math.max(0, endAt - now);
}
export function formatCountdown(ms) {
  const s = Math.ceil(Math.max(0, ms) / 1000);
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, "0")}`;
}

// ---------- Sugestões locais de busca (sem rede) ----------
export function localSuggestions(query, { recents = [], libraryTitles = [], terms = [] } = {}, limit = 8) {
  const q = str(query).trim().toLowerCase();
  if (!q) return [];
  const seen = new Set();
  const out = [];
  const push = (value, kind) => {
    const text = str(value).trim();
    const key = text.toLowerCase();
    if (!text || key === q || seen.has(key) || !key.includes(q)) return;
    seen.add(key);
    out.push({ text, kind });
  };
  for (const r of recents) push(r, "recent");
  for (const t of libraryTitles) push(t, "library");
  for (const t of terms) push(t, "term");
  return out.slice(0, limit);
}

// ---------- Backup (exportar/importar JSON) ----------
export function exportLibrary(lib, { history = [], stats = null } = {}, now = Date.now()) {
  return {
    app: "muux",
    kind: "biblioteca",
    version: 1,
    exportedAt: new Date(now).toISOString(),
    library: normalizeLibrary(lib),
    history: arr(history).map(normalizeTrack).filter(Boolean),
    stats: stats ? normalizeStats(stats) : emptyStats(),
  };
}

// Mescla o backup na biblioteca atual sem apagar nada; retorna contagens.
export function importLibrary(lib, data) {
  if (!data || typeof data !== "object" || data.app !== "muux" || !data.library) {
    return null;
  }
  const incoming = normalizeLibrary(data.library);
  const counts = { playlists: 0, savedPlaylists: 0, albums: 0, artists: 0, liked: 0 };
  for (const p of incoming.playlists) {
    const existing = lib.playlists.find(
      (x) => x.id === p.id || x.name.toLowerCase() === p.name.toLowerCase());
    if (existing) {
      for (const t of p.tracks) {
        if (addTrackToPlaylist(lib, existing.id, t) === "added") counts.playlists += 0;
      }
    } else {
      lib.playlists.push(p);
      counts.playlists += 1;
    }
  }
  for (const p of incoming.savedPlaylists || []) {
    if (savePlaylist(lib, p) === "saved") counts.savedPlaylists += 1;
  }
  for (const a of incoming.albums) if (saveAlbum(lib, a) === "saved") counts.albums += 1;
  for (const a of incoming.artists) if (followArtist(lib, a) === "saved") counts.artists += 1;
  for (const t of incoming.liked) {
    if (!isLiked(lib, t.videoId)) { lib.liked.push(t); counts.liked += 1; }
  }
  return counts;
}

// ---------- Bloqueados (artista/música/álbum) ----------
// Bloquear some com o item das listas e pula na reprodução. Uma faixa
// também é bloqueada se o álbum ou qualquer artista dela estiver.
const blockedOf = (lib) => lib.blocked || { tracks: [], albums: [], artists: [] };

export function isDirectlyBlocked(lib, item) {
  const b = blockedOf(lib);
  if (!item) return false;
  if (item.type === "track" || item.videoId) {
    return b.tracks.some((t) => t.videoId === item.videoId);
  }
  if (item.type === "album") return b.albums.some((a) => a.browseId === item.browseId);
  if (item.type === "artist") return b.artists.some((a) => a.browseId === item.browseId);
  return false;
}

export function isBlocked(lib, item) {
  const b = blockedOf(lib);
  if (!item) return false;
  if (isDirectlyBlocked(lib, item)) return true;
  const artistIds = new Set(b.artists.map((a) => a.browseId));
  if ((item.artists || []).some((a) => a?.id && artistIds.has(a.id))) return true;
  if (item.album?.id && b.albums.some((a) => a.browseId === item.album.id)) return true;
  return false;
}

export const visibleItems = (lib, items) =>
  (items || []).filter((item) => item && !isBlocked(lib, item));

// item: faixa, álbum ou artista normalizável. Retorna true se bloqueou.
export function blockItem(lib, item, now = Date.now()) {
  if (!lib.blocked) lib.blocked = { tracks: [], albums: [], artists: [] };
  if (item?.type === "track" || item?.videoId) {
    const track = normalizeTrack(item);
    if (!track || isDirectlyBlocked(lib, track)) return false;
    lib.blocked.tracks.unshift({ ...track, blockedAt: now });
    return true;
  }
  if (item?.type === "album") {
    const album = normalizeAlbum(item);
    if (!album || isDirectlyBlocked(lib, album)) return false;
    lib.blocked.albums.unshift({ ...album, blockedAt: now });
    return true;
  }
  if (item?.type === "artist") {
    const artist = normalizeArtist(item);
    if (!artist || isDirectlyBlocked(lib, artist)) return false;
    lib.blocked.artists.unshift({ ...artist, blockedAt: now });
    return true;
  }
  return false;
}

export function unblockItem(lib, kind, id) {
  if (!lib.blocked) return false;
  const key = kind === "track" ? "tracks" : kind === "album" ? "albums" : "artists";
  const idOf = (i) => (kind === "track" ? i.videoId : i.browseId);
  const before = lib.blocked[key].length;
  lib.blocked[key] = lib.blocked[key].filter((i) => idOf(i) !== id);
  return lib.blocked[key].length !== before;
}

// Importação (Spotify/YouTube): mesma origem não duplica — se já
// existe playlist com o mesmo sourceKey, só acrescenta faixas novas.
// Devolve "created" | "exists".
export function upsertImportedPlaylist(lib, name, tracks, sourceKey, now = Date.now()) {
  const existing = sourceKey
    ? lib.playlists.find((p) => p.sourceKey === sourceKey) : null;
  if (!existing) {
    createPlaylist(lib, name, tracks, now, sourceKey);
    return "created";
  }
  for (const track of arr(tracks)) addTrackToPlaylist(lib, existing.id, track, now);
  return "exists";
}
