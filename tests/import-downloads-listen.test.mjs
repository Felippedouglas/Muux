import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import test from "node:test";

import {
  importPlaylists, latestSecret, pickMatch, sapisidHash,
  spotifyAccessToken, spotifyPlaylists, spotifyPlaylistTracks,
  spotifySecretKey, totpCode, youtubePlaylists,
} from "../app/import.js";
import {
  downloadNeedsLyrics, formatBytes, normalizeDownloadLyrics,
  storedLyrics, totalBytes, verifyDownload,
} from "../app/downloads.js";
import {
  ListenClient, driftCorrection, expectedPosition, webSocketTransport,
} from "../app/listen.js";
import { emptyLibrary, upsertImportedPlaylist } from "../app/library.js";

test("TOTP: código de 6 dígitos determinístico", async () => {
  const key = spotifySecretKey([12, 56, 76, 33, 88, 44, 88, 33]);
  const code = await totpCode(key, 1_700_000_010);
  assert.match(code, /^\d{6}$/);
  assert.equal(code, await totpCode(key, 1_700_000_015));
  assert.equal(latestSecret({ 5: [1], 61: [2, 3], x: [9] }).version, 61);
});

test("Spotify: token via sp_dc+TOTP e playlists paginadas (mock)", async () => {
  const calls = [];
  const fetchJson = async ({ url, headers }) => {
    calls.push(url);
    if (url.includes("secretDict")) {
      return { status: 200, data: { 61: [12, 56, 76, 33, 88, 44, 88, 33, 78, 78] } };
    }
    if (url.includes("open.spotify.com/api/token")) {
      assert.match(url, /totp=\d{6}.*totpVer=61/);
      assert.equal(headers.Cookie, "sp_dc=abc");
      return { status: 200, data: {
        accessToken: "tok", isAnonymous: false,
        accessTokenExpirationTimestampMs: Date.now() + 3600000 } };
    }
    if (url.includes("/me/playlists")) {
      return { status: 200, data: { next: null, items: [
        { id: "p1", name: "Treino", tracks: { total: 2 }, images: [{ url: "capa" }] },
      ] } };
    }
    if (url.includes("/playlists/p1/tracks")) {
      return { status: 200, data: { next: null, items: [
        { track: { name: "Song A", duration_ms: 200000,
          artists: [{ name: "Artist" }], album: { name: "Alb", images: [] } } },
        { track: null },
      ] } };
    }
    throw new Error(url);
  };
  const { token } = await spotifyAccessToken({ cookie: "sp_dc=abc", fetchJson });
  assert.equal(token, "tok");
  const playlists = await spotifyPlaylists({ token, fetchJson });
  assert.equal(playlists[0].name, "Treino");
  const tracks = await spotifyPlaylistTracks({ token, fetchJson, playlistId: "p1" });
  assert.equal(tracks.length, 1);
  assert.equal(tracks[0].durationSeconds, 200);
});

test("YouTube: SAPISIDHASH e playlists da biblioteca (mock)", async () => {
  const hash = await sapisidHash("SAPISID=xyz; LOGIN_INFO=1", 1_700_000_000_000);
  assert.match(hash, /^SAPISIDHASH 1700000000_[0-9a-f]{40}$/);
  const fetchJson = async ({ headers, body }) => {
    assert.match(headers.Authorization, /^SAPISIDHASH /);
    assert.equal(JSON.parse(body).browseId, "FEmusic_liked_playlists");
    return { status: 200, data: { contents: { sectionListRenderer: {
      contents: [{ musicShelfRenderer: { title: { runs: [{ text: "Playlists" }] },
        contents: [{ musicTwoRowItemRenderer: {
          title: { runs: [{ text: "Minha lista" }] },
          navigationEndpoint: { browseEndpoint: {
            browseId: "VLPL123",
            browseEndpointContextSupportedConfigs: {
              browseEndpointContextMusicConfig: { pageType: "MUSIC_PAGE_TYPE_PLAYLIST" } },
          } },
          thumbnailRenderer: { musicThumbnailRenderer: { thumbnail: {
            thumbnails: [{ url: "https://img/capa.jpg", width: 120, height: 120 }] } } },
        } }],
      } }],
    } } } };
  };
  const playlists = await youtubePlaylists({
    cookie: "SAPISID=xyz; LOGIN_INFO=1", fetchJson });
  assert.equal(playlists.length, 1);
  assert.equal(playlists[0].name, "Minha lista");
});

test("importação casa faixas, relata faltantes e não duplica", async () => {
  const lib = emptyLibrary();
  const report = await importPlaylists({
    playlists: [{ source: "spotify", sourceId: "p1", name: "Treino" }],
    loadTracks: async () => [
      { title: "Song A", artists: ["Artist"], durationSeconds: 200 },
      { title: "Inexistente", artists: ["Ninguém"], durationSeconds: 100 },
    ],
    searchTracks: async (wanted) => wanted.title === "Song A"
      ? [{ type: "track", videoId: "v1", title: "Song A",
           artists: [{ name: "Artist" }], durationSeconds: 201 }]
      : [],
    savePlaylist: (name, tracks, key) =>
      upsertImportedPlaylist(lib, name, tracks, key),
  });
  assert.equal(report[0].matched, 1);
  assert.equal(report[0].missing.length, 1);
  assert.equal(lib.playlists.length, 1);
  const again = upsertImportedPlaylist(lib, "Treino",
    lib.playlists[0].tracks, "spotify:p1");
  assert.equal(again, "exists");
  assert.equal(lib.playlists.length, 1);
  assert.equal(lib.playlists[0].tracks.length, 1);
  assert.equal(pickMatch({ title: "X", artists: ["Y"] }, []), null);
});

