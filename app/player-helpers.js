// Lógica pura do player (testável sem DOM): pausa instrumental, pulo de
// faixas bloqueadas, marquee e gestos.

// Intervalo sem voz: se a próxima linha cantada está a mais de
// `threshold` segundos (ou é a primeira linha), devolve
// { nextIndex, secondsLeft, totalGap }; senão null. Linhas vazias do LRC
// marcam respiro e não contam como voz.
export function instrumentalGap(lines, currentTime, threshold = 5) {
  if (!Array.isArray(lines) || !lines.length) return null;
  const now = Number(currentTime);
  if (!Number.isFinite(now)) return null;
  const sung = lines
    .map((line, index) => ({ ...line, index }))
    .filter((line) => String(line.text || "").trim());
  if (!sung.length) return null;
  const next = sung.find((line) => line.time > now);
  if (!next) return null;
  const prev = [...sung].reverse().find((line) => line.time <= now);
  // O loading só aparece quando o trecho atual termina (~2,5s após
  // o início da linha; na intro, do começo), nunca durante o canto.
  const gapStart = prev ? prev.time + 2.5 : 0;
  const totalGap = next.time - gapStart;
  const secondsLeft = next.time - now;
  // Só indica quando a espera total é longa e ainda falta tempo de verdade
  // (não pisca nos últimos instantes antes da voz voltar).
  // Só exibe se a espera após o trecho passar de 5s (verificação
  // feita antes, pelos timestamps) e já estivermos nela.
  if (next.time - gapStart <= threshold || secondsLeft <= 0.4) return null;
  if (now < gapStart) return null;
  return { nextIndex: next.index, secondsLeft, totalGap, gapStart,
    progress: Math.min(1, Math.max(0, (now - gapStart) / (next.time - gapStart))) };
}

// Progresso (0..1) dentro da linha cantada atual, para o preenchimento
// karaokê: do timestamp da linha até o da próxima (ou o fim da faixa,
// ou +4s na última linha sem duração conhecida).
export function lyricLineProgress(lines, index, currentTime, duration = 0) {
  if (!Array.isArray(lines) || index < 0 || index >= lines.length) return 0;
  const start = Number(lines[index]?.time);
  const now = Number(currentTime);
  if (!Number.isFinite(start) || !Number.isFinite(now)) return 0;
  let end = Number(lines[index + 1]?.time);
  if (!Number.isFinite(end) || end <= start) {
    end = Number(duration) > start ? Number(duration) : start + 4;
  }
  return Math.min(1, Math.max(0, (now - start) / (end - start)));
}

// Próximo índice tocável ao pular faixas bloqueadas: avança a partir de
// `from` sem repetir índices já tentados; -1 quando esgota a fila.
export function nextPlayableIndex(queueLength, from, tried) {
  if (!queueLength || queueLength < 1) return -1;
  const seen = tried instanceof Set ? tried : new Set(tried || []);
  for (let step = 1; step <= queueLength; step += 1) {
    const index = (from + step) % queueLength;
    if (!seen.has(index)) return index;
  }
  return -1;
}

// Marquee só quando o texto estoura a largura visível (com folga de 2px).
export function marqueeNeeded(scrollWidth, clientWidth) {
  return Number(scrollWidth) > Number(clientWidth) + 2;
}

// Velocidade única do marquee (px/s): título e artista rolam juntos,
// na mesma velocidade, começando e voltando ao mesmo tempo. Quem tem
// menos caminho chega antes e espera no fim (e na volta) até o par
// terminar — nunca um corre mais rápido que o outro.
export const MARQUEE_SPEED_PX_S = 42;
export const MARQUEE_HOLD_S = 2.2; // pausa inicial antes de rolar
export const MARQUEE_END_HOLD_S = 1.4; // pausa com o nome todo visível
export const MARQUEE_GAP_PX = 12; // respiro além do excesso

