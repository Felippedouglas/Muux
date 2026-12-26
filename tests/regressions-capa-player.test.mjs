import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");

test("capa do player: sem recarregar a mesma imagem, próxima pré-carregada", () => {
  const app = read("app/app.js");
  assert.match(app, /if \(img\.dataset\.coverSrc === candidates\[0\]\) return;/);
  assert.match(app, /function preloadNextCover\(\)/);
  assert.match(app, /store\.queue\[store\.queueIndex \+ 1\]/);
  assert.match(app, /preloadNextCover\(\);/);
});

test("versão atual em tudo, com notas da release", () => {
  const version = JSON.parse(read("package.json")).version;
  const escaped = version.replaceAll(".", "\\.");
  assert.match(read("app/version.js"), new RegExp(`MUUX_VERSION = "${escaped}"`));
  assert.match(read(`docs/NOTAS-${version}.md`), /Muux/);
});