test("download: truncado no teto de 1 MiB não é sucesso", () => {
  assert.equal(verifyDownload({ receivedBytes: 1048576, expectedBytes: 4000000 }).ok, false);
  assert.equal(verifyDownload({ receivedBytes: 1048576, expectedBytes: null }).ok, false);
  assert.equal(verifyDownload({ receivedBytes: 4000000, expectedBytes: 4000000 }).ok, true);
  assert.equal(formatBytes(1536), "1,5 KB");
  assert.equal(totalBytes([{ bytes: 10 }, { bytes: 5 }]), 15);
});

test("download: letra sincronizada ou simples guardada junto", () => {
  const synced = normalizeDownloadLyrics({
    synced: [{ time: 1.5, text: "linha" }, { time: "x", text: "fora" }],
    plain: "linha", source: "LRCLIB",
  }, 123);
  assert.equal(synced.status, "ready");
  assert.deepEqual(synced.synced, [{ time: 1.5, text: "linha" }]);
  assert.ok(synced.bytes > 0);
  assert.equal(storedLyrics({ lyrics: synced }).synced[0].text, "linha");
  assert.equal(downloadNeedsLyrics({ lyrics: synced }), false);
  // Espaço ocupado soma áudio + letra.
  assert.equal(totalBytes([{ bytes: 10, lyrics: synced }]), 10 + synced.bytes);

  const plain = normalizeDownloadLyrics({ plain: "só texto", source: "" }, 123);
  assert.equal(plain.status, "ready");
  assert.equal(plain.synced, null);
  assert.equal(storedLyrics({ lyrics: plain }).plain, "só texto");

  // Ausência confirmada não busca de novo; erro e download antigo, sim.
  const empty = normalizeDownloadLyrics({ status: "empty" }, 123);
  assert.equal(empty.status, "empty");
  assert.equal(downloadNeedsLyrics({ lyrics: empty }), false);
  assert.equal(normalizeDownloadLyrics({ status: "error" }), null);
  assert.equal(downloadNeedsLyrics({}), true);
  assert.equal(downloadNeedsLyrics({ lyrics: null }), true);
  assert.equal(storedLyrics({}), null);
});

test("ouvir junto: drift só corrige acima do limiar", () => {
  const state = { position: 60, playing: true, at: 1_000_000 };
  assert.equal(expectedPosition(state, 1_010_000), 70);
  assert.equal(driftCorrection(state, 69.5, 1_010_000), null);
  assert.equal(driftCorrection(state, 60, 1_010_000), 70);
});

test("ouvir junto: 2 clientes simulados sincronizam pelo relay", async () => {
  const relay = spawn("node", ["tests/fixtures/listen-relay.mjs", "18787"],
    { cwd: new URL("..", import.meta.url).pathname });
  try {
    await new Promise((resolve) => relay.stdout.once("data", resolve));
    const events = { host: [], guest: [] };
    const host = new ListenClient(webSocketTransport("ws://localhost:18787"), {
      name: "Ana", onEvent: (m) => events.host.push(m) });
    host.create();
    await waitFor(() => host.room);
    const guest = new ListenClient(webSocketTransport("ws://localhost:18787"), {
      name: "Convidado", onEvent: (m) => events.guest.push(m) });
    guest.join(host.room);
    await waitFor(() => guest.room === host.room);
    assert.equal(guest.isHost, false);
    host.publish({ track: { videoId: "v1", title: "Song" },
      queue: [], position: 42, playing: true });
    await waitFor(() => guest.state?.position === 42);
    assert.equal(guest.state.track.videoId, "v1");
    // Convidado não publica estado; sugestão chega ao host.
    assert.equal(guest.publish({ position: 0 }), false);
    guest.suggest({ videoId: "v2", title: "Outra" });
    await waitFor(() => host.suggestions.length === 1);
    host.leave(); guest.leave();
  } finally {
    relay.kill();
  }
});

async function waitFor(fn, timeout = 5000) {
  const start = Date.now();
  while (!fn()) {
    if (Date.now() - start > timeout) throw new Error("timeout");
    await new Promise((r) => setTimeout(r, 25));
  }
}

test("webrtc: código de convite ida e volta + transporte simulado", async () => {
  const { encodeSignal, decodeSignal, dataChannelTransport } =
    await import("../app/listen-webrtc.js");
  const code = encodeSignal({ type: "offer", sdp: "v=0\r\no=- 1 1 IN IP4 0.0.0.0\r\n" });
  assert.equal(decodeSignal(code).type, "offer");
  // Par de canais simulados (sem RTC no Node): host e convidado
  // trocam estado pelo mesmo protocolo do ListenClient.
  const makeChannel = () => ({
    readyState: "open", listeners: {}, peer: null,
    addEventListener(type, fn) { this.listeners[type] = fn; },
    send(data) { this.peer.listeners.message?.({ data }); },
    close() { this.listeners.close?.(); },
  });
  const a = makeChannel(), b = makeChannel();
  a.peer = b; b.peer = a;
  const host = new ListenClient(dataChannelTransport(a), { name: "Host" });
  const guest = new ListenClient(dataChannelTransport(b), { name: "Guest" });
  // Direto de verdade: anfitrião faz o papel do relay.
  host.create();
  assert.equal(host.isHost, true);
  guest.join(host.room);
  assert.equal(guest.room, host.room);
  assert.equal(guest.isHost, false);
  host.publish({ track: { videoId: "v9" }, position: 10, playing: true });
  assert.equal(guest.state.position, 10);
});

