import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");
test("sala: reconecta sozinho ao voltar a conexão", () => {
  const app = read("app/app.js");
  assert.match(app, /scheduleListenRejoin/);
  assert.match(app, /muux-listen-last-room/);
  assert.match(app, /addEventListener\("online"/);
});
test("versão atual em tudo, com notas da release", () => {
  const version = JSON.parse(read("package.json")).version;
  assert.match(read("app/version.js"), new RegExp(`MUUX_VERSION = "${version.replaceAll(".", "\\.")}"`));
  assert.match(read(`docs/NOTAS-${version}.md`), /Muux/);
});
