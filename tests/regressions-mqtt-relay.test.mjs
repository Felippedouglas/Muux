import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  mqttConnectPacket, mqttDecode, mqttPublishPacket, mqttPublishPayload,
  roomTopic, ntfyTopic, newRoomCode,
} from "../app/listen-relay.js";
import { ListenClient } from "../app/listen.js";
import { parsePlaylistLink, parseSpotifyEmbed, spotifyEmbedUrl } from "../app/import.js";
import {
  fetchFullAudio, pickInvidiousFormat, invidiousLocalUrl, rangePlan,
} from "../app/full-audio.js";

test("MQTT: pacotes codificam e decodificam", () => {
  const connect = mqttConnectPacket("muux-test");
  assert.equal(connect[0] >> 4, 1);
  const publish = mqttPublishPacket("muux/listen/v1/ABC123", '{"from":"a","msg":{"type":"join"}}');
  const { packets, remainder } = mqttDecode(publish);
  assert.equal(remainder.length, 0);
  assert.equal(packets[0].type, 3);
  assert.match(mqttPublishPayload(packets[0].body), /"join"/);
  // pacote partido não decodifica pela metade
  assert.equal(mqttDecode(publish.subarray(0, 5)).packets.length, 0);
  assert.equal(roomTopic("abc123"), "muux/listen/v1/ABC123");
  assert.equal(ntfyTopic("abc123"), "muux-listen-v1-ABC123");
  assert.equal(newRoomCode().length, 6);
});

test("Ouvir junto pub/sub: anfitrião recebe join e responde sala", () => {
  const sent = [];
  let handler;
  const transport = {
    pubsub: true, clientId: "host1",
    send: (msg) => sent.push(msg),
    onMessage: (fn) => { handler = fn; },
    onClose: () => {}, close: () => {},
  };
  const host = new ListenClient(transport, { name: "Ana" });
  host.create("ABC123");
  assert.equal(host.room, "ABC123");
  assert.equal(host.isHost, true);
  handler({ from: "guest1", msg: { type: "join", code: "ABC123", name: "Ana" } });
  assert.equal(host.members.length, 2);
  const roomMsg = sent.find((m) => m.type === "room");
  assert.equal(roomMsg.to, "guest1");
  // eco próprio ignorado
  handler({ from: "host1", msg: { type: "join", name: "Eco" } });
  assert.equal(host.members.length, 2);
  // convidado ignora sala endereçada a outro
  let guestHandler;
  const guestTransport = {
    pubsub: true, clientId: "guest2",
    send: () => {}, onMessage: (fn) => { guestHandler = fn; },
    onClose: () => {}, close: () => {},
  };
  const guest = new ListenClient(guestTransport, { name: "Bia" });
  guestHandler({ from: "host1", msg: { type: "room", code: "ABC123", to: "guest1", members: [] } });
  assert.equal(guest.room, null);
});

test("Importar por link: reconhece Spotify e YouTube", () => {
  assert.deepEqual(
    parsePlaylistLink("https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M?si=x"),
    { source: "spotify", id: "37i9dQZF1DXcBWIGoYBM5M" });
  assert.deepEqual(
    parsePlaylistLink("https://music.youtube.com/playlist?list=PLabc123"),
    { source: "youtube", id: "PLabc123" });
  assert.deepEqual(
    parsePlaylistLink("https://www.youtube.com/watch?v=x&list=PLxyz"),
    { source: "youtube", id: "PLxyz" });
  assert.equal(parsePlaylistLink("https://exemplo.com/playlist/1"), null);
  assert.equal(parsePlaylistLink(""), null);
  assert.match(spotifyEmbedUrl({ source: "spotify", id: "abc" }), /embed\/playlist\/abc/);
});

