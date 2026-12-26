import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");
test("opção do botão Ouvir junto", () => {
  assert.match(read("app/settings.js"), /showListenButton: true/);
  assert.match(read("app/settings.js"), /essencial\.buttons/);
  assert.match(read("app/app.js"), /discord-listen-button/);
});
test("versão atual em tudo, com notas da release", () => {
  const version = JSON.parse(read("package.json")).version;
  assert.match(read("app/version.js"), new RegExp(`MUUX_VERSION = "${version.replaceAll(".", "\\.")}"`));
  assert.match(read(`docs/NOTAS-${version}.md`), /Muux/);
});
