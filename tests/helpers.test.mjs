import test from "node:test";
import assert from "node:assert/strict";
import {
  MARQUEE_SPEED_PX_S, instrumentalGap, lyricLineProgress, marqueeDuration, marqueeNeeded,
  marqueePlan, nextPlayableIndex, pullDownShouldClose, reorderQueue,
  sheetDragShouldClose, swipeDirection,
} from "../app/player-helpers.js";
import { collectContinuation, collectSections } from "../app/parser.js";

const lines = [
  { time: 10, text: "primeira" },
  { time: 14, text: "segunda" },
  { time: 40, text: "volta a voz" },
];

test("pausa instrumental longa gera indicador com contagem", () => {
  const gap = instrumentalGap(lines, 30);
  assert.equal(gap.nextIndex, 2);
  assert.equal(Math.ceil(gap.secondsLeft), 10);
});
test("antes da primeira linha longa também indica", () => {
  assert.equal(instrumentalGap(lines, 2).nextIndex, 0);
});
test("intervalo curto não indica", () => {
  assert.equal(instrumentalGap(lines, 11), null);
  assert.equal(instrumentalGap(lines, 39.8), null);
});
test("progresso karaokê dentro da linha", () => {
  assert.equal(lyricLineProgress(lines, 0, 10), 0);
  assert.equal(lyricLineProgress(lines, 0, 12), 0.5);
  assert.equal(lyricLineProgress(lines, 0, 99), 1);
  assert.equal(lyricLineProgress(lines, 2, 50, 60), 0.5); // última: até o fim
  assert.equal(lyricLineProgress(lines, -1, 12), 0);
});
test("pulo de bloqueadas não repete índice e esgota", () => {
  assert.equal(nextPlayableIndex(4, 1, new Set([1])), 2);
  assert.equal(nextPlayableIndex(4, 3, new Set([3, 0])), 1);
  assert.equal(nextPlayableIndex(2, 0, new Set([0, 1])), -1);
  assert.equal(nextPlayableIndex(0, 0, new Set()), -1);
});
test("marquee só com overflow real", () => {
  assert.equal(marqueeNeeded(300, 200), true);
  assert.equal(marqueeNeeded(201, 200), false);
  assert.equal(marqueeDuration(0), 0);
});

test("marquee do par: mesma velocidade, mesmo ciclo, curto espera", () => {
  const plan = marqueePlan([300, 100]);
  const [long, short] = plan.lines;
  // Mesma velocidade em px/s nas duas linhas.
  assert.equal(long.shift / long.travelSeconds, MARQUEE_SPEED_PX_S);
  assert.equal(short.shift / short.travelSeconds, MARQUEE_SPEED_PX_S);
  // Curto chega antes, espera no fim e volta terminando junto.
  assert.ok(short.arriveAt < long.arriveAt);
  assert.ok(short.returnStartAt > long.returnStartAt);
  assert.equal(short.returnEndAt, long.returnEndAt);
  // Ciclo único para o par; linha sem overflow não rola.
  assert.ok(plan.duration > 0);
  assert.equal(marqueePlan([300, 0]).lines[1], null);
  assert.equal(marqueePlan([0, 0]).duration, 0);
});
test("gestos: lateral troca, vertical não", () => {
  assert.equal(swipeDirection(-90, 10), 1);
  assert.equal(swipeDirection(90, 10), -1);
  assert.equal(swipeDirection(-90, 120), 0);
  assert.equal(swipeDirection(-30, 0), 0);
  assert.equal(pullDownShouldClose(160, 20), true);
  assert.equal(pullDownShouldClose(80, 0), false);
});

const responsive = (title, subtitle, endpoint) => ({
  musicResponsiveListItemRenderer: {
    flexColumns: [
      { musicResponsiveListItemFlexColumnRenderer: { text: { runs: [{ text: title, navigationEndpoint: endpoint }] } } },
      { musicResponsiveListItemFlexColumnRenderer: { text: { runs: [{ text: subtitle }] } } },
    ],
    thumbnail: { musicThumbnailRenderer: { thumbnail: { thumbnails: [{ url: "https://x/y.jpg", width: 120 }] } } },
  },
});

test("busca Tudo: itemSectionRenderer agrupa por tipo sem duplicar", () => {
  const json = { contents: [
    { musicCardShelfRenderer: { title: { simpleText: "Artista Exemplo" }, contents: [
      responsive("Música de Exemplo", "Música • Artista Exemplo", { watchEndpoint: { videoId: "v1" } }),
    ] } },
    { itemSectionRenderer: { contents: [responsive("Música de Exemplo", "Música • Artista Exemplo", { watchEndpoint: { videoId: "v1" } })] } },
    { itemSectionRenderer: { contents: [responsive("Banco", "Música • Artista Exemplo", { watchEndpoint: { videoId: "v2" } })] } },
    { itemSectionRenderer: { contents: [responsive("333", "Álbum • Artista Exemplo • 2024", { browseEndpoint: { browseId: "MPREb_1" } })] } },
    { itemSectionRenderer: { contents: [responsive("Podcast X", "Podcast", { browseEndpoint: { browseId: "MPSP1" } })] } },
  ] };
  const sections = collectSections(json);
  const titles = sections.map((s) => [s.title, s.items.length]);
  assert.deepEqual(titles, [["Top resultados", 1], ["Músicas", 1], ["Álbuns", 1], ["Podcasts", 1]]);
});

