// Parser defensivo dos renderers do InnerTube (mesmos endpoints que a
// ytmusicapi usa). Campo faltante nunca quebra a tela: vira texto vazio,
// lista vazia ou item descartado.
//
// Contrato de dados — item normalizado:
//   { type: "track"|"album"|"artist"|"playlist"|"category"|"browse",
//     title, subtitle,
//     artists: [{ name, id }],        // id é o browseId UC ou null
//     album: { name, id } | null,     // id é o browseId MPRE... ou null
//     durationText,                   // "3:32" ou ""
//     durationSeconds: number | null, // 212 ou null
//     thumbnail,
//     videoId?, browseId?, playlistId?, year?, explicit? }
//
// `artists` é preenchido sempre que o artista existir nos dados, mesmo sem
// endpoint UC: muitos runs de artista vêm como texto puro no subtítulo
// (ex.: "Música • Legião Urbana • Tempo Perdido • 3:32"). Antes só runs com
// browseId UC eram aceitos e a interface acabava exibindo o subtítulo bruto
// ("Música • 3:32") no lugar do artista.
//
// Cabeçalho (parseHeader):
//   { title, subtitle, description, thumbnail, wideThumbnail, audience,
//     artists: [{ name, id }], year, meta }
//   audience é o texto de audiência do artista como a API manda
//   ("24,1 mi ouvintes mensais" ou "114 mil inscritos"), "" sem dado.
//   wideThumbnail é a foto larga do artista (cabeçalho imersivo/visual,
//   quando a resposta traz uma além do avatar quadrado), "" sem ela.
//   year é string ("" quando desconhecido) e meta é texto curto de apoio
//   (contagem de faixas, duração total etc., "" quando não houver).
//
// Seções: { title, items, continuation?, moreBrowse? } — continuation é o
// token p/ próxima página e moreBrowse {browseId, params} é o botão
// "ver tudo" da prateleira (ex.: discografia do artista), quando existem.

export function textOf(node) {
  if (!node) return "";
  if (typeof node === "string") return node;
  if (node.simpleText) return node.simpleText;
  if (Array.isArray(node.runs)) return node.runs.map((r) => r?.text || "").join("");
  return "";
}

function runsOf(node) {
  return Array.isArray(node?.runs) ? node.runs : [];
}

function bestThumbnail(node) {
  const all = [];
  const visit = (value, depth) => {
    if (!value || depth > 8) return;
    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1);
      return;
    }
    if (typeof value !== "object") return;
    if (Array.isArray(value.thumbnails)) {
      for (const thumb of value.thumbnails) {
        const width = thumb?.width || 0;
        if (thumb?.url) {
          all.push({ url: thumb.url, width, height: thumb?.height || 0 });
        }
      }
    }
    for (const [key, child] of Object.entries(value)) {
      if (key === "thumbnails") continue;
      if (child && typeof child === "object") visit(child, depth + 1);
    }
  };
  visit(node, 0);
  if (!all.length) return { url: "", width: 0, height: 0 };
  // Capa é quadrada: entre a quadrada e a larga do vídeo (16:9,
  // mais larga), a quadrada vence — a larga vinha com barras nas
  // laterais. Sem quadrada, vale a maior largura (foto de artista).
  const square = all.filter((t) => t.height > 0 &&
    Math.abs(t.width / t.height - 1) <= 0.12);
  const pool = square.length ? square : all;
  pool.sort((a, b) => b.width - a.width);
  return pool[0];
}

export function thumbnailOf(node) {
  return bestThumbnail(node).url;
}

function endpointOf(node) {
  if (!node || typeof node !== "object") return null;
  if (node.navigationEndpoint) return node.navigationEndpoint;
  // Categorias (momentos/gêneros) usam clickCommand; episódios de
  // podcast usam onTap. Os dois guardam o mesmo formato de endpoint.
  if (node.clickCommand) return node.clickCommand;
  if (node.onTap) return node.onTap;
  // Botão de play sobre a capa costuma guardar o watchEndpoint da faixa.
  const overlay = (node.thumbnailOverlay || node.overlay)
    ?.musicItemThumbnailOverlayRenderer;
  const playNav =
    overlay?.content?.musicPlayButtonRenderer?.playNavigationEndpoint;
  if (playNav) return playNav;
  return null;
}

function browseInfo(endpoint) {
  const browse = endpoint?.browseEndpoint;
  if (!browse?.browseId) return null;
  return {
    id: browse.browseId,
    params: browse.params || "",
    pageType:
      browse.browseEndpointContextSupportedConfigs
        ?.browseEndpointContextMusicConfig?.pageType || "",
  };
}

function classify(endpoint) {
  if (!endpoint) return { type: "unknown" };
  const watch = endpoint.watchEndpoint;
  if (watch?.videoId) {
    const videoType = watch.watchEndpointMusicSupportedConfigs
      ?.watchEndpointMusicConfig?.musicVideoType || "";
    const kind = {
      type: videoType.includes("PODCAST_EPISODE") ? "episode" : "track",
      videoId: watch.videoId,
    };
    if (watch.playlistId) kind.playlistId = watch.playlistId;
    if (videoType) kind.videoType = videoType;
    return kind;
  }
  const browse = browseInfo(endpoint);
  if (browse) {
    const { id, pageType } = browse;
    if (id.startsWith("MPSP") || pageType.includes("PODCAST_SHOW")) return { type: "podcast", browseId: id, params: browse.params };
    if (id.startsWith("MPED")) return { type: "episode", browseId: id, videoId: id.slice(4) };
    if (pageType.includes("ALBUM") || id.startsWith("MPRE")) return { type: "album", browseId: id };
    if (pageType.includes("ARTIST") || id.startsWith("UC")) return { type: "artist", browseId: id };
    if (pageType.includes("PLAYLIST") || id.startsWith("VL") || id.startsWith("PL") || id.startsWith("OLAK"))
      return { type: "playlist", browseId: id };
    if (id.startsWith("FEmusic_moods_and_genres") || id.startsWith("FEmusic_mood") || id.startsWith("FEmusic_genre"))
      return { type: "category", browseId: id, params: browse.params };
    if (id.startsWith("MPAD")) return { type: "discography", browseId: id, params: browse.params };
    return { type: "browse", browseId: id, params: browse.params };
  }
  return { type: "unknown" };
}

