import { test } from "node:test";
import assert from "node:assert/strict";
import {
  addListenSeconds, archivePastMonths, formatMinutes, monthKey,
  normalizeListenLog, periodRange, recordListenEvent, seedFromHistory,
  summarizePeriod,
} from "../app/insights.js";

// Datas sempre locais (ano, mês-1, dia, hora): monthKey, mês
// civil e byHour são no fuso de quem ouve, então os testes não
// podem depender do fuso da máquina que roda a suíte.
const at = (y, m, d, h = 0, min = 0) => new Date(y, m - 1, d, h, min).getTime();
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

const track = (id, title = `Faixa ${id}`, extra = {}) => ({
  type: "track", videoId: id, title,
  artists: [{ name: "Artista Um", id: "UC1" }],
  album: { id: "MPRE1", name: "Álbum Um" }, thumbnail: "t.jpg",
  ...extra,
});
const event = (id, when, seconds = 0, extra = {}) => ({
  videoId: id, title: `Faixa ${id}`,
  artists: [{ name: "Artista Um", id: "UC1" }],
  album: { id: "MPRE1", name: "Álbum Um" }, thumbnail: "t.jpg",
  at: when, seconds, ...extra,
});

test("normalizeListenLog limpa, ordena e corta mantendo os mais recentes", () => {
  const log = normalizeListenLog([
    event("c", at(2026, 12, 23, 10), 30),
    event("a", at(2026, 12, 21, 10), -5), // seconds negativo vira 0
    event("b", at(2026, 12, 22, 10), "abc"),
    null,
    { title: "sem id", at: at(2026, 12, 22) },
    { videoId: "x", at: at(2026, 12, 22) }, // sem título
    event("y", 0), // at inválido
    event("z", "nada"),
  ]);
  assert.deepEqual(log.map((e) => e.videoId), ["a", "b", "c"]);
  assert.deepEqual(log.map((e) => e.seconds), [0, 0, 30]);

  // Cap mantém os mais recentes, ainda em ordem crescente.
  const many = Array.from({ length: 10 }, (_, i) => event(`v${i}`, at(2026, 12, 1) + i * HOUR));
  assert.deepEqual(
    normalizeListenLog(many, 3).map((e) => e.videoId), ["v7", "v8", "v9"]);
  assert.deepEqual(normalizeListenLog(null), []);
  assert.deepEqual(normalizeListenLog("lixo"), []);
});

test("normalizeListenLog limpa artistas e álbum só pelo nome", () => {
  const [e] = normalizeListenLog([{
    videoId: " v1 ", title: "  Música  ",
    artists: [
      { name: " Ana ", id: null }, { name: "Ana", id: "UC9" },
      { name: "" }, null, { id: "UC2" },
    ],
    album: { name: "Disco Sem Id" }, thumbnail: 42,
    at: at(2026, 12, 23, 9), seconds: 12,
  }]);
  assert.equal(e.videoId, "v1");
  assert.equal(e.title, "Música");
  // Sem duplicar a artista; o id que chegou depois completa.
  assert.deepEqual(e.artists, [{ name: "Ana", id: "UC9" }]);
  assert.deepEqual(e.album, { id: null, name: "Disco Sem Id" });
  assert.equal(e.thumbnail, "");

  const [semAlbum] = normalizeListenLog([
    event("v2", at(2026, 12, 23), 0, { album: { id: "", name: " " } }),
  ]);
  assert.equal(semAlbum.album, null);
});

test("recordListenEvent acrescenta play com seconds 0 e ignora faixa inválida", () => {
  const log = [];
  const returned = recordListenEvent(log, track("a"), at(2026, 12, 23, 14));
  assert.equal(returned, log);
  assert.deepEqual(log, [{
    videoId: "a", title: "Faixa a",
    artists: [{ name: "Artista Um", id: "UC1" }],
    album: { id: "MPRE1", name: "Álbum Um" }, thumbnail: "t.jpg",
    at: at(2026, 12, 23, 14), seconds: 0,
  }]);
  recordListenEvent(log, { title: "sem id" }, at(2026, 12, 23, 15));
  recordListenEvent(log, track("b"), NaN);
  assert.equal(log.length, 1);
  // Log que não é lista vira lista nova.
  assert.equal(recordListenEvent(null, track("a"), at(2026, 12, 23)).length, 1);
});

test("addListenSeconds credita o evento mais recente da faixa, só se recente", () => {
  const t0 = at(2026, 12, 23, 10);
  const log = [event("a", t0), event("b", t0 + HOUR), event("a", t0 + 2 * HOUR)];

  assert.equal(addListenSeconds(log, "a", 90, t0 + 2 * HOUR + 60000), true);
  assert.equal(addListenSeconds(log, "a", 30, t0 + 2 * HOUR + 120000), true);
  // Só o play mais recente da faixa "a" recebeu; o antigo, não.
  assert.deepEqual(log.map((e) => e.seconds), [0, 0, 120]);

  // Play iniciado há 2h ou mais não recebe mais tempo.
  assert.equal(addListenSeconds(log, "b", 60, t0 + HOUR + 2 * HOUR), false);
  assert.equal(addListenSeconds(log, "b", 60, t0 + HOUR + 2 * HOUR - 1), true);
  assert.equal(log[1].seconds, 60);

  assert.equal(addListenSeconds(log, "desconhecida", 60, t0), false);
  assert.equal(addListenSeconds(log, "a", 0, t0 + 2 * HOUR), false);
  assert.equal(addListenSeconds(log, "a", -10, t0 + 2 * HOUR), false);
  assert.equal(addListenSeconds(null, "a", 60, t0), false);
});

