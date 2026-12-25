// Importar playlists da conta do Spotify ou do YouTube.
//
// Como o Metrolist/Meld: login na página oficial dentro de uma
// WebView do próprio app, sessão (cookie) capturada e guardada SÓ
// neste aparelho, sem Premium, sem Client ID/secret e sem API
// oficial de desenvolvedor. Nada disso passa por chat nem por
// servidor do Muux; sair da conta apaga a sessão local.
//
// Spotify: cookie sp_dc -> token do web player
// (open.spotify.com/api/token com TOTP) -> api.spotify.com/v1
// (playlists e faixas da conta).
// YouTube: cookies da sessão Google -> InnerTube autenticado
// (SAPISIDHASH) -> FEmusic_liked_playlists e faixas de cada uma.
//
// O transporte (fetchJson) é injetado: desktop usa o processo
// principal, Android o CapacitorHttp, testes usam mock. Sem
// transporte nativo (web) o login não é possível e a
// interface diz isso com honestidade.

import { collectContinuation, collectSections } from "./parser.js";

const SECRET_DICT_URLS = [
  "https://raw.githubusercontent.com/xyloflake/spot-secrets-go/main/secrets/secretDict.json",
  "https://code.thetadev.de/ThetaDev/spotify-secrets/raw/branch/main/secrets/secretDict.json",
];

// ---------- TOTP do web player do Spotify ----------

// O segredo vem ofuscado: cada byte XOR com (i % 33) + 9, e os
// dígitos decimais do resultado viram a chave HMAC-SHA1.
export function spotifySecretKey(cipherBytes) {
  return new TextEncoder().encode(
    cipherBytes.map((b, i) => String(b ^ ((i % 33) + 9))).join(""));
}

export async function totpCode(keyBytes, epochSeconds) {
  const counter = Math.floor(epochSeconds / 30);
  const msg = new DataView(new ArrayBuffer(8));
  msg.setBigUint64(0, BigInt(counter));
  const key = await crypto.subtle.importKey(
    "raw", keyBytes, { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, msg.buffer));
  const offset = sig[19] & 0x0f;
  const code = ((sig[offset] & 0x7f) << 24) | (sig[offset + 1] << 16) |
    (sig[offset + 2] << 8) | sig[offset + 3];
  return String(code % 1_000_000).padStart(6, "0");
}

export function latestSecret(dict) {
  let best = null;
  for (const [version, bytes] of Object.entries(dict || {})) {
    const v = Number(version);
    if (!Number.isFinite(v) || !Array.isArray(bytes) || !bytes.length) continue;
    if (!best || v > best.version) best = { version: v, cipher: bytes };
  }
  return best;
}

async function fetchTotpSecret(fetchJson) {
  for (const url of SECRET_DICT_URLS) {
    try {
      const res = await fetchJson({ url, method: "GET", headers: {} });
      const secret = latestSecret(res?.data);
      if (secret) return secret;
    } catch { /* tenta a próxima fonte */ }
  }
  throw new Error("Não foi possível obter a chave atual do login do Spotify.");
}

// Token do web player a partir do cookie de sessão. O cookie nunca
// é registrado em log nem devolvido para a interface.
export async function spotifyAccessToken({ cookie, fetchJson, now = Date.now() }) {
  const secret = await fetchTotpSecret(fetchJson);
  const code = await totpCode(spotifySecretKey(secret.cipher), Math.floor(now / 1000));
  const params = new URLSearchParams({
    reason: "init", productType: "web-player",
    totp: code, totpServer: code, totpVer: String(secret.version),
  });
  const res = await fetchJson({
    url: `https://open.spotify.com/api/token?${params}`,
    method: "GET",
    headers: { Cookie: cookie, Accept: "application/json" },
  });
  const token = res?.data?.accessToken;
  if (!token || res.data.isAnonymous) {
    throw new Error("Sessão do Spotify expirada. Entre de novo.");
  }
  return {
    token,
    expiresAt: Number(res.data.accessTokenExpirationTimestampMs) || now + 3_600_000,
  };
}