// ---------------------------------------------------------------------------
// Duração, ano e rótulos do subtítulo
// ---------------------------------------------------------------------------

const DURATION_RE = /^\d{1,3}:\d{2}(:\d{2})?$/;
const YEAR_RE = /^(19|20)\d{2}$/;

// "3:32" -> 212, "1:02:03" -> 3723, qualquer outra coisa -> null.
export function parseDurationSeconds(text) {
  const clean = String(text || "").trim();
  if (!DURATION_RE.test(clean)) return null;
  const parts = clean.split(":").map(Number);
  if (parts.some((n) => !Number.isFinite(n))) return null;
  return parts.reduce((total, part) => total * 60 + part, 0);
}

function normalizeLabel(text) {
  return String(text || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "");
}

// Rótulos de tipo que abrem o subtítulo e nunca são artista/álbum.
const TYPE_LABELS = new Set([
  "musica", "musicas", "song", "songs", "faixa", "track",
  "album", "albuns", "single", "ep", "playlist", "playlists",
  "artista", "artists", "artist", "video", "videos", "clipe",
  "categoria", "category", "podcast", "episodio", "episode",
  "youtube music",
]);

// Segmentos de contagem/estatística: "1,2 mi de visualizações",
// "50 músicas", "1,23 mi de inscritos", "Tocou 202 mi vezes",
// "554 mil marcações Gostei", "ouvintes mensais" etc. (formatos reais
// vistos na busca e na fila do InnerTube).
const NOISE_RE =
  /(\bvisualiza|\bviews?\b|\binscrit|\bsubscribers?\b|\bouvintes\b|\blisteners\b|\bmusicas?\b|\bsongs?\b|\bfaixas?\b|\btracks?\b|\bepisodios?\b|\bepisodes?\b|\bcurtidas?\b|\blikes?\b|\bhoras?\b|\bhours?\b|\bminutos?\b|\bminutes?\b|\btocou\b|\bvezes\b|\bmarcac|\bgostei\b|\breproduc|\bplays?\b|\bstreams?\b)/;

function isNoiseSegment(text) {
  const clean = text.trim();
  if (!clean) return true;
  if (DURATION_RE.test(clean) || YEAR_RE.test(clean)) return true;
  const normalized = normalizeLabel(clean);
  if (TYPE_LABELS.has(normalized)) return true;
  // Contagem é número + palavra de estatística, em qualquer posição
  // ("50 músicas", "Tocou 202 mi vezes"). Nome de artista/álbum com
  // número mas sem palavra de estatística ("3 Doors Down") passa.
  if (/\d/.test(normalized) && NOISE_RE.test(normalized)) return true;
  if (/^(ouvintes|monthly listeners)/.test(normalized)) return true;
  return false;
}

// ---------------------------------------------------------------------------
// Segmentos do subtítulo/byline
// ---------------------------------------------------------------------------
//
// Um byline é uma lista de runs; os separadores "•" dividem em segmentos
// (tipo, artista, álbum, ano, duração...). Cada segmento guarda as partes
// (runs) que o compõem, porque é a fronteira entre runs que distingue
// vários artistas ("A" ", " "B" " & " "C") de um nome único com vírgula
// ou "&" dentro de um run só ("Earth, Wind & Fire", "Simon & Garfunkel").

function segmentsFromRuns(runs) {
  const segments = [[]];
  for (const run of runs || []) {
    const text = run?.text || "";
    if (!text) continue;
    const pieces = text.split(/([•·])/);
    for (const piece of pieces) {
      if (piece === "•" || piece === "·") {
        segments.push([]);
      } else if (piece) {
        segments[segments.length - 1].push({
          text: piece,
          browse: browseInfo(run.navigationEndpoint),
        });
      }
    }
  }
  return segments
    .map((parts) => ({
      parts,
      text: parts.map((p) => p.text).join("").trim(),
    }))
    .filter((segment) => segment.text);
}

// Fonte de texto simples (simpleText) tratada como um run único.
function segmentsFromNode(node) {
  const runs = runsOf(node);
  if (runs.length) return segmentsFromRuns(runs);
  const text = textOf(node);
  return text ? segmentsFromRuns([{ text }]) : [];
}

const ARTIST_SEPARATOR_RE = /^\s*(,|&|\+|×|x|e|com|feat\.?|ft\.?|featuring)\s*$/i;

// Nomes de artista dentro de um segmento, respeitando fronteiras de run e
// endpoints UC. Sem endpoint, o id fica null (nunca descarta o artista).
function artistsFromSegment(segment) {
  const artists = [];
  let current = null;
  const flush = () => {
    if (current && current.name.trim()) {
      artists.push({ name: current.name.trim(), id: current.id || null });
    }
    current = null;
  };
  for (const part of segment.parts) {
    const text = part.text;
    if (ARTIST_SEPARATOR_RE.test(text)) {
      flush();
      continue;
    }
    // Run que termina em vírgula ("Artista A,") também separa do próximo.
    const endsWithComma = /,\s*$/.test(text) && segment.parts.length > 1;
    const clean = endsWithComma ? text.replace(/,\s*$/, "") : text;
    if (!current) current = { name: "", id: null };
    current.name += clean;
    if (part.browse && (part.browse.id.startsWith("UC") || part.browse.pageType.includes("ARTIST"))) {
      current.id = part.browse.id;
    }
    if (endsWithComma) flush();
  }
  flush();
  return artists.filter((a) => !isNoiseSegment(a.name));
}