test("prateleira expõe continuação e moreBrowse", () => {
  const json = { contents: [{ musicCarouselShelfRenderer: {
    header: { musicCarouselShelfBasicHeaderRenderer: {
      title: { simpleText: "Álbuns" },
      moreContentButton: { buttonRenderer: { navigationEndpoint: { browseEndpoint: { browseId: "MPAD1", params: "p1" } } } },
    } },
    contents: [responsive("333", "Álbum • Artista Exemplo", { browseEndpoint: { browseId: "MPREb_1" } })],
    continuations: [{ nextContinuationData: { continuation: "TOKEN1" } }],
  } }] };
  const [section] = collectSections(json);
  assert.equal(section.continuation, "TOKEN1");
  assert.deepEqual(section.moreBrowse, { browseId: "MPAD1", params: "p1" });
  const page = collectContinuation(json);
  assert.equal(page.items.length, 1);
  assert.equal(page.continuation, "TOKEN1");
});

test("reordenar fila arrastando: índice atual acompanha", () => {
  const q = ["a", "b", "c", "d"];
  // Arrastar "a" para depois de "c" (insertAt=3): atual era "b".
  let r = reorderQueue(q, 1, 0, 3);
  assert.deepEqual(r.queue, ["b", "c", "a", "d"]);
  assert.equal(r.queueIndex, 0);
  assert.equal(r.moved, true);
  // Arrastar a própria atual para o fim.
  r = reorderQueue(q, 1, 1, 4);
  assert.deepEqual(r.queue, ["a", "c", "d", "b"]);
  assert.equal(r.queueIndex, 3);
  // Arrastar de baixo para cima da atual.
  r = reorderQueue(q, 1, 3, 0);
  assert.deepEqual(r.queue, ["d", "a", "b", "c"]);
  assert.equal(r.queueIndex, 2);
  // Soltar no próprio lugar ou logo depois: no-op, sem mutar.
  for (const at of [1, 2]) {
    r = reorderQueue(q, 1, 1, at);
    assert.deepEqual(r.queue, q);
    assert.equal(r.queueIndex, 1);
    assert.equal(r.moved, false);
  }
  assert.deepEqual(q, ["a", "b", "c", "d"]);
  // Índices inválidos: no-op.
  assert.equal(reorderQueue(q, 1, -1, 2).moved, false);
  assert.equal(reorderQueue(q, 1, 0, 9).moved, false);
  assert.equal(reorderQueue([], -1, 0, 0).moved, false);
});

import { planShuffleAhead, preloadWindowIndices } from "../app/player-helpers.js";

test("janela de pré-carga: 3 à frente e 1 atrás, por prioridade", () => {
  assert.deepEqual(
    preloadWindowIndices({ queueLength: 10, queueIndex: 4 }),
    [{ index: 5, offset: 1 }, { index: 6, offset: 2 },
     { index: 7, offset: 3 }, { index: 3, offset: -1 }]);
  // Pular duas cai no +3, que já estava na janela.
  const window = preloadWindowIndices({ queueLength: 10, queueIndex: 6 });
  assert.deepEqual(window.map((e) => e.index), [7, 8, 9, 5]);
});

test("janela dá a volta, pula bloqueadas e não repete em fila curta", () => {
  assert.deepEqual(
    preloadWindowIndices({ queueLength: 10, queueIndex: 9, blockedIndices: [0, 8] })
      .map((e) => e.index),
    [1, 2, 3, 7]);
  // Fila de 3: atrás é o +2, já pré-carregado — sem duplicar.
  assert.deepEqual(
    preloadWindowIndices({ queueLength: 3, queueIndex: 0 }).map((e) => e.index),
    [1, 2]);
  assert.deepEqual(preloadWindowIndices({ queueLength: 1, queueIndex: 0 }), []);
  assert.deepEqual(preloadWindowIndices({ queueLength: 0, queueIndex: -1 }), []);
});

test("janela no aleatório usa os próximos decididos, atrás é o anterior", () => {
  assert.deepEqual(
    preloadWindowIndices({ queueLength: 10, queueIndex: 4, shuffleAhead: [8, 1, 6] }),
    [{ index: 8, offset: 1 }, { index: 1, offset: 2 },
     { index: 6, offset: 3 }, { index: 3, offset: -1 }]);
});

test("plano do aleatório: 3 decididos, preserva válidos, sem repetir", () => {
  const plan = planShuffleAhead({
    queueLength: 10, queueIndex: 4, existing: [7, 4, 7], random: () => 0 });
  assert.equal(plan.length, 3);
  assert.equal(plan[0], 7); // já pré-carregado continua primeiro
  assert.equal(new Set(plan).size, 3);
  assert.ok(!plan.includes(4));
  // Fila curta/bloqueada: plano menor, sem laço.
  assert.deepEqual(planShuffleAhead({
    queueLength: 3, queueIndex: 0, blockedIndices: [2], random: () => 0 }), [1]);
  assert.deepEqual(planShuffleAhead({ queueLength: 1, queueIndex: 0 }), []);
});

test("bottom sheet fecha arrastando para baixo: limiar, flick e vertical", () => {
  assert.equal(sheetDragShouldClose(130, 10, 0, 600), true); // limiar 120
  assert.equal(sheetDragShouldClose(80, 10, 0, 600), false); // volta suave
  assert.equal(sheetDragShouldClose(70, 0, 0, 300), true); // limiar 66
  assert.equal(sheetDragShouldClose(40, 5, 0.8, 600), true); // flick
  assert.equal(sheetDragShouldClose(40, 5, 0.2, 600), false);
  assert.equal(sheetDragShouldClose(200, 180, 1, 600), false); // não é vertical
  assert.equal(sheetDragShouldClose(-50, 0, 1, 600), false);
});
