// Áudio completo no aparelho (download/cache), sem o 403 do link
// direto: sem poToken o googlevideo só serve o primeiro 1 MiB e
// responde 403 no GET inteiro e nos ranges seguintes (provado em
// ). A rota que entrega a faixa inteira é a mesma do
// alternativa: instância pública do Invidious com ?local=true, que
// busca do googlevideo com o IP dela e repassa em ranges de 1 MiB.
// O videoId vai à instância só quando o usuário baixa ou a faixa
// entra no cache.
//
// as instâncias públicas passaram a recusar (403/401/DNS no
// PC de teste) e o download morreu junto. Prova ao vivo em
// : a URL direta de cada cliente nativo (VISIONOS, IOS,
// ANDROID) baixa a faixa inteira em ranges pequenos (256 KiB) com
// o User-Agent fiel ao cliente — o teto de ~1 MiB é do cliente
// ANDROID_VR e de ranges grandes. Quando um cliente para no meio
// (403), o próximo continua do mesmo ponto, sem recomeçar. A rota
// do Invidious fica de reserva, não mais a única.
//
// Módulo puro: escolha de formato e plano de ranges testáveis.
// Quem busca os bytes é o app (ponte nativa no Android/desktop,
// fetch na web), porque cada plataforma tem seu transporte.

export const INVIDIOUS_HOSTS = Object.freeze([
  "https://yt.chocolatemoo53.com",
  "https://inv.nadeko.net",
  "https://invidious.nerdvpn.de",
  "https://invidious.privacyredirect.com",
]);

export const RANGE_BYTES = 1024 * 1024;
export const MAX_AUDIO_BYTES = 32 * 1024 * 1024;

export function pickInvidiousFormat(meta) {
  const candidates = (meta?.adaptiveFormats || []).filter(
    (f) => typeof f?.url === "string" && f.url &&
      typeof f.type === "string" && f.type.startsWith("audio/"));
  if (!candidates.length) return null;
  return candidates.find((f) => Number(f.itag) === 251) ||
    candidates.find((f) => Number(f.itag) === 140) ||
    candidates.reduce((best, f) =>
      !best || Number(f.bitrate) > Number(best.bitrate) ? f : best, null);
}

// URL do proxy local da instância: troca o host do googlevideo
// pelo da instância e marca local=true.
export function invidiousLocalUrl(formatUrl, host) {
  const url = new URL(formatUrl);
  url.host = new URL(host).host;
  url.protocol = "https:";
  url.searchParams.set("local", "true");
  return url.toString();
}

export function rangePlan(total, rangeBytes = RANGE_BYTES) {
  if (!Number.isInteger(total) || total <= 0 || total > MAX_AUDIO_BYTES) return [];
  const plan = [];
  for (let start = 0; start < total; start += rangeBytes) {
    plan.push({ start, end: Math.min(total, start + rangeBytes) - 1 });
  }
  return plan;
}