function albumFromSegment(segment) {
  const withEndpoint = segment.parts.find(
    (p) => p.browse && (p.browse.id.startsWith("MPRE") || p.browse.pageType.includes("ALBUM")),
  );
  if (withEndpoint) return { name: withEndpoint.text.trim(), id: withEndpoint.browse.id };
  return segment.text ? { name: segment.text, id: null } : null;
}

function segmentHasArtistEndpoint(segment) {
  return segment.parts.some(
    (p) => p.browse && (p.browse.id.startsWith("UC") || p.browse.pageType.includes("ARTIST")),
  );
}

function segmentHasAlbumEndpoint(segment) {
  return segment.parts.some(
    (p) => p.browse && (p.browse.id.startsWith("MPRE") || p.browse.pageType.includes("ALBUM")),
  );
}

function dedupeArtists(artists) {
  const byName = new Map();
  for (const artist of artists || []) {
    const name = String(artist?.name || "").trim();
    if (!name || isNoiseSegment(name)) continue;
    const key = normalizeLabel(name);
    const existing = byName.get(key);
    if (!existing) {
      byName.set(key, { name, id: artist.id || null });
    } else if (!existing.id && artist.id) {
      existing.id = artist.id;
    }
  }
  return [...byName.values()];
}

// Extrai artistas/álbum/ano de um conjunto de fontes, conforme o tipo do
// item. Fontes: [{ node, role }] com role em
// "subtitle" | "byline" | "strapline" | "artistColumn" | "albumColumn".
// - byline/strapline/artistColumn: todo segmento útil é artista.
// - albumColumn: o segmento útil é o álbum.
// - subtitle: depende do tipo (ver abaixo).
function extractCredits(sources, type) {
  let artists = [];
  let album = null;
  let year = "";
  const subtitleSegments = [];
  const albumColumnSegments = [];

  const takeYearAndFilter = (segments) =>
    segments.filter((segment) => {
      if (YEAR_RE.test(segment.text)) {
        if (!year) year = segment.text;
        return false;
      }
      return !isNoiseSegment(segment.text);
    });

  for (const source of sources || []) {
    if (!source?.node) continue;
    const segments = takeYearAndFilter(segmentsFromNode(source.node));
    if (source.role === "subtitle") {
      subtitleSegments.push(...segments);
    } else if (source.role === "albumColumn") {
      // Adiado: na busca a 3ª coluna é a contagem de execuções
      // ("Tocou 202 mi vezes"), não o álbum; o álbum do subtítulo
      // (com endpoint MPRE) tem prioridade sobre esta coluna.
      albumColumnSegments.push(...segments);
    } else {
      // byline, strapline, artistColumn
      for (const segment of segments) {
        if (segmentHasAlbumEndpoint(segment) && !segmentHasArtistEndpoint(segment)) {
          if (!album) album = albumFromSegment(segment);
        } else {
          artists.push(...artistsFromSegment(segment));
        }
      }
    }
  }

  // Subtítulo: segmentos úteis em ordem. Com endpoints, UC é artista e
  // MPRE é álbum onde quer que apareçam. Sem endpoint, vale a posição:
  // faixa -> [artista, álbum]; álbum/single/playlist -> [artista/criador];
  // artista/categoria -> nada (o artista é o próprio item, tratado fora).
  let position = 0;
  for (const segment of subtitleSegments) {
    if (segmentHasArtistEndpoint(segment)) {
      artists.push(...artistsFromSegment(segment));
      continue;
    }
    if (segmentHasAlbumEndpoint(segment)) {
      if (!album) album = albumFromSegment(segment);
      continue;
    }
    if (type === "track") {
      if (!artists.length && position === 0) {
        artists.push(...artistsFromSegment(segment));
      } else if (!album) {
        // Se o artista já veio do byline/strapline, o primeiro segmento
        // útil do subtítulo que não é o próprio artista é o álbum.
        const isKnownArtist = artists.some(
          (a) => normalizeLabel(a.name) === normalizeLabel(segment.text),
        );
        if (!isKnownArtist) album = albumFromSegment(segment);
      }
    } else if (type === "album" || type === "playlist") {
      if (!artists.length && position === 0) {
        artists.push(...artistsFromSegment(segment));
      }
    }
    position += 1;
  }

  if (!album && albumColumnSegments.length) {
    album = albumFromSegment(albumColumnSegments[0]);
  }

  return { artists: dedupeArtists(artists), album, year };
}

// Selo de conteúdo explícito (badges/subtitleBadges).
function hasExplicitBadge(item) {
  let found = false;
  const visit = (node, depth) => {
    if (found || !node || depth > 6) return;
    if (Array.isArray(node)) {
      for (const child of node) visit(child, depth + 1);
      return;
    }
    if (typeof node !== "object") return;
    const iconType = node.icon?.iconType || node.iconType || "";
    if (String(iconType).includes("EXPLICIT")) {
      found = true;
      return;
    }
    for (const [key, child] of Object.entries(node)) {
      if (key === "badges" || key === "subtitleBadges" || depth > 0) {
        if (child && typeof child === "object") visit(child, depth + 1);
      }
    }
  };
  visit(item?.badges, 0);
  visit(item?.subtitleBadges, 0);
  return found;
}

