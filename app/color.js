// Cor dominante da capa (a API não manda cor de destaque).
// Função pura testável + extração via canvas com cache e fallback neutro.

// Agrupa pixels em baldes de cor (quantização de 4 bits por canal),
// ignora quase-preto/quase-branco/cinza sem saturação e devolve a média
// do balde mais populoso, ponderada pela saturação. null se nada serve.
export function dominantColorFromPixels(data, width, height) {
  if (!data || !width || !height) return null;
  const buckets = new Map();
  const total = Math.min(width * height, Math.floor(data.length / 4));
  for (let i = 0; i < total; i += 1) {
    const o = i * 4;
    const r = data[o], g = data[o + 1], b = data[o + 2], a = data[o + 3];
    if (a < 200) continue;
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    const light = (max + min) / 510;
    if (light < 0.06 || light > 0.94) continue;
    const sat = max === min ? 0 : (max - min) / (255 - Math.abs(max + min - 255) || 1);
    if (sat < 0.18) continue;
    const key = `${r >> 4},${g >> 4},${b >> 4}`;
    const bucket = buckets.get(key) || { r: 0, g: 0, b: 0, weight: 0 };
    const weight = 0.35 + sat;
    bucket.r += r * weight; bucket.g += g * weight; bucket.b += b * weight;
    bucket.weight += weight;
    buckets.set(key, bucket);
  }
  let best = null;
  for (const bucket of buckets.values()) {
    if (!best || bucket.weight > best.weight) best = bucket;
  }
  if (!best) return null;
  const r = Math.round(best.r / best.weight);
  const g = Math.round(best.g / best.weight);
  const b = Math.round(best.b / best.weight);
  return { r, g, b, css: `rgb(${r}, ${g}, ${b})` };
}

// Luminância relativa (WCAG) e cor de texto legível sobre uma cor:
// preto sobre cores claras, branco sobre escuras. Usado no play do
// herói do artista, que ganha a cor de destaque da foto.
export function relativeLuminance(color) {
  if (!color) return 0;
  const channel = (v) => {
    const s = Math.max(0, Math.min(255, Number(v) || 0)) / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(color.r) + 0.7152 * channel(color.g) + 0.0722 * channel(color.b);
}
export function contrastTextColor(color) {
  return relativeLuminance(color) > 0.179 ? "#0a0a0a" : "#ffffff";
}

const cache = new Map();

// Extrai a cor dominante de uma capa. Cache por URL; qualquer falha
// (rede, CORS/canvas contaminado) devolve null e a UI usa o neutro.
export function extractCoverColor(url) {
  if (!url) return Promise.resolve(null);
  if (cache.has(url)) return cache.get(url);
  const promise = new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      try {
        const size = 48;
        const canvas = document.createElement("canvas");
        canvas.width = size; canvas.height = size;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        ctx.drawImage(img, 0, 0, size, size);
        const { data } = ctx.getImageData(0, 0, size, size);
        resolve(dominantColorFromPixels(data, size, size));
      } catch {
        resolve(null); // canvas contaminado (CORS): fallback neutro
      }
    };
    img.onerror = () => resolve(null);
    img.src = url;
  });
  cache.set(url, promise);
  return promise;
}

// Cor segura para o gradiente de fundo (herói, player, painel).
// Misturar a cor dominante com preto gera um tom morto no meio do
// gradiente; aqui ela entra com alfa decrescente sobre o fundo do
// painel. Para cor clara/quase branca não apagar texto branco e
// botões, a luminosidade é normalizada: matiz e saturação ficam,
// a lightness (HSL) é limitada a [0.18, 0.42] e o alfa máximo cai
// quanto mais clara a cor original. Devolve { r, g, b, alpha, css }
// com css já em rgba() — os stops do CSS multiplicam esse alfa.
export function gradientColor(color) {
  if (!color) return null;
  const r = Math.max(0, Math.min(255, Number(color.r) || 0)) / 255;
  const g = Math.max(0, Math.min(255, Number(color.g) || 0)) / 255;
  const b = Math.max(0, Math.min(255, Number(color.b) || 0)) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const lightness = (max + min) / 2;
  const delta = max - min;
  const saturation = delta === 0 ? 0
    : delta / (1 - Math.abs(2 * lightness - 1) || 1);
  let hue = 0;
  if (delta !== 0) {
    if (max === r) hue = ((g - b) / delta) % 6;
    else if (max === g) hue = (b - r) / delta + 2;
    else hue = (r - g) / delta + 4;
    hue = (hue * 60 + 360) % 360;
  }
  const cappedLightness = Math.max(0.18, Math.min(0.42, lightness));
  const alpha = Math.max(0.5, Math.min(1, 1 - Math.max(0, lightness - 0.45) * 0.9));
  // HSL -> RGB com a lightness limitada.
  const c = (1 - Math.abs(2 * cappedLightness - 1)) * saturation;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = cappedLightness - c / 2;
  const [rr, gg, bb] =
    hue < 60 ? [c, x, 0] : hue < 120 ? [x, c, 0] :
    hue < 180 ? [0, c, x] : hue < 240 ? [0, x, c] :
    hue < 300 ? [x, 0, c] : [c, 0, x];
  const out = {
    r: Math.round((rr + m) * 255),
    g: Math.round((gg + m) * 255),
    b: Math.round((bb + m) * 255),
    alpha: Math.round(alpha * 100) / 100,
    lightness: cappedLightness,
  };
  out.css = `rgba(${out.r}, ${out.g}, ${out.b}, ${out.alpha})`;
  return out;
}
