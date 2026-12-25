import { test } from "node:test";
import assert from "node:assert/strict";
import {
  collectSections,
  findLyricsBrowseId,
  parseHeader,
  parseItem,
  parseLyrics,
  parseQueue,
} from "../app/parser.js";

const trackItem = {
  musicResponsiveListItemRenderer: {
    flexColumns: [
      { musicResponsiveListItemFlexColumnRenderer: { text: { runs: [
        { text: "Tempo Perdido", navigationEndpoint: { watchEndpoint: { videoId: "abc123" } } },
      ] } } },
      { musicResponsiveListItemFlexColumnRenderer: { text: { runs: [
        { text: "Legião Urbana", navigationEndpoint: { browseEndpoint: { browseId: "UCxyz" } } },
        { text: " • Dois • 5:03" },
      ] } } },
    ],
    thumbnail: { musicThumbnailRenderer: { thumbnail: { thumbnails: [
      { url: "https://example.invalid/pequena.jpg", width: 60 },
      { url: "https://example.invalid/grande.jpg", width: 226 },
    ] } } },
  },
};

test("faixa de busca é normalizada", () => {
  const item = parseItem(trackItem);
  assert.equal(item.type, "track");
  assert.equal(item.videoId, "abc123");
  assert.equal(item.title, "Tempo Perdido");
  assert.deepEqual(item.artists, [{ name: "Legião Urbana", id: "UCxyz" }]);
  assert.equal(item.durationText, "5:03");
  assert.equal(item.thumbnail, "https://example.invalid/grande.jpg");
});

test("álbum, artista e playlist são classificados pelo browseId", () => {
  const twoRow = (browseId, pageType) => ({
    musicTwoRowItemRenderer: {
      title: { runs: [{ text: "Título" }] },
      subtitle: { runs: [{ text: "Subtítulo" }] },
      navigationEndpoint: { browseEndpoint: {
        browseId,
        browseEndpointContextSupportedConfigs: {
          browseEndpointContextMusicConfig: { pageType },
        },
      } },
    },
  });
  assert.equal(parseItem(twoRow("MPREb_1", "MUSIC_PAGE_TYPE_ALBUM")).type, "album");
  assert.equal(parseItem(twoRow("UC1", "MUSIC_PAGE_TYPE_ARTIST")).type, "artist");
  assert.equal(parseItem(twoRow("VLPL1", "MUSIC_PAGE_TYPE_PLAYLIST")).type, "playlist");
});

test("item sem título ou sem destino é descartado sem quebrar", () => {
  assert.equal(parseItem(null), null);
  assert.equal(parseItem({ desconhecido: {} }), null);
  assert.equal(parseItem({ musicTwoRowItemRenderer: { title: { runs: [] } } }), null);
});

test("seções são coletadas de prateleiras aninhadas", () => {
  const json = { contents: [{ musicCarouselShelfRenderer: {
    header: { musicCarouselShelfBasicHeaderRenderer: { title: { runs: [{ text: "Em alta" }] } } },
    contents: [trackItem],
  } }] };
  const sections = collectSections(json);
  assert.equal(sections.length, 1);
  assert.equal(sections[0].title, "Em alta");
  assert.equal(sections[0].items[0].videoId, "abc123");
});

test("fila do rádio e aba de letra são extraídas do next", () => {
  const json = { contents: [
    { playlistPanelRenderer: { contents: [
      { playlistPanelVideoRenderer: {
        title: { runs: [{ text: "Faixa 1" }] },
        longBylineText: { runs: [{ text: "Artista" }] },
        lengthText: { runs: [{ text: "3:34" }] },
        videoId: "vid1",
        navigationEndpoint: { watchEndpoint: { videoId: "vid1" } },
      } },
    ] } },
    { tabRenderer: { title: { runs: [{ text: "Letra" }] },
      endpoint: { browseEndpoint: { browseId: "MPLYt_123" } } } },
  ] };
  const queue = parseQueue(json);
  assert.equal(queue.length, 1);
  assert.equal(queue[0].durationText, "3:34");
  assert.equal(findLyricsBrowseId(json), "MPLYt_123");
});