// ---------------------------------------------------------------------------
// Renderers de item
// ---------------------------------------------------------------------------
//
// Cada parser devolve os campos brutos + `sources` (para extractCredits) e
// `endpoint`; parseItem classifica, extrai créditos e monta o item final.

function parseResponsiveItem(item) {
  const columns = item.flexColumns || [];
  const columnText = (index) =>
    columns[index]?.musicResponsiveListItemFlexColumnRenderer?.text;
  const titleNode = columnText(0);
  const subtitleNode = columnText(1);
  const titleRuns = runsOf(titleNode);
  const endpoint =
    endpointOf(item) || titleRuns[0]?.navigationEndpoint || null;
  const fixed = (item.fixedColumns || [])
    .map((c) => textOf(c?.musicResponsiveListItemFixedColumnRenderer?.text))
    .filter(Boolean);
  const subtitle = textOf(subtitleNode);
  const duration =
    fixed.find((t) => DURATION_RE.test(t.trim())) ||
    subtitle.split("•").map((s) => s.trim()).find((t) => DURATION_RE.test(t)) ||
    "";
  // Em páginas de playlist/álbum as colunas extras são artista e álbum
  // separados (título | artista | álbum); na busca, a 2ª coluna é o
  // subtítulo completo ("Música • Artista • Álbum • 3:32").
  const sources = [{ node: subtitleNode, role: "subtitle" }];
  if (columnText(2)) sources.push({ node: columnText(2), role: "albumColumn" });
  if (item.straplineTextOne) sources.push({ node: item.straplineTextOne, role: "strapline" });
  return {
    title: textOf(titleNode),
    subtitle,
    sources,
    durationText: duration,
    thumbnail: thumbnailOf(item.thumbnail),
    endpoint,
    explicit: hasExplicitBadge(item),
  };
}

function parseTwoRowItem(item) {
  const subtitle = textOf(item.subtitle);
  const duration =
    subtitle.split("•").map((s) => s.trim()).find((t) => DURATION_RE.test(t)) || "";
  return {
    title: textOf(item.title),
    subtitle,
    sources: [
      { node: item.straplineTextOne, role: "strapline" },
      { node: item.subtitle, role: "subtitle" },
    ],
    durationText: duration,
    thumbnail: thumbnailOf(item.thumbnailRenderer || item.thumbnail),
    endpoint: endpointOf(item),
    explicit: hasExplicitBadge(item),
  };
}

function parseQueueItem(item) {
  const titleRuns = runsOf(item.title);
  const endpoint =
    item.navigationEndpoint ||
    titleRuns[0]?.navigationEndpoint ||
    (item.videoId ? { watchEndpoint: { videoId: item.videoId } } : null);
  const bylineNode = item.longBylineText || item.shortBylineText;
  return {
    title: textOf(item.title),
    subtitle: textOf(bylineNode),
    sources: [
      { node: item.longBylineText, role: "byline" },
      // shortByline só entra se o longByline não trouxer artista; a
      // deduplicação por nome evita repetir quando os dois existem.
      { node: item.shortBylineText, role: "byline" },
    ],
    durationText: textOf(item.lengthText),
    thumbnail: thumbnailOf(item.thumbnail),
    endpoint,
    explicit: hasExplicitBadge(item),
  };
}

function parseCompactItem(item) {
  const endpoint =
    item.navigationEndpoint ||
    (item.videoId ? { watchEndpoint: { videoId: item.videoId } } : null);
  return {
    title: textOf(item.title),
    subtitle: textOf(item.shortBylineText) || textOf(item.longBylineText),
    sources: [
      { node: item.longBylineText, role: "byline" },
      { node: item.shortBylineText, role: "byline" },
    ],
    durationText: textOf(item.lengthText),
    thumbnail: thumbnailOf(item.thumbnail),
    endpoint,
    explicit: hasExplicitBadge(item),
  };
}

const ITEM_PARSERS = {
  musicResponsiveListItemRenderer: parseResponsiveItem,
  musicTwoRowItemRenderer: parseTwoRowItem,
  playlistPanelVideoRenderer: parseQueueItem,
  compactVideoRenderer: parseCompactItem,
  videoRenderer: parseCompactItem,
  musicMultiRowListItemRenderer: (item) => ({
    title: textOf(item.title),
    subtitle: textOf(item.subtitle),
    sources: [
      { node: item.straplineTextOne, role: "strapline" },
      { node: item.subtitle, role: "subtitle" },
    ],
    durationText: textOf(
      item.playbackProgress?.musicPlaybackProgressRenderer?.durationText),
    thumbnail: thumbnailOf(item.thumbnail),
    endpoint: endpointOf(item),
    explicit: hasExplicitBadge(item),
  }),
  // Resultado principal da busca ("Top resultados" do Metrolist):
  // o item mora no cabeçalho da prateleira, não nos conteúdos.
  musicCardShelfRenderer: (item) => ({
    title: textOf(item.title),
    subtitle: textOf(item.subtitle),
    sources: [{ node: item.subtitle, role: "subtitle" }],
    durationText: "",
    thumbnail: thumbnailOf(item.thumbnail),
    endpoint: endpointOf(item) ||
      endpointOf(item.header?.musicCardShelfHeaderBasicRenderer) ||
      (item.title?.runs || []).map((r) => r.navigationEndpoint).find(Boolean) ||
      (item.subtitle?.runs || []).map((r) => r.navigationEndpoint).find(Boolean) ||
      null,
    explicit: hasExplicitBadge(item),
  }),
  musicNavigationButtonRenderer: (item) => ({
    title: textOf(item.buttonText),
    subtitle: "",
    sources: [],
    durationText: "",
    thumbnail: "",
    endpoint: endpointOf(item),
    explicit: false,
    // Cor da faixa lateral da categoria, como o catálogo manda
    // (ARGB); a interface usa só como detalhe do cartão.
    color: item.solid?.leftStripeColor
      ? "#" + (item.solid.leftStripeColor >>> 0).toString(16).padStart(8, "0").slice(2)
      : "",
  }),
};

