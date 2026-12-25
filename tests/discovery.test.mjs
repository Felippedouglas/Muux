import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  collectSections, findRelatedBrowseId, parseCredits, parseItem,
} from "../app/parser.js";
const read = (rel) => fs.readFileSync(new URL(rel, import.meta.url), "utf8");

test("momentos/gêneros: categoria com params e cor", () => {
  const json = { contents: [{ gridRenderer: {
    header: { gridHeaderRenderer: { title: { runs: [{ text: "Gêneros" }] } } },
    items: [{ musicNavigationButtonRenderer: {
      buttonText: { runs: [{ text: "Rock" }] },
      solid: { leftStripeColor: 4278232339 },
      clickCommand: { browseEndpoint: {
        browseId: "FEmusic_moods_and_genres_category", params: "ggMPOg1u" } },
    } }],
  } }] };
  const [section] = collectSections(json);
  assert.equal(section.title, "Gêneros");
  assert.equal(section.items[0].type, "category");
  assert.equal(section.items[0].params, "ggMPOg1u");
  assert.match(section.items[0].color, /^#[0-9a-f]{6}$/);
});

test("podcast e episódio classificados", () => {
  const podcast = parseItem({ musicTwoRowItemRenderer: {
    title: { runs: [{ text: "Programa" }] },
    subtitle: { runs: [{ text: "Autor" }] },
    navigationEndpoint: { browseEndpoint: { browseId: "MPSPPLabc" } },
  } });
  assert.equal(podcast.type, "podcast");
  const episode = parseItem({ musicMultiRowListItemRenderer: {
    title: { runs: [{ text: "Episódio 1" }] },
    subtitle: { runs: [{ text: "há 2 dias" }] },
    onTap: { watchEndpoint: { videoId: "abc123",
      watchEndpointMusicSupportedConfigs: { watchEndpointMusicConfig: {
        musicVideoType: "MUSIC_VIDEO_TYPE_PODCAST_EPISODE" } } } },
  } });
  assert.equal(episode.type, "episode");
  assert.equal(episode.videoId, "abc123");
  const fromSearch = parseItem({ musicResponsiveListItemRenderer: {
    flexColumns: [
      { musicResponsiveListItemFlexColumnRenderer: { text: { runs: [{
        text: "Episódio 2",
        navigationEndpoint: { browseEndpoint: { browseId: "MPEDxyz789" } },
      }] } } },
    ],
  } });
  assert.equal(fromSearch.type, "episode");
  assert.equal(fromSearch.videoId, "xyz789");
});

test("relacionadas: browseId da aba do next", () => {
  const json = { tabs: [
    { tabRenderer: { title: { runs: [{ text: "Letra" }] },
      endpoint: { browseEndpoint: { browseId: "MPLYt_abc" } } } },
    { tabRenderer: { title: { runs: [{ text: "Relacionados" }] },
      endpoint: { browseEndpoint: { browseId: "MPTRt_abc" } } } },
  ] };
  assert.equal(findRelatedBrowseId(json), "MPTRt_abc");
});

test("créditos: seções do diálogo MPTC", () => {
  const json = { onResponseReceivedActions: [{ openPopupAction: { popup: {
    dismissableDialogRenderer: { sections: [
      { dismissableDialogContentSectionRenderer: {
        title: { runs: [{ text: "Interpretação de" }] },
        subtitle: { runs: [{ text: "Artista" }] } } },
      { dismissableDialogContentSectionRenderer: {
        title: { runs: [{ text: "Composição de" }] },
        subtitle: { runs: [{ text: "A" }, { text: "\n" }, { text: "B" }] } } },
    ] },
  } } }] };
  assert.deepEqual(parseCredits(json), [
    { title: "Interpretação de", names: ["Artista"] },
    { title: "Composição de", names: ["A", "B"] },
  ]);
  assert.deepEqual(parseCredits({}), []);
});

test("descoberta só carrega na tela e busca tem podcasts/episódios", () => {
  const app = read("../app/app.js");
  const api = read("../app/api.js");
  assert.match(api, /FEmusic_moods_and_genres/);
  assert.match(api, /FEmusic_new_releases/);
  assert.match(api, /FEmusic_podcasts/);
  assert.match(api, /podcasts: "EgWKAQJQ/);
  assert.match(api, /episodes: "EgWKAQJI/);
  assert.match(app, /lazyCatalogHtml\("releases"\)/);
  assert.match(app, /lazyCatalogHtml\("moods"\)/);
  // Seção de atalhos "Humores e gêneros" fora: os botões do topo bastam.
  assert.match(app, /humores e gêneros\$\/i/);
  assert.match(app, /lazyCatalogHtml\("podcasts"\)/);
  assert.match(app, /\["podcasts", "Podcasts"\], \["episodes", "Episódios"\]/);
  assert.match(app, /data-track-lazy="related"/);
  assert.match(app, /data-track-lazy="credits"/);
  assert.match(app, /open-discography/);
});

test("paradas por país e comunidade (sem vídeo)", () => {
  const app = read("../app/app.js");
  const api = read("../app/api.js");
  const html = read("../app/index.html");
  assert.match(api, /CHART_COUNTRIES/);
  assert.match(api, /\["ZZ", "Global"\]/);
  assert.match(api, /selectedValues: \[code\]/);
  assert.match(api, /community:/);
  assert.match(app, /\["community", "Comunidade"\]/);
  assert.match(app, /chartsBlockHtml\(\)/);
  assert.match(app, /data-action="charts-country"/);
  assert.match(app, /lazyCatalogHtml\(`charts:\$\{chartsCountry\}`\)/);
  // Só áudio: sem botão de vídeo.
  assert.doesNotMatch(html, /data-video-toggle/);
  assert.doesNotMatch(app, /videoMode/);
});