// Baixa a faixa inteira. fetchJson(url) -> objeto; fetchRange(url,
// start, end) -> Uint8Array do trecho. Tenta cada instância em
// ordem e devolve { buffer, expectedBytes, mime, source }.
export async function fetchFullAudio(videoId, { fetchJson, fetchRange, hosts = INVIDIOUS_HOSTS }) {
  const errors = [];
  for (const host of hosts) {
    try {
      const meta = await fetchJson(`${host}/api/v1/videos/${encodeURIComponent(videoId)}`);
      const format = pickInvidiousFormat(meta);
      if (!format) throw new Error("sem formato de áudio");
      const url = invidiousLocalUrl(format.url, host);
      const total = Number(format.clen);
      let buffer;
      if (Number.isInteger(total) && total > 0 && total <= MAX_AUDIO_BYTES) {
        buffer = new Uint8Array(total);
        const plan = rangePlan(total);
        let next = 0;
        const worker = async () => {
          while (next < plan.length) {
            const { start, end } = plan[next++];
            let part;
            try { part = await fetchRange(url, start, end); }
            catch { part = await fetchRange(url, start, end); } // 1 retry por range
            if (part.length !== end - start + 1) {
              throw new Error("range incompleto");
            }
            buffer.set(part, start);
          }
        };
        await Promise.all(Array.from(
          { length: Math.min(4, plan.length) }, worker));
      } else {
        buffer = await fetchRange(url, 0, MAX_AUDIO_BYTES - 1);
      }
      if (!buffer.length || buffer.length > MAX_AUDIO_BYTES) {
        throw new Error("tamanho inválido");
      }
      return {
        buffer: buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength),
        expectedBytes: Number.isInteger(total) && total > 0 ? total : buffer.length,
        mime: String(format.type).split(";")[0].trim() || "audio/mp4",
        source: host,
      };
    } catch (error) {
      errors.push(`${new URL(host).host}: ${error?.message || error}`);
    }
  }
  throw new Error(`Áudio completo indisponível (${errors.join("; ")}).`);
}

// ---------- Download direto multi-cliente ----------
// Ordem das rotas: VISIONOS/IOS/ANDROID entregam a faixa
// inteira em ranges pequenos; ANDROID_VR (o da reprodução) para
// perto de 1 MiB e fica por último, só para completar o que falta.
//
// o 403 em exatamente 1048576 bytes voltou em TODOS os
// clientes na sessão de teste ("Whisper My Name"), e a sonda da
// VM reproduziu: ranges sequenciais de 256 KiB pararam em 1 MiB
// em cliente que minutos depois entregou tudo — o teto é de
// ritmo/reputação por IP, não de formato. Sem martelar: ranges
// de 128 KiB com respiro entre pedidos; 403/429 no meio espera,
// diminui o range pela metade (mínimo 32 KiB), resolve URL fresca
// do mesmo cliente e continua do mesmo offset; segunda passada
// só depois de 8 s e com range de 64 KiB. Falhou de vez, o erro
// carrega o parcial já baixado para o resgate retomar dali em vez
// de recomeçar do zero (recomeçar era o que mantinha o teto).
export const DOWNLOAD_CLIENTS = Object.freeze([
  "VISIONOS", "IOS", "ANDROID", "ANDROID_VR",
]);
export const DIRECT_RANGE_BYTES = 128 * 1024;
export const DIRECT_MIN_RANGE_BYTES = 32 * 1024;

