import { test } from "node:test";
import assert from "node:assert/strict";
import {
  addTrackToPlaylist, artistDragPayload, blockItem, canDrop, cleanHeroMeta, createPlaylist,
  deletePlaylist, dragPayloadForItem, dropVerdict, emptyLibrary,
  filterTracks, sortTracks,
  emptyStats, exportLibrary, followArtist, formatCountdown, formatListeningTime,
  importLibrary, isBlocked, isDirectlyBlocked, isLiked, libraryItems, localSuggestions, moveTrackInPlaylist,
  isValidDragPayload, normalizeLibrary, normalizeLibraryFilter, recordHistory,
  recordPlay, removeAlbum, removeArtist,
  removeTrackFromPlaylist, renamePlaylist, saveAlbum, sleepRemainingMs,
  toggleLibraryFilter, toggleLiked, topArtists, topTracks, unblockItem, updateArtistThumbnail, visibleItems,
} from "../app/library.js";

const track = (id, title = `Faixa ${id}`) => ({
  type: "track", videoId: id, title,
  artists: [{ name: "Artista Um", id: "UC1" }],
  album: { id: "MPRE1", name: "Álbum Um" }, thumbnail: "t.jpg",
});

test("regras de arrastar: playlist só aceita música", () => {
  assert.equal(canDrop("track", "playlist").ok, true);
  assert.equal(canDrop("album", "playlist").ok, false);
  assert.equal(canDrop("artist", "playlist").ok, false);
  assert.equal(canDrop("playlist", "playlist").ok, false);
});

test("regras de arrastar: álbum e artista não recebem nada dentro", () => {
  for (const drag of ["track", "album", "artist", "playlist"]) {
    assert.equal(canDrop(drag, "album").ok, false, `${drag} em álbum`);
    assert.equal(canDrop(drag, "artist").ok, false, `${drag} em artista`);
  }
});

test("regras de arrastar: biblioteca geral salva por tipo", () => {
  // música na biblioteca em geral não vai para playlist
  // nenhuma; em Baixadas, baixa.
  assert.equal(canDrop("track", "library").ok, false);
  assert.equal(canDrop("track", "downloads").action, "download");
  assert.equal(canDrop("album", "library").action, "save-album");
  assert.equal(canDrop("artist", "library").action, "follow-artist");
  // playlist do catálogo na biblioteca vira atalho salvo.
  assert.equal(canDrop("playlist", "library").action, "save-playlist");
  assert.equal(canDrop("track", "liked").ok, true);
  assert.equal(canDrop("album", "liked").ok, false);
  assert.equal(canDrop("artist", "liked").ok, false);
});

test("CRUD de playlist com duplicado, renomear, mover e excluir", () => {
  const lib = emptyLibrary();
  const p = createPlaylist(lib, "Treino", [], 1000);
  assert.equal(addTrackToPlaylist(lib, p.id, track("a")), "added");
  assert.equal(addTrackToPlaylist(lib, p.id, track("a")), "duplicate");
  addTrackToPlaylist(lib, p.id, track("b"));
  assert.equal(moveTrackInPlaylist(lib, p.id, 1, 0), true);
  assert.equal(p.tracks[0].videoId, "b");
  assert.equal(renamePlaylist(lib, p.id, "Corrida").name, "Corrida");
  assert.equal(removeTrackFromPlaylist(lib, p.id, "b"), true);
  assert.equal(deletePlaylist(lib, p.id), true);
  assert.equal(lib.playlists.length, 0);
});

test("curtir, salvar álbum e seguir artista sem duplicar", () => {
  const lib = emptyLibrary();
  assert.equal(toggleLiked(lib, track("a")), true);
  assert.equal(isLiked(lib, "a"), true);
  assert.equal(toggleLiked(lib, track("a")), false);
  assert.equal(saveAlbum(lib, { browseId: "MPRE1", title: "Álbum Um" }), "saved");
  assert.equal(saveAlbum(lib, { browseId: "MPRE1", title: "Álbum Um" }), "duplicate");
  assert.equal(followArtist(lib, { id: "UC1", name: "Artista Um" }), "saved");
  assert.equal(followArtist(lib, { browseId: "UC1", title: "Artista Um" }), "duplicate");
  assert.equal(removeAlbum(lib, "MPRE1"), true);
  assert.equal(removeArtist(lib, "UC1"), true);
});

