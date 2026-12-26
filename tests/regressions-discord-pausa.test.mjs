import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");

test("Discord: presença some após 1 min pausado e volta ao retomar", () => {
  const app = read("app/app.js");
  assert.match(app, /discordPausedSince/);
  assert.match(app, /discordPausedClearTimer = setTimeout\([\s\S]*?60000\)/);
  assert.match(app, /discordPausedClearedKey === trackKey[\s\S]*?sendDiscordActivity\(null\)/);
  // Retomar limpa o estado da pausa: a presença volta a publicar.
  assert.match(app, /if \(isPlaying\(\)\) \{[\s\S]*?discordPausedClearedKey = ""/);
});

test("versão atual em tudo, com notas da release", () => {
  const version = JSON.parse(read("package.json")).version;
  const escaped = version.replaceAll(".", "\\.");
  assert.match(read("app/version.js"), new RegExp(`MUUX_VERSION = "${escaped}"`));
  assert.match(read(`docs/NOTAS-${version}.md`), /Muux/);
});