// Plano sincronizado para um grupo (ex.: título + artista do mesmo
// player). Entrada: excessos em px de cada linha (0 = não rola).
// Saída: duração do ciclo (igual para todos) e, por linha, distância,
// tempo de ida e os deslocamentos (offsets 0..1) de chegada/volta para
// montar os keyframes — ida e volta sempre a MARQUEE_SPEED_PX_S.
export function marqueePlan(overflows, {
  speed = MARQUEE_SPEED_PX_S, hold = MARQUEE_HOLD_S, endHold = MARQUEE_END_HOLD_S,
} = {}) {
  const shifts = (Array.isArray(overflows) ? overflows : [])
    .map((px) => {
      const overflow = Math.max(0, Number(px) || 0);
      return overflow > 2 ? overflow + MARQUEE_GAP_PX : 0;
    });
  const maxShift = Math.max(0, ...shifts);
  if (!maxShift) return { duration: 0, speed, hold, endHold, lines: shifts.map(() => null) };
  const travel = maxShift / speed; // ida do mais longo; volta igual
  const duration = hold + travel + endHold + travel;
  const lines = shifts.map((shift) => {
    if (!shift) return null;
    const leg = shift / speed; // mesmo px/s para todas as linhas
    return {
      shift,
      travelSeconds: leg,
      // Frações do ciclo: sai após `hold`, chega, espera o par, volta
      // terminando junto com o mais longo e espera o próximo ciclo.
      arriveAt: (hold + leg) / duration,
      returnStartAt: (hold + travel + endHold + (travel - leg)) / duration,
      returnEndAt: (hold + travel + endHold + travel) / duration,
    };
  });
  return { duration, speed, hold, endHold, lines };
}

// Duração do ciclo para uma linha só (compatibilidade): mesma conta do
// plano sincronizado, sem teto que mudaria a velocidade.
export function marqueeDuration(overflowPx) {
  return marqueePlan([overflowPx]).duration;
}

// Direção do gesto horizontal: -1 anterior (arrastou p/ direita),
// 1 próxima (arrastou p/ esquerda), 0 nenhum. Exige predomínio horizontal.
export function swipeDirection(dx, dy, threshold = 56) {
  if (Math.abs(dx) < threshold) return 0;
  if (Math.abs(dx) < Math.abs(dy) * 1.6) return 0;
  return dx < 0 ? 1 : -1;
}

// Arrastar p/ baixo minimiza: deslocamento e predomínio vertical.
export function pullDownShouldClose(dy, dx, threshold = 110) {
  return dy > threshold && dy > Math.abs(dx) * 1.4;
}

// Bottom sheet/menu: fecha ao arrastar para baixo passando do limiar
// (proporcional à altura, entre 64 e 120px) ou num flick rápido para
// baixo, sempre com predomínio vertical. Abaixo disso, volta suave.
export function sheetDragShouldClose(dy, dx, velocity = 0, height = 0) {
  if (!(dy > 0) || dy <= Math.abs(dx) * 1.2) return false;
  const threshold = Math.min(120, Math.max(64, (Number(height) || 0) * 0.22));
  return dy > threshold || (dy > 28 && velocity > 0.45);
}

// Reordenar a fila arrastando: `insertAt` é a posição de soltar na
// lista original (0 = antes da primeira, length = depois da última,
// como o indicador visual mostra). Devolve fila e índice da faixa
// atual novos, sem mutar a entrada; soltar no próprio lugar (ou logo
// depois dele) é no-op. Índices inválidos também são no-op.
export function reorderQueue(queue, queueIndex, from, insertAt) {
  const list = Array.isArray(queue) ? queue : [];
  const valid = Number.isInteger(from) && from >= 0 && from < list.length
    && Number.isInteger(insertAt) && insertAt >= 0 && insertAt <= list.length;
  if (!valid || insertAt === from || insertAt === from + 1) {
    return { queue: [...list], queueIndex, moved: false };
  }
  const next = [...list];
  const [item] = next.splice(from, 1);
  const to = insertAt > from ? insertAt - 1 : insertAt;
  next.splice(to, 0, item);
  let index = queueIndex;
  if (index === from) index = to;
  else if (from < index && to >= index) index -= 1;
  else if (from > index && to <= index) index += 1;
  return { queue: next, queueIndex: index, moved: true };
}

