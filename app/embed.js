// Player incorporado direto (sem a API JS do YouTube): iframe
// youtube-nocookie com enablejsapi=1, controlado por postMessage —
// o mesmo protocolo que a iframe_api usa por baixo. É o plano B
// quando o script www.youtube.com/iframe_api não carrega (rede,
// bloqueio, corrida de carregamento): o incorporado continua
// tocando em vez de o app ficar mudo.
//
// Módulo puro (sem DOM): testável em Node. Quem cria o iframe e
// escuta as mensagens é app/app.js.

export const EMBED_HOST = "https://www.youtube-nocookie.com";
export const EMBED_HOST_ALT = "https://www.youtube.com";

// Host alternativo do incorporado: se o nocookie carregar mas nunca
// responder ao postMessage (sem onReady — bloqueio de Shields/CSP
// em iframe aninhado),
// tenta o youtube.com uma vez antes de desistir. Retorna null
// quando não há outro host para tentar.
export function nextEmbedHost(host) {
  if (host === EMBED_HOST) return EMBED_HOST_ALT;
  return null;
}

// URL do embed direto. `origin` (http/https) é o que o YouTube usa
// para aceitar o postMessage e o referer; sem ele, erro 153.
export function buildEmbedUrl(videoId, { origin = null, start = 0, autoplay = true, muted = true, host = EMBED_HOST } = {}) {
  const params = new URLSearchParams({
    enablejsapi: "1",
    autoplay: autoplay ? "1" : "0",
    controls: "0",
    rel: "0",
    playsinline: "1",
    // Autoplay com som é recusado quando o play chega depois de
    // esperas assíncronas (proxy/stream) ou sem delegação do iframe
    // pai: nasce mudo (permitido) e o app desmuta ao entrar em
    // PLAYING, com o volume do usuário.
    ...(muted ? { mute: "1" } : {}),
  });
  if (origin && /^https?:\/\//.test(origin)) {
    params.set("origin", origin);
    params.set("widget_referrer", origin);
  }
  const startSeconds = Math.floor(Number(start) || 0);
  if (startSeconds > 0) params.set("start", String(startSeconds));
  const safeHost = host === EMBED_HOST_ALT ? EMBED_HOST_ALT : EMBED_HOST;
  return `${safeHost}/embed/${encodeURIComponent(videoId)}?${params}`;
}

// Só aceitamos mensagens vindas do próprio YouTube.
export function isYouTubeOrigin(origin) {
  return origin === "https://www.youtube.com"
    || origin === "https://www.youtube-nocookie.com";
}

// Comando para o iframe (playVideo, pauseVideo, seekTo, setVolume…),
// no formato JSON que o player espera via postMessage.
export function embedCommand(func, args = []) {
  return JSON.stringify({ event: "command", func, args });
}

// Handshake: sem ele o player não manda onReady/onStateChange/
// infoDelivery de volta.
export function embedListening(id = "muux") {
  return JSON.stringify({ event: "listening", id, channel: "widget" });
}

// Normaliza uma mensagem do player: { event, info } ou null.
// info: número (estado/erro) ou objeto (infoDelivery com
// currentTime/duration/playerState). Aceita string JSON ou objeto.
export function parseEmbedMessage(data) {
  let parsed = data;
  if (typeof data === "string") {
    try { parsed = JSON.parse(data); } catch { return null; }
  }
  if (!parsed || typeof parsed !== "object" || typeof parsed.event !== "string") {
    return null;
  }
  return { event: parsed.event, info: parsed.info ?? null };
}

// ---------- Diagnóstico e transição do incorporado ----------
// O diagnóstico guarda vários registros: uma captura de
// a interface mostrava só a última linha e escondia o que houve com o
// stream. Agora é uma lista curta (últimas linhas, com horário) que
// acumula sem sobrescrever. E o plano B estava morto: initApiPlayer
// marcava ytMode="api" antes do onReady e startDirectEmbed voltava
// na hora se ytMode existisse — se o onReady nunca viesse, o
// incorporado ficava preso para sempre. A transição abaixo é a regra
// pura que o app.js aplica: api sem onReady pode (e deve) virar
// direct; direct é terminal; api pronta não é derrubada.

