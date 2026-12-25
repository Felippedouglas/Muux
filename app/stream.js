// Stream de áudio direto (sem iframe) via endpoint InnerTube "player".
//
// Receita que libera sem login (provada, inclusive de
// IP de datacenter, em faixas oficiais ATV): buscar um visitorData
// antes (endpoint "guide", como os clientes reais fazem na abertura)
// e pedir o player como ANDROID_VR 1.65.10 com esse visitorData no
// contexto. Sem visitorData, ou com a 1.62.27, o YouTube responde
// LOGIN_REQUIRED ("faça login para confirmar que você não é um bot")
// para faixa oficial. Com os dois, devolve adaptiveFormats com URL
// direta de áudio (sem signatureCipher).
//
// Reservas verificado (mesmo visitorData, faixa
// oficial bloqueada no player incorporado): IOS 20.10.4, ANDROID
// 20.10.38 e VISIONOS 1.02 também devolvem URL direta. Na mesma
// prova ANDROID_VR 1.62.27 e IOS_MUSIC 7.27.0 voltaram
// LOGIN_REQUIRED e TVHTML5, UNPLAYABLE — ficam por último, só como
// recurso final, porque os limiares mudam com o tempo.
//
// Quando mesmo assim recusa, parsePlayerResponse devolve
// { ok: false, status, reason } exatamente como veio do servidor,
// para a interface cair para o player incorporado.
//
// Módulo puro (sem DOM, sem rede): testável em Node. Quem chama a
// rede é fetchStreamUrl em app/api.js, pelo transporte existente.

// Clientes tentados (para no primeiro OK): o principal é o
// ANDROID_VR 1.65.10 com visitorData, o que sempre resolveu no PC
// . VISIONOS 1.02, IOS e ANDROID são reservas (limiares
// de bot diferentes, em paralelo só se o principal recusar);
// ANDROID_VR 1.62.27, IOS_MUSIC e TVHTML5 fecham a lista como
// último recurso. Contexto completo de aparelho, como os clientes
// reais mandam — contexto pelado é sinal de robô para o YouTube.
//
// a URL direta NÃO vai mais para o elemento <audio> como
// rota principal. Prova à noite (faixa explícita e
// comum, os quatro clientes): o googlevideo responde 403 ao
// pedido do <audio> (Range aberto/grande, qualquer User-Agent e
// Origin), mas entrega a faixa inteira em ranges de 256 KiB com
// UA fiel — é assim que o download sempre funcionou. A reprodução
// agora baixa por ranges e toca via MediaSource (Blob de reserva);
// esta lista resolve o link para reservas e pré-carga.
export const STREAM_CLIENTS = Object.freeze([
  Object.freeze({
    clientName: "ANDROID_VR",
    clientVersion: "1.65.10",
    deviceMake: "Oculus",
    deviceModel: "Quest 3",
    osName: "Android",
    osVersion: "12L",
    androidSdkVersion: 32,
    hl: "pt",
    gl: "BR",
  }),
  Object.freeze({
    clientName: "VISIONOS",
    clientVersion: "1.02",
    deviceMake: "Apple",
    deviceModel: "RealityDevice14,1",
    osName: "visionOS",
    osVersion: "2.0",
    hl: "pt",
    gl: "BR",
  }),
  Object.freeze({
    clientName: "IOS",
    clientVersion: "20.10.4",
    deviceMake: "Apple",
    deviceModel: "iPhone16,2",
    osName: "iPhone",
    osVersion: "18.3.2.22D82",
    hl: "pt",
    gl: "BR",
  }),
  Object.freeze({
    clientName: "ANDROID",
    clientVersion: "20.10.38",
    deviceMake: "Google",
    deviceModel: "Pixel 8",
    osName: "Android",
    osVersion: "14",
    androidSdkVersion: 34,
    hl: "pt",
    gl: "BR",
  }),
  Object.freeze({
    clientName: "ANDROID_VR",
    clientVersion: "1.62.27",
    deviceMake: "Oculus",
    deviceModel: "Quest 3",
    osName: "Android",
    osVersion: "12L",
    androidSdkVersion: 32,
    hl: "pt",
    gl: "BR",
  }),
  Object.freeze({
    clientName: "IOS_MUSIC",
    clientVersion: "7.27.0",
    deviceMake: "Apple",
    deviceModel: "iPhone16,2",
    osName: "iPhone",
    osVersion: "18.1.0.22B83",
    hl: "pt",
    gl: "BR",
  }),
  Object.freeze({
    clientName: "TVHTML5",
    clientVersion: "7.20241204.19.00",
    hl: "pt",
    gl: "BR",
  }),
]);

