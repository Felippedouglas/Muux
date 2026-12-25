import test from "node:test";
import assert from "node:assert/strict";
import {
  STREAM_CLIENT,
  STREAM_CLIENTS,
  STREAM_USER_AGENTS,
  buildGuideRequest,
  buildPlayerRequest,
  parsePlayerResponse,
  parseVisitorData,
  pickAudioFormat,
  summarizeAttempts,
} from "../app/stream.js";
import { androidRequestHeaders, fetchStreamUrl } from "../app/api.js";

// Fixtures no formato real do endpoint "player" (cliente ANDROID_VR):
// adaptiveFormats com URL direta, mimeType com codecs e bitrate em bps.
const OPUS_251 = {
  itag: 251,
  url: "https://rr1---sn.googlevideo.com/videoplayback?itag=251&expire=9999999999",
  mimeType: 'audio/webm; codecs="opus"',
  bitrate: 136286,
  averageBitrate: 125000,
};
const MP4A_140 = {
  itag: 140,
  url: "https://rr1---sn.googlevideo.com/videoplayback?itag=140&expire=9999999999",
  mimeType: 'audio/mp4; codecs="mp4a.40.2"',
  bitrate: 130554,
  averageBitrate: 127000,
};
const OPUS_249 = {
  itag: 249,
  url: "https://rr1---sn.googlevideo.com/videoplayback?itag=249",
  mimeType: 'audio/webm; codecs="opus"',
  bitrate: 51234,
};
const MP4A_139 = {
  itag: 139,
  url: "https://rr1---sn.googlevideo.com/videoplayback?itag=139",
  mimeType: 'audio/mp4; codecs="mp4a.40.5"',
  bitrate: 48117,
};
const VIDEO_137 = {
  itag: 137,
  url: "https://rr1---sn.googlevideo.com/videoplayback?itag=137",
  mimeType: 'video/mp4; codecs="avc1.640028"',
  bitrate: 4500000,
};
const CIPHER_251 = {
  itag: 251,
  signatureCipher: "s=assinatura&sp=sig&url=https://rr1---sn.googlevideo.com/videoplayback",
  mimeType: 'audio/webm; codecs="opus"',
  bitrate: 136286,
};
const SEM_URL_140 = {
  itag: 140,
  mimeType: 'audio/mp4; codecs="mp4a.40.2"',
  bitrate: 130554,
};

const tocaTudo = () => true;
const semOpus = (mime) => !mime.includes("webm");
const semMp4 = (mime) => !mime.includes("mp4");

test("buildPlayerRequest monta ANDROID_VR 1.65.10 com visitorData", () => {
  assert.equal(STREAM_CLIENT.clientName, "ANDROID_VR");
  // 1.65.10 + visitorData é a combinação que libera faixa oficial
  // sem login; 1.62.27 ou sem visitorData volta LOGIN_REQUIRED.
  assert.equal(STREAM_CLIENT.clientVersion, "1.65.10");
  assert.equal(STREAM_CLIENT.deviceMake, "Oculus");
  // Principal, reservas provadas (IOS/ANDROID/
  // VISIONOS) e, por último, os clientes antigos como recurso final.
  assert.deepEqual(
    STREAM_CLIENTS.map((c) => `${c.clientName} ${c.clientVersion}`),
    [
      "ANDROID_VR 1.65.10",
      "VISIONOS 1.02",
      "IOS 20.10.4",
      "ANDROID 20.10.38",
      "ANDROID_VR 1.62.27",
      "IOS_MUSIC 7.27.0",
      "TVHTML5 7.20241204.19.00",
    ]
  );
  // Contexto de aparelho das reservas novas, como verificado.
  const byName = Object.fromEntries(STREAM_CLIENTS.map((c) => [c.clientName, c]));
  assert.deepEqual(
    [byName.IOS.deviceMake, byName.IOS.deviceModel, byName.IOS.osName, byName.IOS.osVersion],
    ["Apple", "iPhone16,2", "iPhone", "18.3.2.22D82"]
  );
  assert.deepEqual(
    [byName.ANDROID.deviceMake, byName.ANDROID.deviceModel, byName.ANDROID.osName,
     byName.ANDROID.osVersion, byName.ANDROID.androidSdkVersion],
    ["Google", "Pixel 8", "Android", "14", 34]
  );
  assert.deepEqual(
    [byName.VISIONOS.deviceMake, byName.VISIONOS.deviceModel,
     byName.VISIONOS.osName, byName.VISIONOS.osVersion],
    ["Apple", "RealityDevice14,1", "visionOS", "2.0"]
  );
  assert.ok(STREAM_CLIENTS.every((c) => c.hl === "pt" && c.gl === "BR"));
  assert.deepEqual(buildPlayerRequest("abc123", STREAM_CLIENT, "VISITOR-X"), {
    context: { client: { ...STREAM_CLIENT, visitorData: "VISITOR-X" } },
    videoId: "abc123",
    contentCheckOk: true,
    racyCheckOk: true,
    playbackContext: {
      contentPlaybackContext: { html5Preference: "HTML5_PREF_WANTS" },
    },
  });
  // Sem visitorData, o campo nem entra no contexto.
  assert.equal("visitorData" in buildPlayerRequest("abc123").context.client, false);
});

