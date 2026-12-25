import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  BUG_AREAS, createBugLog, formatAllBugs, formatBug, redactBugText,
} from "../app/bugs.js";

const app = readFileSync(new URL("../app/app.js", import.meta.url), "utf8");
const css = readFileSync(new URL("../app/styles.css", import.meta.url), "utf8");
const sw = readFileSync(new URL("../app/sw.js", import.meta.url), "utf8");

test("bugs: redação remove token, cookie, e-mail, query e segredo longo", () => {
  const dirty = "falhou token=abc123 cookie: sp_dc=xyz senha=hunter2 "
    + "Authorization: Bearer segredo123 user@mail.com "
    + "https://rr1---sn.googlevideo.com/videoplayback?expire=1&sig=segredo "
    + "a".repeat(40);
  const clean = redactBugText(dirty);
  for (const secret of ["abc123", "xyz", "hunter2", "segredo123", "user@mail.com", "sig=", "expire="]) {
    assert.ok(!clean.includes(secret), `vazou ${secret}: ${clean}`);
  }
  assert.ok(clean.includes("googlevideo.com"));
});

test("bugs: registro agrupa repetição, limita e valida área/nível", () => {
  const log = createBugLog(3);
  const at = new Date(2026, 11, 22, 12, 3, 4);
  log.push({ area: "player", level: "erro", message: "não tocou" }, at);
  log.push({ area: "player", level: "erro", message: "não tocou" }, at);
  assert.equal(log.size, 1);
  assert.equal(log.entries()[0].count, 2);
  log.push({ area: "inventada", level: "grave", message: "x" }, at);
  assert.equal(log.entries()[1].area, "sistema");
  assert.equal(log.entries()[1].level, "erro");
  for (let i = 0; i < 5; i += 1) log.push({ area: "busca", message: `e${i}` }, at);
  assert.equal(log.size, 3);
});

test("bugs: copiar um e copiar todos, sem dados sensíveis", () => {
  const log = createBugLog();
  const at = new Date(2026, 11, 22, 12, 3, 4);
  const entry = log.push({ area: "importar", message: "login falhou token=segredo" }, at);
  log.push({ area: "letra", level: "aviso", message: "sem letra" }, at);
  const one = formatBug(entry);
  assert.match(one, /Área: Importar/);
  assert.match(one, /12:03:04/);
  assert.ok(!one.includes("segredo"));
  const all = formatAllBugs(log.entries(), { engine: "audio" });
  assert.match(all, /Bugs \(2\)/);
  assert.match(all, /1\. \[12:03:04\] Importar · erro/);
  assert.match(all, /2\. \[12:03:04\] Letra · aviso/);
  assert.ok(!all.includes("segredo"));
  assert.match(formatAllBugs([]), /Nenhum bug/);
});

test("bugs: todas as ferramentas reportam e a página copia um/todos", () => {
  for (const area of Object.keys(BUG_AREAS)) {
    assert.ok(
      app.includes(`reportBug("${area}"`) || app.includes(`bugError("${area}"`)
        || area === "player",
      `área sem registro: ${area}`,
    );
  }
  assert.match(app, /function playerDiag[\s\S]*reportBug\("player"/);
  assert.match(app, /window\.addEventListener\("error"/);
  assert.match(app, /window\.addEventListener\("unhandledrejection"/);
  assert.match(app, /Copiar todos os bugs/);
  assert.match(app, /data-bug-copy/);
  assert.match(app, /formatBug\(entry\)/);
  assert.match(app, /formatAllBugs\(bugLog\.entries\(\)/);
  assert.match(app, /Erros de todas as ferramentas/);
  assert.ok(!app.includes("Diagnóstico do player</dt>"));
  assert.match(css, /\.bug-item/);
  assert.match(css, /\.bugs-empty/);
  assert.match(sw, /"bugs\.js"/);
});
