import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");
test("adicionar à biblioteca: Músicas curtidas primeiro", () => {
  const app = read("app/app.js");
  const sub = app.slice(app.indexOf("function playlistSubmenu"));
  assert.ok(sub.indexOf("Músicas curtidas") < sub.indexOf("library().playlists.map"));
});
test("versão atual em tudo, com notas da release", () => {
  const version = JSON.parse(read("package.json")).version;
  assert.match(read("app/version.js"), new RegExp(`MUUX_VERSION = "${version.replaceAll(".", "\\.")}"`));
  assert.match(read(`docs/NOTAS-${version}.md`), /Muux/);
});