async function spotifyGet(fetchJson, token, url) {
  const res = await fetchJson({
    url, method: "GET",
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
  });
  if (res?.status === 401) throw new Error("Sessão do Spotify expirada. Entre de novo.");
  if (!res || res.status >= 400) throw new Error(`Spotify respondeu ${res?.status || "sem rede"}.`);
  return res.data;
}

export async function spotifyPlaylists({ token, fetchJson }) {
  const playlists = [];
  let url = "https://api.spotify.com/v1/me/playlists?limit=50";
  for (let page = 0; url && page < 40; page += 1) {
    const data = await spotifyGet(fetchJson, token, url);
    for (const p of data?.items || []) {
      if (!p?.id) continue;
      playlists.push({
        source: "spotify", sourceId: p.id, name: p.name || "Playlist",
        thumbnail: p.images?.[0]?.url || "",
        total: p.tracks?.total ?? null,
      });
    }
    url = data?.next || null;
  }
  return playlists;
}

export async function spotifyPlaylistTracks({ token, fetchJson, playlistId }) {
  const tracks = [];
  let url = `https://api.spotify.com/v1/playlists/${encodeURIComponent(playlistId)}/tracks?limit=100&fields=next,items(track(id,name,duration_ms,artists(name),album(name,images)))`;
  for (let page = 0; url && page < 100; page += 1) {
    const data = await spotifyGet(fetchJson, token, url);
    for (const item of data?.items || []) {
      const t = item?.track;
      if (!t?.name) continue;
      tracks.push({
        title: t.name,
        artists: (t.artists || []).map((a) => a.name).filter(Boolean),
        album: t.album?.name || "",
        durationSeconds: t.duration_ms ? Math.round(t.duration_ms / 1000) : null,
        thumbnail: t.album?.images?.[0]?.url || "",
      });
    }
    url = data?.next || null;
  }
  return tracks;
}

// ---------- YouTube autenticado (InnerTube + SAPISIDHASH) ----------

