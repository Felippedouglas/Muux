import assert from "node:assert/strict";
import test from "node:test";

import {
  MAX_CACHE_LIMIT_MB, cacheLimitBytes, cacheSliderMaxMb,
  cacheUsageBytes, classifyConnection, dataSaverNotice,
  formatCacheLimitMb, normalizeCacheLimitMb, planCacheEviction,
  resolveDataSaver, shouldCacheTrack, snapCacheLimitMb,
} from "../app/data-saver.js";
import { normalizeSettings } from "../app/settings.js";
import { pickAudioFormat } from "../app/stream.js";

const MB = 1024 * 1024;

test("cache: padrão 200 MB, teto de 2 GB, 0 desliga", () => {
  assert.equal(normalizeSettings(null).prefs.cacheLimitMb, 200);
  assert.equal(normalizeSettings({ prefs: { cacheLimitMb: 500 } }).prefs.cacheLimitMb, 500);
  assert.equal(normalizeSettings({ prefs: { cacheLimitMb: 2048 } }).prefs.cacheLimitMb, 2048);
  // 10 GB é exagero: normalização corta no teto de 2 GB.
  assert.equal(normalizeSettings({ prefs: { cacheLimitMb: 10240 } }).prefs.cacheLimitMb, 2048);
  assert.equal(normalizeSettings({ prefs: { cacheLimitMb: 0 } }).prefs.cacheLimitMb, 0);
  assert.equal(normalizeSettings({ prefs: { cacheLimitMb: "x" } }).prefs.cacheLimitMb, 200);
  assert.equal(MAX_CACHE_LIMIT_MB, 2048);
  assert.equal(normalizeCacheLimitMb(999999), 2048);
  assert.equal(cacheLimitBytes(200), 200 * MB);
});

test("slider do cache: máximo pelo espaço livre, passo de 10 MB", () => {
  // Sem leitura do aparelho: só o teto de 2 GB.
  assert.equal(cacheSliderMaxMb({ freeBytes: null }), 2048);
  assert.equal(cacheSliderMaxMb({}), 2048);
  // Aparelho com muito espaço: teto continua 2 GB.
  assert.equal(cacheSliderMaxMb({ freeBytes: 100 * 1024 * MB }), 2048);
  // Pouco espaço livre: máximo é o que cabe (passo de 10 MB).
  assert.equal(cacheSliderMaxMb({ freeBytes: 517 * MB }), 510);
  // O que o cache já ocupa conta como espaço dele.
  assert.equal(cacheSliderMaxMb({ freeBytes: 100 * MB, cacheBytes: 450 * MB }), 550);
  assert.equal(cacheSliderMaxMb({ freeBytes: 0 }), 0);
  // Valor preso ao máximo e arredondado no passo; 0 fica 0.
  assert.equal(snapCacheLimitMb(2048, { freeBytes: 517 * MB }), 510);
  assert.equal(snapCacheLimitMb(203, {}), 200);
  assert.equal(snapCacheLimitMb(0, { freeBytes: 517 * MB }), 0);
  assert.equal(formatCacheLimitMb(0), "Desligado");
  assert.equal(formatCacheLimitMb(200), "200 MB");
  assert.equal(formatCacheLimitMb(1536), "1,5 GB");
  assert.equal(formatCacheLimitMb(2048), "2 GB");
});

test("economia automática: dados móveis liga, Wi-Fi desliga, manual fica", () => {
  const mobile = resolveDataSaver({ connection: { type: "cellular" } });
  assert.deepEqual([mobile.active, mobile.source], [true, "auto"]);
  const wifi = resolveDataSaver({ connection: { type: "wifi" } });
  assert.deepEqual([wifi.active, wifi.source], [false, null]);
  // Manual ativado pelo usuário não desliga no Wi-Fi.
  const manualWifi = resolveDataSaver({
    manual: true, connection: { type: "wifi" } });
  assert.deepEqual([manualWifi.active, manualWifi.source], [true, "manual"]);
  // saveData / rede medida / 3g sem type também ligam.
  assert.equal(resolveDataSaver({ connection: { saveData: true } }).active, true);
  assert.equal(resolveDataSaver({ connection: { metered: true, type: "wifi" } }).active, true);
  assert.equal(resolveDataSaver({ connection: { effectiveType: "3g" } }).active, true);
  assert.equal(resolveDataSaver({ connection: { effectiveType: "4g" } }).active, false);
  assert.equal(resolveDataSaver({ connection: { online: false } }).active, false);
});