test("artista seguido sem foto ganha foto depois, sem duplicar", () => {
  const lib = emptyLibrary();
  // Arrastado pelo nome no player: só id e nome, sem imagem.
  assert.equal(followArtist(lib, { browseId: "UC9", title: "Cantor" }), "saved");
  assert.equal(lib.artists[0].thumbnail, "");
  // Seguir de novo já com foto completa a entrada existente.
  assert.equal(followArtist(lib, { browseId: "UC9", title: "Cantor", thumbnail: "foto.jpg" }), "duplicate");
  assert.equal(lib.artists.length, 1);
  assert.equal(lib.artists[0].thumbnail, "foto.jpg");
  // Página/cache carregando depois também completa (e não sobrescreve).
  followArtist(lib, { browseId: "UC10", title: "Outra" });
  assert.equal(updateArtistThumbnail(lib, "UC10", "outra.jpg", "Outra"), true);
  assert.equal(lib.artists.find((a) => a.browseId === "UC10").thumbnail, "outra.jpg");
  assert.equal(updateArtistThumbnail(lib, "UC10", "nova.jpg"), false);
  assert.equal(updateArtistThumbnail(lib, "UC404", "x.jpg"), false);
  // Browse compartilhado: cabeçalho de outro nome não vira foto dele.
  followArtist(lib, { browseId: "UC11", title: "Colaborador" });
  assert.equal(updateArtistThumbnail(lib, "UC11", "capa.jpg", "Outra Cantora"), false);
  assert.equal(lib.artists.find((a) => a.browseId === "UC11").thumbnail, "");
});

test("normalizeLibrary descarta lixo e duplicados", () => {
  const lib = normalizeLibrary({
    playlists: [{ id: "p1", name: "X", tracks: [track("a"), { title: "sem id" }] }, { name: "sem id" }],
    albums: [{ browseId: "A", title: "Um" }, { browseId: "A", title: "Um" }, null],
    liked: [track("a"), track("a")],
  });
  assert.equal(lib.playlists.length, 1);
  assert.equal(lib.playlists[0].tracks.length, 1);
  assert.equal(lib.albums.length, 1);
  assert.equal(lib.liked.length, 1);
  assert.deepEqual(normalizeLibrary(null), emptyLibrary());
});

test("biblioteca sem Tudo/Curtidas: tudo por padrão, curtidas fixa no topo", () => {
  const lib = emptyLibrary();
  createPlaylist(lib, "Antiga", [], 100);
  saveAlbum(lib, { browseId: "A", title: "Álbum" }, 300);
  followArtist(lib, { browseId: "UC", title: "Cantor" }, 200);
  toggleLiked(lib, track("a"), 50);
  // Sem filtro: tudo, com a playlist padrão curtidas fixa no topo
  // mesmo sendo a mais antiga; o resto por recente.
  const all = libraryItems(lib);
  assert.deepEqual(all.map((i) => i.kind), ["liked", "album", "artist", "playlist"]);
  assert.match(all[0].subtitle, /^Playlist • 1 música$/);
  // Filtros restantes; curtidas entra em Playlists, não em Álbuns/Artistas.
  assert.deepEqual(libraryItems(lib, "playlists").map((i) => i.kind), ["liked", "playlist"]);
  assert.deepEqual(libraryItems(lib, "albums").map((i) => i.kind), ["album"]);
  assert.deepEqual(libraryItems(lib, "artists").map((i) => i.kind), ["artist"]);
  // Valores antigos não filtram nada.
  assert.equal(libraryItems(lib, "all").length, 4);
  assert.equal(libraryItems(lib, "liked").length, 4);
  // Curtidas existe mesmo vazia e sozinha.
  const empty = libraryItems(emptyLibrary());
  assert.equal(empty.length, 1);
  assert.equal(empty[0].kind, "liked");
  assert.match(empty[0].subtitle, /0 músicas/);
});

