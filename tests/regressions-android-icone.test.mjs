import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");

test("ícone Android: infinito dentro da zona segura, sem corte", () => {
  const hook = read("scripts/android-icon-hook.mjs");
  assert.match(hook, /android:scaleX="0\.62"/);
  assert.doesNotMatch(hook, /android:scaleX="0\.82"/);
  assert.match(hook, /<monochrome/);
  // PNG legados sobrescritos com o ícone oficial.
  assert.match(hook, /src-tauri", "icons", "icon\.png"/);
  assert.match(hook, /ic_launcher_round\.png/);
});

test("versão atual em tudo, com notas da release", () => {
  const version = JSON.parse(read("package.json")).version;
  const escaped = version.replaceAll(".", "\\.");
  assert.match(read("app/version.js"), new RegExp(`MUUX_VERSION = "${escaped}"`));
  assert.match(read(`docs/NOTAS-${version}.md`), /Muux/);
});