export function parseItem(wrapper) {
  if (!wrapper || typeof wrapper !== "object") return null;
  // A fila às vezes embrulha o item num wrapper com primaryRenderer.
  const inner =
    wrapper.playlistPanelVideoWrapperRenderer?.primaryRenderer || wrapper;
  const key = Object.keys(inner).find((k) => ITEM_PARSERS[k]);
  if (!key) return null;
  let parsed;
  try {
    parsed = ITEM_PARSERS[key](inner[key] || {});
  } catch {
    return null;
  }
  if (!parsed.title) return null;
  const kind = classify(parsed.endpoint);
  if (kind.type === "unknown") return null;

  const credits = extractCredits(parsed.sources, kind.type);
  let { artists, album } = credits;
  // O item de artista é o próprio artista.
  if (kind.type === "artist" && !artists.length) {
    artists = [{ name: parsed.title, id: kind.browseId || null }];
  }
  // Álbum/playlist não apontam para si mesmos como "álbum da faixa".
  if (kind.type !== "track" && album && album.id && album.id === kind.browseId) {
    album = null;
  }

  const item = {
    type: kind.type,
    title: parsed.title,
    subtitle: parsed.subtitle || "",
    artists,
    album: album || null,
    durationText: parsed.durationText || "",
    durationSeconds: parseDurationSeconds(parsed.durationText),
    thumbnail: parsed.thumbnail || "",
  };
  if (kind.videoId) item.videoId = kind.videoId;
  if (kind.browseId) item.browseId = kind.browseId;
  if (kind.params) item.params = kind.params;
  if (parsed.color) item.color = parsed.color;
  if (kind.playlistId) item.playlistId = kind.playlistId;
  if (kind.videoType) item.videoType = kind.videoType;
  if (credits.year) item.year = credits.year;
  if (parsed.explicit) item.explicit = true;
  return item;
}

// ---------------------------------------------------------------------------
// Seções
// ---------------------------------------------------------------------------

function shelfTitle(shelf) {
  return (
    textOf(shelf.header?.musicCarouselShelfBasicHeaderRenderer?.title) ||
    textOf(shelf.header?.musicShelfHeaderRenderer?.title) ||
    textOf(shelf.header?.gridHeaderRenderer?.title) ||
    textOf(shelf.title) ||
    ""
  );
}

const SHELF_KEYS = [
  "musicCarouselShelfRenderer",
  "musicShelfRenderer",
  "musicPlaylistShelfRenderer",
  "gridRenderer",
  "musicCardShelfRenderer",
];

// Token de continuação e botão "ver tudo" de uma prateleira, quando vêm.
export function shelfContinuation(shelf) {
  const fromList = shelf?.continuations?.[0]?.nextContinuationData?.continuation;
  if (fromList) return fromList;
  for (const content of shelf?.contents || shelf?.items || []) {
    const token =
      content?.continuationItemRenderer?.continuationEndpoint
        ?.continuationCommand?.token;
    if (token) return token;
  }
  return null;
}
export function shelfMoreBrowse(shelf) {
  const endpoint =
    shelf?.header?.musicCarouselShelfBasicHeaderRenderer?.moreContentButton
      ?.buttonRenderer?.navigationEndpoint?.browseEndpoint ||
    shelf?.header?.musicShelfHeaderRenderer?.moreContentButton
      ?.buttonRenderer?.navigationEndpoint?.browseEndpoint ||
    shelf?.moreContentButton?.buttonRenderer?.navigationEndpoint
      ?.browseEndpoint;
  if (!endpoint?.browseId) return null;
  return { browseId: endpoint.browseId, params: endpoint.params || "" };
}

const LOOSE_SECTION_TITLES = {
  track: "Músicas", album: "Álbuns", artist: "Artistas", playlist: "Playlists",
  podcast: "Podcasts", episode: "Episódios", category: "Momentos e gêneros",
};