// Tempo máximo esperando o onReady do YT.Player depois de construído
// antes de destruir o player da API e forçar o iframe direto.
export const EMBED_API_READY_TIMEOUT_MS = 4000;

function pad2(value) {
  return String(value).padStart(2, "0");
}

// Lista de diagnóstico: append com horário, teto de linhas (as mais
// antigas saem). `at` injetável para teste. Texto enxuto, sem URL
// completa nem token — quem monta a linha garante isso.
export function createDiagLog(limit = 8) {
  const max = Number.isInteger(limit) && limit > 0 ? limit : 8;
  const entries = [];
  return {
    push(text, at = new Date()) {
      const when = at instanceof Date ? at : new Date(at);
      const stamp = Number.isNaN(when.getTime())
        ? "--:--:--"
        : `${pad2(when.getHours())}:${pad2(when.getMinutes())}:${pad2(when.getSeconds())}`;
      entries.push(`${stamp} ${String(text ?? "").trim()}`);
      while (entries.length > max) entries.shift();
      return entries[entries.length - 1];
    },
    lines() {
      return [...entries];
    },
    text() {
      return entries.join("\n");
    },
    clear() {
      entries.length = 0;
    },
  };
}

// Regra pura de transição do incorporado.
// state: { mode: null|"api"|"direct", ready: boolean }
// event: "api-ready" | "api-ready-timeout" | "script-error" |
//        "script-timeout" | "api-construct-error"
// Retorna { mode, ready, action, destroyApi } onde action é
// "flush" (liberar faixa pendente), "start-direct" ou "none".
export function planEmbedTransition(state, event) {
  const mode = state?.mode ?? null;
  const ready = Boolean(state?.ready);
  if (mode === "direct") {
    // Direct é terminal: nenhum evento tardio (script que finalmente
    // carregou, onReady do player destruído) pode desfazê-lo.
    return { mode, ready: true, action: "none", destroyApi: false };
  }
  if (event === "api-ready") {
    if (mode === "api" && !ready) {
      return { mode, ready: true, action: "flush", destroyApi: false };
    }
    return { mode, ready, action: "none", destroyApi: false };
  }
  // Player da API pronto mas que não toca (watchdog) ou recusou o
  // embed (onError): o plano B assume mesmo assim, uma vez — direct
  // é terminal, então não há loop.
  if (mode === "api" && /^(api-not-playing|api-error-)/.test(String(event))) {
    return { mode: "direct", ready: true, action: "start-direct", destroyApi: true };
  }
  // Falhas que pedem o plano B: script não carregou/demorou, player
  // da API não construiu ou o onReady não veio no prazo. Vale mesmo
  // com mode="api" (era o beco sem saída), desde que o
  // player da API ainda não esteja pronto — pronto, não derruba.
  if (mode === "api" && ready) {
    return { mode, ready, action: "none", destroyApi: false };
  }
  return {
    mode: "direct",
    ready: true,
    action: "start-direct",
    destroyApi: mode === "api",
  };
}

// Só o host de uma URL de stream, para diagnóstico sem vazar a URL
// assinada/token. Entrada inválida vira "—".
export function streamHostOf(url) {
  try {
    return new URL(String(url)).hostname || "—";
  } catch {
    return "—";
  }
}

// Linha enxuta do erro do <audio>: código/mensagem do MediaError,
// estados de rede/prontidão e formato — sem URL completa.
export function describeAudioError({
  code = null, message = "", networkState = null, readyState = null,
  host = "—", itag = null, mime = null, via = null,
} = {}) {
  const parts = [
    `code ${code ?? "—"}`,
    message ? `“${String(message).slice(0, 80)}”` : null,
    `network ${networkState ?? "—"}`,
    `ready ${readyState ?? "—"}`,
    via ? `via ${via}` : null,
    `host ${host || "—"}`,
    itag != null ? `itag ${itag}` : null,
    mime ? String(mime).split(";")[0] : null,
  ].filter(Boolean);
  return parts.join(" · ");
}
