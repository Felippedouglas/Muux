import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fetchDirectAudio, DOWNLOAD_CLIENTS } from "../app/full-audio.js";
import { parseHeader } from "../app/parser.js";
const read = (rel) => fs.readFileSync(new URL(rel, import.meta.url), "utf8");

test("download direto retoma no próximo cliente sem recomeçar", async () => {
  const total = 700000;
  const data = new Uint8Array(total).map((_, i) => i % 251);
  const seen = [];
  const result = await fetchDirectAudio({
    sleep: async () => {},
    resolve: async (clientName) => ({
      ok: true, url: `https://rr.googlevideo.com/${clientName}`,
      contentLength: total, mimeType: "audio/webm; codecs=opus", itag: 251,
    }),
    fetchRange: async (_url, start, end, clientName) => {
      seen.push([clientName, start]);
      // Primeiro cliente para perto do teto, como num PC real.
      if (clientName === DOWNLOAD_CLIENTS[0] && start >= 524288) {
        throw new Error("HTTP 403");
      }
      return data.slice(start, end + 1);
    },
  });
  assert.equal(result.buffer.byteLength, total);
  assert.deepEqual(new Uint8Array(result.buffer), data);
  // Retomou do ponto exato, não do zero.
  const second = seen.filter(([c]) => c === DOWNLOAD_CLIENTS[1]);
  assert.equal(second[0][1], 524288);
});

test("download direto descarta cliente com formato diferente", async () => {
  const total = 300000;
  await assert.rejects(fetchDirectAudio({
    clients: ["VISIONOS", "IOS"],
    sleep: async () => {},
    resolve: async (clientName) => ({
      ok: true, url: "https://rr.googlevideo.com/x",
      contentLength: clientName === "VISIONOS" ? total : total + 1,
      mimeType: "audio/webm", itag: 251,
    }),
    fetchRange: async (_u, start, end, clientName) => {
      if (clientName === "VISIONOS" && start > 0) throw new Error("HTTP 403");
      return new Uint8Array(end - start + 1);
    },
  }), /Download direto indisponível/);
});

test("cabeçalho de artista acha a foto fora do campo thumbnail", () => {
  const header = parseHeader({ header: { musicImmersiveHeaderRenderer: {
    title: { runs: [{ text: "Artista" }] },
    thumbnail: { musicThumbnailRenderer: { thumbnail: { thumbnails: [] } } },
    foregroundThumbnail: { musicThumbnailRenderer: { thumbnail: { thumbnails: [
      { url: "https://example.invalid/foto.jpg", width: 1440, height: 600 },
    ] } } },
  } } });
  assert.equal(header.thumbnail, "https://example.invalid/foto.jpg");
  assert.equal(header.wideThumbnail, "https://example.invalid/foto.jpg");
});

test("página do artista dispara as fotos dos relacionados", () => {
  const app = read("../app/app.js");
  const render = app.slice(app.indexOf("async function renderBrowsePage"),
    app.indexOf("// Fundo do cabeçalho"));
  assert.match(render, /observeArtistPhotos\(\)/);
  // Card de artista com thumbnail já mostra a imagem, sem esperar.
  assert.match(app, /item\.type === "artist" && !item\.thumbnail/);
  // Herói do artista com reserva se o tamanho largo falhar.
  assert.match(app, /data-hero-fallback/);
  // Download: direto multi-cliente antes da rota do Invidious e
  // UA fiel ao cliente nas pontes nativas.
  assert.match(app, /fetchDirectAudio/);
  assert.match(read("../src-tauri/src/main.rs"), /player_user_agent/);
});
