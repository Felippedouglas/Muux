import { test } from "node:test";
import assert from "node:assert/strict";
import {
  cleanTrackTitle,
  fetchSyncedLyrics,
  fetchSyncedLyricsDetailed,
  findActiveLineIndex,
  parseLrc,
} from "../app/lyrics.js";

test("parseLrc aceita timestamps variados e ordena por tempo", () => {
  const lines = parseLrc([
    "[ti:Tempo Perdido]",
    "[ar:Legião Urbana]",
    "[offset:+500]",
    "[00:15.50]Segunda linha",
    "[00:05]Primeira linha",
    "[01:02.345]Terceira linha",
    "[02:00,5]Com vírgula",
    "linha sem timestamp é descartada",
  ].join("\n"));
  // [offset:+500] adianta a letra em 0,5s (melhoria nº 9).
  assert.deepEqual(lines, [
    { time: 4.5, text: "Primeira linha" },
    { time: 15, text: "Segunda linha" },
    { time: 61.845, text: "Terceira linha" },
    { time: 120, text: "Com vírgula" },
  ]);
});

test("parseLrc expande múltiplos timestamps e mantém respiros vazios", () => {
  const lines = parseLrc([
    "[00:10.00][01:20.00]Refrão",
    "[00:30.00]",
    "[00:40.00]<00:40.00>Com <00:40.50>inline",
  ].join("\n"));
  assert.deepEqual(lines, [
    { time: 10, text: "Refrão" },
    { time: 30, text: "" },
    { time: 40, text: "Com inline" },
    { time: 80, text: "Refrão" },
  ]);
  assert.deepEqual(parseLrc(""), []);
  assert.deepEqual(parseLrc(null), []);
  assert.deepEqual(parseLrc("[ti:Só metadado]"), []);
});

test("findActiveLineIndex nas bordas", () => {
  const lines = [
    { time: 5, text: "a" },
    { time: 10, text: "b" },
    { time: 10, text: "b2" },
    { time: 20, text: "c" },
  ];
  assert.equal(findActiveLineIndex(lines, 0), -1);
  assert.equal(findActiveLineIndex(lines, 4.99), -1);
  assert.equal(findActiveLineIndex(lines, 5), 0);
  assert.equal(findActiveLineIndex(lines, 9.9), 0);
  assert.equal(findActiveLineIndex(lines, 10), 2);
  assert.equal(findActiveLineIndex(lines, 999), 3);
  assert.equal(findActiveLineIndex([], 10), -1);
  assert.equal(findActiveLineIndex(lines, NaN), -1);
});

test("cleanTrackTitle remove formato de vídeo, mas preserva versão", () => {
  assert.equal(cleanTrackTitle("Tempo Perdido (Official Video)"), "Tempo Perdido");
  assert.equal(cleanTrackTitle("Tempo Perdido [Áudio]"), "Tempo Perdido");
  assert.equal(cleanTrackTitle("Tempo Perdido (Lyric Video)"), "Tempo Perdido");
  assert.equal(cleanTrackTitle("Música (feat. Alguém)"), "Música");
  assert.equal(cleanTrackTitle("Tempo Perdido (Ao Vivo)"), "Tempo Perdido (Ao Vivo)");
  assert.equal(cleanTrackTitle("Tempo Perdido"), "Tempo Perdido");
});

// fetch falso: registra as URLs e responde conforme o roteiro.
function mockFetch(handler) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    const { status = 200, body = null } = handler(String(url)) || {};
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => body,
    };
  };
  return { calls, restore: () => { globalThis.fetch = original; } };
}

test("fetchSyncedLyrics usa /api/get com título limpo e duração", async () => {
  const { calls, restore } = mockFetch((url) => {
    assert.ok(url.startsWith("https://lrclib.net/api/get?"));
    return { body: {
      syncedLyrics: "[00:05.00]Todos os dias quando acordo",
      plainLyrics: "Todos os dias quando acordo",
      duration: 303,
    } };
  });
  try {
    const result = await fetchSyncedLyrics({
      artist: "Legião Urbana",
      title: "Tempo Perdido (Official Video)",
      durationSeconds: 303,
    });
    assert.equal(result.source, "LRCLIB");
    assert.deepEqual(result.synced, [{ time: 5, text: "Todos os dias quando acordo" }]);
    assert.equal(result.plain, "Todos os dias quando acordo");
    const params = new URL(calls[0]).searchParams;
    assert.equal(params.get("artist_name"), "Legião Urbana");
    assert.equal(params.get("track_name"), "Tempo Perdido");
    assert.equal(params.get("duration"), "303");
  } finally {
    restore();
  }
});

