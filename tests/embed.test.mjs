import test from "node:test";
import assert from "node:assert/strict";
import {
  buildEmbedUrl,
  embedCommand,
  embedListening,
  isYouTubeOrigin,
  parseEmbedMessage,
  EMBED_HOST,
  EMBED_HOST_ALT,
  nextEmbedHost,
} from "../app/embed.js";

test("buildEmbedUrl monta iframe direto youtube-nocookie com origin", () => {
  const url = buildEmbedUrl("zcP8xLmTKmw", {
    origin: "http://127.0.0.1:51234",
    start: 42.9,
  });
  assert.ok(url.startsWith("https://www.youtube-nocookie.com/embed/zcP8xLmTKmw?"));
  const params = new URL(url).searchParams;
  assert.equal(params.get("enablejsapi"), "1");
  assert.equal(params.get("autoplay"), "1");
  assert.equal(params.get("mute"), "1"); // nasce mudo; desmuta ao tocar
  assert.equal(params.get("controls"), "0");
  assert.equal(params.get("origin"), "http://127.0.0.1:51234");
  assert.equal(params.get("start"), "42");
});

test("buildEmbedUrl sem origin/start não inventa parâmetro", () => {
  const params = new URL(buildEmbedUrl("abc", { autoplay: false })).searchParams;
  assert.equal(params.get("origin"), null);
  assert.equal(params.get("start"), null);
  assert.equal(params.get("autoplay"), "0");
  // Origem não-http (file://) fica fora: o YouTube a recusaria.
  const file = new URL(
    buildEmbedUrl("abc", { origin: "file://" })).searchParams;
  assert.equal(file.get("origin"), null);
});

test("isYouTubeOrigin só aceita o próprio YouTube", () => {
  assert.equal(isYouTubeOrigin("https://www.youtube.com"), true);
  assert.equal(isYouTubeOrigin("https://www.youtube-nocookie.com"), true);
  assert.equal(isYouTubeOrigin("https://www.youtube.com.evil.example"), false);
  assert.equal(isYouTubeOrigin("http://127.0.0.1:51234"), false);
  assert.equal(isYouTubeOrigin(undefined), false);
});

test("embedCommand/embedListening no formato postMessage do player", () => {
  assert.deepEqual(JSON.parse(embedCommand("seekTo", [30, true])), {
    event: "command",
    func: "seekTo",
    args: [30, true],
  });
  assert.deepEqual(JSON.parse(embedCommand("playVideo")), {
    event: "command",
    func: "playVideo",
    args: [],
  });
  assert.equal(JSON.parse(embedListening()).event, "listening");
});

test("parseEmbedMessage normaliza estado, erro e infoDelivery", () => {
  assert.deepEqual(
    parseEmbedMessage(JSON.stringify({ event: "onStateChange", info: 1 })),
    { event: "onStateChange", info: 1 }
  );
  assert.deepEqual(parseEmbedMessage({ event: "onError", info: 153 }), {
    event: "onError",
    info: 153,
  });
  const info = parseEmbedMessage({
    event: "infoDelivery",
    info: { currentTime: 12.5, duration: 200, playerState: 1 },
  });
  assert.equal(info.info.currentTime, 12.5);
  assert.equal(parseEmbedMessage("não é json"), null);
  assert.equal(parseEmbedMessage(null), null);
  assert.equal(parseEmbedMessage({ semEvento: true }), null);
});

test("buildEmbedUrl aceita host alternativo e widget_referrer", () => {
  const url = buildEmbedUrl("abc", {
    origin: "https://example.com",
    host: EMBED_HOST_ALT,
  });
  assert.ok(url.startsWith("https://www.youtube.com/embed/abc?"));
  const params = new URL(url).searchParams;
  assert.equal(params.get("origin"), "https://example.com");
  assert.equal(params.get("widget_referrer"), "https://example.com");
  // Host desconhecido volta para o nocookie (nunca injeta host livre).
  assert.ok(buildEmbedUrl("abc", { host: "https://evil.example" })
    .startsWith("https://www.youtube-nocookie.com/embed/abc?"));
});

test("nextEmbedHost troca nocookie por youtube.com uma única vez", () => {
  assert.equal(nextEmbedHost(EMBED_HOST), EMBED_HOST_ALT);
  assert.equal(nextEmbedHost(EMBED_HOST_ALT), null);
  assert.equal(nextEmbedHost(undefined), null);
});
