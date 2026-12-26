import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { normalizeSettings } from "../app/settings.js";

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");

test("rádio no fim da fila ligado por padrão", () => {
  assert.equal(normalizeSettings({}).prefs.autoplayRadio, true);
  // Quem desligou de propósito continua desligado.
  assert.equal(
    normalizeSettings({ prefs: { autoplayRadio: false } }).prefs.autoplayRadio,
    false);
});

test("versão atual em tudo, com notas da release", () => {
  const version = JSON.parse(read("package.json")).version;
  const escaped = version.replaceAll(".", "\\.");
  assert.match(read("app/version.js"), new RegExp(`MUUX_VERSION = "${escaped}"`));
  assert.match(read(`docs/NOTAS-${version}.md`), /Muux/);
});