test("aviso na tela só na automática ligando/desligando", () => {
  const off = resolveDataSaver({ connection: { type: "wifi" } });
  const auto = resolveDataSaver({ connection: { type: "cellular" } });
  const manual = resolveDataSaver({ manual: true, connection: { type: "wifi" } });
  assert.equal(dataSaverNotice(off, auto), "enabled-auto");
  assert.equal(dataSaverNotice(auto, off), "disabled-auto");
  assert.equal(dataSaverNotice(off, manual), null);
  assert.equal(dataSaverNotice(manual, off), null);
  assert.equal(dataSaverNotice(auto, auto), null);
});

test("classifyConnection: tipos e offline", () => {
  assert.equal(classifyConnection({ type: "ethernet" }).kind, "ethernet");
  assert.equal(classifyConnection({ type: "none" }).kind, "offline");
  assert.equal(classifyConnection({ online: false, type: "wifi" }).kind, "offline");
  assert.equal(classifyConnection({}).kind, "unknown");
});

test("em economia NÃO baixa para o cache", () => {
  assert.equal(shouldCacheTrack({ dataSaver: true }), false);
  assert.equal(shouldCacheTrack({ dataSaver: false }), true);
  assert.equal(shouldCacheTrack({ limitMb: 0 }), false);
  assert.equal(shouldCacheTrack({ downloaded: true }), false);
  assert.equal(shouldCacheTrack({ online: false }), false);
  assert.equal(shouldCacheTrack({ limitMb: 10, bytes: 11 * MB }), false);
  assert.equal(shouldCacheTrack({ limitMb: 10, bytes: 9 * MB }), true);
});

test("LRU: apaga menos ouvidas recentemente até caber no limite", () => {
  const entries = [
    { videoId: "velha", bytes: 80 * MB, lastPlayedAt: 100 },
    { videoId: "media", bytes: 80 * MB, lastPlayedAt: 200 },
    { videoId: "nova", bytes: 80 * MB, lastPlayedAt: 300 },
  ];
  assert.equal(cacheUsageBytes(entries), 240 * MB);
  assert.deepEqual(planCacheEviction(entries, 200), ["velha"]);
  assert.deepEqual(planCacheEviction(entries, 100), ["velha", "media"]);
  assert.deepEqual(planCacheEviction(entries, 0), ["velha", "media", "nova"]);
  assert.deepEqual(planCacheEviction(entries, 500), []);
  // Faixa tocando nunca é apagada nesta rodada.
  assert.deepEqual(planCacheEviction(entries, 100, "velha"), ["media", "nova"]);
  // Letra guardada conta no uso.
  const withLyrics = [{ videoId: "a", bytes: 10, lyrics: { bytes: 5 } }];
  assert.equal(cacheUsageBytes(withLyrics), 15);
});

test("economia: qualidade menor escolhe o menor bitrate tocável", () => {
  const formats = [
    { itag: 251, mimeType: "audio/webm; codecs=opus", url: "u251", bitrate: 160000 },
    { itag: 249, mimeType: "audio/webm; codecs=opus", url: "u249", bitrate: 50000 },
    { itag: 140, mimeType: "audio/mp4", url: "u140", bitrate: 128000 },
    { itag: 139, mimeType: "audio/mp4", url: "u139", bitrate: 48000 },
  ];
  assert.equal(pickAudioFormat(formats).itag, 251);
  assert.equal(pickAudioFormat(formats, () => true, { lowQuality: true }).itag, 139);
  // Sem suporte a mp4, cai no opus econômico.
  const noMp4 = (mime) => !mime.startsWith("audio/mp4");
  assert.equal(pickAudioFormat(formats, noMp4, { lowQuality: true }).itag, 249);
});