// Coleta seções {title, items} de qualquer resposta browse/search/next.
// Além das prateleiras, a busca "Tudo" devolve os resultados soltos em
// itemSectionRenderer (um item por seção): eles são agrupados por tipo
// (Músicas/Álbuns/Artistas/Playlists), sem duplicar o que já veio numa
// prateleira. A ordem de relevância da API é preservada em _pos
// (posição em que a prateleira/item apareceu na resposta): é ela que
// ordena as seções da busca (orderSearchSections). Antes os
// soltos eram agrupados numa ordem fixa com Podcasts/Episódios
// primeiro — buscar "liame" abria com episódios de podcast.
export function collectSections(json) {
  const sections = [];
  const seenShelves = new Set();
  const loose = [];
  let pos = 0;
  const visit = (node, depth) => {
    if (!node || depth > 14) return;
    if (Array.isArray(node)) {
      for (const child of node) visit(child, depth + 1);
      return;
    }
    if (typeof node !== "object") return;
    for (const key of SHELF_KEYS) {
      const shelf = node[key];
      const contents = shelf?.contents || shelf?.items ||
        (key === "musicCardShelfRenderer" ? [] : null);
      if (shelf && Array.isArray(contents) && !seenShelves.has(shelf)) {
        seenShelves.add(shelf);
        const items = contents.map(parseItem).filter(Boolean);
        if (key === "musicCardShelfRenderer") {
          const top = parseItem(node);
          if (top && !items.some((i) =>
            (i.videoId && i.videoId === top.videoId) ||
            (i.browseId && i.browseId === top.browseId))) {
            items.unshift(top);
          }
        }
        if (items.length) {
          const dominant = items.find((i) => LOOSE_SECTION_TITLES[i.type])?.type;
          const section = { title: key === "musicCardShelfRenderer" ? "Top resultados" : shelfTitle(shelf) || LOOSE_SECTION_TITLES[dominant] || "Músicas", items, _pos: pos++ };
          const continuation = shelfContinuation(shelf);
          if (continuation) section.continuation = continuation;
          const moreBrowse = shelfMoreBrowse(shelf);
          if (moreBrowse) section.moreBrowse = moreBrowse;
          sections.push(section);
        }
      }
    }
    const itemSection = node.itemSectionRenderer;
    if (itemSection && Array.isArray(itemSection.contents)) {
      for (const content of itemSection.contents) {
        const item = parseItem(content);
        if (item && LOOSE_SECTION_TITLES[item.type]) loose.push({ item, pos: pos++ });
      }
    }
    for (const child of Object.values(node)) {
      if (child && typeof child === "object") visit(child, depth + 1);
    }
  };
  visit(json, 0);
  if (loose.length) {
    const seen = new Set(
      sections.flatMap((s) => s.items.map((i) => i.videoId || i.browseId || i.title)),
    );
    const byType = new Map();
    for (const { item, pos: itemPos } of loose) {
      const id = item.videoId || item.browseId || item.title;
      if (seen.has(id)) continue;
      seen.add(id);
      if (!byType.has(item.type)) byType.set(item.type, { items: [], pos: itemPos });
      byType.get(item.type).items.push(item);
    }
    // Grupos na ordem em que o tipo apareceu na resposta (relevância
    // da API), nunca numa ordem fixa.
    for (const [type, group] of byType) {
      sections.push({ title: LOOSE_SECTION_TITLES[type], items: group.items, _pos: group.pos });
    }
  }
  return sections;
}

// Token da próxima página de seções (a home vem paginada: a
// primeira resposta traz só 2-3 prateleiras e o restante fica
// atrás deste token, em sectionListRenderer/sectionListContinuation).
export function collectPageContinuation(json) {
  let token = null;
  const visit = (node, depth) => {
    if (!node || token || depth > 14) return;
    if (Array.isArray(node)) {
      for (const child of node) visit(child, depth + 1);
      return;
    }
    if (typeof node !== "object") return;
    for (const key of ["sectionListRenderer", "sectionListContinuation"]) {
      const list = node[key];
      const found = list?.continuations?.[0]?.nextContinuationData?.continuation;
      if (found) { token = found; return; }
    }
    for (const child of Object.values(node)) visit(child, depth + 1);
  };
  visit(json, 0);
  return token;
}

// Itens de uma página de continuação (continuationContents).
export function collectContinuation(json) {
  const sections = collectSections(json);
  const items = sections.flatMap((s) => s.items);
  const continuation =
    sections.find((s) => s.continuation)?.continuation || null;
  return { items, continuation };
}

export function collectItems(json) {
  const items = [];
  const seen = new Set();
  for (const section of collectSections(json)) {
    for (const item of section.items) {
      const id = item.videoId || item.browseId || item.title;
      if (!seen.has(id)) {
        seen.add(id);
        items.push(item);
      }
    }
  }
  return items;
}

// ---------------------------------------------------------------------------
// Cabeçalho de artista/álbum/playlist
// ---------------------------------------------------------------------------