test("letra e cabeçalho são extraídos", () => {
  const lyricsJson = { contents: [{ musicDescriptionShelfRenderer: {
    description: { runs: [{ text: "Linha um\nLinha dois" }] },
    footer: { runs: [{ text: "Fonte: LyricFind" }] },
  } }] };
  assert.deepEqual(parseLyrics(lyricsJson), {
    lyrics: "Linha um\nLinha dois", source: "Fonte: LyricFind",
  });
  assert.equal(parseLyrics({}), null);

  const headerJson = { header: { musicDetailHeaderRenderer: {
    title: { runs: [{ text: "Dois" }] },
    subtitle: { runs: [{ text: "Álbum • 1986" }] },
  } } };
  assert.equal(parseHeader(headerJson).title, "Dois");
});

// --- Artistas sem endpoint UC, álbum, ano e duração ---

const responsiveTrack = (subtitleRuns, extra = {}) => ({
  musicResponsiveListItemRenderer: {
    flexColumns: [
      { musicResponsiveListItemFlexColumnRenderer: { text: { runs: [
        { text: "Tempo Perdido", navigationEndpoint: { watchEndpoint: { videoId: "abc123" } } },
      ] } } },
      { musicResponsiveListItemFlexColumnRenderer: { text: { runs: subtitleRuns } } },
    ],
    ...extra,
  },
});

test("artista sem endpoint UC é extraído do subtítulo com álbum e duração", () => {
  const item = parseItem(responsiveTrack([
    { text: "Música • Legião Urbana • Tempo Perdido • 3:32" },
  ]));
  assert.deepEqual(item.artists, [{ name: "Legião Urbana", id: null }]);
  assert.deepEqual(item.album, { name: "Tempo Perdido", id: null });
  assert.equal(item.durationText, "3:32");
  assert.equal(item.durationSeconds, 212);
});

test("rótulos em inglês e visualizações não viram artista nem álbum", () => {
  const song = parseItem(responsiveTrack([
    { text: "Song • Legião Urbana • 5:03" },
  ]));
  assert.deepEqual(song.artists, [{ name: "Legião Urbana", id: null }]);
  assert.equal(song.album, null);

  const video = parseItem(responsiveTrack([
    { text: "Vídeo • Legião Urbana • 1,2 mi de visualizações • 3:32" },
  ]));
  assert.deepEqual(video.artists, [{ name: "Legião Urbana", id: null }]);
  assert.equal(video.album, null);
  assert.equal(video.durationSeconds, 212);
});

test("múltiplos artistas por runs, com e sem UC, sem duplicar", () => {
  const item = parseItem(responsiveTrack([
    { text: "Música • " },
    { text: "Artista A", navigationEndpoint: { browseEndpoint: { browseId: "UCa" } } },
    { text: ", " },
    { text: "Artista B" },
    { text: " & " },
    { text: "Artista A" },
    { text: " • Álbum X • 4:00" },
  ]));
  assert.deepEqual(item.artists, [
    { name: "Artista A", id: "UCa" },
    { name: "Artista B", id: null },
  ]);
  assert.deepEqual(item.album, { name: "Álbum X", id: null });
});

test("nome de banda com vírgula e & num run só não é dividido", () => {
  const item = parseItem(responsiveTrack([
    { text: "Música • Earth, Wind & Fire • Gratitude • 3:00" },
  ]));
  assert.deepEqual(item.artists, [{ name: "Earth, Wind & Fire", id: null }]);
  assert.deepEqual(item.album, { name: "Gratitude", id: null });
});

