import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { STREAM_CLIENTS } from "../app/stream.js";

const app = readFileSync(new URL("../app/app.js", import.meta.url), "utf8");

test("ANDROID_VR principal, VISIONOS reserva do stream", () => {
  // Prova ao vivo (, "Música de Exemplo" do Artista Exemplo, selo
  // E): ANDROID_VR/IOS/ANDROID resolvem o link, mas o googlevideo
  // dá 403 ao pedido do <audio>; só a URL do VISIONOS toca direto.
  // a reprodução é por ranges/MSE; ANDROID_VR volta a ser
  // o principal que resolve e VISIONOS fica de reserva.
  assert.equal(STREAM_CLIENTS[0].clientName, "ANDROID_VR");
  assert.deepEqual(
    STREAM_CLIENTS.slice(0, 4).map((c) => c.clientName),
    ["ANDROID_VR", "VISIONOS", "IOS", "ANDROID"]);
});

test("resgate pelo download direto não perde p/ watchdog/iframe", () => {
  // Download em andamento é compartilhado: erro do incorporado
  // espera o mesmo resgate em vez de pular a faixa.
  assert.match(app, /const directBlobInFlight = new Map\(\)/);
  assert.match(app, /const running = directBlobInFlight\.get\(track\.videoId\);\s*if \(running\) return running;/);
  // Watchdog do iframe espera o resgate decidir.
  assert.match(app, /if \(directBlobInFlight\.has\(track\.videoId\)\) \{\s*armIframeWatchdog\(track, position\);/);
  // Stream que não começa / play recusado vai ao resgate completo,
  // não direto ao incorporado bloqueado pelo dono.
  assert.match(app, /else handleAudioError\("não começou em 6s"\)/);
  assert.match(app, /else handleAudioError\(error\?\.message \|\| "play recusado"\)/);
  // Renovação pula o cliente cuja URL acabou de falhar.
  assert.match(app, /skipClients: currentAudioMeta\?\.client \? \[currentAudioMeta\.client\] : \[\]/);
  // Play manual tenta o resgate de novo.
  assert.match(app, /directBlobTried\.delete\(currentTrack\(\)\.videoId\)/);
});

test("arrastar com o mouse é por ponteiro, de ponta a ponta", () => {
  // Gesto próprio no PC, sem depender do drag HTML5 nativo.
  assert.match(app, /Arrastar com o mouse por ponteiro \(PC\)/);
  assert.match(app, /Math\.hypot\(dx, dy\) < 7/);
  // Soltar aplica no alvo sob o cursor; fora de destino, nada.
  assert.match(app, /const target = dropTargetOf\(under\);\s*if \(target\) applyDrop\(dragPayload, target\);/);
  // Capa da linha também arrasta (clique sem mover continua play).
  assert.match(app, /class="row-cover[^"]*" data-drag-handle/);
  // Nenhum fantasma sobrevive: pointercancel/blur/Esc limpam.
  assert.match(app, /document\.addEventListener\("pointercancel", cleanup\)/);
  assert.match(app, /window\.addEventListener\("blur", cleanup\)/);
});