export const STREAM_CLIENT = STREAM_CLIENTS[0];

// User-Agent fiel ao cliente declarado no payload do "player", por
// clientName: cliente nativo com UA de navegador (ou com
// Origin de site) é incoerente e sinal de robô. Fonte única para os
// transportes (Android em app/api.js; o desktop mantém a mesma
// tabela em Rust — manter as duas em
// sincronia). ANDROID_VR cobre as duas versões da lista com o UA da
// principal, como o desktop já fazia.
export const STREAM_USER_AGENTS = Object.freeze({
  ANDROID_VR:
    "com.google.android.apps.youtube.vr.oculus/1.65.10 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip",
  IOS: "com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iPhone OS 18_3_2 like Mac OS X)",
  ANDROID: "com.google.android.youtube/20.10.38 (Linux; U; Android 14) gzip",
  VISIONOS:
    "com.google.visionos.youtube/1.02 (RealityDevice14,1; U; CPU visionOS 2_0 like Mac OS X)",
  IOS_MUSIC:
    "com.google.ios.youtubemusic/7.27.0 (iPhone16,2; U; CPU iPhone OS 18_1_0 like Mac OS X)",
  TVHTML5:
    "Mozilla/5.0 (SMART-TV; Linux; Tizen 6.5) AppleWebkit/538.1 (KHTML, like Gecko) SamsungBrowser/4.0 TV Safari/538.1",
});

// Corpo da chamada POST youtubei/v1/player para uma faixa.
// visitorData (de buildGuideRequest/parseVisitorData) entra no
// contexto do cliente: sem ele o ANDROID_VR recusa faixa oficial
// com LOGIN_REQUIRED mesmo em IP residencial.
export function buildPlayerRequest(videoId, client = STREAM_CLIENT, visitorData = null) {
  return {
    context: {
      client: { ...client, ...(visitorData ? { visitorData } : {}) },
    },
    videoId,
    contentCheckOk: true,
    racyCheckOk: true,
    playbackContext: {
      contentPlaybackContext: { html5Preference: "HTML5_PREF_WANTS" },
    },
  };
}

// Corpo da chamada POST youtubei/v1/guide que devolve o visitorData
// da sessão anônima, como o cliente web faz ao abrir. Sem login,
// sem cookie, sem dado pessoal: é um identificador de visitante que
// o próprio YouTube emite para qualquer navegador.
export function buildGuideRequest() {
  return {
    context: {
      client: {
        clientName: "WEB",
        clientVersion: "2.20241202.07.00",
        hl: "pt",
        gl: "BR",
      },
    },
  };
}

// Extrai o visitorData de uma resposta InnerTube (guide ou player).
export function parseVisitorData(json) {
  const value = json?.responseContext?.visitorData;
  return typeof value === "string" && value ? value : null;
}

// Resumo legível das tentativas de stream, para diagnóstico na tela
// de Configurações (ex.: "ANDROID_VR: LOGIN_REQUIRED · IOS_MUSIC: OK").
export function summarizeAttempts(attempts) {
  if (!Array.isArray(attempts) || !attempts.length) return null;
  return attempts
    .map((a) => `${a?.client || "?"}: ${a?.status || (a?.ok ? "OK" : "?")}`)
    .join(" · ");
}

function bitrateOf(format) {
  const value = Number(format?.bitrate ?? format?.averageBitrate);
  return Number.isFinite(value) && value > 0 ? value : 0;
}

