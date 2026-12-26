import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_SETTINGS, SETTINGS_KEY, buildDiscordActivity,
  discordActivityEssencial, discordActivityTemExtras, loadSettings,
  normalizeSettings, renderTemplate, saveSettings,
} from "../app/settings.js";

const track = {
  title: "Música de Exemplo",
  artists: [{ name: "Artista Exemplo" }, { name: "Convidado Exemplo" }],
  album: { name: "333", id: "MPREb_1" },
  thumbnail: "https://lh3.googleusercontent.com/capa.jpg",
};
const playing = { playing: true, positionSec: 30, durationSec: 180, nowMs: 1_700_000_000_000 };
const enabled = (extra = {}) => ({ discord: { enabled: true, ...extra } });

test("normalize: vazio/lixo devolve os defaults completos", () => {
  for (const raw of [undefined, null, 42, "x", [], {}, { discord: "x" }]) {
    assert.deepEqual(normalizeSettings(raw), DEFAULT_SETTINGS);
  }
  // Resultado é cópia: mexer nele não contamina os defaults.
  const out = normalizeSettings(null);
  out.discord.enabled = true;
  assert.equal(DEFAULT_SETTINGS.discord.enabled, false);
});

test("normalize: tipos errados caem no default, chaves extras somem", () => {
  const out = normalizeSettings({
    discord: {
      enabled: "sim", showCover: 0, showTimestamps: null,
      showWhenPaused: true, detailsTemplate: 123, extra: "fora",
    },
    outraSecao: { x: 1 },
  });
  assert.equal(out.discord.enabled, false);
  assert.equal(out.discord.showCover, true);
  assert.equal(out.discord.showTimestamps, true);
  assert.equal(out.discord.showWhenPaused, true);
  assert.equal(out.discord.detailsTemplate, "{titulo}");
  assert.equal("extra" in out.discord, false);
  assert.equal("outraSecao" in out, false);
});

test("normalize: applicationId legado é descartado (ID é constante do app)", () => {
  for (const v of ["123456789012345678", "abc", "", null]) {
    const out = normalizeSettings({ discord: { applicationId: v, enabled: true } });
    assert.equal("applicationId" in out.discord, false);
    assert.equal(out.discord.enabled, true); // o resto não quebra
  }
  assert.equal("applicationId" in DEFAULT_SETTINGS.discord, false);
});

test("normalize: buttonUrl só https válido, label limitado", () => {
  const d = (v) => normalizeSettings({ discord: v }).discord;
  assert.equal(d({ buttonUrl: "https://example.com/muux" }).buttonUrl,
    "https://example.com/muux");
  assert.equal(d({ buttonUrl: "http://example.com" }).buttonUrl, "");
  assert.equal(d({ buttonUrl: "javascript:alert(1)" }).buttonUrl, "");
  assert.equal(d({ buttonUrl: "https://" }).buttonUrl, "");
  assert.equal(d({ buttonLabel: "  Ouvir no Muux  " }).buttonLabel, "Ouvir no Muux");
  assert.equal(d({ buttonLabel: "x".repeat(50) }).buttonLabel.length, 32);
});

test("normalize: templates limitados a 128 chars", () => {
  const out = normalizeSettings({ discord: { detailsTemplate: "a".repeat(200) } });
  assert.equal(out.discord.detailsTemplate.length, 128);
});

test("renderTemplate: placeholders, artistas e álbum nos dois formatos", () => {
  assert.equal(renderTemplate("{titulo}", track), "Música de Exemplo");
  assert.equal(renderTemplate("{artista}", track), "Artista Exemplo, Convidado Exemplo");
  assert.equal(renderTemplate("{titulo} • {album}", track), "Música de Exemplo • 333");
  assert.equal(renderTemplate("{TITULO}", track), "Música de Exemplo");
  assert.equal(
    renderTemplate("{artista} — {album}", { title: "X", artist: "Solo", album: "Disco" }),
    "Solo — Disco",
  );
});