test("monthKey e periodRange: janelas móveis, mês civil e tudo", () => {
  const now = at(2026, 12, 23, 14, 30);
  assert.equal(monthKey(now), "2026-12");
  assert.equal(monthKey(at(2026, 1, 5)), "2026-01");
  assert.equal(monthKey(NaN), null);

  assert.deepEqual(periodRange("24h", now), { from: now - DAY, to: now });
  assert.deepEqual(periodRange("7d", now), { from: now - 7 * DAY, to: now });
  assert.deepEqual(periodRange("30d", now), { from: now - 30 * DAY, to: now });
  // Mês civil: do dia 1 local até agora, não "últimos 30 dias".
  assert.deepEqual(periodRange("month", now), { from: at(2026, 12, 1), to: now });
  assert.deepEqual(periodRange("all", now), { from: 0, to: now });
  assert.deepEqual(periodRange("desconhecido", now), { from: 0, to: now });
});

test("fronteiras dos períodos: pontas entram, fora fica de fora", () => {
  const now = at(2026, 12, 23, 14, 30);
  const log = [
    event("antes-24h", now - DAY - 1, 10),
    event("exato-24h", now - DAY, 20),
    event("agora", now, 40),
    event("futuro", now + 1, 80),
    event("antes-7d", now - 7 * DAY - 1, 10),
    event("exato-7d", now - 7 * DAY, 20),
  ];
  const last24 = summarizePeriod(log, periodRange("24h", now));
  assert.equal(last24.plays, 2);
  assert.equal(last24.seconds, 60);
  const last7 = summarizePeriod(log, periodRange("7d", now));
  assert.equal(last7.plays, 4); // exato-7d, antes-24h, exato-24h, agora
  assert.equal(last7.seconds, 90);

  // Mês civil: 30/11 23:59 fora, 01/12 00:00 dentro.
  const civil = summarizePeriod([
    event("novembro", at(2026, 11, 30, 23, 59), 100),
    event("dezembro", at(2026, 12, 1, 0, 0), 200),
  ], periodRange("month", now));
  assert.equal(civil.plays, 1);
  assert.equal(civil.seconds, 200);
  assert.equal(civil.topTracks[0].track.videoId, "dezembro");
});

test("tops de faixa, artista e álbum somam plays e segundos", () => {
  const base = at(2026, 12, 23, 20);
  const duo = [{ name: "Ana", id: "UC1" }, { name: "Beto", id: null }];
  const log = [
    event("a", base, 100, { artists: duo, album: { id: "AL1", name: "Disco Um" } }),
    event("a", base + HOUR, 50, { artists: duo, album: { id: "AL1", name: "Disco Um" } }),
    event("b", base + 2 * HOUR, 300, {
      artists: [{ name: "Ana", id: "UC1" }], album: { id: null, name: "Disco Dois" },
    }),
    event("c", base + 3 * HOUR, 10, {
      artists: [{ name: "Cida", id: null }], album: null, // sem álbum: fora do top
    }),
  ];
  const s = summarizePeriod(log, { from: 0, to: base + DAY });

  assert.equal(s.plays, 4);
  assert.equal(s.seconds, 460);
  assert.equal(s.minutes, 7);
  // Top de faixas pelo tempo ouvido: b (300s) antes de a (150s, 2 plays).
  assert.deepEqual(
    s.topTracks.map((t) => [t.track.videoId, t.plays, t.seconds]),
    [["b", 1, 300], ["a", 2, 150], ["c", 1, 10]]);
  assert.equal(s.topTracks[0].track.title, "Faixa b");
  // Cada artista da faixa recebe play e tempo inteiros.
  assert.deepEqual(
    s.topArtists.map((a) => [a.name, a.plays, a.seconds]),
    [["Ana", 3, 450], ["Beto", 2, 150], ["Cida", 1, 10]]);
  // Id e capa do artista acompanham o top (imagem na tela).
  assert.equal(s.topArtists[0].id, "UC1");
  assert.equal(s.topArtists[0].thumbnail, "t.jpg");
  // Álbum só pelo nome também entra; faixa sem álbum, não.
  assert.deepEqual(
    s.topAlbums.map((a) => [a.album.name, a.plays, a.seconds]),
    [["Disco Dois", 1, 300], ["Disco Um", 2, 150]]);
  assert.equal(s.topAlbums[0].album.id, null);
  assert.equal(s.topAlbums[1].album.thumbnail, "t.jpg");

  // Limit corta cada top.
  const limited = summarizePeriod(log, { from: 0, to: base + DAY, limit: 1 });
  assert.equal(limited.topTracks.length, 1);
  assert.equal(limited.topArtists.length, 1);
  assert.equal(limited.topAlbums.length, 1);
});