test("STREAM_USER_AGENTS cobre todos os clientes, com UA fiel", () => {
  for (const client of STREAM_CLIENTS) {
    assert.equal(typeof STREAM_USER_AGENTS[client.clientName], "string", client.clientName);
    assert.ok(STREAM_USER_AGENTS[client.clientName].length > 0);
  }
  assert.equal(
    STREAM_USER_AGENTS.IOS,
    "com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iPhone OS 18_3_2 like Mac OS X)"
  );
  assert.equal(
    STREAM_USER_AGENTS.ANDROID,
    "com.google.android.youtube/20.10.38 (Linux; U; Android 14) gzip"
  );
  assert.equal(
    STREAM_USER_AGENTS.VISIONOS,
    "com.google.visionos.youtube/1.02 (RealityDevice14,1; U; CPU visionOS 2_0 like Mac OS X)"
  );
  // Os já usados no desktop seguem na tabela.
  assert.match(STREAM_USER_AGENTS.ANDROID_VR, /youtube\.vr\.oculus\/1\.65\.10/);
  assert.match(STREAM_USER_AGENTS.IOS_MUSIC, /ios\.youtubemusic\/7\.27\.0/);
  assert.match(STREAM_USER_AGENTS.TVHTML5, /SMART-TV/);
});

test("buildGuideRequest/parseVisitorData: sessão anônima sem login", () => {
  assert.equal(buildGuideRequest().context.client.clientName, "WEB");
  assert.equal(
    parseVisitorData({ responseContext: { visitorData: "Cg123" } }),
    "Cg123"
  );
  assert.equal(parseVisitorData({}), null);
  assert.equal(parseVisitorData(null), null);
  assert.equal(parseVisitorData({ responseContext: { visitorData: "" } }), null);
});

test("pickAudioFormat prefere 251 (opus) quando o aparelho toca", () => {
  const formats = [MP4A_140, VIDEO_137, OPUS_251, OPUS_249];
  assert.equal(pickAudioFormat(formats, tocaTudo), OPUS_251);
  // Sem canPlay, o padrão considera tudo tocável.
  assert.equal(pickAudioFormat(formats), OPUS_251);
});

test("pickAudioFormat cai para 140 (mp4a) sem suporte a opus", () => {
  const formats = [OPUS_251, OPUS_249, MP4A_139, MP4A_140];
  assert.equal(pickAudioFormat(formats, semOpus), MP4A_140);
});

test("pickAudioFormat usa o maior bitrate tocável sem 251/140 tocáveis", () => {
  // 251 presente mas intocável, 140 ausente: sobra o maior mp4a.
  assert.equal(pickAudioFormat([OPUS_251, MP4A_139], semOpus), MP4A_139);
  // Nem 251 nem 140 na lista: maior bitrate entre os tocáveis.
  assert.equal(pickAudioFormat([OPUS_249, MP4A_139], tocaTudo), OPUS_249);
  assert.equal(pickAudioFormat([OPUS_249, MP4A_139], semOpus), MP4A_139);
  // 140 intocável e 251 ausente: maior bitrate do resto.
  assert.equal(pickAudioFormat([MP4A_140, OPUS_249], semMp4), OPUS_249);
});

test("pickAudioFormat ignora cipher, sem URL e formatos de vídeo", () => {
  assert.equal(pickAudioFormat([CIPHER_251, MP4A_140], tocaTudo), MP4A_140);
  assert.equal(pickAudioFormat([SEM_URL_140, OPUS_249], tocaTudo), OPUS_249);
  assert.equal(pickAudioFormat([VIDEO_137], tocaTudo), null);
  assert.equal(pickAudioFormat([CIPHER_251, SEM_URL_140, VIDEO_137], tocaTudo), null);
  assert.equal(pickAudioFormat([], tocaTudo), null);
  assert.equal(pickAudioFormat(undefined, tocaTudo), null);
  assert.equal(pickAudioFormat([OPUS_251, MP4A_140], () => false), null);
});

