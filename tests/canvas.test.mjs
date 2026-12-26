import assert from "node:assert/strict";
import test from "node:test";
import {
  animatedCoverAllowed, canvasSearchTerm, extractAppleToken,
  extractCanvasUrl, fetchAnimatedCover, pickAnimatedCover,
  pickHlsVariant, pickSpotifyTrack,
} from "../app/canvas.js";
import { normalizeSettings } from "../app/settings.js";

const track = { title: "Anti-Hero", artists: [{ name: "Taylor Swift" }],
  album: { name: "Midnights" } };
const json = { results: { albums: { data: [
  { attributes: { name: "Midnights (3am Edition)", artistName: "Outro",
    editorialVideo: { motionDetailTall: { video: "https://x/errado.m3u8" } } } },
  { attributes: { name: "Midnights", artistName: "Taylor Swift",
    editorialVideo: { motionDetailTall: { video: "https://x/tall.m3u8" },
      motionDetailSquare: { video: "https://x/square.m3u8" } } } },
  { attributes: { name: "Sem vídeo", artistName: "Taylor Swift" } },
] } } };

test("capa animada: álbum certo, tall primeiro", () => {
  assert.equal(pickAnimatedCover(json, track), "https://x/tall.m3u8");
  assert.equal(pickAnimatedCover({ results: {} }, track), null);
  assert.equal(canvasSearchTerm(track), "taylor swift midnights");
});

test("capa animada: qualidade escolhe variante avc1", () => {
  const master = [
    "#EXTM3U",
    '#EXT-X-STREAM-INF:CODECS="hvc1.2",RESOLUTION=486x648',
    "https://x/hevc.m3u8",
    '#EXT-X-STREAM-INF:CODECS="avc1.64001f",RESOLUTION=310x414',
    "https://x/414.m3u8",
    '#EXT-X-STREAM-INF:CODECS="avc1.64001f",RESOLUTION=486x648',
    "https://x/648.m3u8",
    '#EXT-X-STREAM-INF:CODECS="avc1.640028",RESOLUTION=810x1080',
    "https://x/1080.m3u8",
  ].join("\n");
  assert.equal(pickHlsVariant(master, "baixa"), "https://x/414.m3u8");
  assert.equal(pickHlsVariant(master, "media"), "https://x/648.m3u8");
  assert.equal(pickHlsVariant(master, "alta"), "https://x/1080.m3u8");
  assert.equal(pickHlsVariant("nada", "baixa"), null);
});

test("capa animada: regras de exibição", () => {
  const base = { prefs: {}, mobile: true, expanded: true };
  assert.equal(animatedCoverAllowed(base), true);
  assert.equal(animatedCoverAllowed({ ...base, mobile: false }), false);
  assert.equal(animatedCoverAllowed({ ...base, videoMode: true }), false);
  assert.equal(animatedCoverAllowed({ ...base, dataSaver: true }), false);
  assert.equal(animatedCoverAllowed({ ...base, connectionKind: "cellular" }), false);
  assert.equal(animatedCoverAllowed({ ...base, connectionKind: "cellular",
    prefs: { animatedCoverNoMobileData: false } }), true);
  assert.equal(animatedCoverAllowed({ ...base,
    prefs: { animatedCover: false } }), false);
  assert.equal(animatedCoverAllowed({ ...base,
    prefs: { reduceMotion: true } }), false);
});

test("capa animada: busca sem login com cache", async () => {
  const store = new Map();
  const storage = { getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, v) };
  const token = `eyJhbGciOiJFUzI1NiJ9.${Buffer.from(
    JSON.stringify({ exp: 4102444800 })).toString("base64url")}.assinatura`;
  let searches = 0;
  const deps = {
    storage, quality: "baixa",
    fetchText: async (url) => url.includes("browse")
      ? '<script src="/assets/index~abc.js"></script>'
      : url.includes("index~") ? `x="${token}"`
      : '#EXT-X-STREAM-INF:CODECS="avc1",RESOLUTION=310x414\nhttps://x/414.m3u8',
    fetchJson: async ({ headers }) => {
      searches += 1;
      assert.equal(headers.Authorization, `Bearer ${token}`);
      return { status: 200, data: json };
    },
  };
  assert.equal(extractAppleToken(`"${token}"`), token);
  assert.equal(await fetchAnimatedCover(track, deps), "https://x/414.m3u8");
  assert.equal(await fetchAnimatedCover(track, deps), "https://x/414.m3u8");
  assert.equal(searches, 1); // segunda vez vem do cache
});

test("capa animada: preferências normalizadas", () => {
  const s = normalizeSettings({ prefs: { animatedCover: false,
    animatedCoverQuality: "alta" } });
  assert.equal(s.prefs.animatedCover, false);
  assert.equal(s.prefs.animatedCoverNoMobileData, true);
  assert.equal(s.prefs.animatedCoverQuality, "alta");
  assert.equal(normalizeSettings({ prefs: { animatedCoverQuality: "x" } })
    .prefs.animatedCoverQuality, "baixa");
});

test("capa animada: Canvas com sessão vem antes da fonte sem login", async () => {
  const items = [
    { id: "errada", name: "Anti-Hero", duration_ms: 200000,
      artists: [{ name: "Outro" }] },
    { id: "certa", name: "Anti-Hero", duration_ms: 200000,
      artists: [{ name: "Taylor Swift" }] },
  ];
  assert.equal(pickSpotifyTrack(items, track), "certa");
  assert.equal(extractCanvasUrl({ data: { trackUnion: { canvas:
    { url: "https://canvaz.scdn.co/upload/x/video/y.cnvs.mp4" } } } }),
    "https://canvaz.scdn.co/upload/x/video/y.cnvs.mp4");
  assert.equal(extractCanvasUrl({ data: { trackUnion: { canvas: null } } }), null);
  const store = new Map();
  const storage = { getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, v) };
  const url = await fetchAnimatedCover(track, {
    storage, spotifyToken: "token-da-sessao",
    fetchText: async () => { throw new Error("não deveria buscar sem login"); },
    fetchJson: async ({ url: u, headers }) => {
      assert.equal(headers.Authorization, "Bearer token-da-sessao");
      return u.includes("/search")
        ? { status: 200, data: { tracks: { items } } }
        : { status: 200, data: { data: { trackUnion: { canvas:
            { url: "https://canvaz.scdn.co/upload/x/video/y.cnvs.mp4" } } } } };
    },
  });
  assert.equal(url, "https://canvaz.scdn.co/upload/x/video/y.cnvs.mp4");
});

test("capa animada: playlist do artista é reserva sem login", () => {
  const pl = { results: { playlists: { data: [
    { attributes: { name: "Hip-hop: sucessos recentes",
      editorialVideo: { motionDetailTall: { video: "https://x/genero.m3u8" } } } },
    { attributes: { name: "Artista Exemplo: essenciais",
      editorialVideo: { motionDetailTall: { video: "https://x/exemplo.m3u8" } } } },
  ] } } };
  const t = { title: "Música de Exemplo", artists: [{ name: "Artista Exemplo" }] };
  assert.equal(pickAnimatedCover(pl, t), "https://x/exemplo.m3u8");
});
