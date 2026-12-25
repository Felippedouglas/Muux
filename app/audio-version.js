// Preferência pela versão áudio: faixa marcada como tipo
// vídeo (OMV/UGC) pode ter diálogo no início/meio/fim e a letra
// sincronizada dessincroniza. Quando existe a mesma música em
// versão áudio (ATV), é ela que toca — título, artista e capa
// exibidos continuam os da faixa escolhida. Sem versão áudio
// correspondente, toca o áudio do vídeo mesmo, capa quadrada e
// sem layout de vídeo .
//
// Este módulo é só a correspondência (puro, testável): quem busca
// na API e aplica a troca é o app.js, na reprodução — o que está
// salvo (playlist, curtidas, histórico) nunca é alterado.

const stripAccents = (s) => String(s || "")
  .normalize("NFD").replace(/[̀-ͯ]/g, "");

export const normalizeMatchName = (s) => stripAccents(s)
  .toLowerCase()
  .replace(/[^a-z0-9]+/g, " ")
  .trim()
  .replace(/\s+/g, " ");

// Sufixos de apresentação que não mudam a música: "(Official
// Video)", "[Official Audio]", "- Lyric Video", "(Visualizer)"...
const PRESENTATION_RE =
  /\b(official|oficial|video|vídeo|audio|áudio|lyric|lyrics|letra|visualizer|clipe|mv|hd|4k)\b/i;

// Título comparável: sem acento/caixa, sem grupo entre parênteses
// que seja só apresentação ou participação (feat.), sem o rabo
// "- Official Video". Participação no meio do título ("Song feat.
// X") também sai — quem confirma o artista é a lista de artistas.
export function cleanTitleForMatch(title) {
  let text = stripAccents(title).toLowerCase();
  text = text.replace(/[([]([^)\]]*)[)\]]/g, (whole, inner) =>
    PRESENTATION_RE.test(inner) || /\b(feat|ft|featuring|part)\b/.test(inner)
      ? " " : ` ${inner} `);
  text = text.replace(/\s+-\s+[^-]*$/, (tail) =>
    PRESENTATION_RE.test(tail) ? " " : tail);
  text = text.replace(/\b(feat|ft|featuring|part)\.?\s+.*$/, " ");
  return normalizeMatchName(text);
}

// Variantes que são OUTRA gravação: se só um dos lados tem a
// marca, não é a mesma música (ao vivo, remix, acústico...).
const VARIANT_FLAGS = [
  ["live", /\b(live|ao vivo)\b/],
  ["remix", /\bremix\b/],
  ["acoustic", /\b(acoustic|acustic[oa])\b/],
  ["instrumental", /\binstrumental\b/],
  ["karaoke", /\bkaraoke\b/],
  ["cover", /\bcover\b/],
  ["sped", /\b(sped up|speed up|acelerad[oa])\b/],
  ["slowed", /\b(slowed|reverb|desacelerad[oa])\b/],
  ["nightcore", /\bnightcore\b/],
  ["demo", /\bdemo\b/],
  ["extended", /\bextended\b/],
];
function variantFlags(title) {
  const text = normalizeMatchName(title);
  return new Set(VARIANT_FLAGS.filter(([, re]) => re.test(text))
    .map(([name]) => name));
}

export const isVideoTrackType = (track) => {
  const t = String(track?.videoType || "");
  return t.includes("OMV") || t.includes("UGC");
};