// Baixa a faixa inteira pelo link direto, cliente a cliente.
// resolve(clientName) -> { ok, url, contentLength, mimeType, itag }
// (parsePlayerResponse + clientName); fetchRange(url, start, end,
// clientName) -> Uint8Array do trecho, já com o User-Agent fiel ao
// cliente. Se um cliente recusar no meio (403), o próximo retoma do
// offset já baixado — os bytes são do mesmo formato (mesmo total e
// mesmo itag; divergiu, o cliente é descartado). `initial` retoma
// de um parcial anterior { buffer, offset, total, mime, itag }.
// Devolve { buffer, expectedBytes, mime, itag, source } ou lança
// com o resumo das tentativas e `error.partial` (vai para a página
// de bugs, não para o usuário).
export async function fetchDirectAudio({
  resolve, fetchRange, clients = DOWNLOAD_CLIENTS,
  rangeBytes = DIRECT_RANGE_BYTES, sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  onChunk = null, initial = null, paceMs = 120,
}) {
  const errors = [];
  let buffer = null;
  let total = 0;
  let mime = "audio/mp4";
  let mimeFull = mime; // com codecs: o MediaSource precisa deles
  let itag = null;
  let offset = 0;
  if (initial?.buffer?.length && initial.offset > 0 &&
      initial.total > initial.offset && initial.total <= MAX_AUDIO_BYTES) {
    total = initial.total;
    buffer = new Uint8Array(total);
    buffer.set(initial.buffer.subarray(0, initial.offset), 0);
    offset = initial.offset;
    mimeFull = String(initial.mime || mime);
    mime = mimeFull.split(";")[0].trim();
    itag = initial.itag ?? null;
  }
  // Quem toca enquanto baixa recebe o parcial primeiro (sem o
  // início do arquivo o MediaSource não monta a faixa).
  if (initial && onChunk && offset > 0) {
    try {
      await onChunk({
        bytes: buffer.slice(0, offset), offset: 0, total,
        mime: mimeFull, itag,
      });
    } catch (error) {
      error.fromConsumer = true;
      throw error;
    }
  }
  let currentRange = rangeBytes;
  for (let pass = 0; pass < 2; pass += 1) {
    if (pass > 0) {
      await sleep(8000);
      currentRange = Math.min(currentRange, 64 * 1024);
    }
    for (const clientName of clients) {
      if (total && offset >= total) break;
      let retries = 0;
      try {
        let stream = await resolve(clientName);
        if (!stream?.ok || !stream.url || !stream.contentLength) {
          throw new Error(stream?.status || "sem link");
        }
        if (stream.contentLength > MAX_AUDIO_BYTES) {
          throw new Error("tamanho inválido");
        }
        if (!buffer) {
          total = stream.contentLength;
          mimeFull = String(stream.mimeType || mime);
          mime = mimeFull.split(";")[0].trim();
          itag = stream.itag ?? null;
          buffer = new Uint8Array(total);
        } else if (stream.contentLength !== total ||
            (itag !== null && stream.itag !== null &&
             stream.itag !== undefined && stream.itag !== itag)) {
          throw new Error("formato diferente do já baixado");
        }
        while (offset < total) {
          const end = Math.min(total, offset + currentRange) - 1;
          let part;
          try {
            part = await fetchRange(stream.url, offset, end, clientName);
          } catch (error) {
            // 403/429/5xx no meio é teto de ritmo ou URL vencida:
            // espera de verdade, diminui o range, resolve URL
            // fresca do MESMO cliente e repete só este trecho do
            // mesmo offset (trocar de cliente na hora multiplica
            // pedidos ao player e piora o limite por IP). No
            // máximo 2 repetições por cliente e passada.
            if (!/HTTP (403|429|5\d\d)/.test(String(error?.message || error)) ||
                retries >= 2) throw error;
            retries += 1;
            currentRange = Math.max(DIRECT_MIN_RANGE_BYTES,
              Math.floor(currentRange / 2));
            await sleep(2500 * retries);
            const fresh = await resolve(clientName);
            if (!fresh?.ok || !fresh.url || fresh.contentLength !== total ||
                (itag !== null && fresh.itag !== null &&
                 fresh.itag !== undefined && fresh.itag !== itag)) throw error;
            stream = fresh;
            continue;
          }
          if (!part || part.length !== end - offset + 1) {
            throw new Error("range incompleto");
          }
          buffer.set(part, offset);
          // Quem toca enquanto baixa (MSE) recebe cada range na
          // ordem, já com total e mime completo. Erro do consumidor
          // (troca de faixa, MSE sem suporte) não é falha do
          // cliente: propaga na hora, sem tentar os outros clientes
          // baixando o primeiro range de cada um à toa.
          if (onChunk) {
            try {
              await onChunk({ bytes: part, offset, total, mime: mimeFull, itag });
            } catch (error) {
              error.fromConsumer = true;
              throw error;
            }
          }
          offset = end + 1;
          // Respiro entre pedidos: baixar a faixa inteira em rajada
          // é o que dispara o teto de 1 MiB por IP.
          if (offset < total && paceMs > 0) await sleep(paceMs);
        }
        return {
          buffer: buffer.buffer.slice(0, total),
          expectedBytes: total, mime, itag, source: `direto:${clientName}`,
        };
      } catch (error) {
        if (error?.fromConsumer) throw error;
        errors.push(`${clientName}: ${error?.message || error} (em ${offset})`);
      }
    }
    if (total && offset >= total) break;
    // Sem nenhum byte na primeira passada, repetir os mesmos
    // clientes não muda nada: deixa a rota reserva assumir.
    if (!offset) break;
  }
  const failure = new Error(
    `Download direto indisponível (${errors.join("; ")}).`);
  if (buffer && offset > 0 && total > offset) {
    failure.partial = {
      buffer: buffer.slice(0, offset), offset, total, mime: mimeFull, itag,
    };
  }
  throw failure;
}