test("renderTemplate: limpa espaços e separadores órfãos", () => {
  assert.equal(renderTemplate("  {titulo}   -   {artista} ", { title: "Só Título" }),
    "Só Título");
  assert.equal(renderTemplate("{artista} - {titulo}", { title: "Só Título" }), "Só Título");
  assert.equal(renderTemplate("{titulo} ({album})", { title: "Só Título" }), "Só Título");
  assert.equal(renderTemplate("{album}", { title: "X" }), "");
  assert.equal(renderTemplate("", track), "");
  assert.equal(renderTemplate(null, track), "");
  assert.equal(renderTemplate("{desconhecido}", track), "{desconhecido}");
});

test("activity: desativado ou sem faixa devolve null", () => {
  assert.equal(buildDiscordActivity(null, track, playing), null);
  assert.equal(buildDiscordActivity(enabled(), null, playing), null);
  assert.equal(buildDiscordActivity(enabled(), undefined, playing), null);
});

test("activity: completa, com timestamps, capa e botão", () => {
  const activity = buildDiscordActivity(
    enabled({ buttonLabel: "Ouvir", buttonUrl: "https://example.com" }),
    track, playing,
  );
  assert.deepEqual(activity, {
    name: "Muux",
    type: 2,
    details: "Música de Exemplo",
    state: "Artista Exemplo, Convidado Exemplo",
    timestamps: { start: playing.nowMs - 30_000, end: playing.nowMs + 150_000 },
    assets: { large_image: track.thumbnail },
    buttons: [{ label: "Ouvir", url: "https://example.com" }],
  });
});

test("activity: pausado some, ou aparece sem timestamps com showWhenPaused", () => {
  const paused = { ...playing, playing: false };
  assert.equal(buildDiscordActivity(enabled(), track, paused), null);
  const shown = buildDiscordActivity(enabled({ showWhenPaused: true }), track, paused);
  assert.equal(shown.details, "Música de Exemplo");
  assert.equal("timestamps" in shown, false);
});

test("activity: timestamps respeitam showTimestamps e duração", () => {
  const sem = buildDiscordActivity(enabled({ showTimestamps: false }), track, playing);
  assert.equal("timestamps" in sem, false);
  const semDuracao = buildDiscordActivity(enabled(), track, { ...playing, durationSec: 0 });
  assert.equal("timestamps" in semDuracao, false);
  // Posição além do fim: end cairia no presente — sem timestamps,
  // presença continua (end inválido pode derrubar a exibição).
  const clamp = buildDiscordActivity(enabled(), track, { ...playing, positionSec: 999 });
  assert.equal("timestamps" in clamp, false);
  assert.equal(clamp.details, "Música de Exemplo");
});

test("activity: capa só https e só com showCover", () => {
  const http = buildDiscordActivity(enabled(), { ...track, thumbnail: "http://x/y.jpg" }, playing);
  assert.equal("assets" in http, false);
  const oculta = buildDiscordActivity(enabled({ showCover: false }), track, playing);
  assert.equal("assets" in oculta, false);
  // Sem large_text: nada de linha extra do álbum embaixo dos
  // cantores — só título e uma linha de cantores.
  const semAlbum = buildDiscordActivity(enabled(), { ...track, album: null }, playing);
  assert.equal("large_text" in semAlbum.assets, false);
});

test("activity: botão exige label e url válidos", () => {
  const soLabel = buildDiscordActivity(enabled({ buttonLabel: "Ouvir" }), track, playing);
  assert.equal("buttons" in soLabel, false);
  const urlRuim = buildDiscordActivity(
    enabled({ buttonLabel: "Ouvir", buttonUrl: "http://example.com" }), track, playing);
  assert.equal("buttons" in urlRuim, false);
});