export function cookieValue(cookie, name) {
  for (const part of String(cookie || "").split(";")) {
    const eq = part.indexOf("=");
    if (eq > 0 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return "";
}

export async function sapisidHash(cookie, now = Date.now()) {
  const sapisid = cookieValue(cookie, "SAPISID") ||
    cookieValue(cookie, "__Secure-3PAPISID");
  if (!sapisid) throw new Error("Sessão do YouTube incompleta. Entre de novo.");
  const timestamp = Math.floor(now / 1000);
  const digest = await crypto.subtle.digest(
    "SHA-1", new TextEncoder().encode(`${timestamp} ${sapisid} https://music.youtube.com`));
  const hex = [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0")).join("");
  return `SAPISIDHASH ${timestamp}_${hex}`;
}

const YT_CONTEXT = {
  context: {
    client: {
      clientName: "WEB_REMIX", clientVersion: "1.20241202.01.00",
      hl: "pt", gl: "BR",
    },
    user: {},
  },
};

async function youtubeBrowse({ cookie, fetchJson, browseId, continuation }) {
  const body = continuation
    ? { ...YT_CONTEXT, continuation }
    : { ...YT_CONTEXT, browseId };
  const res = await fetchJson({
    url: "https://music.youtube.com/youtubei/v1/browse?prettyPrint=false",
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Cookie: cookie,
      Authorization: await sapisidHash(cookie),
      Origin: "https://music.youtube.com",
      "X-Goog-AuthUser": "0",
    },
    body: JSON.stringify(body),
  });
  if (res?.status === 401 || res?.status === 403) {
    throw new Error("Sessão do YouTube expirada. Entre de novo.");
  }
  if (!res || res.status >= 400) throw new Error(`YouTube respondeu ${res?.status || "sem rede"}.`);
  return res.data;
}

export async function youtubePlaylists({ cookie, fetchJson }) {
  const playlists = [];
  const seen = new Set();
  let data = await youtubeBrowse({ cookie, fetchJson, browseId: "FEmusic_liked_playlists" });
  for (let page = 0; page < 20 && data; page += 1) {
    const cont = page === 0 ? null : collectContinuation(data);
    const sections = page === 0 ? collectSections(data)
      : [{ items: cont.items, continuation: cont.continuation }];
    for (const section of sections || []) {
      for (const item of section.items || []) {
        if (item.type !== "playlist" || !item.browseId || seen.has(item.browseId)) continue;
        seen.add(item.browseId);
        playlists.push({
          source: "youtube", sourceId: item.browseId, name: item.title,
          thumbnail: item.thumbnail || "", total: null,
        });
      }
    }
    const token = sections?.find((s) => s.continuation)?.continuation;
    if (!token) break;
    data = await youtubeBrowse({ cookie, fetchJson, continuation: token });
  }
  return playlists;
}

export async function youtubePlaylistTracks({ cookie, fetchJson, playlistId }) {
  const tracks = [];
  const seen = new Set();
  let data = await youtubeBrowse({ cookie, fetchJson, browseId: playlistId });
  for (let page = 0; page < 50 && data; page += 1) {
    const cont = page === 0 ? null : collectContinuation(data);
    const sections = page === 0 ? collectSections(data)
      : [{ items: cont.items, continuation: cont.continuation }];
    for (const section of sections || []) {
      for (const item of section.items || []) {
        if (item.type !== "track" || !item.videoId || seen.has(item.videoId)) continue;
        seen.add(item.videoId);
        tracks.push({ ...item, matched: item });
      }
    }
    const token = sections?.find((s) => s.continuation)?.continuation;
    if (!token) break;
    data = await youtubeBrowse({ cookie, fetchJson, continuation: token });
  }
  return tracks;
}

// ---------- Casamento Spotify -> catálogo do YouTube Music ----------

const normalize = (text) => String(text || "")
  .toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "")
  .replace(/\([^)]*\)|\[[^\]]*\]/g, " ")
  .replace(/[^a-z0-9]+/g, " ").trim();

export function scoreMatch(wanted, candidate) {
  let score = 0;
  const wt = normalize(wanted.title), ct = normalize(candidate.title);
  if (ct === wt) score += 50;
  else if (ct.includes(wt) || wt.includes(ct)) score += 30;
  const wa = (wanted.artists || []).map(normalize);
  const ca = (candidate.artists || []).map((a) => normalize(a.name || a));
  if (wa.some((a) => ca.includes(a))) score += 35;
  else if (wa.some((a) => ca.some((c) => c.includes(a) || a.includes(c)))) score += 18;
  if (wanted.durationSeconds && candidate.durationSeconds) {
    const diff = Math.abs(wanted.durationSeconds - candidate.durationSeconds);
    score += Math.max(0, 15 - diff);
  }
  return score;
}

export function pickMatch(wanted, candidates) {
  let best = null, bestScore = 0;
  for (const candidate of candidates || []) {
    if (candidate.type !== "track" || !candidate.videoId) continue;
    const score = scoreMatch(wanted, candidate);
    if (score > bestScore) { bestScore = score; best = candidate; }
  }
  return bestScore >= 50 ? best : null;
}

