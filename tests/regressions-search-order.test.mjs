import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { collectSections, orderSearchSections, withTopArtist } from "../app/parser.js";

const read = (rel) => fs.readFileSync(new URL(rel, import.meta.url), "utf8");
const app = read("../app/app.js");
const api = read("../app/api.js");
const css = read("../app/styles.css");

const sec = (title, items, pos) => ({ title, items, _pos: pos });
const track = (title, artists = []) => ({ type: "track", title, videoId: title, artists });
const titles = (sections) => sections.map((s) => s.title);

test("buscar música põe Músicas primeiro, Episódios por último", () => {
  // Caso real: "liame" abria com episódios de podcast.
  const sections = [
    sec("Episódios", [{ type: "episode", title: "L'étonnante histoire", browseId: "e1" }], 0),
    sec("Músicas", [track("Liame", [{ name: "Teto" }]), track("À BEIRA")], 1),
    sec("Álbuns", [{ type: "album", title: "Froid Dans Liame", browseId: "a1" }], 2),
    sec("Podcasts", [{ type: "podcast", title: "Liame Pod", browseId: "p1" }], 3),
  ];
  assert.deepEqual(titles(orderSearchSections(sections, "liame")),
    ["Músicas", "Álbuns", "Podcasts", "Episódios"]);
});

test("buscar artista põe o artista primeiro; álbum idem", () => {
  const base = [
    sec("Músicas", [track("M4", [{ name: "Artista Exemplo" }])], 0),
    sec("Álbuns", [{ type: "album", title: "333", browseId: "a1" }], 1),
    sec("Episódios", [{ type: "episode", title: "Artista Exemplo entrevista", browseId: "e1" }], 2),
  ];
  const artists = [{ title: "Artistas", items: [
    { type: "artist", title: "Artista Exemplo", browseId: "UC1" }] }];
  assert.deepEqual(
    titles(orderSearchSections(withTopArtist(base, "artista exemplo", artists), "artista exemplo")),
    ["Artista", "Músicas", "Álbuns", "Episódios"]);
  // Nome do álbum: Álbuns na frente das músicas sem correspondência.
  assert.deepEqual(titles(orderSearchSections(base, "333")),
    ["Álbuns", "Músicas", "Episódios"]);
});

test("sem correspondência, vale a ordem de relevância da API", () => {
  const sections = [
    sec("Playlists", [{ type: "playlist", title: "Trap Brasil", browseId: "pl1" }], 5),
    sec("Músicas", [track("Outra")], 2),
    sec("Álbuns", [{ type: "album", title: "Disco", browseId: "a1" }], 9),
  ];
  assert.deepEqual(titles(orderSearchSections(sections, "xyz")),
    ["Músicas", "Playlists", "Álbuns"]);
  // Busca "Tudo" ordena; filtro específico e reset p/ Tudo intactos.
  assert.match(api, /orderSearchSections\(/);
  assert.match(app, /search:v6:/);
  assert.match(app, /searchFilter = null/);
});

test("soltos agrupam na ordem em que a API devolveu", () => {
  const responsive = (title, subtitle, endpoint) => ({
    musicResponsiveListItemRenderer: {
      flexColumns: [
        { musicResponsiveListItemFlexColumnRenderer: { text: { runs: [{ text: title }] } } },
        { musicResponsiveListItemFlexColumnRenderer: { text: { runs: [{ text: subtitle }] } } },
      ],
      thumbnail: { musicThumbnailRenderer: { thumbnail: { thumbnails: [{ url: "https://x/y.jpg", width: 120 }] } } },
      navigationEndpoint: endpoint,
    },
  });
  const json = { contents: [
    { itemSectionRenderer: { contents: [responsive("Ep 1", "Episódio", { browseEndpoint: { browseId: "MPEDabc123" } })] } },
    { itemSectionRenderer: { contents: [responsive("Liame", "Música • Teto", { watchEndpoint: { videoId: "v1" } })] } },
    { itemSectionRenderer: { contents: [responsive("Disco", "Álbum • Teto", { browseEndpoint: { browseId: "MPREb_1" } })] } },
  ] };
  const sections = collectSections(json);
  // _pos preserva a relevância; a ordenação da busca joga Episódios p/ o fim.
  assert.deepEqual(titles(orderSearchSections(sections, "liame")),
    ["Músicas", "Álbuns", "Episódios"]);
});

test("play de hover pequeno no canto, em todo card", () => {
  // O botão da capa ocupa o quadrado; o .card-play NÃO herda isso
  // (era o círculo vermelho gigante, inclusive artista redondo).
  assert.match(css, /\.card-cover > button:not\(\.card-play\) \{ position: absolute; inset: 0;/);
  assert.doesNotMatch(css, /\.card-cover > button \{/);
  assert.match(css, /\.card-play \{\s*position: absolute; left: auto; top: auto; right: 8px; bottom: 8px; width: 44px; height: 44px;/);
});

test("home abre com reserva em vez de tela de erro", () => {
  // API falhou/vazia: Explorar em cache + conteúdo pessoal.
  assert.match(app, /dataCache\.get\("explore"\)/);
  assert.match(app, /carregar a página inicial falhou \(usando reserva\)/);
  // Seção quebrada some sozinha; pós-pintura não derruba a home.
  assert.match(app, /function safeHomeHtml/);
  assert.match(app, /safeHomeHtml\(\(\) => homeSectionHtml\(sec\)/);
  // Home sem seções não fica em cache.
  assert.match(api, /home sem seções/);
});

test("baixada aparece e toca, sem filtro de vídeo/bloqueio", () => {
  // Baixada antiga sem videoType e capa larga era tratada como
  // vídeo: lista vazia e "todas bloqueadas" ao tocar.
  assert.match(app, /track: \{ \.\.\.d\.track, type: "track", downloaded: true \}/);
  assert.match(app, /if \(!item \|\| item\.downloaded\) return false;/);
  assert.match(app, /const isBlockedItem = \(item\) => !item\?\.downloaded &&/);
  assert.doesNotMatch(app, /if \(!keepBlocked && isVideoItem\(item\)\) return "";/); // linha toca
  assert.match(app, /fromDownloads \? all : visible\(all\)\)/);
  assert.match(app, /downloaded: Boolean\(t\.downloaded\)/);
});

test("falha no meio retoma na mesma faixa e posição", () => {
  // Espera o download por ranges em andamento em vez de baixar
  // em paralelo (teto de ritmo) e toca do Blob na posição.
  assert.match(app, /const foreground = foregroundDownloads\.get\(track\.videoId\);/);
  assert.match(app, /aguardando download em andamento/);
  // Renovação por URL direta (403) só no começo da faixa.
  assert.match(app, /if \(!streamRetried && position <= 2 &&/);
  // Última tentativa com espera antes de pular, avisando no log.
  assert.match(app, /finalRescueTried/);
  assert.match(app, /última tentativa em/);
  assert.ok(app.indexOf("finalRescueTried.add") <
    app.indexOf("Pulando para a próxima"));
});
