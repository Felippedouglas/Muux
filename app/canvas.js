// Capa animada (vídeo curto em loop no fundo do player mobile).
// Sem login do usuário, sempre: catálogo público da Apple Music
// (álbum e, de reserva, playlist do próprio artista) e, no app,
// o videoclipe em loop quando nada disso existir. — o token do
// player web público (extraído do JS público, sem conta) libera a
// busca e o campo editorialVideo dos álbuns (motionDetailTall /
// Square, HLS). Sem capa animada no catálogo, nada é exibido.
// Spotify Canvas também entra — do jeito do Metrolist: NÃO é sem
// login. O token anônimo do player web recebe canvas:null (provado
// ao vivo); quem libera é a sessão da conta (sp_dc) que o usuário
// já conectou no app para importar, guardada só no aparelho. Sem
// sessão, só a fonte acima. Busca a faixa pelo título/artista e
// pede o Canvas na operação do player web; qualquer falha cai
// para a fonte sem login. Implementação própria, sem código de
// terceiros.
// Transporte injetado pela interface (CapacitorHttp no Android,
// processo principal no desktop, fetch na web — onde o CORS pode
// recusar e a capa simplesmente não aparece).

export const CANVAS_QUALITIES = ["baixa", "media", "alta"];
const QUALITY_MAX_HEIGHT = { baixa: 480, media: 720, alta: 1080 };
const TOKEN_KEY = "muux-canvas-token";
const RESULT_KEY = "muux-canvas-v3";
const POSITIVE_TTL = 30 * 24 * 3600e3;
const NEGATIVE_TTL = 7 * 24 * 3600e3;

export function normalizeCanvasName(value) {
  return String(value || "")
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\b(feat|ft|part|with)\b.*$/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function artistList(track) {
  const raw = Array.isArray(track?.artists)
    ? track.artists.map((a) => (typeof a === "string" ? a : a?.name))
    : [track?.artist];
  return raw.map(normalizeCanvasName).filter(Boolean);
}

function albumName(track) {
  return normalizeCanvasName(
    typeof track?.album === "string" ? track.album : track?.album?.name);
}

// Título limpo para a busca: sem "(Ao Vivo)", "[Remix]" etc.
export function canvasSearchTerm(track) {
  const artist = artistList(track)[0] || "";
  const album = albumName(track);
  const title = normalizeCanvasName(
    String(track?.title || "").replace(/[([][^)\]]*[)\]]/g, " "));
  return [artist, album || title].filter(Boolean).join(" ").trim();
}

export function canvasTrackKey(track) {
  return [artistList(track)[0] || "", albumName(track) ||
    normalizeCanvasName(track?.title)].join("|");
}

// Escolhe o álbum certo entre os resultados: artista precisa casar;
// álbum com o mesmo nome ganha. Devolve a URL HLS (tall 3:4 para o
// fundo do celular, square de reserva) ou null.
export function pickAnimatedCover(json, track) {
  const albums = json?.results?.albums?.data || [];
  // Playlists do próprio artista ("Matuê: essenciais") também têm
  // capa animada sem login — reserva quando o álbum não tem.
  const playlists = (json?.results?.playlists?.data || [])
    .map((item) => ({ ...item, __playlist: true }));
  const artists = artistList(track);
  const album = albumName(track);
  const title = normalizeCanvasName(track?.title);
  let best = null;
  for (const item of [...albums, ...playlists]) {
    const attrs = item?.attributes || {};
    const video = attrs.editorialVideo?.motionDetailTall?.video ||
      attrs.editorialVideo?.motionTallVideo3x4?.video ||
      attrs.editorialVideo?.motionDetailSquare?.video ||
      attrs.editorialVideo?.motionSquareVideo1x1?.video;
    if (!video) continue;
    const name = normalizeCanvasName(attrs.name);
    const artist = normalizeCanvasName(attrs.artistName);
    const artistOk = item.__playlist
      ? artists.some((a) => name === a || name.startsWith(`${a} `))
      : artists.some((a) =>
        artist === a || artist.startsWith(`${a} `) || a.startsWith(`${artist} `));
    if (!artistOk) continue;
    let score = item.__playlist ? 0 : 1;
    if (album && name === album) score += 4;
    else if (album && (name.includes(album) || album.includes(name))) score += 2;
    if (title && name === title) score += 2;
    if (!best || score > best.score) best = { url: video, score };
  }
  return best?.url || null;
}