test("filtro da biblioteca: clicar no ativo limpa e volta a tudo", () => {
  assert.equal(normalizeLibraryFilter("all"), null);
  assert.equal(normalizeLibraryFilter("liked"), null);
  assert.equal(normalizeLibraryFilter("albums"), "albums");
  assert.equal(toggleLibraryFilter(null, "albums"), "albums");
  assert.equal(toggleLibraryFilter("albums", "albums"), null);
  assert.equal(toggleLibraryFilter("albums", "artists"), "artists");
  assert.equal(toggleLibraryFilter("all", "playlists"), "playlists");
});

test("payload de arrastar corresponde ao elemento agarrado", () => {
  const faixa = track("v1");
  assert.equal(dragPayloadForItem(faixa).kind, "track");
  assert.equal(dragPayloadForItem({ type: "artist", browseId: "UC1", title: "Cantor" }).kind, "artist");
  assert.equal(dragPayloadForItem({ type: "album", id: "MPRE1", title: "Álbum" }).item.browseId, "MPRE1");
  assert.equal(dragPayloadForItem({ type: "track", title: "sem id" }), null);
  assert.equal(dragPayloadForItem({ type: "category", title: "Rock" }), null);
  // Nome do artista dentro da faixa: payload de artista, não da música.
  const doNome = artistDragPayload(faixa.artists[0]);
  assert.equal(doNome.kind, "artist");
  assert.equal(doNome.item.browseId, "UC1");
  assert.equal(doNome.item.title, "Artista Um");
  assert.equal(artistDragPayload({ name: "Sem id" }), null);
});

test("drop valida tipo: artista nunca vira curtida nem entra em playlist", () => {
  const artista = artistDragPayload({ id: "UC1", name: "Artista Um" });
  assert.equal(dropVerdict(artista, "library").action, "follow-artist");
  assert.equal(dropVerdict(artista, "liked").ok, false);
  assert.match(dropVerdict(artista, "liked").reason, /não entra nas curtidas/);
  assert.equal(dropVerdict(artista, "playlist").ok, false);
  const album = dragPayloadForItem({ type: "album", browseId: "MPRE1", title: "Álbum" });
  assert.equal(dropVerdict(album, "liked").ok, false);
  assert.equal(dropVerdict(album, "playlist").ok, false);
  assert.equal(dropVerdict(dragPayloadForItem(track("v1")), "liked").action, "like");
  // Payload adulterado/misturado (artista carregando faixa) é rejeitado.
  const misturado = { kind: "artist", item: track("v1") };
  assert.equal(isValidDragPayload(misturado), false);
  assert.equal(dropVerdict(misturado, "library").ok, false);
  assert.equal(dropVerdict({ kind: "artist", item: { type: "artist", title: "Sem id" } }, "library").ok, false);
  assert.equal(dropVerdict(null, "library").ok, false);
});

test("histórico deduplica e estatísticas contam plays", () => {
  let history = recordHistory([], track("a"), 1);
  history = recordHistory(history, track("b"), 2);
  history = recordHistory(history, track("a"), 3);
  assert.deepEqual(history.map((h) => h.videoId), ["a", "b"]);

  const stats = emptyStats();
  recordPlay(stats, track("a"));
  recordPlay(stats, track("a"));
  recordPlay(stats, track("b"));
  assert.equal(topTracks(stats)[0].plays, 2);
  assert.equal(topArtists(stats)[0].plays, 3);
  assert.equal(formatListeningTime(3661), "1h 1min");
  assert.equal(formatListeningTime(90), "1 min");
});

test("timer para dormir: restante e contagem", () => {
  assert.equal(sleepRemainingMs(10000, 4000), 6000);
  assert.equal(sleepRemainingMs(1000, 4000), 0);
  assert.equal(sleepRemainingMs(null), null);
  assert.equal(formatCountdown(65000), "1:05");
});

test("sugestões locais priorizam recentes e não repetem", () => {
  const out = localSuggestions("mat", {
    recents: ["Matias", "matias ao vivo"],
    libraryTitles: ["Matias", "Mata Atlântica"],
    terms: ["pagode"],
  });
  assert.deepEqual(out.map((s) => s.text), ["Matias", "matias ao vivo", "Mata Atlântica"]);
  assert.deepEqual(localSuggestions(""), []);
});