// Escolhe o formato de áudio tocável: só audio/* com URL direta (sem
// signatureCipher/cipher, que exigiriam decifrar a assinatura).
// Preferência: itag 251 (opus/webm) se o aparelho toca, senão 140
// (mp4a/m4a), senão o maior bitrate tocável. `canPlay(mime)` decide o
// suporte (ex.: audio.canPlayType); sem ele, tudo é considerado tocável.
// Retorna o formato original ou null.
export function pickAudioFormat(formats, canPlay = () => true, { lowQuality = false } = {}) {
  const playable = typeof canPlay === "function" ? canPlay : () => true;
  const candidates = (Array.isArray(formats) ? formats : []).filter(
    (format) =>
      format &&
      typeof format.mimeType === "string" &&
      format.mimeType.startsWith("audio/") &&
      typeof format.url === "string" &&
      format.url &&
      !format.signatureCipher &&
      !format.cipher
  );
  const tocavel = (format) => {
    try {
      return Boolean(playable(format.mimeType));
    } catch {
      return false;
    }
  };
  // Economia de dados: menor bitrate tocável (opus 249/250 e
  // aac 139 são os econômicos usuais), sem cair para formato que
  // o aparelho não toca.
  if (lowQuality) {
    const rest = candidates.filter(tocavel);
    if (!rest.length) return null;
    return rest.reduce((best, format) =>
      (bitrateOf(format) || Infinity) < (bitrateOf(best) || Infinity)
        ? format : best);
  }
  for (const itag of [251, 140]) {
    const preferred = candidates.find((format) => format.itag === itag);
    if (preferred && tocavel(preferred)) return preferred;
  }
  const rest = candidates.filter(tocavel);
  if (!rest.length) return null;
  return rest.reduce((best, format) =>
    bitrateOf(format) > bitrateOf(best) ? format : best
  );
}

// Interpreta a resposta do endpoint "player".
// Sucesso: { ok: true, url, mimeType, itag, bitrate, expiresAt }, com
// expiresAt em ms (epoch) a partir de streamingData.expiresInSeconds
// (null se o servidor não informar a validade).
// Recusa: { ok: false, status, reason } de playabilityStatus, sem
// inventar motivo; se o servidor diz OK mas não há formato de áudio
// tocável com URL direta, status é "NO_PLAYABLE_FORMAT".
export function parsePlayerResponse(json, canPlay, now = Date.now(), opts = {}) {
  const playability = json?.playabilityStatus || {};
  const status = playability.status || null;
  if (status && status !== "OK") {
    return { ok: false, status, reason: playability.reason ?? null };
  }

  const streaming = json?.streamingData || {};
  const formats = [
    ...(Array.isArray(streaming.adaptiveFormats) ? streaming.adaptiveFormats : []),
    ...(Array.isArray(streaming.formats) ? streaming.formats : []),
  ];
  const format = pickAudioFormat(formats, canPlay, opts);
  if (!format) {
    return {
      ok: false,
      status: "NO_PLAYABLE_FORMAT",
      reason: playability.reason ?? null,
    };
  }

  const expiresInSeconds = Number(streaming.expiresInSeconds);
  const bitrate = bitrateOf(format);
  return {
    ok: true,
    url: format.url,
    mimeType: format.mimeType,
    itag: format.itag ?? null,
    bitrate: bitrate || null,
    contentLength: Number(format.contentLength) > 0
      ? Number(format.contentLength) : null,
    expiresAt:
      Number.isFinite(expiresInSeconds) && expiresInSeconds > 0
        ? now + expiresInSeconds * 1000
        : null,
    // Manifesto HLS (cliente VISIONOS): variante de áudio em
    // segmentos com ratebypass, resgate quando o link direto
    // bate no teto de 1 MiB em todos os clientes.
    hlsManifestUrl: typeof streaming.hlsManifestUrl === "string" &&
      streaming.hlsManifestUrl ? streaming.hlsManifestUrl : null,
  };
}

// ---------- Fatias de áudio via proxy ----------
// A URL do googlevideo é assinada com o IP de quem pediu (sparams
// inclui ip). Num proxy quem pede é o servidor e quem toca
// é o navegador do usuário: IP diferente, 403. Por isso, só no
// proxy, o áudio vem em fatias base64 (o servidor busca do
// googlevideo do mesmo IP que pediu a URL) e o cliente monta um
// Blob local. Desktop/Android pedem e tocam do mesmo IP e seguem
// com a URL direta, sem proxy. A URL assinada nunca chega ao
// cliente. Lógica pura abaixo, testável em Node.

