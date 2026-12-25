import test from "node:test";
import assert from "node:assert/strict";
import {
  buildHomeFeed, catalogArtists, hasPersonalData, highlightItems, interleave, itemKey, personalAlbums, personalArtists,
} from "../app/home-feed.js";

const track = (id, artist, albumId = null) => ({
  type: "track", videoId: id, title: `Faixa ${id}`, thumbnail: `https://x/${id}.jpg`,
  artists: [{ name: artist, id: `art-${artist}` }],
  album: albumId ? { id: albumId, name: `Álbum ${albumId}` } : null,
});
const catalog = [
  { title: "Novos álbuns e singles", items: [
    { type: "album", browseId: "alb-cat", title: "Álbum Catálogo", thumbnail: "https://x/a.jpg", artists: [{ name: "Novo" }] },
    track("cat1", "Novo"),
  ] },
  { title: "Paradas do Brasil", _icon: "trending-up", items: [
    track("hit1", "Estrela"), track("hit2", "Estrela"),
    { type: "artist", browseId: "art-Estrela", title: "Estrela", thumbnail: "https://x/e.jpg" },
    { type: "playlist", browseId: "pl-cat", title: "Top Brasil", thumbnail: "https://x/p.jpg" },
  ] },
];

test("sem dados: rótulos honestos, sem fingir personalização", () => {
  const feed = buildHomeFeed({ catalogSections: catalog });
  assert.equal(feed.personalized, false);
  const titles = feed.sections.map((s) => s.title);
  assert.ok(!titles.includes("Seus artistas"));
  assert.ok(!titles.includes("Feito para você"));
  assert.ok(!titles.includes("Álbuns para você"));
  assert.ok(titles.includes("Músicas em alta"));
  assert.ok(titles.includes("Em alta"));
});

test("com escuta: seções pessoais por quanto ouviu, sem duplicar", () => {
  const history = [
    track("h1", "Zé", "alb-ze"), track("h2", "Maria", "alb-maria"),
    track("h3", "Ana", "alb-ana"), track("h4", "Bia", "alb-bia"),
    track("h5", "Caio", "alb-caio"), track("h6", "Duda", "alb-duda"),
    track("h7", "Enzo", "alb-enzo"), track("h8", "Zé", "alb-ze2"),
  ];
  const stats = {
    seconds: 3600,
    tracks: { h1: { track: history[0], plays: 9 }, x1: { track: track("x1", "Zé"), plays: 4 } },
    artists: { "Zé": 13, Maria: 2 },
  };
  const library = {
    playlists: [], albums: [], artists: [{ browseId: "art-Maria", title: "Maria", thumbnail: "" }],
    liked: [track("l1", "Maria", "alb-maria")],
  };
  const feed = buildHomeFeed({
    history, stats, library, catalogSections: catalog,
    relatedTracks: [track("r1", "Zé"), track("h1", "Zé")],
    relatedAlbums: [{ type: "album", browseId: "alb-rel", title: "Relacionado", thumbnail: "" }],
  });
  assert.equal(feed.personalized, true);
  assert.equal(feed.topArtist.title, "Zé");
  const titles = feed.sections.map((s) => s.title);
  for (const expected of ["Ouvir de novo", "Seus artistas", "Feito para você", "Álbuns para você", "Em alta"]) {
    assert.ok(titles.includes(expected), expected);
  }
  const seus = feed.sections.find((s) => s.title === "Seus artistas");
  // O mais ouvido (Zé) está nos destaques; a seção não o repete.
  assert.ok(feed.highlights.some((i) => i.type === "artist" && i.title === "Zé"));
  assert.ok(!seus.items.some((i) => i.title === "Zé"));
  const allKeys = feed.sections.flatMap((s) => s.items.map((i) =>
    i.type === "track" ? `track:${i.videoId}` : `${i.type}:${i.browseId || i.id}`));
  assert.equal(new Set(allKeys).size, allKeys.length, "sem duplicados entre seções");
  const mix = feed.sections.find((s) => s.title === "Feito para você");
  assert.ok(mix.items.some((i) => i.videoId === "r1"), "relacionada entra no mix");
  assert.ok(!mix.items.some((i) => i.videoId === "h1"), "histórico não repete no mix");
});

