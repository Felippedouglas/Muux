import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");

test("botão de minimizar a letra fica à direita", () => {
  const css = read("app/styles.css");
  assert.match(css, /#lyrics-close \{[\s\S]*?right: 14px/);
  assert.doesNotMatch(css, /#lyrics-close \{[\s\S]*?left: 14px/);
});

test("versão atual em tudo, com notas da release", () => {
  const version = JSON.parse(read("package.json")).version;
  const escaped = version.replaceAll(".", "\\.");
  assert.match(read("app/version.js"), new RegExp(`MUUX_VERSION = "${escaped}"`));
  assert.match(read(`docs/NOTAS-${version}.md`), /Muux/);
});
