import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");
test("sugestões e pesquisa rápidas", () => {
  assert.match(read("app/app.js"), /loadSuggestions\(input\.value, box\), 120\)/);
  assert.match(read("app/api.js"), /get_search_suggestions": \{ priority: 0/);
  assert.match(read("app/api.js"), /setTimeout\(\(\) => resolve\(null\), 800\)/);
});
test("versão atual em tudo, com notas da release", () => {
  const version = JSON.parse(read("package.json")).version;
  assert.match(read("app/version.js"), new RegExp(`MUUX_VERSION = "${version.replaceAll(".", "\\.")}"`));
  assert.match(read(`docs/NOTAS-${version}.md`), /Muux/);
});