export function parseHeader(json) {
  const candidates = [];
  const priority = {
    musicResponsiveHeaderRenderer: 0,
    musicDetailHeaderRenderer: 1,
    musicImmersiveHeaderRenderer: 2,
    musicVisualHeaderRenderer: 3,
    musicHeaderRenderer: 4,
  };
  const visit = (node, depth) => {
    if (!node || depth > 12) return;
    if (Array.isArray(node)) {
      for (const child of node) visit(child, depth + 1);
      return;
    }
    if (typeof node !== "object") return;
    for (const [key, value] of Object.entries(node)) {
      if (key in priority && value && typeof value === "object" && value.title) {
        const title = textOf(value.title);
        if (!title) continue;
        const subtitleText = textOf(value.subtitle);
        const straplineText = textOf(value.straplineTextOne);
        const secondSubtitleText = textOf(value.secondSubtitle);
        // O rótulo do subtítulo diz o tipo do cabeçalho e, portanto, como
        // ler os segmentos seguintes ("Álbum • Artista • 1986").
        const label = normalizeLabel(subtitleText.split("•")[0] || "");
        const headerType =
          label === "album" || label === "single" || label === "ep"
            ? "album"
            : label === "playlist"
              ? "playlist"
              : label === "artista" || label === "artist" ||
                  key === "musicImmersiveHeaderRenderer" ||
                  key === "musicVisualHeaderRenderer"
                ? "artist"
                : "album";
        const credits = extractCredits(
          [
            { node: value.straplineTextOne, role: "strapline" },
            { node: value.subtitle, role: "subtitle" },
            { node: value.secondSubtitle, role: "subtitle" },
          ],
          headerType,
        );
        let artists = credits.artists;
        if (headerType === "artist" && !artists.length) {
          artists = [{ name: title, id: null }];
        }
        // meta: secondSubtitle quando existe; senão, os segmentos de
        // contagem/ano do subtítulo ("1986", "50 músicas").
        let meta = secondSubtitleText;
        if (!meta) {
          meta = subtitleText
            .split("•")
            .map((s) => s.trim())
            .filter((s) => s && (YEAR_RE.test(s) || isNoiseSegment(s)) && !TYPE_LABELS.has(normalizeLabel(s)))
            .join(" • ");
        }
        // Foto do cabeçalho: campo thumbnail primeiro; vazio ou
        // ausente, procura nos demais campos do renderer
        // (foregroundThumbnail etc.) em vez de ficar sem foto.
        let thumb = bestThumbnail(value.thumbnail);
        if (!thumb.url) thumb = bestThumbnail(value);
        candidates.push({
          title,
          subtitle: subtitleText || straplineText,
          description: textOf(value.description),
          // Audiência do artista: monthlyListenerCount ("24,1 mi
          // ouvintes mensais") quando existe; senão o texto longo de
          // inscritos do botão de inscrição ("114 mil inscritos").
          audience:
            textOf(value.monthlyListenerCount) ||
            textOf(value.subscriptionButton?.subscribeButtonRenderer?.longSubscriberCountText),
          thumbnail: thumb.url,
          artists,
          year: credits.year || "",
          meta,
          _priority: priority[key],
          _renderer: key,
          _thumbWidth: thumb.width,
          _thumbHeight: thumb.height,
          _audienceMonthly: Boolean(textOf(value.monthlyListenerCount)),
        });
      }
    }
    for (const child of Object.values(node)) {
      if (child && typeof child === "object") visit(child, depth + 1);
    }
  };
  visit(json, 0);
  candidates.sort((a, b) => a._priority - b._priority);
  const best = candidates[0];
  if (!best) return null;
  // A resposta do artista pode trazer dois cabeçalhos: o responsivo
  // (avatar quadrado, descrição, audiência) e o imersivo/visual (foto
  // larga). O herói usa a foto larga; biblioteca/avatar seguem com a
  // quadrada. Campos que faltam no escolhido vêm dos demais.
  const wide = candidates
    .filter((c) => c.thumbnail && c._thumbHeight > 0 &&
      c._thumbWidth / c._thumbHeight >= 1.25)
    .sort((a, b) =>
      (a._renderer.includes("Immersive") || a._renderer.includes("Visual") ? 0 : 1) -
        (b._renderer.includes("Immersive") || b._renderer.includes("Visual") ? 0 : 1) ||
      b._thumbWidth - a._thumbWidth)[0];
  const { _priority, _renderer, _thumbWidth, _thumbHeight, _audienceMonthly, ...header } = best;
  // Ouvintes mensais vencem inscritos quando os dois cabeçalhos vêm.
  const monthly = candidates.find((c) => c._audienceMonthly && c.audience);
  if (monthly) header.audience = monthly.audience;
  header.wideThumbnail = wide?.thumbnail || "";
  for (const field of ["description", "audience", "thumbnail", "meta", "year"]) {
    if (!header[field]) {
      header[field] = candidates.find((c) => c[field])?.[field] || header[field] || "";
    }
  }
  return header;
}

// ---------------------------------------------------------------------------
// Fila, letra (InnerTube) — como antes, agora com artists/album na fila
// ---------------------------------------------------------------------------

// Fila do endpoint next (rádio/watch playlist).
export function parseQueue(json) {
  let items = [];
  const visit = (node, depth) => {
    if (items.length || !node || depth > 14) return;
    if (Array.isArray(node)) {
      for (const child of node) visit(child, depth + 1);
      return;
    }
    if (typeof node !== "object") return;
    const panel = node.playlistPanelRenderer;
    if (panel && Array.isArray(panel.contents)) {
      items = panel.contents.map(parseItem).filter((i) => i && i.type === "track");
      if (items.length) return;
    }
    for (const child of Object.values(node)) {
      if (child && typeof child === "object") visit(child, depth + 1);
    }
  };
  visit(json, 0);
  return items;
}

// browseId da aba de letra na resposta do next.
export function findLyricsBrowseId(json) {
  let found = null;
  const visit = (node, depth) => {
    if (found || !node || depth > 14) return;
    if (Array.isArray(node)) {
      for (const child of node) visit(child, depth + 1);
      return;
    }
    if (typeof node !== "object") return;
    const tab = node.tabRenderer;
    if (tab) {
      const id = tab.endpoint?.browseEndpoint?.browseId;
      const title = textOf(tab.title).toLowerCase();
      if (id && (id.startsWith("MPLY") || title.includes("letra") || title.includes("lyric"))) {
        found = id;
        return;
      }
    }
    for (const child of Object.values(node)) {
      if (child && typeof child === "object") visit(child, depth + 1);
    }
  };
  visit(json, 0);
  return found;
}

// Texto da letra na resposta browse da aba de letra.
export function parseLyrics(json) {
  let lyrics = "";
  let source = "";
  const visit = (node, depth) => {
    if (lyrics || !node || depth > 14) return;
    if (Array.isArray(node)) {
      for (const child of node) visit(child, depth + 1);
      return;
    }
    if (typeof node !== "object") return;
    const shelf = node.musicDescriptionShelfRenderer;
    if (shelf?.description) {
      lyrics = textOf(shelf.description);
      source = textOf(shelf.footer);
      if (lyrics) return;
    }
    for (const child of Object.values(node)) {
      if (child && typeof child === "object") visit(child, depth + 1);
    }
  };
  visit(json, 0);
  return lyrics ? { lyrics, source } : null;
}

