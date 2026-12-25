import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("../app/index.html", import.meta.url), "utf8");
const css = readFileSync(new URL("../app/styles.css", import.meta.url), "utf8");
const js = readFileSync(new URL("../app/app.js", import.meta.url), "utf8");

test("Ouvir junto só ícone no mini player mobile, antes do + e do play", () => {
  const actions = html.slice(html.indexOf('id="player-actions"'), html.indexOf("</footer>"));
  const listen = actions.indexOf("mini-listen-btn");
  assert.ok(listen > -1, "botão no mini player");
  assert.ok(listen < actions.indexOf('id="mini-add-playlist"'));
  assert.ok(listen < actions.indexOf("play-btn-mini"));
  assert.match(actions, /class="icon-btn listen-open-btn mini-listen-btn" data-listen-open aria-label="Ouvir junto"[^>]*><span data-icon="users"><\/span><span class="listen-dot" hidden>/);
  // Só mobile: some no PC, onde já existe o botão da barra.
  assert.match(css, /@media \(min-width: 1024px\) \{ \.mini-listen-btn \{ display: none; \} \}/);
});

test("Ouvir junto só ícone no player expandido mobile", () => {
  const row = html.slice(html.indexOf("expanded-queue-row"), html.indexOf('id="player-side"'));
  assert.match(row, /class="icon-btn listen-open-btn expanded-listen-btn" data-listen-open aria-label="Ouvir junto"[^>]*><span data-icon="users"><\/span><span class="listen-dot" hidden>/);
  assert.ok(row.indexOf("expanded-listen-btn") < row.indexOf("expanded-queue-btn"));
  // A linha só existe no mobile (display none fora da media query).
  assert.match(css, /\.expanded-queue-row \{ display: none; \}/);
  assert.match(css, /\.expanded-listen-btn \{\s*margin-left: auto; width: 48px; height: 48px;/);
});

test("tocar no Ouvir junto do mini player não expande nem vira swipe", () => {
  const exclusions = js.match(/\[data-t="play"\], #bar-add, #mini-add-playlist, \[data-listen-open\]/g) || [];
  assert.equal(exclusions.length, 2);
});

test("todos os botões abrem a folha e mostram o indicador em sala", () => {
  assert.match(js, /for \(const btn of \$\$\("\[data-listen-open\]"\)\) \{\s*btn\.addEventListener\("click", openListenSheet\);/);
  assert.match(js, /function updateListenIndicator\(\) \{\s*const inRoom = Boolean\(listenClient\?\.room\);\s*for \(const btn of \$\$\("\[data-listen-open\]"\)\)/);
});