test("artistas e álbuns pessoais pontuam por plays, curtidas e salvos", () => {
  const history = [track("h1", "Zé", "alb-ze")];
  const stats = { seconds: 0, tracks: {}, artists: { "Zé": 5, Maria: 1 } };
  const library = {
    playlists: [], liked: [],
    artists: [{ browseId: "art-Maria", title: "Maria", thumbnail: "https://x/m.jpg" }],
    albums: [{ browseId: "alb-salvo", title: "Salvo", thumbnail: "", artists: [] }],
  };
  const artists = personalArtists({ history, stats, library });
  assert.equal(artists[0].title, "Zé");
  assert.equal(artists.find((a) => a.title === "Maria").thumbnail, "https://x/m.jpg");
  const albums = personalAlbums({ history, stats, library });
  assert.equal(albums[0].browseId, "alb-salvo");
  assert.ok(albums.some((a) => a.browseId === "alb-ze"));
  assert.equal(hasPersonalData({ history, stats, library }), true);
  assert.equal(hasPersonalData({}), false);
});

test("interleave mistura sem bloco único", () => {
  assert.deepEqual(interleave([[1, 2, 3], ["a", "b"]], 5), [1, "a", 2, "b", 3]);
});

test("destaques misturam tipos pelo que mais ouve, sem duplicar seções", () => {
  const history = [track("h1", "Zé", "alb-ze"), track("h2", "Maria"), track("h3", "Zé", "alb-ze")];
  const stats = {
    seconds: 3600,
    tracks: { h1: { track: history[0], plays: 9 } },
    artists: { "Zé": 13, Maria: 2 },
  };
  const library = {
    playlists: [{ id: "pl-1", name: "Minha lista", tracks: [history[0], history[1]] }],
    albums: [], artists: [{ browseId: "art-Maria", title: "Maria", thumbnail: "" }],
    liked: [track("l1", "Maria", "alb-maria")],
  };
  const feed = buildHomeFeed({ history, stats, library, catalogSections: catalog });
  assert.ok(feed.highlights.length >= 4 && feed.highlights.length <= 8);
  const types = new Set(feed.highlights.map((i) => i.type));
  for (const t of ["track", "album", "artist"]) assert.ok(types.has(t), t);
  assert.ok(types.has("local-playlist") || types.has("liked") || types.has("playlist"));
  const keyOf = (i) => i.type === "track" ? `track:${i.videoId}` : `${i.type}:${i.browseId || i.id}`;
  const highlightKeys = feed.highlights.map(keyOf);
  assert.equal(new Set(highlightKeys).size, highlightKeys.length);
  const sectionKeys = feed.sections.flatMap((s) => s.items.map(keyOf));
  for (const k of highlightKeys) assert.ok(!sectionKeys.includes(k), `destaque repetido: ${k}`);
});

test("remover do destaque tira o item e o próximo candidato entra", () => {
  const before = highlightItems({ catalogSections: catalog }, 4);
  assert.equal(before.length, 4, "catálogo preenche sem dados pessoais");
  const removedKey = itemKey(before[0]);
  const after = highlightItems(
    { catalogSections: catalog, dismissed: [removedKey] }, 4);
  assert.ok(!after.map(itemKey).includes(removedKey));
  assert.equal(after.length, 4, "próximo candidato ocupa o lugar");
  assert.notDeepEqual(after.map(itemKey), before.map(itemKey));
});

test("home estável sem itens de artista: 8 destaques e músicas antes dos artistas", () => {
  // Home principal sem Explorar/Paradas frescos: só faixas e
  // playlists. Antes: 4 destaques (2 por tipo) e sem seção de
  // artistas — o layout alternava conforme o cache.
  const tracks = Array.from({ length: 20 }, (_, i) =>
    track(`t${i}`, `Artista ${i % 6}`));
  const feed = buildHomeFeed({
    catalogSections: [
      { title: "Músicas em alta", items: tracks },
      { title: "Playlists", items: [
        { type: "playlist", browseId: "pl1", title: "Lista 1", thumbnail: "" },
        { type: "playlist", browseId: "pl2", title: "Lista 2", thumbnail: "" },
      ] },
    ],
  });
  assert.equal(feed.highlights.length, 8, "grade fecha as 2 linhas");
  const titles = feed.sections.map((s) => s.title);
  assert.ok(titles.includes("Artistas em alta"), "artistas derivados das faixas");
  assert.ok(
    titles.indexOf("Músicas em alta") < titles.indexOf("Artistas em alta"),
    "música primeiro: faixas antes de artistas");
});