// Importa as playlists selecionadas. searchTracks(title, artist)
// devolve candidatos do catálogo; savePlaylist(name, tracks,
// sourceKey) grava na biblioteca e devolve "created"|"exists".
// onProgress({playlist, done, total, matched, missing}) a cada faixa.
export async function importPlaylists({
  playlists, loadTracks, searchTracks, savePlaylist, onProgress = () => {},
}) {
  const report = [];
  for (const playlist of playlists) {
    const sourceTracks = await loadTracks(playlist);
    const matched = [], missing = [];
    for (let i = 0; i < sourceTracks.length; i += 1) {
      const wanted = sourceTracks[i];
      let track = wanted.matched || null;
      if (!track) {
        const candidates = await searchTracks(wanted);
        track = pickMatch(wanted, candidates);
      }
      if (track) {
        if (!matched.some((t) => t.videoId === track.videoId)) matched.push(track);
      } else {
        missing.push(`${wanted.title} — ${(wanted.artists || []).join(", ")}`);
      }
      onProgress({
        playlist: playlist.name, done: i + 1, total: sourceTracks.length,
        matched: matched.length, missing: missing.length,
      });
    }
    const result = savePlaylist(
      playlist.name, matched, `${playlist.source}:${playlist.sourceId}`);
    report.push({
      name: playlist.name, total: sourceTracks.length,
      matched: matched.length, missing, result,
    });
  }
  return report;
}

// ---------- Importar por link (sem login, qualquer plataforma) ----------
// Playlist pública colada como link: funciona no PC, no celular e
// na web, sem conta e sem WebView. É o caminho principal quando o
// login é recusado pelo provedor; o login continua disponível
// para trazer todas as playlists da conta de uma vez.

export function parsePlaylistLink(text) {
  const raw = String(text || "").trim();
  if (!raw) return null;
  let url;
  try { url = new URL(raw); } catch { return null; }
  const host = url.hostname.replace(/^www\./, "");
  if (host === "open.spotify.com" || host === "play.spotify.com") {
    const match = url.pathname.match(/\/(?:intl-[a-z]{2}\/)?playlist\/([A-Za-z0-9]+)/);
    if (match) return { source: "spotify", id: match[1] };
    const album = url.pathname.match(/\/(?:intl-[a-z]{2}\/)?album\/([A-Za-z0-9]+)/);
    if (album) return { source: "spotify-album", id: album[1] };
    return null;
  }
  if (host === "music.youtube.com" || host === "youtube.com" || host === "m.youtube.com") {
    const list = url.searchParams.get("list");
    if (list) return { source: "youtube", id: list };
    const browse = url.pathname.match(/\/browse\/(VL[A-Za-z0-9_-]+)/);
    if (browse) return { source: "youtube", id: browse[1].slice(2) };
  }
  if (host === "youtu.be") {
    const list = url.searchParams.get("list");
    if (list) return { source: "youtube", id: list };
  }
  return null;
}

// Página embed pública do Spotify: o JSON embutido traz a lista de
// faixas (título, artistas, duração) sem login nem token.
export function spotifyEmbedUrl(link) {
  const kind = link.source === "spotify-album" ? "album" : "playlist";
  return `https://open.spotify.com/embed/${kind}/${link.id}`;
}

export function parseSpotifyEmbed(html) {
  const text = String(html || "");
  const match = text.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (!match) throw new Error("Playlist não encontrada ou não é pública.");
  let data;
  try { data = JSON.parse(match[1]); } catch {
    throw new Error("Playlist não encontrada ou não é pública.");
  }
  let entity = null;
  const walk = (node) => {
    if (!node || typeof node !== "object" || entity) return;
    if (Array.isArray(node.trackList) && node.trackList.length) { entity = node; return; }
    for (const value of Object.values(node)) walk(value);
  };
  walk(data);
  if (!entity) throw new Error("Playlist vazia ou não é pública.");
  const tracks = entity.trackList
    .filter((t) => t?.title)
    .map((t) => ({
      title: t.title,
      artists: String(t.subtitle || "").split(",").map((a) => a.trim()).filter(Boolean),
      album: "",
      durationSeconds: t.duration ? Math.round(t.duration / 1000) : null,
      thumbnail: entity.coverArt?.sources?.[0]?.url || "",
    }));
  return { name: entity.name || entity.title || "Playlist importada", tracks };
}