test("activity: música sempre em details, mesmo com Linha 1 vazia", () => {
  // Template vazio não pode virar presença sem o conteúdo
  // principal: details cai para o título, como a prévia mostra.
  const soState = buildDiscordActivity(
    enabled({ detailsTemplate: "", stateTemplate: "{artista}" }), track, playing);
  assert.equal(soState.details, "Música de Exemplo");
  assert.equal(soState.state, "Artista Exemplo, Convidado Exemplo");

  const fallback = buildDiscordActivity(
    enabled({ detailsTemplate: "{album}", stateTemplate: "" }),
    { title: "Só Título", thumbnail: "" }, playing);
  assert.equal(fallback.details, "Só Título");
  assert.equal("state" in fallback, false);

  // Sem título e sem nada renderizável: nada para mostrar.
  assert.equal(buildDiscordActivity(enabled(), { title: "" }, playing), null);
});

test("load/save: round-trip, JSON corrompido e storage que lança", () => {
  const data = new Map();
  const storage = {
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => data.set(k, v),
  };
  assert.deepEqual(loadSettings(storage), DEFAULT_SETTINGS);
  const saved = saveSettings(storage, enabled({ applicationId: "123" }));
  assert.equal("applicationId" in saved.discord, false); // legado não persiste
  assert.deepEqual(loadSettings(storage), saved);
  assert.ok(data.has(SETTINGS_KEY));

  data.set(SETTINGS_KEY, "{quebrado");
  assert.deepEqual(loadSettings(storage), DEFAULT_SETTINGS);

  const broken = {
    getItem: () => { throw new Error("sem acesso"); },
    setItem: () => { throw new Error("cheio"); },
  };
  assert.deepEqual(loadSettings(broken), DEFAULT_SETTINGS);
  assert.equal(saveSettings(broken, enabled()).discord.enabled, true);
  assert.deepEqual(loadSettings(null), DEFAULT_SETTINGS);
});

test("activity: capa com URL longa demais é omitida, presença fica", () => {
  const longa = `https://lh3.googleusercontent.com/${"a".repeat(300)}=w512`;
  const activity = buildDiscordActivity(enabled(), { ...track, thumbnail: longa }, playing);
  assert.equal("assets" in activity, false);
  assert.equal(activity.details, "Música de Exemplo");
  assert.equal(activity.state, "Artista Exemplo, Convidado Exemplo");
});

test("activity: textos de 1 caractere não derrubam a presença", () => {
  const activity = buildDiscordActivity(enabled(),
    { title: "X", artist: "Y", album: "Z", thumbnail: track.thumbnail }, playing);
  assert.equal(activity.details.length, 2);
  assert.equal(activity.state.length, 2);
  // Sem large_text (linha do álbum), capa continua.
  assert.equal(activity.assets.large_image, track.thumbnail);
  assert.equal("large_text" in activity.assets, false);
});

