import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  applyAudioVersion, audioVersionQuery, cleanTitleForMatch,
  isAudioVersionCandidate, pickAudioVersion,
} from "../app/audio-version.js";

const read = (rel) => fs.readFileSync(new URL(rel, import.meta.url), "utf8");
const app = read("../app/app.js");

const ATV = "MUSIC_VIDEO_TYPE_ATV";
const OMV = "MUSIC_VIDEO_TYPE_OMV";
const UGC = "MUSIC_VIDEO_TYPE_UGC";

// Álbum ICEMAN (Drake): faixa tipo vídeo com diálogo — a versão
// áudio da mesma música é mais curta e é a que deve tocar.
const icemanVideo = {
  type: "track", videoId: "videoWhisper1", title: "Whisper My Name",
  artists: [{ name: "Drake", id: "UCdrake" }],
  album: { name: "ICEMAN", id: "MPREiceman" },
  durationSeconds: 243, durationText: "4:03", explicit: true,
  videoType: OMV, thumbnail: "https://i.ytimg.com/vi/videoWhisper1/hqdefault.jpg",
};
const icemanAudio = {
  type: "track", videoId: "audioWhisper1", title: "Whisper My Name",
  artists: [{ name: "Drake", id: "UCdrake" }],
  album: { name: "ICEMAN", id: "MPREiceman" },
  durationSeconds: 223, durationText: "3:43", explicit: true,
  videoType: ATV, thumbnail: "https://lh3.googleusercontent.com/x=w544-h544",
};

test("versão áudio vence a versão vídeo da mesma música", () => {
  const found = pickAudioVersion(icemanVideo, [
    { ...icemanVideo, videoId: "outroVideo001" },
    { ...icemanAudio, videoId: "liveWhisper01", title: "Whisper My Name (Live)" },
    { ...icemanAudio, videoId: "coverWhisper1", artists: [{ name: "Outro Cantor", id: null }] },
    icemanAudio,
  ]);
  assert.equal(found.videoId, "audioWhisper1");
  assert.equal(audioVersionQuery(icemanVideo), "Whisper My Name Drake");
  assert.equal(cleanTitleForMatch("Whisper My Name (Official Video)"),
    "whisper my name");
  assert.equal(isAudioVersionCandidate(icemanVideo, icemanAudio), false);
  assert.equal(isAudioVersionCandidate(icemanAudio, icemanVideo), true);
});

test("troca é transparente — exibido continua o escolhido", () => {
  const track = { ...icemanVideo };
  assert.equal(applyAudioVersion(track, icemanAudio), true);
  assert.equal(track.videoId, "audioWhisper1");
  assert.equal(track.sourceVideoId, "videoWhisper1");
  assert.equal(track.title, "Whisper My Name");
  assert.equal(track.thumbnail, icemanVideo.thumbnail);
  assert.deepEqual(track.artists, icemanVideo.artists);
  // Duração da versão áudio: letra sincroniza com ela.
  assert.equal(track.durationSeconds, 223);
  assert.equal(track.videoType, ATV);
});

test("sem correspondente, não troca (toca o áudio do vídeo)", () => {
  // Só vídeo/UGC, outra gravação e duração incompatível.
  assert.equal(pickAudioVersion(icemanVideo, [
    { ...icemanAudio, videoId: "ugcWhisper001", videoType: UGC },
    { ...icemanAudio, videoId: "remixWhisper1", title: "Whisper My Name (Remix)" },
    { ...icemanAudio, videoId: "longaWhisper1", durationSeconds: 400 },
    { ...icemanAudio, videoId: "outraMusica01", title: "Outra Música" },
  ]), null);
  // Explícita: a versão áudio explícita vence a limpa; a limpa
  // sozinha ainda é preferida ao vídeo (preferência é pelo áudio).
  assert.equal(pickAudioVersion(icemanVideo, [
    { ...icemanAudio, videoId: "limpaWhisper1", explicit: false },
    icemanAudio,
  ]).videoId, "audioWhisper1");
});

test("correspondência sem artista estruturado usa álbum+duração", () => {
  const semArtista = { ...icemanVideo, artists: [] };
  assert.equal(pickAudioVersion(semArtista, [icemanAudio]).videoId,
    "audioWhisper1");
  assert.equal(audioVersionQuery(semArtista), "Whisper My Name ICEMAN");
});

test("troca vale na reprodução, salvo e baixada intactos", () => {
  // Tudo passa pelo loadCurrent: clique, tocar tudo, aleatório,
  // fila, rádio, relacionadas e busca.
  assert.match(app, /if \(await resolveAudioVersion\(track\)\) \{/);
  assert.match(app, /lastLoadedVideoId = track\.videoId;/);
  // Pré-carga resolve a próxima; intenção só aquece o mapa.
  assert.match(app, /Próxima tipo vídeo já troca para a versão áudio na pré-carga/);
  assert.match(app, /warmAudioVersion\(known\)/);
  // Rádio e download em cópia: item salvo não muda.
  assert.match(app, /const seed = \{ \.\.\.track \};\n    await resolveAudioVersion\(seed\);/);
  assert.match(app, /const track = \{ \.\.\.original \};\n  await resolveAudioVersion\(track\);/);
  // Baixada não troca; sem rede, só mapa já conhecido.
  assert.match(app, /track\.downloaded \|\|\n      downloadedIds\.has\(track\.videoId\)\) return false;/);
  assert.match(app, /navigator\.onLine === false && !store\.audioVersions\[track\.videoId\]/);
  // Mapa persistente e linha da lista continua marcada.
  assert.match(app, /audioVersions: \{\},/);
  // a comparação virou helper puro (mesmo comportamento).
  assert.match(app, /isSameTrackAsCurrent\(currentTrack\(\), item, store\.audioVersions\)/);
  assert.match(read("../app/player-helpers.js"),
    /current\.sourceVideoId === item\.videoId/);
  assert.match(app, /sourceVideoId: t\.sourceVideoId \|\| "",/);
  assert.match(read("../app/library.js"), /sourceVideoId: str\(t\.sourceVideoId\)/);
  // Busca de músicas e registro do motivo em Bugs.
  assert.match(app, /api\.search\(query, "songs"\)/);
  assert.match(app, /versão áudio preferida em/);
});
