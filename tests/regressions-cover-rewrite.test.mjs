import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { buildHomeFeed, isVideoTrack } from "../app/home-feed.js";

const read = (rel) => fs.readFileSync(new URL(rel, import.meta.url), "utf8");
const app = read("../app/app.js");
const css = read("../app/styles.css");

test("reescrita de capa só no formato comprovado, com reserva", () => {
  // Host googleusercontent + sufixo de tamanho no fim, sem query:
  // a regex antiga comia o resto da URL e quebrava as capas.
  assert.match(app, /GOOGLE_THUMB_RE/);
  assert.match(app, /lh3\|yt3/);
  assert.doesNotMatch(app, /=w\\d\+-h\\d\+\[\^&\]\*/);
  // Cadeia transformada -> original -> vídeo -> remove.
  assert.match(app, /imgFallbackAttrs\(candidates\.slice\(1\)\)/);
  assert.match(app, /this\.remove\(\)/);
  // hqdefault (barras embutidas) vira mqdefault limpo.
  assert.match(app, /mqdefault\.jpg/);
  assert.doesNotMatch(app, /\/hqdefault\.jpg/);
});

test("card quadrado com capa preenchendo tudo", () => {
  assert.match(css, /\.card-cover \{[^}]*aspect-ratio: 1 \/ 1;/);
  assert.match(css, /\.card-cover img \{ position: absolute; inset: 0;[^}]*object-fit: cover;/);
  assert.doesNotMatch(css, /\.card\.is-video|\.video-shelf|\.video-grid/);
});

test("vídeo fora da home, histórico e destaques", () => {
  assert.equal(isVideoTrack({ type: "track", videoId: "a",
    videoType: "MUSIC_VIDEO_TYPE_OMV" }), true);
  assert.equal(isVideoTrack({ type: "track", videoId: "b",
    thumbnail: "https://i.ytimg.com/vi/b/hqdefault.jpg" }), true);
  assert.equal(isVideoTrack({ type: "track", videoId: "c",
    thumbnail: "https://lh3.googleusercontent.com/x=w1280-h720-l90-rj" }), true);
  assert.equal(isVideoTrack({ type: "track", videoId: "d",
    videoType: "MUSIC_VIDEO_TYPE_ATV",
    thumbnail: "https://lh3.googleusercontent.com/x=w544-h544-l90-rj" }), false);
  const audio = (i) => ({ type: "track", videoId: `a${i}`, title: `Música ${i}`,
    artists: [{ name: `Artista ${i}` }],
    thumbnail: "https://lh3.googleusercontent.com/x=w544-h544-l90-rj" });
  const history = [
    { type: "track", videoId: "v1", title: "Novo Balanço",
      artists: [{ name: "Veigh" }], videoType: "MUSIC_VIDEO_TYPE_OMV",
      thumbnail: "https://i.ytimg.com/vi/v1/hqdefault.jpg" },
    ...Array.from({ length: 8 }, (_, i) => audio(i)),
  ];
  const feed = buildHomeFeed({ history });
  const titles = [...feed.highlights, ...feed.sections.flatMap((s) => s.items)]
    .map((i) => i.title);
  assert.ok(!titles.includes("Novo Balanço"));
  assert.ok(titles.includes("Música 0"));
});

test("vídeo fora do card; faixa tipo vídeo toca na lista", () => {
  assert.match(app, /fromDownloads \? all : visible\(all\)\)\.map\(cleanTrack\)/);
  assert.match(app, /function cardHtml\(item, sectionTitle = ""\) \{\n  if \(isBlockedItem\(item\) \|\| isVideoItem\(item, sectionTitle\)\) return "";/);
  assert.match(app, /function homeSectionHtml\(section\) \{[\s\S]*?audioOnly\(section\.items, section\.title\)/);
});