test("poucos dados: personalizadas ocultas, catálogo no lugar", () => {
  const history = [track("h1", "Zé"), track("h2", "Maria"), track("h3", "Ana")];
  const many = Array.from({ length: 20 }, (_, i) => track(`c${i}`, `Artista ${i}`));
  const feed = buildHomeFeed({
    history, catalogSections: [{ title: "Paradas", _icon: "trending-up", items: many }],
  });
  const titles = feed.sections.map((s) => s.title);
  for (const hidden of ["Ouvir de novo", "Seus artistas", "Feito para você", "Álbuns para você"]) {
    assert.ok(!titles.includes(hidden), hidden);
  }
  assert.ok(titles.includes("Artistas em alta"));
  assert.ok(titles.includes("Músicas em alta"));
});

test("foto de artista nunca é capa da faixa nem repetida entre artistas", () => {
  const collab = { type: "track", videoId: "v1", title: "Resenha",
    thumbnail: "https://x/capa.jpg",
    artists: [{ name: "A", id: "UCa" }, { name: "B", id: "UCb" }, { name: "C", id: "UCc" }] };
  const fromTracks = catalogArtists([collab]);
  assert.equal(fromTracks.length, 3);
  assert.ok(fromTracks.every((a) => !a.thumbnail), "sem foto até buscar a real");
  const shared = catalogArtists([
    { type: "artist", browseId: "UCa", title: "A", thumbnail: "https://x/mesma.jpg" },
    { type: "artist", browseId: "UCb", title: "B", thumbnail: "https://x/mesma.jpg" },
    { type: "artist", browseId: "UCc", title: "C", thumbnail: "https://x/c.jpg" },
  ]);
  assert.equal(shared.find((a) => a.title === "A").thumbnail, "");
  assert.equal(shared.find((a) => a.title === "B").thumbnail, "");
  assert.equal(shared.find((a) => a.title === "C").thumbnail, "https://x/c.jpg");
});

test("Feito para você só com histórico de escuta; sem repetir música/artista demais", async () => {
  const { hasListeningHistory } = await import("../app/home-feed.js");
  assert.equal(hasListeningHistory({}), false);
  assert.equal(hasListeningHistory({ history: [track("a", "Zé")] }), false);
  const many = Array.from({ length: 20 }, (_, i) => track(`c${i}`, i < 6 ? "Zé" : `Artista ${i}`));
  // Curtidas/salvos sem ouvir: continua Em alta.
  const noListen = buildHomeFeed({
    library: { liked: [track("l1", "Zé"), track("l2", "Zé")], playlists: [], albums: [], artists: [] },
    catalogSections: [{ title: "Paradas", _icon: "trending-up", items: many }],
  });
  assert.ok(!noListen.sections.some((s) => s.title === "Feito para você"));
  assert.ok(noListen.sections.some((s) => s.title === "Músicas em alta"));
  // Com escuta: recomenda pelo artista ouvido primeiro, máx. 2 dele
  // por seção e mesma música com outro id não repete.
  const history = Array.from({ length: 6 }, (_, i) => track(`h${i}`, "Zé"));
  const dup = { ...track("outro-id", "Zé"), title: many[0].title };
  const feed = buildHomeFeed({
    history,
    catalogSections: [{ title: "Paradas", _icon: "trending-up", items: [...many, dup] }],
    relatedTracks: [track("r1", "Zé"), track("r2", "Maria")],
  });
  const mix = feed.sections.find((s) => s.title === "Feito para você");
  assert.ok(mix, "com histórico vira Feito para você");
  assert.ok(mix.items.filter((i) => i.artists?.[0]?.name === "Zé").length <= 2);
  const titles = feed.sections.flatMap((s) => s.items.filter((i) => i.type === "track").map((i) => i.title));
  assert.equal(new Set(titles).size, titles.length, "sem música repetida entre seções");
});