test("álbum com endpoint MPRE guarda nome e id", () => {
  const item = parseItem(responsiveTrack([
    { text: "Legião Urbana", navigationEndpoint: { browseEndpoint: { browseId: "UCxyz" } } },
    { text: " • " },
    { text: "Dois", navigationEndpoint: { browseEndpoint: { browseId: "MPREb_dois" } } },
    { text: " • 5:03" },
  ]));
  assert.deepEqual(item.artists, [{ name: "Legião Urbana", id: "UCxyz" }]);
  assert.deepEqual(item.album, { name: "Dois", id: "MPREb_dois" });
  assert.equal(item.durationSeconds, 303);
});

test("duração longa vira segundos e ausência vira null", () => {
  const long = parseItem(responsiveTrack([{ text: "Música • Artista • 1:02:03" }]));
  assert.equal(long.durationSeconds, 3723);
  const none = parseItem(responsiveTrack([{ text: "Música • Artista" }]));
  assert.equal(none.durationText, "");
  assert.equal(none.durationSeconds, null);
});

test("item de álbum traz artista e ano; item de artista é ele mesmo", () => {
  const twoRow = (title, subtitle, browseId, pageType) => ({
    musicTwoRowItemRenderer: {
      title: { runs: [{ text: title }] },
      subtitle: { runs: [{ text: subtitle }] },
      navigationEndpoint: { browseEndpoint: {
        browseId,
        browseEndpointContextSupportedConfigs: {
          browseEndpointContextMusicConfig: { pageType },
        },
      } },
    },
  });
  const album = parseItem(twoRow("Dois", "Álbum • Legião Urbana • 1986", "MPREb_dois", "MUSIC_PAGE_TYPE_ALBUM"));
  assert.equal(album.type, "album");
  assert.deepEqual(album.artists, [{ name: "Legião Urbana", id: null }]);
  assert.equal(album.year, "1986");
  assert.equal(album.album, null);

  const single = parseItem(twoRow("Faroeste Caboclo", "Single • Legião Urbana • 1987", "MPREb_single", "MUSIC_PAGE_TYPE_ALBUM"));
  assert.deepEqual(single.artists, [{ name: "Legião Urbana", id: null }]);
  assert.equal(single.year, "1987");

  const artist = parseItem(twoRow("Legião Urbana", "Artista • 1,23 mi de inscritos", "UCxyz", "MUSIC_PAGE_TYPE_ARTIST"));
  assert.deepEqual(artist.artists, [{ name: "Legião Urbana", id: "UCxyz" }]);

  const playlist = parseItem(twoRow("Rock Brasil", "Playlist • Ana • 50 músicas", "VLPL1", "MUSIC_PAGE_TYPE_PLAYLIST"));
  assert.deepEqual(playlist.artists, [{ name: "Ana", id: null }]);
});

test("straplineTextOne traz o artista e o subtítulo vira álbum na faixa", () => {
  const item = parseItem({
    musicTwoRowItemRenderer: {
      title: { runs: [{ text: "Tempo Perdido" }] },
      straplineTextOne: { runs: [{ text: "Legião Urbana" }] },
      subtitle: { runs: [{ text: "Dois • 1986" }] },
      navigationEndpoint: { watchEndpoint: { videoId: "abc123" } },
    },
  });
  assert.deepEqual(item.artists, [{ name: "Legião Urbana", id: null }]);
  assert.deepEqual(item.album, { name: "Dois", id: null });
  assert.equal(item.year, "1986");
});

test("fila traz artista de texto puro do longBylineText", () => {
  const queue = parseQueue({ contents: [{ playlistPanelRenderer: { contents: [
    { playlistPanelVideoRenderer: {
      title: { runs: [{ text: "Tempo Perdido" }] },
      longBylineText: { runs: [{ text: "Legião Urbana" }] },
      shortBylineText: { runs: [{ text: "Legião Urbana" }] },
      lengthText: { runs: [{ text: "5:03" }] },
      videoId: "vid1",
      navigationEndpoint: { watchEndpoint: { videoId: "vid1" } },
    } },
  ] } }] });
  assert.deepEqual(queue[0].artists, [{ name: "Legião Urbana", id: null }]);
  assert.equal(queue[0].durationSeconds, 303);
  assert.equal(queue[0].album, null);
});

