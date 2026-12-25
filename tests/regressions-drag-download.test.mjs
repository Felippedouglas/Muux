import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dragPayloadForItem, dropVerdict } from "../app/library.js";

const faixa = dragPayloadForItem({
  type: "track", videoId: "v1", title: "Música", artists: [],
});

test("soltar em Baixadas baixa a música", () => {
  assert.equal(dropVerdict(faixa, "downloads").action, "download");
  const app = readFileSync(new URL("../app/app.js", import.meta.url), "utf8");
  assert.match(app, /data-drop="downloads"/);
  assert.match(app, /verdict\.action === "download"\) downloadTrack\(payload\.item\)/);
});

test("soltar na biblioteca em geral não adiciona a playlist nenhuma", () => {
  const verdict = dropVerdict(faixa, "library");
  assert.equal(verdict.ok, false);
  assert.match(verdict.reason, /playlist específica ou em Baixadas/);
  // Sobre uma playlist específica e nas curtidas continua valendo.
  assert.equal(dropVerdict(faixa, "playlist").action, "add-to-playlist");
  assert.equal(dropVerdict(faixa, "liked").action, "like");
});