// Variante HLS pela qualidade: maior altura avc1 até o teto (ou a
// menor, se todas passarem). Sem variante legível, devolve o master.
export function pickHlsVariant(masterText, quality = "baixa") {
  const cap = QUALITY_MAX_HEIGHT[quality] || QUALITY_MAX_HEIGHT.baixa;
  const lines = String(masterText || "").split(/\r?\n/);
  const variants = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line.startsWith("#EXT-X-STREAM-INF:")) continue;
    const url = (lines[i + 1] || "").trim();
    if (!url || url.startsWith("#")) continue;
    const res = /RESOLUTION=(\d+)x(\d+)/.exec(line);
    const codecs = /CODECS="([^"]+)"/.exec(line)?.[1] || "";
    variants.push({
      url, height: res ? Number(res[2]) : 0,
      avc: codecs.includes("avc1"),
    });
  }
  if (!variants.length) return null;
  const pool = variants.some((v) => v.avc)
    ? variants.filter((v) => v.avc) : variants;
  const under = pool.filter((v) => v.height && v.height <= cap)
    .sort((a, b) => b.height - a.height);
  if (under.length) return under[0].url;
  return pool.slice().sort((a, b) => a.height - b.height)[0].url;
}

export function extractAppleToken(text) {
  return String(text || "")
    .match(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/)?.[0] || null;
}

export function appleTokenExp(token) {
  try {
    const part = String(token).split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    const json = JSON.parse(atob(part.padEnd(Math.ceil(part.length / 4) * 4, "=")));
    return Number(json.exp) * 1000 || 0;
  } catch { return 0; }
}

// Pode mostrar? Só mobile expandido, ligado nas preferências, fora
// do modo vídeo, sem reduzir animações/economia de dados e — se o
// usuário pediu — nunca em dados móveis.
export function animatedCoverAllowed({
  prefs = {}, mobile = false, expanded = false, videoMode = false,
  dataSaver = false, connectionKind = "unknown", metered = false,
} = {}) {
  if (!mobile || !expanded || videoMode) return false;
  if (prefs.animatedCover === false || prefs.reduceMotion) return false;
  if (dataSaver) return false;
  if (prefs.animatedCoverNoMobileData !== false &&
      (connectionKind === "cellular" || metered)) return false;
  return true;
}

function readJson(storage, key) {
  try { return JSON.parse(storage?.getItem(key) || "null"); } catch { return null; }
}
function writeJson(storage, key, value) {
  try { storage?.setItem(key, JSON.stringify(value)); } catch { /* sessão */ }
}

async function appleToken({ fetchText, storage, now }) {
  const cached = readJson(storage, TOKEN_KEY);
  if (cached?.token && cached.exp > now + 3600e3) return cached.token;
  const html = await fetchText("https://music.apple.com/br/browse");
  const jsPath = /src="(\/assets\/index[^"]+\.js)"/.exec(html)?.[1];
  if (!jsPath) throw new Error("sem player público");
  const js = await fetchText(`https://music.apple.com${jsPath}`);
  const token = extractAppleToken(js);
  if (!token) throw new Error("sem token público");
  writeJson(storage, TOKEN_KEY, { token, exp: appleTokenExp(token) });
  return token;
}


// ---------- Fonte com sessão conectada (Canvas) ----------

// Hash da operação persistida do player web; gira quando o player
// é reconstruído — se recusar, a fonte sem login assume.
const CANVAS_OPERATION_HASH =
  "575138ab27cd5c1b3e54da54d0a7cc8d85485402de26340c2145f0f6bb5e7a9f";

// Faixa certa entre os resultados da busca: título e artista
// casando (normalizados); duração, quando conhecida, desempata.
export function pickSpotifyTrack(items, track) {
  const title = normalizeCanvasName(
    String(track?.title || "").replace(/[([][^)\]]*[)\]]/g, " "));
  const artists = artistList(track);
  const seconds = Number(track?.durationSec || track?.duration || 0);
  let best = null;
  for (const item of items || []) {
    if (!item?.id) continue;
    const name = normalizeCanvasName(
      String(item.name || "").replace(/[([][^)\]]*[)\]]/g, " "));
    const itemArtists = (item.artists || [])
      .map((a) => normalizeCanvasName(a?.name)).filter(Boolean);
    if (!title || name !== title) continue;
    if (!artists.some((a) => itemArtists.includes(a))) continue;
    let score = 2;
    if (seconds && item.duration_ms &&
        Math.abs(item.duration_ms / 1000 - seconds) <= 3) score += 2;
    if (!best || score > best.score) best = { id: item.id, score };
  }
  return best?.id || null;
}