test("Importar por link: lê faixas do embed público do Spotify", () => {
  const entity = {
    name: "Minha playlist",
    trackList: [
      { title: "Música Um", subtitle: "Artista A, Artista B", duration: 200000 },
      { title: "Música Dois", subtitle: "Artista C", duration: 180000 },
    ],
  };
  const data = { props: { pageProps: { state: { data: { entity } } } } };
  const html = `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify(data)}</script>`;
  const parsed = parseSpotifyEmbed(html);
  assert.equal(parsed.name, "Minha playlist");
  assert.equal(parsed.tracks.length, 2);
  assert.deepEqual(parsed.tracks[0].artists, ["Artista A", "Artista B"]);
  assert.equal(parsed.tracks[0].durationSeconds, 200);
  assert.throws(() => parseSpotifyEmbed("<html></html>"), /não é pública/);
});

test("Download completo: formato, URL local e ranges", async () => {
  const meta = { adaptiveFormats: [
    { itag: 140, url: "https://rr.googlevideo.com/videoplayback?x=1", type: "audio/mp4", clen: "2500000", bitrate: 128000 },
    { itag: 251, url: "https://rr.googlevideo.com/videoplayback?x=2", type: "audio/webm", clen: "2500000", bitrate: 160000 },
  ] };
  assert.equal(pickInvidiousFormat(meta).itag, 251);
  const local = invidiousLocalUrl(meta.adaptiveFormats[1].url, "https://yt.chocolatemoo53.com");
  assert.match(local, /^https:\/\/yt\.chocolatemoo53\.com\//);
  assert.match(local, /local=true/);
  assert.deepEqual(rangePlan(2500000).map((r) => r.end - r.start + 1),
    [1048576, 1048576, 402848]);
  const result = await fetchFullAudio("abc", {
    hosts: ["https://instancia.exemplo"],
    fetchJson: async () => meta,
    fetchRange: async (_url, start, end) => new Uint8Array(end - start + 1).fill(7),
  });
  assert.equal(result.buffer.byteLength, 2500000);
  assert.equal(result.expectedBytes, 2500000);
  assert.equal(result.mime, "audio/webm");
});

test("Ícone Android: hook do Capacitor e diálogo sem fullscreen", () => {
  const pkg = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url)));
  assert.match(pkg.scripts["capacitor:sync:after"], /android-icon-hook/);
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/);
  const java = fs.readFileSync(new URL(
    "../plugins/muux-login/android/src/main/java/com/felippedouglas/muux/login/MuuxLoginPlugin.java",
    import.meta.url), "utf8");
  assert.doesNotMatch(java, /NoTitleBar_Fullscreen/);
  assert.match(java, /downloadAudio/);
  const hook = fs.readFileSync(new URL("../scripts/android-icon-hook.mjs", import.meta.url), "utf8");
  assert.match(hook, /#E60914/);
});

test("Importar redesenhado e download nativo fatiado", () => {
  const app = fs.readFileSync(new URL("../app/app.js", import.meta.url), "utf8");
  const css = fs.readFileSync(new URL("../app/styles.css", import.meta.url), "utf8");
  assert.match(app, /import-link-box/);
  assert.match(app, /importProgressHtml/);
  assert.match(app, /class="import-check"/);
  assert.match(css, /\.import-check:checked/);
  assert.doesNotMatch(css, /accent-color:\s*(blue|#0)/);
  const java = fs.readFileSync(new URL(
    "../plugins/muux-login/android/src/main/java/com/felippedouglas/muux/login/MuuxLoginPlugin.java",
    import.meta.url), "utf8");
  assert.match(java, /copyOfRange/);
  const desktop = fs.readFileSync(new URL("../src-tauri/src/main.rs", import.meta.url), "utf8");
  assert.match(desktop, /download_audio/);
});

test("Download completo: range que falha uma vez é repetido", async () => {
  let calls = 0;
  const meta = { adaptiveFormats: [
    { itag: 251, url: "https://rr.googlevideo.com/videoplayback?x=2",
      type: "audio/webm", clen: "1000", bitrate: 160000 },
  ] };
  const result = await fetchFullAudio("abc", {
    hosts: ["https://instancia.exemplo"],
    fetchJson: async () => meta,
    fetchRange: async (_url, start, end) => {
      calls += 1;
      if (calls === 1) throw new Error("HTTP 403");
      return new Uint8Array(end - start + 1);
    },
  });
  assert.equal(result.buffer.byteLength, 1000);
  assert.equal(calls, 2);
});