// browseId da aba "Relacionados" na resposta do next (MPTR...).
export function findRelatedBrowseId(json) {
  let found = null;
  const visit = (node, depth) => {
    if (found || !node || depth > 14) return;
    if (Array.isArray(node)) {
      for (const child of node) visit(child, depth + 1);
      return;
    }
    if (typeof node !== "object") return;
    const tab = node.tabRenderer;
    if (tab) {
      const id = tab.endpoint?.browseEndpoint?.browseId;
      const title = textOf(tab.title).toLowerCase();
      if (id && (id.startsWith("MPTR") || title.includes("relacionad") || title.includes("related"))) {
        found = id;
        return;
      }
    }
    for (const child of Object.values(node)) {
      if (child && typeof child === "object") visit(child, depth + 1);
    }
  };
  visit(json, 0);
  return found;
}

// Créditos da música (browse MPTC<videoId>): diálogo com seções
// {title, names[]} — interpretação, composição, produção etc.
// Sem créditos no catálogo, devolve lista vazia (a tela esconde).
export function parseCredits(json) {
  const sections = [];
  const visit = (node, depth) => {
    if (!node || depth > 12) return;
    if (Array.isArray(node)) {
      for (const child of node) visit(child, depth + 1);
      return;
    }
    if (typeof node !== "object") return;
    const section = node.dismissableDialogContentSectionRenderer;
    if (section) {
      const title = textOf(section.title).trim();
      const names = textOf(section.subtitle)
        .split("\n").map((n) => n.trim()).filter(Boolean);
      if (title && names.length) sections.push({ title, names });
    }
    for (const child of Object.values(node)) {
      if (child && typeof child === "object") visit(child, depth + 1);
    }
  };
  visit(json, 0);
  return sections;
}

// ---------- Busca: artista em destaque ----------
// Pesquisar o nome de um artista conhecido devolvia só músicas,
// podcasts e episódios — o artista em si não vinha na resposta
// "Tudo" (ou vinha perdido no meio). A busca "Tudo" também pede o
// filtro de artistas e esta função põe a correspondência (nome
// igual, sem acento/caixa; senão nome que começa com o termo) como
// primeira seção, sem duplicar o artista nas demais.
const normSearchName = (v) => String(v || "").trim().toLowerCase()
  .normalize("NFD").replace(/[\u0300-\u036f]/g, "");
export function withTopArtist(sections, query, artistSections) {
  const q = normSearchName(query);
  if (!q) return sections || [];
  const artists = (artistSections || [])
    .flatMap((s) => s.items || [])
    .filter((i) => i?.type === "artist" && i.browseId);
  const top = artists.find((a) => normSearchName(a.title) === q) ||
    artists.find((a) => normSearchName(a.title).startsWith(q));
  if (!top) return sections || [];
  // Se o Top resultados da API já traz o artista, não duplicar.
  if ((sections || []).some((s) => s.title === "Top resultados" &&
      (s.items || []).some((i) => i.type === "artist" && i.browseId === top.browseId))) {
    return sections;
  }
  const rest = (sections || []).map((section) => ({
    ...section,
    items: (section.items || []).filter(
      (i) => !(i.type === "artist" && i.browseId === top.browseId)),
  })).filter((section) => section.items.length);
  return [{ title: "Artista", items: [top] }, ...rest];
}

// ---------- Busca: ordem inteligente das seções ----------
// Na aba "Tudo", a ordem das seções segue a relevância da API
// (_pos = onde a seção/item apareceu na resposta) reforçada pela
// correspondência com o termo: nome igual ao termo (artista,
// música ou álbum) sobe a seção dele; começo igual e termo
// contido vêm depois. Podcasts ficam atrás das seções de música
// e Episódios sempre por último — dificilmente é o que quem usa
// um app de música procura (buscar "liame" abria com episódios
// de podcast em francês/alemão). Os filtros não mudam.
const SEARCH_SECTION_TITLES = {
  "musicas": "track", "albuns": "album", "artistas": "artist",
  "artista": "artist", "playlists": "playlist",
  "podcasts": "podcast", "episodios": "episode",
};
function searchSectionType(section) {
  const counts = new Map();
  for (const item of section?.items || []) {
    if (item?.type) counts.set(item.type, (counts.get(item.type) || 0) + 1);
  }
  let best = null;
  for (const [type, n] of counts) if (!best || n > counts.get(best)) best = type;
  return best || SEARCH_SECTION_TITLES[normSearchName(section?.title)] || "";
}
function searchSectionScore(section, q, tokens) {
  let score = 0;
  (section?.items || []).forEach((item, i) => {
    const title = normSearchName(item?.title);
    if (!title) return;
    const decay = Math.min(i, 8);
    if (title === q) score = Math.max(score, 100 - decay);
    else if (title.startsWith(q)) score = Math.max(score, 70 - decay);
    else if (tokens.length && tokens.every((t) => title.includes(t))) {
      score = Math.max(score, 45 - decay);
    }
    // Artista da faixa igual ao termo também conta (buscar o
    // artista sem seção própria: as músicas dele vêm primeiro).
    for (const artist of item?.artists || []) {
      if (normSearchName(artist?.name) === q) {
        score = Math.max(score, 60 - decay);
      }
    }
  });
  return score;
}
export function orderSearchSections(sections, query) {
  const q = normSearchName(query);
  const tokens = q.split(/\s+/).filter(Boolean);
  return (sections || [])
    .filter((s) => (s?.items || []).length)
    .map((section, index) => {
      const type = searchSectionType(section);
      return {
        section, index,
        tier: section.title === "Top resultados" ? -1 : type === "episode" ? 2 : type === "podcast" ? 1 : 0,
        score: q ? searchSectionScore(section, q, tokens) : 0,
        pos: Number.isFinite(section?._pos) ? section._pos : index,
      };
    })
    .sort((a, b) => a.tier - b.tier || b.score - a.score ||
      a.pos - b.pos || a.index - b.index)
    .map(({ section }) => section);
}
