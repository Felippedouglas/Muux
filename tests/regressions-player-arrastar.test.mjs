import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");

test("player expandido no topo: pan-down, não pan-up", () => {
  // pan-down = conteúdo descendo com o dedo subindo (rolagem
  // nativa); o puxar para baixo fica para o gesto de minimizar.
  // pan-up era o inverso: travava a rolagem no topo e o navegador
  // roubava o arrastar para baixo.
  const css = read("app/styles.css");
  assert.match(css, /#expanded-player\.is-at-top \{ touch-action: pan-down pan-x; \}/);
  assert.doesNotMatch(css, /#expanded-player\.is-at-top \{ touch-action: pan-up/);
  const app = read("app/app.js");
  assert.match(app, /is-at-top troca o touch-action para pan-down/);
});

test("versão atual em tudo, com notas da release", () => {
  const version = JSON.parse(read("package.json")).version;
  const escaped = version.replaceAll(".", "\\.");
  assert.match(read("app/version.js"), new RegExp(`MUUX_VERSION = "${escaped}"`));
  assert.match(read("app/sw.js"), new RegExp(`muux-${escaped}`));
  assert.match(read("src-tauri/Cargo.toml"), new RegExp(`version = "${escaped}"`));
  assert.match(read("src-tauri/tauri.conf.json"), new RegExp(`"version":"${escaped}"`));
  assert.equal(JSON.parse(read("plugins/muux-login/package.json")).version, version);
  assert.match(read(`docs/NOTAS-${version}.md`), /Muux/);
});
