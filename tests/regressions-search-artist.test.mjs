import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { withTopArtist } from "../app/parser.js";
const read = (rel) => fs.readFileSync(new URL(rel, import.meta.url), "utf8");

test("pesquisar artista põe o artista primeiro", () => {
  const sections = [
    { title: "Artista Exemplo", items: [{ type: "track", title: "Música", videoId: "v1" }] },
    { title: "Podcasts", items: [{ type: "podcast", title: "Pod", browseId: "p1" }] },
  ];
  const artists = [{ title: "Artistas", items: [
    { type: "artist", title: "Outro", browseId: "UCoutro" },
    { type: "artist", title: "Artista Exemplo", browseId: "UCexemplo" },
  ] }];
  const merged = withTopArtist(sections, "artista exemplo", artists);
  assert.equal(merged[0].title, "Artista");
  assert.equal(merged[0].items[0].browseId, "UCexemplo");
  assert.equal(merged[1].title, "Artista Exemplo");
  // Sem correspondência, nada muda.
  assert.equal(withTopArtist(sections, "xyz", artists), sections);
  // Busca "Tudo" pede também o filtro de artistas.
  assert.match(read("../app/api.js"), /SEARCH_PARAMS\.artists/);
});

test("nova pesquisa e voltar à pesquisa resetam o filtro", () => {
  const app = read("../app/app.js");
  assert.match(app, /query\.toLowerCase\(\) !== searchQuery\.toLowerCase\(\)\) searchFilter = null/);
  assert.match(app, /entry\.name === "search" && activeView !== "search"\) \{\s*searchFilter = null/);
});