test("selo explícito é detectado nos badges", () => {
  const item = parseItem(responsiveTrack(
    [{ text: "Música • Artista • 3:00" }],
    { badges: [{ musicInlineBadgeRenderer: { icon: { iconType: "MUSIC_EXPLICIT_BADGE" } } }] },
  ));
  assert.equal(item.explicit, true);
});

test("cabeçalho de álbum traz artistas, ano e meta", () => {
  const header = parseHeader({ header: { musicResponsiveHeaderRenderer: {
    title: { runs: [{ text: "Dois" }] },
    subtitle: { runs: [
      { text: "Álbum • " },
      { text: "Legião Urbana", navigationEndpoint: { browseEndpoint: { browseId: "UCxyz" } } },
      { text: " • 1986" },
    ] },
    secondSubtitle: { runs: [{ text: "12 músicas • 45 minutos" }] },
    description: { runs: [{ text: "Descrição" }] },
  } } });
  assert.deepEqual(header.artists, [{ name: "Legião Urbana", id: "UCxyz" }]);
  assert.equal(header.year, "1986");
  assert.equal(header.meta, "12 músicas • 45 minutos");
});

test("cabeçalho com strapline e cabeçalho de playlist/artista", () => {
  const album = parseHeader({ header: { musicResponsiveHeaderRenderer: {
    title: { runs: [{ text: "Dois" }] },
    straplineTextOne: { runs: [{ text: "Legião Urbana" }] },
    subtitle: { runs: [{ text: "Álbum • 1986" }] },
  } } });
  assert.deepEqual(album.artists, [{ name: "Legião Urbana", id: null }]);
  assert.equal(album.year, "1986");

  const playlist = parseHeader({ header: { musicDetailHeaderRenderer: {
    title: { runs: [{ text: "Rock Brasil" }] },
    subtitle: { runs: [{ text: "Playlist • Ana • 2024" }] },
  } } });
  assert.deepEqual(playlist.artists, [{ name: "Ana", id: null }]);
  assert.equal(playlist.year, "2024");

  const artist = parseHeader({ header: { musicImmersiveHeaderRenderer: {
    title: { runs: [{ text: "Legião Urbana" }] },
    description: { runs: [{ text: "Banda brasileira" }] },
    monthlyListenerCount: { runs: [{ text: "24,1 mi ouvintes mensais" }] },
  } } });
  assert.deepEqual(artist.artists, [{ name: "Legião Urbana", id: null }]);
  assert.equal(artist.year, "");
  assert.equal(artist.meta, "");
  assert.equal(artist.audience, "24,1 mi ouvintes mensais");

  // Sem ouvintes mensais, audiência cai para os inscritos do botão.
  const subs = parseHeader({ header: { musicImmersiveHeaderRenderer: {
    title: { runs: [{ text: "Ramon e Randinho" }] },
    subscriptionButton: { subscribeButtonRenderer: {
      longSubscriberCountText: { runs: [{ text: "114 mil inscritos" }] },
    } },
  } } });
  assert.equal(subs.audience, "114 mil inscritos");
});

test("contagem de execuções na 3ª coluna não vira álbum (formato real da busca)", () => {
  const item = parseItem({
    musicResponsiveListItemRenderer: {
      flexColumns: [
        { musicResponsiveListItemFlexColumnRenderer: { text: { runs: [
          { text: "Tempo Perdido", navigationEndpoint: { watchEndpoint: { videoId: "M4uG1MmZVl0" } } },
        ] } } },
        { musicResponsiveListItemFlexColumnRenderer: { text: { runs: [
          { text: "Legião Urbana", navigationEndpoint: { browseEndpoint: { browseId: "UCxyz" } } },
          { text: " • " },
          { text: "Dois (Remasterizado)", navigationEndpoint: { browseEndpoint: { browseId: "MPREb_dois" } } },
          { text: " • 5:03" },
        ] } } },
        { musicResponsiveListItemFlexColumnRenderer: { text: { runs: [
          { text: "Tocou 202 mi vezes" },
        ] } } },
      ],
    },
  });
  assert.deepEqual(item.album, { name: "Dois (Remasterizado)", id: "MPREb_dois" });
  assert.deepEqual(item.artists, [{ name: "Legião Urbana", id: "UCxyz" }]);
});