export function extractCanvasUrl(data) {
  const text = typeof data === "string" ? data : JSON.stringify(data || "");
  return text.match(/https:\/\/canvaz\.scdn\.co\/[^"'\\\s]+\.mp4/)?.[0] || null;
}

export async function fetchSpotifyCanvas(track, { fetchJson, token }) {
  const artist = artistList(track)[0] || "";
  const title = String(track?.title || "").replace(/[([][^)\]]*[)\]]/g, " ").trim();
  if (!token || !title || !artist) return null;
  const headers = { Authorization: `Bearer ${token}`, Accept: "application/json" };
  const q = encodeURIComponent(`track:${title} artist:${artist}`);
  const search = await fetchJson({
    url: `https://api.spotify.com/v1/search?q=${q}&type=track&limit=5`,
    method: "GET", headers,
  });
  if (search?.status >= 400) throw new Error(`HTTP ${search.status}`);
  const id = pickSpotifyTrack(search?.data?.tracks?.items, track);
  if (!id) return null;
  const res = await fetchJson({
    url: "https://api-partner.spotify.com/pathfinder/v2/query",
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json",
      "app-platform": "WebPlayer" },
    body: JSON.stringify({
      variables: { trackUri: `spotify:track:${id}` },
      operationName: "canvas",
      extensions: { persistedQuery: { version: 1,
        sha256Hash: CANVAS_OPERATION_HASH } },
    }),
  });
  if (res?.status >= 400) throw new Error(`HTTP ${res.status}`);
  return extractCanvasUrl(res?.data);
}

// Busca a capa animada da faixa (URL HLS pronta p/ a qualidade) ou
// null. Resultado (positivo e negativo) fica em cache local.
export async function fetchAnimatedCover(track, {
  fetchText, fetchJson, storage = null, quality = "baixa", now = Date.now(),
  spotifyToken = null,
} = {}) {
  const key = canvasTrackKey(track);
  if (!key.replace("|", "")) return null;
  const cache = readJson(storage, RESULT_KEY) || {};
  const hit = cache[key];
  if (hit && now - hit.at < (hit.url ? POSITIVE_TTL : NEGATIVE_TTL)) {
    if (hit.url) return hit.url.includes(".m3u8")
      ? withQuality(hit.url, quality, fetchText) : hit.url;
    // Negativo sem sessão não bloqueia a fonte com sessão.
    if (!spotifyToken || hit.src === "spotify") return null;
  }
  if (spotifyToken) {
    try {
      const url = await fetchSpotifyCanvas(track, { fetchJson, token: spotifyToken });
      if (url) {
        cache[key] = { url, src: "spotify", at: now };
        writeJson(storage, RESULT_KEY, cache);
        return url;
      }
    } catch { /* cai para a fonte sem login */ }
  }
  const token = await appleToken({ fetchText, storage, now });
  const term = canvasSearchTerm(track);
  const res = await fetchJson({
    url: "https://amp-api.music.apple.com/v1/catalog/br/search" +
      `?term=${encodeURIComponent(term)}&types=albums,playlists&limit=8&extend=editorialVideo`,
    method: "GET",
    headers: { Authorization: `Bearer ${token}`, Origin: "https://music.apple.com" },
  });
  if (res?.status >= 400) throw new Error(`HTTP ${res.status}`);
  const url = pickAnimatedCover(res?.data, track);
  cache[key] = { url, src: spotifyToken ? "spotify" : "apple", at: now };
  const keys = Object.keys(cache);
  if (keys.length > 300) delete cache[keys[0]];
  writeJson(storage, RESULT_KEY, cache);
  return url ? withQuality(url, quality, fetchText) : null;
}

async function withQuality(masterUrl, quality, fetchText) {
  try {
    const master = await fetchText(masterUrl);
    const variant = pickHlsVariant(master, quality);
    // Variante pode vir relativa ao master — resolver, senão 404.
    return variant ? new URL(variant, masterUrl).href : masterUrl;
  } catch { return masterUrl; }
}
