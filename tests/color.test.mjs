import test from "node:test";
import assert from "node:assert/strict";
import { contrastTextColor, dominantColorFromPixels, gradientColor, relativeLuminance } from "../app/color.js";

function pixels(colors) {
  const data = new Uint8ClampedArray(colors.length * 4);
  colors.forEach(([r, g, b, a = 255], i) => data.set([r, g, b, a], i * 4));
  return data;
}

test("cor dominante: balde mais populoso vence", () => {
  const data = pixels([
    ...Array(30).fill([200, 30, 40]),
    ...Array(10).fill([30, 60, 210]),
  ]);
  const color = dominantColorFromPixels(data, 40, 1);
  assert.ok(color.r > 180 && color.g < 60 && color.b < 70, color.css);
});

test("cor dominante: ignora preto, branco e cinza", () => {
  const data = pixels([
    ...Array(50).fill([5, 5, 5]),
    ...Array(50).fill([250, 250, 250]),
    ...Array(50).fill([128, 128, 128]),
    ...Array(12).fill([20, 160, 90]),
  ]);
  const color = dominantColorFromPixels(data, 162, 1);
  assert.ok(color.g > 130 && color.r < 60, color.css);
});

test("cor dominante: sem cor aproveitável devolve null", () => {
  assert.equal(dominantColorFromPixels(pixels([[0, 0, 0], [255, 255, 255]]), 2, 1), null);
  assert.equal(dominantColorFromPixels(null, 0, 0), null);
  assert.equal(dominantColorFromPixels(pixels([[200, 0, 0, 0]]), 1, 1), null);
});

test("contraste do play: preto sobre cor clara, branco sobre escura", () => {
  assert.equal(contrastTextColor({ r: 240, g: 220, b: 180 }), "#0a0a0a");
  assert.equal(contrastTextColor({ r: 120, g: 70, b: 40 }), "#ffffff");
  assert.equal(contrastTextColor({ r: 230, g: 9, b: 20 }), "#ffffff");
  assert.ok(relativeLuminance({ r: 255, g: 255, b: 255 }) > 0.99);
  assert.equal(relativeLuminance(null), 0);
});

// Luminância do gradiente já composto sobre o fundo do painel
// (#141414) no stop mais forte do CSS (58% do alfa da cor).
function compositeLuminance(c) {
  const a = c.alpha * 0.58;
  const blend = (v) => Math.round(v * a + 20 * (1 - a));
  return relativeLuminance({ r: blend(c.r), g: blend(c.g), b: blend(c.b) });
}

test("gradiente: branco vira cinza limitado com alfa menor", () => {
  const c = gradientColor({ r: 255, g: 255, b: 255 });
  assert.ok(c.lightness <= 0.42, c.css);
  assert.ok(c.r === c.g && c.g === c.b && c.r < 130, c.css);
  assert.ok(c.alpha <= 0.55, c.css);
  // Composto no stop mais forte (58%) sobre o fundo escuro do
  // painel: longe do branco, texto branco continua legível.
  assert.ok(compositeLuminance(c) < 0.08, c.css);
});

test("gradiente: amarelo claro mantém matiz, perde luminosidade", () => {
  const c = gradientColor({ r: 250, g: 230, b: 120 });
  assert.ok(c.lightness <= 0.42, c.css);
  assert.ok(c.r > c.g && c.g > c.b, c.css); // continua amarelo/oliva
  assert.ok(c.alpha < 1, c.css);
  assert.ok(compositeLuminance(c) < 0.12, c.css);
});

test("gradiente: cor escura entra quase intacta, alfa cheio", () => {
  const c = gradientColor({ r: 40, g: 60, b: 120 });
  assert.equal(c.alpha, 1);
  assert.ok(Math.abs(c.r - 40) <= 2 && Math.abs(c.g - 60) <= 2 &&
    Math.abs(c.b - 120) <= 2, c.css);
  // Escura demais ganha um piso para o matiz aparecer no fundo.
  const deep = gradientColor({ r: 8, g: 8, b: 36 });
  assert.ok(deep.lightness >= 0.18 && deep.b > deep.r, deep.css);
  assert.equal(gradientColor(null), null);
});