// ---------- Rota HLS ----------
// O cliente VISIONOS devolve hlsManifestUrl no player: variante
// só de áudio (itag 234, mp4a) em segmentos com ratebypass —
// caminho diferente do link direto, sem o teto de 1 MiB que
// derrubou todos os clientes na sessão de teste. Verificação
// ("Whisper My Name"): manifesto, variante e todos
// os segmentos entregues. É resgate, não rota principal: são
// dezenas de pedidos pequenos e a qualidade é a do AAC 128k.
export function parseHlsAudioVariant(masterText) {
  const lines = String(masterText || "").split("\n");
  const variants = [];
  for (const line of lines) {
    if (!line.startsWith("#EXT-X-MEDIA") || !/TYPE=AUDIO/.test(line)) continue;
    const uri = line.match(/URI="([^"]+)"/)?.[1];
    if (!uri) continue;
    const itag = Number(uri.match(/itag[/=](\d+)/)?.[1]) || 0;
    variants.push({ uri, itag });
  }
  if (!variants.length) return null;
  return variants.find((v) => v.itag === 234) ||
    variants.sort((a, b) => b.itag - a.itag)[0];
}

export function parseHlsSegments(playlistText) {
  const text = String(playlistText || "");
  const map = text.match(/#EXT-X-MAP:URI="([^"]+)"/)?.[1] || null;
  const segments = text.split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"));
  return { map, segments };
}

// Baixa a faixa inteira pela variante de áudio do HLS.
// resolveHls() -> URL do manifesto mestre (ou null);
// fetchUrl(url) -> Uint8Array (GET inteiro, UA fiel ao VISIONOS).
// Segmentos em sequência, com respiro e 1 repetição por segmento;
// concatenados (init + mídia) formam o MP4 tocável do Blob.
export async function fetchHlsAudio({
  resolveHls, fetchUrl,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  paceMs = 60,
}) {
  const masterUrl = await resolveHls();
  if (!masterUrl) throw new Error("sem manifesto HLS");
  const decode = (bytes) => new TextDecoder().decode(bytes);
  const variant = parseHlsAudioVariant(decode(await fetchUrl(masterUrl)));
  if (!variant) throw new Error("manifesto sem variante de áudio");
  const { map, segments } = parseHlsSegments(
    decode(await fetchUrl(variant.uri)));
  const urls = [...(map ? [map] : []), ...segments];
  if (!segments.length || urls.length > 240) {
    throw new Error("playlist HLS inválida");
  }
  const parts = [];
  let total = 0;
  for (const url of urls) {
    let part;
    try {
      part = await fetchUrl(url);
    } catch (error) {
      if (!/HTTP (403|429|5\d\d)/.test(String(error?.message || error))) {
        throw error;
      }
      await sleep(2000);
      part = await fetchUrl(url);
    }
    if (!part?.length) throw new Error("segmento HLS vazio");
    total += part.length;
    if (total > MAX_AUDIO_BYTES) throw new Error("tamanho inválido");
    parts.push(part);
    if (paceMs > 0) await sleep(paceMs);
  }
  const merged = new Uint8Array(total);
  let cursor = 0;
  for (const part of parts) { merged.set(part, cursor); cursor += part.length; }
  return {
    buffer: merged.buffer.slice(0, total),
    expectedBytes: total, mime: "audio/mp4", itag: variant.itag || null,
    source: "hls:VISIONOS",
  };
}