test("fetchSyncedLyrics cai para /api/search e escolhe pela duração", async () => {
  const { restore } = mockFetch((url) => {
    if (url.includes("/api/get")) return { status: 404 };
    return { body: [
      { trackName: "Tempo Perdido", artistName: "Legião Urbana", duration: 600,
        syncedLyrics: "[00:01.00]Versão errada", plainLyrics: "Versão errada" },
      { trackName: "Tempo Perdido", artistName: "Legião Urbana", duration: 305,
        syncedLyrics: "[00:05.00]Versão certa", plainLyrics: "Versão certa" },
      { trackName: "Tempo Perdido", artistName: "Outro", duration: 303,
        plainLyrics: "Só texto puro" },
    ] };
  });
  try {
    const result = await fetchSyncedLyrics({
      artist: "Legião Urbana", title: "Tempo Perdido", durationSeconds: 303,
    });
    assert.deepEqual(result.synced, [{ time: 5, text: "Versão certa" }]);
  } finally {
    restore();
  }
});

test("fetchSyncedLyrics devolve texto puro e nunca lança em falha", async () => {
  const plain = mockFetch((url) =>
    url.includes("/api/get")
      ? { body: { plainLyrics: "Só texto", duration: 200 } }
      : { body: [] });
  try {
    const result = await fetchSyncedLyrics({
      artist: "Artista", title: "Faixa", durationSeconds: 200,
    });
    assert.deepEqual(result, { synced: null, plain: "Só texto", source: "LRCLIB" });
  } finally {
    plain.restore();
  }

  const original = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error("rede caiu"); };
  try {
    assert.equal(
      await fetchSyncedLyrics({ artist: "Artista", title: "Faixa" }),
      null,
    );
    assert.equal(await fetchSyncedLyrics({ artist: "", title: "" }), null);
    assert.equal(await fetchSyncedLyrics(), null);
  } finally {
    globalThis.fetch = original;
  }
});

test("detalhada: 404/busca vazia é ausência sem erro; rede caída é erro", async () => {
  const notFound = mockFetch((url) =>
    url.includes("/api/get") ? { status: 404 } : { body: [] });
  try {
    assert.deepEqual(
      await fetchSyncedLyricsDetailed({ artist: "Artista", title: "Faixa" }),
      { result: null, hadError: false },
    );
  } finally {
    notFound.restore();
  }

  const original = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error("rede caiu"); };
  try {
    assert.deepEqual(
      await fetchSyncedLyricsDetailed({ artist: "Artista", title: "Faixa" }),
      { result: null, hadError: true },
    );
  } finally {
    globalThis.fetch = original;
  }

  const serverError = mockFetch(() => ({ status: 503 }));
  try {
    const detailed = await fetchSyncedLyricsDetailed({
      artist: "Artista", title: "Faixa",
    });
    assert.equal(detailed.result, null);
    assert.equal(detailed.hadError, true);
  } finally {
    serverError.restore();
  }
});

test("sem sincronizada do artista, tenta só pelo título", async () => {
  const { calls, restore } = mockFetch((url) => {
    if (url.includes("/api/get")) return { status: 404 };
    const params = new URL(url).searchParams;
    if (params.get("artist_name")) return { body: [] };
    return { body: [{
      trackName: "Você Viverá", artistName: "Outra Intérprete",
      duration: 382, syncedLyrics: "[00:10.00]São tantas promessas",
      plainLyrics: "São tantas promessas",
    }] };
  });
  try {
    const result = await fetchSyncedLyrics({
      artist: "Kailane Frauches", title: "Você Viverá (Ao Vivo)",
      durationSeconds: 380,
    });
    assert.deepEqual(result.synced, [{ time: 10, text: "São tantas promessas" }]);
    assert.ok(calls.some((u) => u.includes("/api/search") &&
      !new URL(u).searchParams.get("artist_name")));
  } finally {
    restore();
  }
});