// Motivo enxuto de uma falha de reprodução, para o aviso ao usuário
// ("Não foi possível reproduzir a música: <motivo>."). Sem código cru
// nem referência a aplicativo externo; desconhecido devolve null e o
// aviso sai sem motivo inventado.
export function playbackErrorReason({ code = null, status = null, offline = false } = {}) {
  if (offline) return "sem conexão";
  const byCode = {
    2: "pedido de reprodução inválido",
    5: "erro no player incorporado",
    100: "faixa indisponível",
    101: "reprodução bloqueada pelo dono da faixa",
    150: "reprodução bloqueada pelo dono da faixa",
    153: "origem recusada neste ambiente",
  };
  if (code != null && byCode[code]) return byCode[code];
  const byStatus = {
    LOGIN_REQUIRED: "login exigido para esta faixa",
    AGE_CHECK_REQUIRED: "verificação de idade exigida",
    AGE_VERIFICATION_REQUIRED: "verificação de idade exigida",
    UNPLAYABLE: "faixa indisponível",
    NO_PLAYABLE_FORMAT: "sem formato de áudio tocável",
    LIVE_STREAM_OFFLINE: "transmissão encerrada",
  };
  if (status && byStatus[status]) return byStatus[status];
  return null;
}

// Janela de pré-carga: 3 faixas à frente e 1 atrás da atual, para
// pular duas (ou voltar uma) e a faixa já estar bufferizada. A
// ordem devolvida é a prioridade de carga (+1, +2, +3, -1). Dá a
// volta na fila (o próximo manual também dá), pula bloqueadas e
// nunca repete índice nem inclui a atual — fila curta gera janela
// menor. No aleatório, `shuffleAhead` traz os próximos já
// decididos (next() toca nessa ordem); atrás continua sendo o
// alvo do botão anterior.
export const PRELOAD_AHEAD = 3;
export const PRELOAD_BEHIND = 1;
export function preloadWindowIndices({
  queueLength, queueIndex, blockedIndices = [], shuffleAhead = null,
} = {}) {
  const length = Math.floor(Number(queueLength)) || 0;
  const current = Math.floor(Number(queueIndex));
  if (length < 2 || !Number.isInteger(current) || current < 0 || current >= length) {
    return [];
  }
  const blocked = new Set(blockedIndices || []);
  const usable = (index) => Number.isInteger(index) && index >= 0 &&
    index < length && index !== current && !blocked.has(index);
  const ahead = [];
  if (Array.isArray(shuffleAhead)) {
    for (const index of shuffleAhead) {
      if (ahead.length >= PRELOAD_AHEAD) break;
      if (usable(index) && !ahead.includes(index)) ahead.push(index);
    }
  } else {
    for (let step = 1; step <= length && ahead.length < PRELOAD_AHEAD; step += 1) {
      const index = (current + step) % length;
      if (usable(index) && !ahead.includes(index)) ahead.push(index);
    }
  }
  const window = ahead.map((index, i) => ({ index, offset: i + 1 }));
  for (let step = 1; step <= length; step += 1) {
    const index = (current - step + length * step) % length;
    if (!usable(index)) continue;
    if (!ahead.includes(index)) window.push({ index, offset: -PRELOAD_BEHIND });
    break;
  }
  return window;
}