test("exportar e importar mescla sem apagar nem duplicar", () => {
  const lib = emptyLibrary();
  const p = createPlaylist(lib, "Favoritas", [track("a")]);
  toggleLiked(lib, track("b"));
  const backup = exportLibrary(lib, {}, 0);
  assert.equal(backup.app, "muux");

  const target = emptyLibrary();
  createPlaylist(target, "Favoritas", [track("c")]);
  const counts = importLibrary(target, backup);
  assert.equal(counts.liked, 1);
  assert.equal(target.playlists.length, 1);
  assert.deepEqual(
    target.playlists[0].tracks.map((t) => t.videoId).sort(), ["a", "c"]);
  assert.equal(importLibrary(target, { app: "outro" }), null);
  assert.equal(p.name, "Favoritas");
});

test("meta do herói sem contagem/duração duplicadas", () => {
  assert.deepEqual(
    cleanHeroMeta("25 itens • Playlist • 25 itens • 1 hora e 33 minutos • 25 faixas • 1:33:47"),
    []);
  assert.deepEqual(
    cleanHeroMeta("Álbum • Zé Vaqueiro • 2024 • mais de 1 hora • 10 faixas",
      { year: "2024", artistNames: ["Zé Vaqueiro"] }),
    []);
  assert.deepEqual(
    cleanHeroMeta("Atualizado hoje • 25 itens • 1:33:47 • Atualizado hoje"),
    ["Atualizado hoje"]);
});

test("busca e ordenação dentro da playlist", () => {
  const tracks = [
    { videoId: "1", title: "Zebra", artists: [{ name: "Maria" }], durationText: "3:00" },
    { videoId: "2", title: "Amor", artists: [{ name: "Zé" }], durationText: "2:30" },
    { videoId: "3", title: "Meio", artists: [{ name: "Ana" }], durationSeconds: 400 },
  ];
  assert.deepEqual(filterTracks(tracks, "maria").map((t) => t.videoId), ["1"]);
  assert.deepEqual(sortTracks(tracks, "title").map((t) => t.videoId), ["2", "3", "1"]);
  assert.deepEqual(sortTracks(tracks, "artist").map((t) => t.videoId), ["3", "1", "2"]);
  assert.deepEqual(sortTracks(tracks, "duration").map((t) => t.videoId), ["2", "1", "3"]);
  assert.deepEqual(sortTracks(tracks, "original").map((t) => t.videoId), ["1", "2", "3"]);
});

test("bloquear artista/música/álbum: isBlocked e persistência normalizada", () => {
  const lib = emptyLibrary();
  const song = { type: "track", videoId: "v1", title: "Até Quando",
    artists: [{ name: "Natanzinho", id: "UC1" }], album: { id: "MPRE1", name: "Álbum" } };
  assert.equal(blockItem(lib, song, 1), true);
  assert.equal(blockItem(lib, song, 2), false); // sem duplicar
  assert.equal(isBlocked(lib, song), true);
  assert.equal(isBlocked(lib, { ...song, videoId: "v2" }), false);
  blockItem(lib, { type: "artist", browseId: "UC2", title: "Outro" }, 3);
  assert.equal(isBlocked(lib, { type: "track", videoId: "v3", title: "X",
    artists: [{ name: "Outro", id: "UC2" }] }), true);
  assert.equal(isBlocked(lib, { type: "album", browseId: "MPRE9", title: "Y",
    artists: [{ name: "Outro", id: "UC2" }] }), true);
  blockItem(lib, { type: "album", browseId: "MPRE1", title: "Álbum" }, 4);
  assert.equal(isBlocked(lib, { ...song, videoId: "v9", artists: [] }), true);
  assert.deepEqual(visibleItems(lib, [song, { type: "track", videoId: "ok", title: "Ok", artists: [] }])
    .map((i) => i.videoId), ["ok"]);
  // Normalização preserva bloqueados com nome/capa.
  const restored = normalizeLibrary(JSON.parse(JSON.stringify(lib)));
  assert.equal(restored.blocked.tracks[0].title, "Até Quando");
  assert.equal(isDirectlyBlocked(restored, song), true);
  assert.equal(unblockItem(restored, "track", "v1"), true);
  assert.equal(unblockItem(restored, "artist", "UC2"), true);
  assert.equal(isBlocked(restored, { type: "track", videoId: "v3", title: "X",
    artists: [{ name: "Outro", id: "UC2" }] }), false);
});
