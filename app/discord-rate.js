// Limitador de publicações da presença do Discord.
//
// O Discord aceita cerca de 5 atualizações de atividade a cada
// 20 segundos por conexão; acima disso, atualizações são
// ignoradas/recusadas e a exibição deixa de acompanhar. Este
// limitador fica abaixo disso com margem: no máximo 4 envios
// por janela de 20s e pelo menos 4s entre envios. Gatilhos em
// rajada (arrastar a barra de progresso, play/pausa rápido,
// troca rápida de faixas, digitar nos modelos) são coalescidos:
// só a última presença pendente é enviada, quando a janela abre.
// Payload igual ao último enviado não é reenviado.

export const DISCORD_MAX_SENDS = 4;
export const DISCORD_WINDOW_MS = 20000;
export const DISCORD_MIN_INTERVAL_MS = 4000;

// Chave de deduplicação: tudo menos os timestamps exatos. O
// início é arredondado em baldes de 5s para republicações da
// mesma faixa tocando (início praticamente igual) não contarem
// como novidade, mas um seek de verdade contar. Pausado não tem
// timestamps, então pausar nunca é deduplicado contra tocando.
export function discordPayloadKey(activity) {
  if (!activity) return "limpa";
  const { timestamps, ...rest } = activity;
  const start = timestamps?.start
    ? Math.round(timestamps.start / 5000) : 0;
  return `${JSON.stringify(rest)}|${start}`;
}

export function createDiscordRateGate({
  onSend,
  now = () => Date.now(),
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (id) => clearTimeout(id),
  maxSends = DISCORD_MAX_SENDS,
  windowMs = DISCORD_WINDOW_MS,
  minIntervalMs = DISCORD_MIN_INTERVAL_MS,
} = {}) {
  const sendTimes = []; // instantes dos envios recentes
  let lastKey = null; // último payload realmente enviado
  let pending = null; // { activity, extras, key } — só o último
  let timer = null;
  let blockedUntil = 0; // espera após recusa/erro

  function prune(at) {
    while (sendTimes.length && at - sendTimes[0] >= windowMs) {
      sendTimes.shift();
    }
  }

  function allowedAt(at) {
    prune(at);
    let when = blockedUntil;
    if (sendTimes.length) {
      when = Math.max(when, sendTimes[sendTimes.length - 1] + minIntervalMs);
    }
    if (sendTimes.length >= maxSends) {
      when = Math.max(when, sendTimes[0] + windowMs);
    }
    return when;
  }

  function dispatch(item, at) {
    sendTimes.push(at);
    lastKey = item.key;
    onSend(item.activity, { extras: item.extras });
  }

  function arm() {
    if (timer !== null || !pending) return;
    const wait = Math.max(0, allowedAt(now()) - now());
    timer = setTimer(() => {
      timer = null;
      if (!pending) return;
      const at = now();
      if (at < allowedAt(at)) { arm(); return; }
      const item = pending;
      pending = null;
      if (item.key !== lastKey) dispatch(item, at);
    }, wait);
  }

  return {
    // Oferece uma presença. Retorna "enviada", "aguardando"
    // (coalescida, sai quando a janela abrir) ou "repetida"
    // (igual à última enviada/pendente, descartada).
    offer(activity, { extras = false } = {}) {
      const key = discordPayloadKey(activity);
      if (key === lastKey && !pending) return "repetida";
      if (pending && pending.key === key) return "repetida";
      const at = now();
      if (!pending && at >= allowedAt(at)) {
        dispatch({ activity, extras, key }, at);
        return "enviada";
      }
      pending = { activity, extras, key };
      arm();
      return "aguardando";
    },
    // Recusa/erro do Discord: espera crescente em vez de insistir.
    backoff(ms) {
      blockedUntil = Math.max(blockedUntil, now() + ms);
      if (timer !== null) { clearTimer(timer); timer = null; }
      arm();
    },
    // Envio feito fora do limitador (limpar ao desconectar):
    // conta na janela para o teto valer mesmo assim.
    noteExternalSend(activity) {
      const at = now();
      prune(at);
      sendTimes.push(at);
      lastKey = discordPayloadKey(activity);
    },
    // Desconectar: cancela pendente e esquece o último payload
    // para reconectar republicar. Os instantes de envio ficam,
    // para o teto valer através da reconexão.
    reset() {
      pending = null;
      lastKey = null;
      if (timer !== null) { clearTimer(timer); timer = null; }
    },
    get pendingKey() { return pending?.key ?? null; },
    get lastSentKey() { return lastKey; },
  };
}