// Tamanho de cada fatia pedida à ação (base64 infla ~33%).
export const AUDIO_CHUNK_BYTES = 448 * 1024;
// Teto de segurança do arquivo montado (faixa de música não passa
// disso; acima, algo está errado e o play cai para o incorporado).
export const AUDIO_MAX_BYTES = 32 * 1024 * 1024;

// Offsets das fatias para um total conhecido.
export function chunkOffsets(total, chunkBytes = AUDIO_CHUNK_BYTES) {
  if (!Number.isInteger(total) || total <= 0 || total > AUDIO_MAX_BYTES) return [];
  if (!Number.isInteger(chunkBytes) || chunkBytes <= 0) return [];
  const offsets = [];
  for (let offset = 0; offset < total; offset += chunkBytes) offsets.push(offset);
  return offsets;
}

// Próximo offset a pedir, ou null se já recebeu tudo.
export function nextChunkOffset(received, total) {
  if (!Number.isInteger(received) || !Number.isInteger(total)) return null;
  if (total <= 0 || received < 0 || received >= total) return null;
  return received;
}

// Valida uma fatia vinda da ação antes de aceitar os bytes:
// offset esperado, total plausível, tamanho dentro do pedido e
// mime de áudio. Retorna { ok } ou { ok: false, reason } enxuto.
export function validateAudioChunk(chunk, expectedOffset, chunkBytes = AUDIO_CHUNK_BYTES) {
  if (!chunk || typeof chunk !== "object") return { ok: false, reason: "fatia vazia" };
  if (chunk.offset !== expectedOffset) return { ok: false, reason: "offset trocado" };
  if (!Number.isInteger(chunk.total) || chunk.total <= 0 || chunk.total > AUDIO_MAX_BYTES) {
    return { ok: false, reason: "total inválido" };
  }
  if (typeof chunk.mime !== "string" || !chunk.mime.startsWith("audio/")) {
    return { ok: false, reason: "mime inválido" };
  }
  const byteLength = Number(chunk.byteLength);
  if (!Number.isInteger(byteLength) || byteLength <= 0) {
    return { ok: false, reason: "fatia sem bytes" };
  }
  if (byteLength > chunkBytes) return { ok: false, reason: "fatia maior que o pedido" };
  if (expectedOffset + byteLength > chunk.total) {
    return { ok: false, reason: "fatia passa do total" };
  }
  // Fatia curta só é aceitável na última posição.
  if (byteLength < chunkBytes && expectedOffset + byteLength < chunk.total) {
    return { ok: false, reason: "fatia curta no meio" };
  }
  return { ok: true };
}

// Decodifica base64 em bytes (navegador e Node têm atob).
export function decodeBase64Chunk(data) {
  if (typeof data !== "string" || !data) throw new Error("fatia sem dados");
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

// Junta as fatias [{ offset, bytes }] num Uint8Array contíguo do
// tamanho total. Lança se faltar fatia, sobrar ou houver buraco —
// Blob furado não toca e esconderia o erro.
export function assembleAudioParts(parts, total) {
  if (!Number.isInteger(total) || total <= 0 || total > AUDIO_MAX_BYTES) {
    throw new Error("total inválido");
  }
  const sorted = [...(Array.isArray(parts) ? parts : [])]
    .sort((a, b) => a.offset - b.offset);
  const merged = new Uint8Array(total);
  let cursor = 0;
  for (const part of sorted) {
    if (!part || part.offset !== cursor || !(part.bytes instanceof Uint8Array)) {
      throw new Error("fatias fora de ordem ou com buraco");
    }
    if (cursor + part.bytes.length > total) throw new Error("fatias passam do total");
    merged.set(part.bytes, cursor);
    cursor += part.bytes.length;
  }
  if (cursor !== total) throw new Error("fatias incompletas");
  return merged;
}