const NOW = 1_700_000_000_000;
const okResponse = (overrides = {}) => ({
  playabilityStatus: { status: "OK", playableInEmbed: true },
  streamingData: {
    expiresInSeconds: "21540",
    adaptiveFormats: [MP4A_140, OPUS_251, VIDEO_137],
  },
  ...overrides,
});

test("parsePlayerResponse OK devolve URL, formato e expiração", () => {
  const result = parsePlayerResponse(okResponse(), tocaTudo, NOW);
  assert.deepEqual(result, {
    ok: true,
    url: OPUS_251.url,
    mimeType: OPUS_251.mimeType,
    itag: 251,
    bitrate: 136286,
    contentLength: null,
    expiresAt: NOW + 21540 * 1000,
    hlsManifestUrl: null,
  });
  // Sem opus, o mesmo payload rende o 140.
  const mp4 = parsePlayerResponse(okResponse(), semOpus, NOW);
  assert.equal(mp4.ok, true);
  assert.equal(mp4.itag, 140);
  assert.equal(mp4.url, MP4A_140.url);
});

test("parsePlayerResponse repassa LOGIN_REQUIRED sem inventar motivo", () => {
  const json = {
    playabilityStatus: {
      status: "LOGIN_REQUIRED",
      reason: "Sign in to confirm you're not a bot",
    },
  };
  assert.deepEqual(parsePlayerResponse(json, tocaTudo, NOW), {
    ok: false,
    status: "LOGIN_REQUIRED",
    reason: "Sign in to confirm you're not a bot",
  });
  // Recusa sem reason no payload: reason null, nada inventado.
  const semMotivo = { playabilityStatus: { status: "UNPLAYABLE" } };
  assert.deepEqual(parsePlayerResponse(semMotivo, tocaTudo, NOW), {
    ok: false,
    status: "UNPLAYABLE",
    reason: null,
  });
});

test("parsePlayerResponse sem formatos tocáveis devolve ok:false", () => {
  const vazio = {
    playabilityStatus: { status: "OK" },
    streamingData: { expiresInSeconds: "21540", adaptiveFormats: [] },
  };
  assert.deepEqual(parsePlayerResponse(vazio, tocaTudo, NOW), {
    ok: false,
    status: "NO_PLAYABLE_FORMAT",
    reason: null,
  });
  // Só cipher/vídeo também não rende stream.
  const soCipher = {
    playabilityStatus: { status: "OK" },
    streamingData: { adaptiveFormats: [CIPHER_251, VIDEO_137] },
  };
  assert.equal(parsePlayerResponse(soCipher, tocaTudo, NOW).ok, false);
  // Payload vazio/ausente não quebra.
  assert.equal(parsePlayerResponse(null, tocaTudo, NOW).ok, false);
  assert.equal(parsePlayerResponse({}, tocaTudo, NOW).ok, false);
});

// fetchStreamUrl pelo transporte desktop mockado (globalThis.muuxDesktop),
// o mesmo caminho do aplicativo de PC. Sem document no Node, canPlay
// considera tudo tocável e o 251 vence.
function mockDesktop(handler) {
  const calls = [];
  globalThis.muuxDesktop = {
    innertube: async (endpoint, payload) => {
      calls.push({ endpoint, payload });
      if (endpoint === "guide") {
        return { responseContext: { visitorData: "VISITOR-TESTE" } };
      }
      return handler(endpoint, payload, calls.length);
    },
  };
  return calls;
}
const playerCalls = (calls) => calls.filter((c) => c.endpoint === "player");

test("fetchStreamUrl busca visitorData, chama player e usa cache", async () => {
  const calls = mockDesktop(() => okResponse());
  try {
    const first = await fetchStreamUrl("video-cache");
    assert.equal(first.ok, true);
    assert.equal(first.itag, 251);
    // 1 guide (visitorData da sessão) + 1 player.
    assert.deepEqual(calls.map((c) => c.endpoint), ["guide", "player"]);
    const player = playerCalls(calls)[0];
    assert.equal(player.payload.context.client.clientName, "ANDROID_VR");
    assert.equal(player.payload.context.client.clientVersion, "1.65.10");
    assert.equal(player.payload.context.client.visitorData, "VISITOR-TESTE");
    assert.equal(player.payload.videoId, "video-cache");
    assert.equal(player.payload.contentCheckOk, true);

    // Segunda chamada dentro da validade: cache, sem nova requisição.
    const second = await fetchStreamUrl("video-cache");
    assert.equal(second, first);
    assert.equal(calls.length, 2);

    // force ignora o cache da URL (visitorData segue em cache).
    await fetchStreamUrl("video-cache", { force: true });
    assert.equal(playerCalls(calls).length, 2);
  } finally {
    delete globalThis.muuxDesktop;
  }
});

