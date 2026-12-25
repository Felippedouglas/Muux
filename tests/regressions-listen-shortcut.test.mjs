import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const app = readFileSync(new URL("../app/app.js", import.meta.url), "utf8");
const html = readFileSync(new URL("../app/index.html", import.meta.url), "utf8");
const css = readFileSync(new URL("../app/styles.css", import.meta.url), "utf8");

test("atalho Ouvir junto no player, ao lado de Letra/Fila", () => {
  const buttons = html.match(/data-listen-open/g) || [];
  assert.ok(buttons.length >= 2, "barra do PC e player expandido");
  assert.match(html, /data-listen-open aria-label="Ouvir junto" title="Ouvir junto"><span data-icon="users">/);
  // Na barra do PC, depois de Letra e Fila.
  const bar = html.slice(html.indexOf('id="player-actions"'),
    html.indexOf("</footer>"));
  assert.ok(bar.indexOf('title="Letra"') < bar.indexOf("data-listen-open"));
  assert.ok(bar.indexOf('title="Fila"') < bar.indexOf("data-listen-open"));
  // Indicador de sala no botão.
  assert.match(html, /class="listen-dot" hidden/);
  assert.match(app, /function updateListenIndicator\(\)/);
  assert.match(app, /is-in-room/);
});

test("folha sobe de baixo e arrastar para baixo fecha", () => {
  assert.match(html, /id="listen-sheet-backdrop" hidden/);
  assert.match(html, /id="listen-sheet" role="dialog" aria-modal="true"/);
  assert.match(css, /#listen-sheet-backdrop \{[\s\S]*?align-items: flex-end/);
  assert.match(css, /@keyframes listen-sheet-in/);
  assert.match(app, /attachSheetDrag\(\$\("#listen-sheet"\)/);
  assert.match(app, /handleSelector: "\.listen-sheet-handle, \.listen-sheet-head"/);
  // Essencial na folha: criar, entrar, compartilhar, membros, sair.
  assert.match(app, /id="listen-sheet-create"/);
  assert.match(app, /id="listen-sheet-code"/);
  assert.match(app, /data-listen-share/);
  assert.match(app, /data-listen-leave/);
  // Anfitrião: remover e passar o anfitrião.
  assert.match(app, /data-listen-kick=/);
  assert.match(app, /data-listen-transfer=/);
  assert.match(app, /kickMember\(memberId\)/);
  assert.match(app, /transferHost\(memberId\)/);
});

test("configurações da folha levam à página, sem Voltar nela", () => {
  assert.match(html, /id="listen-sheet-settings"/);
  assert.match(app, /settingsSection = "listen";\s*\n\s*goToView\("settings"\)/);
  assert.match(app,
    /section !== "main" && section !== "listen" &&\s*\n\s*platform === "desktop"/);
});
