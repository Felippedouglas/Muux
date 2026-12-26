import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");

// Na web o InnerTube não pode ser chamado direto (CORS): a chamada
// vai por proxies públicos em sequência. O mock abaixo simula o
// primeiro proxy respondendo erro com cara de sucesso (JSON do
// próprio proxy, HTTP 200) e o segundo respondendo o InnerTube.
const calls = [];
let allFail = false;
globalThis.fetch = async (url, init) => {
  calls.push(String(url));
  assert.equal(init.method, "POST");
  if (allFail) return { ok: false, status: 502, json: async () => ({}) };
  if (String(url).includes("allorigins")) {
    return { ok: true, status: 200, json: async () => ({ error: "proxy fora do ar" }) };
  }
  return {
    ok: true,
    status: 200,
    json: async () => ({
      responseContext: { visitorData: "vd-teste" },
      contents: [{
        searchSuggestionRenderer: { suggestion: { runs: [{ text: "racionais" }] } },
      }],
    }),
  };
};
const api = await import("../app/api.js");

test("web: sem transporte nativo, o transporte é web", () => {
  assert.equal(api.transportName(), "web");
});

test("web: só aceita resposta com cara de InnerTube", () => {
  assert.equal(api.isInnertubeJson({ responseContext: {} }), true);
  assert.equal(api.isInnertubeJson({ contents: [] }), true);
  assert.equal(api.isInnertubeJson({ error: "api_key_required" }), false);
  assert.equal(api.isInnertubeJson(null), false);
  assert.equal(api.isInnertubeJson("<html>erro</html>"), false);
});

test("web: proxy que falha passa para o próximo e o bom vira preferido", async () => {
  const suggestions = await api.searchSuggestions("raci");
  assert.deepEqual(suggestions, ["racionais"]);
  assert.equal(calls.length, 1); // proxy próprio responde primeiro
  assert.match(calls[0], /muux-proxy/);
  // Nenhuma chamada direta ao YouTube (era o erro de CORS).
  assert.ok(calls.every((url) => !url.startsWith("https://music.youtube.com")));

  calls.length = 0;
  await api.searchSuggestions("outra busca");
  assert.equal(calls.length, 1);
  assert.match(calls[0], /muux-proxy/);
});

test("web: todos os proxies falhando vira CorsBlockedError com tentativas", async () => {
  allFail = true;
  await assert.rejects(
    () => api.searchSuggestions("sem proxy"),
    (error) => error.name === "CorsBlockedError" &&
      Array.isArray(error.attempts) && error.attempts.length >= 1);
});

test("versão atual em tudo, com notas da release", () => {
  const version = JSON.parse(read("package.json")).version;
  const escaped = version.replaceAll(".", "\\.");
  assert.match(read("app/version.js"), new RegExp(`MUUX_VERSION = "${escaped}"`));
  assert.match(read("app/sw.js"), new RegExp(`muux-${escaped}`));
  assert.match(read("src-tauri/Cargo.toml"), new RegExp(`version = "${escaped}"`));
  assert.match(read("src-tauri/tauri.conf.json"), new RegExp(`"version":"${escaped}"`));
  assert.equal(JSON.parse(read("plugins/muux-login/package.json")).version, version);
  assert.match(read(`docs/NOTAS-${version}.md`), /Muux/);
});