// Candidata a versão áudio: faixa, outro id, e não tipo vídeo.
// ATV é a versão áudio oficial; sem videoType, aceita se a capa
// não for a larga de vídeo (ytimg/16:9).
export function isAudioVersionCandidate(item, original) {
  if (!item?.videoId || item.videoId === original?.videoId) return false;
  if (item.type && item.type !== "track") return false;
  const t = String(item.videoType || "");
  if (t.includes("OMV") || t.includes("UGC") ||
      t.includes("PODCAST_EPISODE")) return false;
  if (t) return t.includes("ATV") || t.includes("OFFICIAL_SOURCE");
  const thumb = String(item.thumbnail || "");
  if (/i\.ytimg\.com\/vi\//.test(thumb)) return false;
  const m = thumb.match(/=w(\d+)-h(\d+)/);
  return !(m && Number(m[1]) > Number(m[2]) * 1.3);
}

const artistNamesOf = (track) => (track?.artists || [])
  .map((a) => normalizeMatchName(a?.name)).filter(Boolean);

function artistsMatch(original, candidate) {
  const a = artistNamesOf(original);
  const b = artistNamesOf(candidate);
  if (a.length && b.length) {
    return a.some((name) => b.some((other) =>
      name === other || name.includes(other) || other.includes(name)));
  }
  // Um lado sem artistas estruturados: o subtítulo costuma trazer
  // "Música • Artista • Álbum • 3:12".
  const known = a.length ? a : b;
  const subtitle = normalizeMatchName(
    a.length ? candidate?.subtitle : original?.subtitle);
  if (known.length && subtitle) {
    return known.some((name) => subtitle.includes(name));
  }
  return false;
}

const durationOf = (track) => {
  if (Number.isFinite(track?.durationSeconds) && track.durationSeconds > 0) {
    return track.durationSeconds;
  }
  const parts = String(track?.durationText || "").trim().split(":").map(Number);
  if (parts.length < 2 || parts.some((n) => !Number.isFinite(n))) return null;
  return parts.reduce((acc, n) => acc * 60 + n, 0) || null;
};

// Escolhe a versão áudio da mesma música entre os resultados da
// busca de músicas, ou null. Título limpo igual é obrigatório;
// artista igual também (sem artista dos dois lados, só com álbum
// igual e duração próxima). A versão vídeo pode ser mais longa
// que a áudio pelo diálogo — áudio até 75s mais curto ainda é a
// mesma música; áudio bem mais longo que o vídeo, não.
export function pickAudioVersion(original, candidates) {
  if (!original?.videoId || !original?.title) return null;
  const wantedTitle = cleanTitleForMatch(original.title);
  if (!wantedTitle) return null;
  const wantedFlags = variantFlags(original.title);
  const wantedAlbum = normalizeMatchName(original.album?.name);
  const wantedDuration = durationOf(original);
  let best = null;
  let bestScore = -Infinity;
  for (const candidate of candidates || []) {
    if (!isAudioVersionCandidate(candidate, original)) continue;
    let title = cleanTitleForMatch(candidate.title);
    // "Artista - Música": o prefixo é o artista, não o título.
    const candArtists = artistNamesOf(candidate);
    for (const name of candArtists) {
      if (title.startsWith(`${name} `)) title = title.slice(name.length + 1);
    }
    if (title !== wantedTitle) continue;
    const flags = variantFlags(candidate.title);
    if ([...wantedFlags].some((f) => !flags.has(f)) ||
        [...flags].some((f) => !wantedFlags.has(f))) continue;
    const album = normalizeMatchName(candidate.album?.name);
    const albumMatch = Boolean(wantedAlbum && album && wantedAlbum === album);
    const duration = durationOf(candidate);
    const diff = wantedDuration && duration ? duration - wantedDuration : null;
    if (diff !== null && (diff < -75 || diff > 15)) continue;
    if (!artistsMatch(original, candidate)) {
      // Artistas dos dois lados e diferentes: outra gravação
      // (cover), mesmo com álbum/duração iguais.
      if (artistNamesOf(original).length && artistNamesOf(candidate).length) {
        continue;
      }
      // Sem artista de um lado, só álbum igual (título já é
      // exato; a duração já passou no limite do diálogo) ou
      // duração bem próxima.
      if (!albumMatch && (diff === null || Math.abs(diff) > 15)) continue;
    }
    let score = 100;
    if (diff === null) score -= 10;
    else score -= Math.min(50, Math.abs(diff)) + (diff > 0 ? diff : 0);
    if (albumMatch) score += 15;
    // Explícita pedida, versão limpa (censurada) não serve igual.
    if (original.explicit && !candidate.explicit) score -= 30;
    if (String(candidate.videoType || "").includes("ATV")) score += 5;
    if (score > bestScore) { best = candidate; bestScore = score; }
  }
  return bestScore >= 40 ? best : null;
}

// Consulta da busca de músicas: título sem sufixo de apresentação
// + artista (sem artista, o nome do álbum ajuda a desambiguar).
export function audioVersionQuery(track) {
  const title = String(track?.title || "")
    .replace(/[([][^)\]]*(official|oficial|video|vídeo|audio|áudio|lyric|visualizer|clipe)[^)\]]*[)\]]/gi, " ")
    .replace(/\s+/g, " ").trim();
  const artist = (track?.artists || []).map((a) => a?.name).filter(Boolean)[0] ||
    track?.album?.name || "";
  return [title, artist].filter(Boolean).join(" ").trim();
}

// Aplica a troca na faixa da fila: muda só a identidade de
// reprodução (id, tipo, duração — a letra sincroniza com a
// versão áudio). Título, artista, capa e álbum exibidos são os
// da faixa escolhida; o id original fica em sourceVideoId para a
// linha da lista continuar marcada como a que está tocando.
export function applyAudioVersion(track, candidate) {
  if (!track || !candidate?.videoId ||
      candidate.videoId === track.videoId) return false;
  track.sourceVideoId = track.sourceVideoId || track.videoId;
  track.videoId = candidate.videoId;
  track.videoType = candidate.videoType || "MUSIC_VIDEO_TYPE_ATV";
  const duration = durationOf(candidate);
  if (duration) {
    track.durationSeconds = duration;
    track.durationText = candidate.durationText || track.durationText;
  }
  if (candidate.explicit) track.explicit = true;
  if (!track.album && candidate.album) track.album = candidate.album;
  if (!(track.artists || []).length && candidate.artists?.length) {
    track.artists = candidate.artists;
  }
  return true;
}