// Decide (e mantém) os próximos do aleatório: preserva os já
// decididos que continuam válidos — são os que já estão
// pré-carregados — e completa até PRELOAD_AHEAD sem repetir a
// atual, bloqueadas ou entre si. Fila com poucas tocáveis gera
// plano menor, sem laço infinito.
export function planShuffleAhead({
  queueLength, queueIndex, blockedIndices = [], existing = [],
  random = Math.random,
} = {}) {
  const length = Math.floor(Number(queueLength)) || 0;
  const current = Math.floor(Number(queueIndex));
  if (length < 2 || !Number.isInteger(current) || current < 0 || current >= length) {
    return [];
  }
  const blocked = new Set(blockedIndices || []);
  const usable = (index) => Number.isInteger(index) && index >= 0 &&
    index < length && index !== current && !blocked.has(index);
  const plan = [];
  for (const index of existing || []) {
    if (plan.length >= PRELOAD_AHEAD) break;
    if (usable(index) && !plan.includes(index)) plan.push(index);
  }
  const candidates = [];
  for (let index = 0; index < length; index += 1) {
    if (usable(index) && !plan.includes(index)) candidates.push(index);
  }
  while (plan.length < PRELOAD_AHEAD && candidates.length) {
    const pick = Math.min(candidates.length - 1,
      Math.max(0, Math.floor(random() * candidates.length)));
    plan.push(candidates.splice(pick, 1)[0]);
  }
  return plan;
}

// a fila guarda só as últimas faixas anteriores (padrão 5).
// As mais antigas saem da fila; histórico/estatísticas de audição
// não são tocados. Devolve fila e índice novos, sem mutar a entrada.
export function trimQueueHistory(queue, queueIndex, keep = 5) {
  const list = Array.isArray(queue) ? queue : [];
  const index = Number.isInteger(queueIndex) ? queueIndex : -1;
  const limit = Math.max(0, Number(keep) || 0);
  if (index <= limit) return { queue: [...list], queueIndex: index };
  const drop = index - limit;
  return { queue: list.slice(drop), queueIndex: index - drop };
}

// Fim de faixa de verdade? Evento "ended"/ENDED pode vir
// prematuro: buffer truncado (download cortado no teto de 1 MiB),
// MediaSource encerrado cedo ou ENDED velho da faixa anterior.
// Só vale como fim se a posição estiver perto do fim real —
// duração do motor e/ou duração esperada da faixa, a maior das
// duas (buffer truncado tem duração curta, mas a faixa é maior).
// Sem duração conhecida, posição ~0 é evento velho, não fim.
export function isRealTrackEnd({ position = 0, duration = 0, expected = 0 } = {}) {
  const pos = Number(position);
  if (!Number.isFinite(pos) || pos < 0) return false;
  const known = [Number(duration), Number(expected)]
    .filter((v) => Number.isFinite(v) && v > 0);
  if (!known.length) return pos > 2;
  const reference = Math.max(...known);
  return pos >= reference - 3;
}

// Ícone do botão play de uma faixa/coleção: tocando vira
// pause, carregando vira spinner (igual ao player), pausada ou
// outra faixa continua play.
export function playButtonIcon({ isCurrent = false, playing = false, loading = false } = {}) {
  if (!isCurrent) return "play";
  if (loading && !playing) return "loader-circle";
  return playing ? "pause" : "play";
}

// Chave da origem da fila para casar com o botão play da coleção
// de onde ela veio (álbum/playlist/artista/curtidas/baixadas/
// playlist local): é esse botão que vira pause enquanto toca.
export function queueSourceKey(source) {
  if (!source?.kind) return "";
  if (source.kind === "liked" || source.kind === "downloads") return source.kind;
  if (source.kind === "local-playlist") {
    return source.playlistId ? `local-playlist:${source.playlistId}` : "";
  }
  return source.browseId ? `${source.kind}:${source.browseId}` : "";
}

// Mesma música que a faixa atual? Vale o id tocando, o id original
// quando a fila trocou para a versão áudio (sourceVideoId) e o mapa
// vídeo -> áudio já resolvido nos dois sentidos: clicar na versão
// vídeo ou na versão áudio da música que toca é clicar nela.
export function isSameTrackAsCurrent(current, item, audioVersions = {}) {
  if (!current?.videoId || !item?.videoId) return false;
  if (current.videoId === item.videoId) return true;
  if (current.sourceVideoId && current.sourceVideoId === item.videoId) return true;
  if (item.sourceVideoId && item.sourceVideoId === current.videoId) return true;
  if (audioVersions?.[item.videoId]?.videoId === current.videoId) return true;
  const currentSource = current.sourceVideoId || current.videoId;
  if (audioVersions?.[currentSource]?.videoId === item.videoId) return true;
  return false;
}