test("visualizações e marcações Gostei no byline da fila não viram artista", () => {
  const queue = parseQueue({ contents: [{ playlistPanelRenderer: { contents: [
    { playlistPanelVideoRenderer: {
      title: { runs: [{ text: "Vídeo" }] },
      longBylineText: { runs: [
        { text: "Canal", navigationEndpoint: { browseEndpoint: { browseId: "UCcanal" } } },
        { text: " • 143 mi de visualizações • 554 mil marcações \"Gostei\"" },
      ] },
      lengthText: { runs: [{ text: "3:55" }] },
      videoId: "vid2",
      navigationEndpoint: { watchEndpoint: { videoId: "vid2" } },
    } },
  ] } }] });
  assert.deepEqual(queue[0].artists, [{ name: "Canal", id: "UCcanal" }]);
  assert.equal(queue[0].album, null);
});

test("artista com dois cabeçalhos: foto larga do imersivo, resto do responsivo", () => {
  const header = parseHeader({ contents: [
    { musicResponsiveHeaderRenderer: {
      title: { runs: [{ text: "DG e Batidão Stronda" }] },
      subtitle: { runs: [{ text: "Artista" }] },
      description: { runs: [{ text: "Dupla pernambucana." }] },
      subscriptionButton: { subscribeButtonRenderer: {
        longSubscriberCountText: { runs: [{ text: "146 mil inscritos" }] },
      } },
      thumbnail: { musicThumbnailRenderer: { thumbnail: { thumbnails: [
        { url: "https://example.invalid/avatar.jpg", width: 544, height: 544 },
      ] } } },
    } },
    { musicImmersiveHeaderRenderer: {
      title: { runs: [{ text: "DG e Batidão Stronda" }] },
      monthlyListenerCount: { runs: [{ text: "2,1 mi ouvintes mensais" }] },
      thumbnail: { musicThumbnailRenderer: { thumbnail: { thumbnails: [
        { url: "https://example.invalid/larga.jpg", width: 1440, height: 600 },
      ] } } },
    } },
  ] });
  assert.equal(header.thumbnail, "https://example.invalid/avatar.jpg");
  assert.equal(header.wideThumbnail, "https://example.invalid/larga.jpg");
  assert.equal(header.description, "Dupla pernambucana.");
  assert.equal(header.audience, "2,1 mi ouvintes mensais");

  // Só o imersivo: a própria foto larga vira thumbnail e wideThumbnail.
  const immersiveOnly = parseHeader({ header: { musicImmersiveHeaderRenderer: {
    title: { runs: [{ text: "Artista" }] },
    thumbnail: { musicThumbnailRenderer: { thumbnail: { thumbnails: [
      { url: "https://example.invalid/larga.jpg", width: 1440, height: 600 },
    ] } } },
  } } });
  assert.equal(immersiveOnly.thumbnail, "https://example.invalid/larga.jpg");
  assert.equal(immersiveOnly.wideThumbnail, "https://example.invalid/larga.jpg");

  // Álbum quadrado não inventa foto larga.
  const album = parseHeader({ header: { musicResponsiveHeaderRenderer: {
    title: { runs: [{ text: "Dois" }] },
    subtitle: { runs: [{ text: "Álbum • 1986" }] },
    thumbnail: { musicThumbnailRenderer: { thumbnail: { thumbnails: [
      { url: "https://example.invalid/capa.jpg", width: 544, height: 544 },
    ] } } },
  } } });
  assert.equal(album.wideThumbnail, "");
});
