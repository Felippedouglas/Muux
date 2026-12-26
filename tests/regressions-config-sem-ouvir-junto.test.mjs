import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");

test("configurações sem botão Ouvir junto", () => {
  const app = read("app/app.js");
  assert.doesNotMatch(app, /\["listen", "users", "Ouvir junto"/);
  // O recurso continua existindo fora das configurações.
  assert.match(app, /openListenSheet/);
});

test("versão atual em tudo, com notas da release", () => {
  const version = JSON.parse(read("package.json")).version;
  const escaped = version.replaceAll(".", "\\.");
  assert.match(read("app/version.js"), new RegExp(`MUUX_VERSION = "${escaped}"`));
  assert.match(read(`docs/NOTAS-${version}.md`), /Muux/);
});