test("activity: payload exibível e válido nos cenários reais", () => {
  // Validação espelhando os limites do RPC do Discord: qualquer
  // campo fora da faixa faz ele recusar a activity inteira.
  const valida = (a) => {
    assert.ok(a && typeof a === "object", "activity existe");
    assert.equal(a.name, "Muux"); // "Ouvindo agora"
    assert.equal(a.type, 2); // Ouvindo
    assert.ok(a.details?.length >= 2 && a.details.length <= 128,
      `details exibível: ${a.details}`);
    if ("state" in a) assert.ok(a.state.length >= 2 && a.state.length <= 128);
    if ("timestamps" in a) {
      assert.ok(Number.isInteger(a.timestamps.start));
      assert.ok(a.timestamps.end > a.timestamps.start);
    }
    if ("assets" in a) {
      assert.ok(a.assets.large_image.startsWith("https://"));
      assert.ok(a.assets.large_image.length <= 256);
      assert.equal("large_text" in a.assets, false);
    }
    if ("buttons" in a) {
      assert.ok(a.buttons[0].label.length >= 1 && a.buttons[0].label.length <= 32);
      assert.ok(a.buttons[0].url.startsWith("https://"));
    }
    JSON.stringify(a); // serializável para o frame IPC
    return a;
  };
  // Típica tocando: conteúdo completo.
  const tipica = valida(buildDiscordActivity(enabled(), track, playing));
  assert.equal(tipica.details, "Música de Exemplo");
  assert.equal(tipica.state, "Artista Exemplo, Convidado Exemplo");
  assert.ok(tipica.assets.large_image);
  assert.ok(tipica.timestamps);
  // Capa longa: sem capa, música/artista/tempo continuam.
  const capaLonga = valida(buildDiscordActivity(enabled(),
    { ...track, thumbnail: `https://x/${"a".repeat(400)}` }, playing));
  assert.equal("assets" in capaLonga, false);
  assert.equal(capaLonga.details, "Música de Exemplo");
  // Título/artista curtos e longos demais.
  valida(buildDiscordActivity(enabled(),
    { title: "X", artist: "Y", thumbnail: "" }, playing));
  const longa = valida(buildDiscordActivity(enabled(),
    { title: "T".repeat(300), artist: "A".repeat(300), thumbnail: "" }, playing));
  assert.equal(longa.details.length, 128);
  assert.equal(longa.state.length, 128);
  // Templates vazios nas configurações: música e artista aparecem.
  const vazios = valida(buildDiscordActivity(
    enabled({ detailsTemplate: "", stateTemplate: "" }), track, playing));
  assert.equal(vazios.details, "Música de Exemplo");
  // Pausado mostrando: conteúdo sem timestamps; pausado sem a
  // opção: null de propósito (a prévia avisa na tela).
  const pausado = { playing: false, positionSec: 30, durationSec: 180 };
  const mostrado = valida(buildDiscordActivity(
    enabled({ showWhenPaused: true }), track, pausado));
  assert.equal(mostrado.details, "Música de Exemplo");
  assert.equal("timestamps" in mostrado, false);
  assert.equal(buildDiscordActivity(enabled(), track, pausado), null);
  // Republicação simplificada (sem capa/botão): conteúdo fica.
  const simples = valida(buildDiscordActivity(
    enabled({ buttonLabel: "Ouvir", buttonUrl: "https://example.com" }),
    track, playing));
  delete simples.assets;
  delete simples.buttons;
  valida(simples);
  assert.equal(simples.details, "Música de Exemplo");
  assert.equal(simples.state, "Artista Exemplo, Convidado Exemplo");
});

test("essencial: payload mínimo provado, sem capa nem botão", () => {
  const completa = buildDiscordActivity(
    enabled({ buttonLabel: "Ouvir", buttonUrl: "https://example.com" }),
    track, playing,
  );
  assert.equal(discordActivityTemExtras(completa), true);
  // Exatamente o formato que o diagnóstico exibiu no perfil real.
  assert.deepEqual(discordActivityEssencial(completa), {
    name: "Muux",
    type: 2,
    details: "Música de Exemplo",
    state: "Artista Exemplo, Convidado Exemplo",
    timestamps: completa.timestamps,
    buttons: completa.buttons,
  });
  assert.equal(discordActivityTemExtras(discordActivityEssencial(completa)), true); // botão vai no essencial
  assert.equal(discordActivityEssencial(null), null);
  assert.equal(discordActivityTemExtras(null), false);
});

test("timestamps inválidos são omitidos, presença continua", () => {
  // Posição no fim: end cairia no passado/presente.
  const noFim = buildDiscordActivity(enabled(), track,
    { playing: true, positionSec: 180, durationSec: 180, nowMs: 1_700_000_000_000 });
  assert.equal("timestamps" in noFim, false);
  assert.equal(noFim.details, "Música de Exemplo");
  // nowMs zerado/lixo: usa o relógio real, start positivo.
  const semRelogio = buildDiscordActivity(enabled(), track,
    { playing: true, positionSec: 10, durationSec: 180, nowMs: 0 });
  assert.ok(semRelogio.timestamps.start > 0);
  assert.ok(semRelogio.timestamps.end > semRelogio.timestamps.start);
});