test("fetchStreamUrl não reaproveita URL perto de expirar", async () => {
  // expiresInSeconds menor que a margem de 60s: nunca serve do cache.
  const calls = mockDesktop(() =>
    okResponse({
      streamingData: { expiresInSeconds: "30", adaptiveFormats: [OPUS_251] },
    })
  );
  try {
    await fetchStreamUrl("video-curto");
    await fetchStreamUrl("video-curto");
    assert.equal(playerCalls(calls).length, 2);
  } finally {
    delete globalThis.muuxDesktop;
  }
});

test("fetchStreamUrl devolve recusa sem lançar e sem cachear", async () => {
  const calls = mockDesktop(() => ({
    playabilityStatus: { status: "LOGIN_REQUIRED", reason: "Sign in" },
  }));
  try {
    const result = await fetchStreamUrl("video-login");
    assert.equal(result.ok, false);
    assert.equal(result.status, "LOGIN_REQUIRED");
    assert.equal(result.reason, "Sign in");
    // Principal + 6 reservas (em paralelo) antes de desistir, na
    // ordem da lista: reservas novas antes dos clientes antigos.
    assert.deepEqual(
      playerCalls(calls).map(
        (c) => `${c.payload.context.client.clientName} ${c.payload.context.client.clientVersion}`),
      [
        "ANDROID_VR 1.65.10", "VISIONOS 1.02", "IOS 20.10.4", "ANDROID 20.10.38",
        "ANDROID_VR 1.62.27", "IOS_MUSIC 7.27.0", "TVHTML5 7.20241204.19.00",
      ]
    );
    assert.equal(
      summarizeAttempts(result.attempts),
      "ANDROID_VR 1.65.10: LOGIN_REQUIRED · VISIONOS 1.02: LOGIN_REQUIRED · IOS 20.10.4: LOGIN_REQUIRED · ANDROID 20.10.38: LOGIN_REQUIRED · ANDROID_VR 1.62.27: LOGIN_REQUIRED · IOS_MUSIC 7.27.0: LOGIN_REQUIRED · TVHTML5 7.20241204.19.00: LOGIN_REQUIRED"
    );
    const before = playerCalls(calls).length;
    await fetchStreamUrl("video-login");
    assert.equal(playerCalls(calls).length, before + 7);
  } finally {
    delete globalThis.muuxDesktop;
  }
});

test("fetchStreamUrl lança só em erro de transporte", async () => {
  mockDesktop(() => {
    throw new Error("HTTP 403");
  });
  try {
    await assert.rejects(fetchStreamUrl("video-erro"), /transporte/);
  } finally {
    delete globalThis.muuxDesktop;
  }
  assert.deepEqual(await fetchStreamUrl(""), {
    ok: false,
    status: "NO_VIDEO_ID",
    reason: null,
  });
});

test("fetchStreamUrl usa cliente reserva quando o principal recusa", async () => {
  const calls = mockDesktop((_endpoint, payload) =>
    payload.context.client.clientName === "IOS_MUSIC"
      ? okResponse()
      : { playabilityStatus: { status: "LOGIN_REQUIRED", reason: "bot" } }
  );
  try {
    const result = await fetchStreamUrl("video-segundo-cliente");
    assert.equal(result.ok, true);
    assert.equal(result.client, "IOS_MUSIC 7.27.0");
    // Reservas vão em paralelo: todas são tentadas de uma vez,
    // inclusive o último recurso IOS_MUSIC.
    assert.equal(playerCalls(calls).length, 7);
    assert.match(summarizeAttempts(result.attempts), /IOS_MUSIC 7\.27\.0: OK/);
  } finally {
    delete globalThis.muuxDesktop;
  }
});

test("fetchStreamUrl excludePrimary pula o principal e o cache", async () => {
  const calls = mockDesktop(() => okResponse());
  try {
    const normal = await fetchStreamUrl("video-exclude");
    assert.equal(normal.client, "ANDROID_VR 1.65.10");
    // Sem force: o pulo ignora o cache (senão voltaria a URL do
    // principal que acabou de falhar) e a primeira reserva vence.
    const renewed = await fetchStreamUrl("video-exclude", { excludePrimary: true });
    assert.equal(renewed.ok, true);
    assert.equal(renewed.client, "VISIONOS 1.02");
    assert.deepEqual(
      playerCalls(calls).map((c) => c.payload.context.client.clientName),
      ["ANDROID_VR", "VISIONOS"]
    );
  } finally {
    delete globalThis.muuxDesktop;
  }
});