test("byHour atribui o tempo à hora do início e peakHour acha o pico", () => {
  const log = [
    event("a", at(2026, 12, 23, 9, 15), 120),
    event("b", at(2026, 12, 23, 9, 50), 60),
    event("c", at(2026, 12, 23, 21, 5), 180),
    event("d", at(2026, 12, 23, 21, 40), 0), // play sem tempo não move o pico
  ];
  const s = summarizePeriod(log);
  assert.equal(s.byHour.length, 24);
  assert.equal(s.byHour[9], 180);
  assert.equal(s.byHour[21], 180);
  assert.equal(s.byHour.reduce((acc, n) => acc + n, 0), s.seconds);
  // Empate entre 9h e 21h: vale a hora mais cedo.
  assert.equal(s.peakHour, 9);

  const night = summarizePeriod([...log, event("e", at(2026, 12, 23, 21, 55), 1)]);
  assert.equal(night.peakHour, 21);

  // Sem tempo ouvido (só plays zerados) não há hora de pico.
  const empty = summarizePeriod([event("a", at(2026, 12, 23, 9), 0)]);
  assert.equal(empty.plays, 1);
  assert.equal(empty.peakHour, null);
  assert.deepEqual(summarizePeriod([]), {
    seconds: 0, minutes: 0, plays: 0,
    topTracks: [], topArtists: [], topAlbums: [],
    byHour: Array(24).fill(0), peakHour: null,
  });
});

test("archivePastMonths arquiva meses passados sem apagar o log nem re-arquivar", () => {
  const now = at(2026, 12, 23, 14);
  const log = [
    event("out", at(2026, 10, 10, 20), 600),
    event("nov1", at(2026, 11, 5, 20), 300),
    event("nov2", at(2026, 11, 20, 21), 300),
    event("dez", at(2026, 12, 2, 20), 900), // mês atual: não arquiva
    event("jan", at(2027, 1, 2, 20), 900), // futuro: não arquiva
  ];
  const { archive, changed } = archivePastMonths(log, {}, now);
  assert.equal(changed, true);
  assert.deepEqual(Object.keys(archive).sort(), ["2026-10", "2026-11"]);
  assert.equal(archive["2026-11"].monthKey, "2026-11");
  assert.equal(archive["2026-11"].label, "novembro de 2026");
  assert.equal(archive["2026-11"].plays, 2);
  assert.equal(archive["2026-11"].seconds, 600);
  assert.equal(archive["2026-11"].minutes, 10);
  assert.equal(archive["2026-10"].label, "outubro de 2026");
  // O log continua inteiro: arquivar não apaga histórico.
  assert.equal(log.length, 5);

  // Segunda rodada não re-arquiva nem mexe no que já existe,
  // mesmo se o log ganhou play tardio daquele mês.
  const before = archive["2026-11"];
  log.push(event("nov3", at(2026, 11, 25, 20), 9999));
  const again = archivePastMonths(log, archive, now);
  assert.equal(again.changed, false);
  assert.equal(again.archive["2026-11"], before);
  assert.equal(again.archive["2026-11"].seconds, 600);

  // Archive inválido vira objeto novo; sem mês passado, sem mudança.
  const fresh = archivePastMonths([event("dez", at(2026, 12, 2), 60)], null, now);
  assert.deepEqual(fresh, { archive: {}, changed: false });
});

test("seedFromHistory aproveita o histórico sem inventar tempo ouvido", () => {
  // store.history vem do mais recente para o mais antigo.
  const history = [
    { ...track("b"), playedAt: at(2026, 12, 22, 20) },
    { ...track("a"), playedAt: at(2026, 12, 21, 20) },
    { ...track("sem-data"), playedAt: 0 },
    { ...track("sem-playedat") },
    { title: "sem id", playedAt: at(2026, 12, 20, 20) },
  ];
  const seeded = seedFromHistory(history);
  assert.deepEqual(seeded.map((e) => e.videoId), ["a", "b"]);
  assert.deepEqual(seeded.map((e) => e.seconds), [0, 0]);
  assert.equal(seeded[0].at, at(2026, 12, 21, 20));
  assert.deepEqual(seedFromHistory(null), []);
});

test("formatMinutes em texto curto pt-BR", () => {
  assert.equal(formatMinutes(0), "0 min");
  assert.equal(formatMinutes(45), "0 min");
  assert.equal(formatMinutes(42 * 60), "42 min");
  assert.equal(formatMinutes(3600), "1 h");
  assert.equal(formatMinutes(3 * 3600 + 15 * 60), "3 h 15 min");
  assert.equal(formatMinutes(-90), "0 min");
  assert.equal(formatMinutes(NaN), "0 min");
});
