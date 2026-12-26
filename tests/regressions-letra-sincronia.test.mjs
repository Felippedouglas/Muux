import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseLrc, findActiveLineIndex } from "../app/lyrics.js";

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");

test("letra sincronizada: offset do LRC aplicado e destaque antecipado", () => {
  const lines = parseLrc("[offset:+500]\n[00:10.00]primeira\n[00:12.00]segunda");
  assert.equal(lines[0].time, 9.5);
  assert.equal(findActiveLineIndex(lines, 9.6), 0);
  const app = read("app/app.js");
  assert.match(app, /LYRICS_LEAD_SEC = 0\.4/);
  assert.match(app, /const time = rawTime \+ LYRICS_LEAD_SEC;/);
  assert.match(app, /lyricsFrameLoop/);
  assert.match(app, /sungLinesOnly\(result\.synced\)/);
  assert.match(app, /sungLinesOnly\(local\.synced\)/);
});

test("versão atual em tudo, com notas da release", () => {
  const version = JSON.parse(read("package.json")).version;
  const escaped = version.replaceAll(".", "\\.");
  assert.match(read("app/version.js"), new RegExp(`MUUX_VERSION = "${escaped}"`));
  assert.match(read(`docs/NOTAS-${version}.md`), /Muux/);
});