test("fetchStreamUrl skipClients pula por nome e por nome+versão", async () => {
  const calls = mockDesktop((_endpoint, payload) =>
    payload.context.client.clientName === "TVHTML5"
      ? okResponse()
      : { playabilityStatus: { status: "UNPLAYABLE", reason: "não" } }
  );
  try {
    // Pular ANDROID_VR tira as duas versões; IOS também fora.
    const result = await fetchStreamUrl("video-skip", {
      skipClients: ["ANDROID_VR", "IOS"],
    });
    assert.equal(result.ok, true);
    assert.equal(result.client, "TVHTML5 7.20241204.19.00");
    assert.deepEqual(
      playerCalls(calls).map(
        (c) => `${c.payload.context.client.clientName} ${c.payload.context.client.clientVersion}`),
      ["VISIONOS 1.02", "ANDROID 20.10.38", "IOS_MUSIC 7.27.0", "TVHTML5 7.20241204.19.00"]
    );
  } finally {
    delete globalThis.muuxDesktop;
  }

  // "NOME versão" pula só aquela versão: a 1.62.27 continua na lista.
  const calls2 = mockDesktop((_endpoint, payload) =>
    payload.context.client.clientVersion === "1.62.27"
      ? okResponse()
      : { playabilityStatus: { status: "UNPLAYABLE", reason: "não" } }
  );
  try {
    const result = await fetchStreamUrl("video-skip-versao", {
      skipClients: ["ANDROID_VR 1.65.10"],
    });
    assert.equal(result.ok, true);
    assert.equal(result.client, "ANDROID_VR 1.62.27");
    assert.ok(playerCalls(calls2).every(
      (c) => c.payload.context.client.clientVersion !== "1.65.10"));
  } finally {
    delete globalThis.muuxDesktop;
  }

  // Pular todos: recusa enxuta, sem chamar o player.
  const calls3 = mockDesktop(() => okResponse());
  try {
    const result = await fetchStreamUrl("video-skip-todos", {
      skipClients: [...new Set(STREAM_CLIENTS.map((c) => c.clientName))],
    });
    assert.deepEqual(result, {
      ok: false, status: "NO_STREAM_CLIENT", reason: null, attempts: [],
    });
    assert.equal(playerCalls(calls3).length, 0);
  } finally {
    delete globalThis.muuxDesktop;
  }
});

test("androidRequestHeaders: player nativo com UA fiel e sem Origin", () => {
  const player = (clientName) => ({ context: { client: { clientName } } });
  assert.deepEqual(androidRequestHeaders("player", player("IOS")), {
    "Content-Type": "application/json",
    "User-Agent": STREAM_USER_AGENTS.IOS,
  });
  assert.equal(
    androidRequestHeaders("player", player("ANDROID"))["User-Agent"],
    STREAM_USER_AGENTS.ANDROID
  );
  assert.equal("Origin" in androidRequestHeaders("player", player("VISIONOS")), false);
  // Demais endpoints como antes: Origin do site, sem UA próprio.
  for (const endpoint of ["search", "browse", "guide", "next"]) {
    assert.deepEqual(androidRequestHeaders(endpoint, player("WEB_REMIX")), {
      "Content-Type": "application/json",
      Origin: "https://music.youtube.com",
    });
  }
  // Player de cliente desconhecido cai no comportamento anterior.
  assert.equal(
    androidRequestHeaders("player", player("DESCONHECIDO")).Origin,
    "https://music.youtube.com"
  );
});

test("transporte Android manda UA fiel e sem Origin no player", async () => {
  const requests = [];
  globalThis.Capacitor = {
    Plugins: {
      CapacitorHttp: {
        request: async (options) => {
          requests.push(options);
          return {
            status: 200,
            data: options.url.includes("/guide")
              ? { responseContext: { visitorData: "VISITOR-TESTE" } }
              : okResponse(),
          };
        },
      },
    },
  };
  try {
    const result = await fetchStreamUrl("video-android-headers");
    assert.equal(result.ok, true);
    const player = requests.find((r) => r.url.includes("/player"));
    assert.equal(player.headers["User-Agent"], STREAM_USER_AGENTS.ANDROID_VR); // cliente principal
    assert.equal("Origin" in player.headers, false);
  } finally {
    delete globalThis.Capacitor;
  }
});

test("summarizeAttempts sem tentativas devolve null", () => {
  assert.equal(summarizeAttempts([]), null);
  assert.equal(summarizeAttempts(undefined), null);
});
