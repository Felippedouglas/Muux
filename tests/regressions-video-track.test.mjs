import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { isRealTrackEnd } from "../app/player-helpers.js";
import {
  DIRECT_RANGE_BYTES, fetchDirectAudio, fetchHlsAudio,
  parseHlsAudioVariant, parseHlsSegments,
} from "../app/full-audio.js";
import { parsePlayerResponse } from "../app/stream.js";

const read = (rel) => fs.readFileSync(new URL(rel, import.meta.url), "utf8");
const app = read("../app/app.js");

test("faixa tipo vídeo de álbum/playlist reproduz; card sem clipe", () => {
  // Fila, adicionar à fila e fila restaurada sem filtro de vídeo.
  assert.match(app, /fromDownloads \? all : visible\(all\)\)\.map\(cleanTrack\)/);
  assert.match(app, /function insertInQueue\(track, at\) \{\n  if \(!track\?\.videoId\) return;/);
  assert.doesNotMatch(app, /\.filter\(\(t\) => !isVideoItem\(t\)\)/);
  // Linha de lista mostra e toca; seção Vídeos some; card barra.
  assert.doesNotMatch(app, /if \(!keepBlocked && isVideoItem\(item\)\) return "";/);
  assert.match(app, /\^v\[ií\]deos\?\$/);
  assert.match(app, /function cardHtml\(item, sectionTitle = ""\) \{\n  if \(isBlockedItem\(item\) \|\| isVideoItem\(item, sectionTitle\)\) return "";/);
  assert.match(app, /const cardList = audioOnly\(list, section\.title\);/);
  assert.match(app, /function homeSectionHtml\(section\) \{[\s\S]*?audioOnly\(section\.items, section\.title\)/);
});

test("fim só vale perto do fim real da faixa", () => {
  // "Whisper My Name": pulou em 12s de 3:43.
  assert.equal(isRealTrackEnd({ position: 12, duration: 223, expected: 223 }), false);
  assert.equal(isRealTrackEnd({ position: 221, duration: 223, expected: 223 }), true);
  // Buffer truncado em 1 MiB: duração do motor curta, faixa maior.
  assert.equal(isRealTrackEnd({ position: 52, duration: 52, expected: 223 }), false);
  // ENDED velho logo após a troca, sem duração conhecida.
  assert.equal(isRealTrackEnd({ position: 0, duration: 0, expected: 0 }), false);
  assert.equal(isRealTrackEnd({ position: 200, duration: 0, expected: 0 }), true);
});

test("fim prematuro recupera na mesma faixa e todo avanço registra o motivo", () => {
  assert.match(app, /fim prematuro ignorado em/);
  assert.match(app, /recoverPrematureEnd\(track, position\)/);
  assert.match(app, /prematureEndRecoveries\.get\(track\.videoId\)/);
  assert.match(app, /function logQueueAdvance\(fromTrack, toTrack, reason\)/);
  assert.match(app, /fila: avançou de/);
  assert.match(app, /next\(false, `fim da faixa em/);
  assert.match(app, /incorporado onError \$\{code\} sem recuperação/);
  // ENDED velho (outra faixa) não avança, nos dois motores.
  assert.match(app, /fim ignorado: evento de outra faixa/);
  assert.match(app, /fim ignorado: ENDED de outra faixa no incorporado/);
  // Erro de appendBuffer do MSE propaga para o resgate.
  assert.match(app, /MediaSource recusou o trecho de áudio/);
  assert.doesNotMatch(app, /catch \{ done\(\); \}/);
});

test("ranges menores com respiro, retomada do parcial", async () => {
  assert.equal(DIRECT_RANGE_BYTES, 128 * 1024);
  const total = 400000;
  const data = new Uint8Array(total).map((_, i) => i % 251);
  let calls = 0;
  const fetched = await fetchDirectAudio({
    resolve: async () => ({ ok: true, url: "u", contentLength: total,
      mimeType: "audio/webm; codecs=\"opus\"", itag: 251 }),
    fetchRange: async (url, start, end) => {
      calls += 1;
      if (start >= 262144 && calls < 6) throw new Error("HTTP 403");
      return data.slice(start, end + 1);
    },
    sleep: async () => {},
    paceMs: 0,
  });
  assert.equal(fetched.buffer.byteLength, total);
  assert.equal(new Uint8Array(fetched.buffer)[399999], data[399999]);

  // Falhou de vez: erro carrega o parcial e a retomada continua dele.
  let partial = null;
  try {
    await fetchDirectAudio({
      resolve: async () => ({ ok: true, url: "u", contentLength: total,
        mimeType: "audio/webm", itag: 251 }),
      fetchRange: async (url, start, end) => {
        if (start >= 131072) throw new Error("HTTP 403");
        return data.slice(start, end + 1);
      },
      clients: ["VISIONOS"], sleep: async () => {}, paceMs: 0,
    });
  } catch (error) { partial = error.partial; }
  assert.equal(partial.offset, 131072);
  const resumed = await fetchDirectAudio({
    resolve: async () => ({ ok: true, url: "u", contentLength: total,
      mimeType: "audio/webm", itag: 251 }),
    fetchRange: async (url, start, end) => data.slice(start, end + 1),
    clients: ["VISIONOS"], sleep: async () => {}, paceMs: 0,
    initial: partial,
  });
  assert.equal(resumed.buffer.byteLength, total);
  assert.deepEqual(new Uint8Array(resumed.buffer).slice(0, 4), data.slice(0, 4));
});

test("rota HLS escolhe a variante de áudio e junta os segmentos", async () => {
  const master = [
    "#EXTM3U",
    "#EXT-X-MEDIA:URI=\"https://manifest.googlevideo.com/x/itag/233/y\",TYPE=AUDIO,GROUP-ID=\"233\"",
    "#EXT-X-MEDIA:URI=\"https://manifest.googlevideo.com/x/itag/234/y\",TYPE=AUDIO,GROUP-ID=\"234\"",
    "#EXT-X-STREAM-INF:BANDWIDTH=1",
    "https://manifest.googlevideo.com/video",
  ].join("\n");
  assert.equal(parseHlsAudioVariant(master).itag, 234);
  const playlist = "#EXTM3U\n#EXT-X-MAP:URI=\"init\"\n#EXTINF:7,\nseg1\n#EXTINF:7,\nseg2\n";
  assert.deepEqual(parseHlsSegments(playlist),
    { map: "init", segments: ["seg1", "seg2"] });

  const bodies = {
    master, "https://manifest.googlevideo.com/x/itag/234/y": playlist,
    init: new Uint8Array([1, 2]), seg1: new Uint8Array([3]), seg2: new Uint8Array([4, 5]),
  };
  const fetched = await fetchHlsAudio({
    resolveHls: async () => "master",
    fetchUrl: async (url) => typeof bodies[url] === "string"
      ? new TextEncoder().encode(bodies[url]) : bodies[url],
    sleep: async () => {}, paceMs: 0,
  });
  assert.deepEqual([...new Uint8Array(fetched.buffer)], [1, 2, 3, 4, 5]);
  assert.equal(fetched.mime, "audio/mp4");
  assert.equal(fetched.source, "hls:VISIONOS");

  // Player expõe o manifesto; app usa HLS como resgate do direto.
  const parsed = parsePlayerResponse({
    playabilityStatus: { status: "OK" },
    streamingData: {
      hlsManifestUrl: "https://manifest.googlevideo.com/m",
      adaptiveFormats: [{ itag: 251, mimeType: "audio/webm",
        url: "https://rr.googlevideo.com/v", contentLength: "10" }],
    },
  }, () => true);
  assert.equal(parsed.hlsManifestUrl, "https://manifest.googlevideo.com/m");
  assert.match(app, /tentando HLS/);
  assert.match(app, /fetchHlsTrack\(track\)/);
});
