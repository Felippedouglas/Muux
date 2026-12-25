import { test } from "node:test";
import assert from "node:assert/strict";
import {
  cachedFetch, createPersistentCache, isFresh, makeEntry, pruneEntries,
} from "../app/cache.js";
import { mosaicCovers } from "../app/library.js";

const fakeStorage = () => {
  const data = new Map();
  return {
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => data.set(k, String(v)),
    removeItem: (k) => data.delete(k),
    data,
  };
};

test("TTL: fresco dentro do prazo, vencido depois", () => {
  const entry = makeEntry({ a: 1 }, 1000, 5000);
  assert.equal(isFresh(entry, 5900), true);
  assert.equal(isFresh(entry, 6000), false);
  assert.equal(isFresh(null), false);
  assert.equal(isFresh({ at: "x", ttl: 1 }), false);
});

test("prune mantém as entradas mais recentes", () => {
  const entries = {
    a: makeEntry(1, 1000, 100),
    b: makeEntry(2, 1000, 300),
    c: makeEntry(3, 1000, 200),
  };
  assert.deepEqual(Object.keys(pruneEntries(entries, 2)).sort(), ["b", "c"]);
});

test("cache persiste e relê do storage", () => {
  const storage = fakeStorage();
  const cache = createPersistentCache(storage);
  cache.set("home", { sections: [1] }, 60000);
  const reopened = createPersistentCache(storage);
  const hit = reopened.get("home");
  assert.deepEqual(hit.value, { sections: [1] });
  assert.equal(hit.fresh, true);
  reopened.delete("home");
  assert.equal(reopened.get("home"), null);
});

test("cachedFetch: fresco não chama a rede", async () => {
  const cache = createPersistentCache(fakeStorage());
  cache.set("k", "guardado", 60000);
  let calls = 0;
  const value = await cachedFetch(cache, "k", 60000, async () => { calls += 1; return "novo"; });
  assert.equal(value, "guardado");
  assert.equal(calls, 0);
});

test("cachedFetch: vencido entrega o guardado e revalida em segundo plano", async () => {
  const storage = fakeStorage();
  storage.setItem("muux.cache.v1", JSON.stringify({
    k: makeEntry("velho", 1, Date.now() - 10000),
  }));
  const cache = createPersistentCache(storage);
  let revalidated = null;
  const value = await cachedFetch(cache, "k", 60000, async () => "novo", {
    onRevalidate: (v) => { revalidated = v; },
  });
  assert.equal(value, "velho");
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(revalidated, "novo");
  assert.equal(cache.get("k").value, "novo");
  assert.equal(cache.get("k").fresh, true);
});

test("cachedFetch: sem guardado espera a rede e guarda; force ignora", async () => {
  const cache = createPersistentCache(fakeStorage());
  assert.equal(await cachedFetch(cache, "k", 60000, async () => "um"), "um");
  assert.equal(await cachedFetch(cache, "k", 60000, async () => "dois", { force: true }), "dois");
  assert.equal(cache.get("k").value, "dois");
});

test("mosaico: 4 capas distintas das primeiras músicas", () => {
  const tracks = [
    { thumbnail: "a" }, { thumbnail: "a" }, { thumbnail: "b" },
    { thumbnail: "" }, { thumbnail: "c" }, { thumbnail: "d" }, { thumbnail: "e" },
  ];
  assert.deepEqual(mosaicCovers(tracks), ["a", "b", "c", "d"]);
  assert.deepEqual(mosaicCovers([{ thumbnail: "a" }, { thumbnail: "b" }]), ["a", "b"]);
  assert.deepEqual(mosaicCovers([]), []);
  assert.deepEqual(mosaicCovers(null), []);
});

test("cachedFetch: vencido com revalidate:false não chama a rede", async () => {
  const storage = fakeStorage();
  storage.setItem("muux.cache.v1", JSON.stringify({
    k: makeEntry("velho", 1, Date.now() - 10000),
  }));
  const cache = createPersistentCache(storage);
  let calls = 0;
  const value = await cachedFetch(cache, "k", 60000,
    async () => { calls += 1; return "novo"; }, { revalidate: false });
  assert.equal(value, "velho");
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(calls, 0);
});

test("cachedFetch: chamadas simultâneas à mesma chave dividem 1 requisição", async () => {
  const cache = createPersistentCache(fakeStorage());
  let calls = 0;
  const loader = async () => {
    calls += 1;
    await new Promise((r) => setTimeout(r, 20));
    return "valor";
  };
  const [a, b, c] = await Promise.all([
    cachedFetch(cache, "k", 60000, loader),
    cachedFetch(cache, "k", 60000, loader),
    cachedFetch(cache, "k", 60000, loader, { force: true }),
  ]);
  assert.deepEqual([a, b, c], ["valor", "valor", "valor"]);
  assert.equal(calls, 1);
});

test("Explorar/momentos têm cache longo", async () => {
  const { TTL } = await import("../app/cache.js");
  assert.ok(TTL.explore >= 12 * 60 * 60 * 1000);
  assert.ok(TTL.discovery >= 24 * 60 * 60 * 1000);
  assert.ok(TTL.charts >= 6 * 60 * 60 * 1000);
});
