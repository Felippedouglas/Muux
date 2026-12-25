import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");
const app = read("app/app.js");
const service = read(
  "plugins/muux-login/android/src/main/java/com/felippedouglas/muux/login/MuuxMediaService.java");

test("Android: serviço de mídia não rouba o foco de áudio do WebView", () => {
  // Quem toca é o <audio> do WebView, que já detém o foco. Pedir
  // foco de novo no serviço (listener novo a cada mediaUpdate)
  // pausava a música em menos de 1s, toda vez que despausava.
  assert.doesNotMatch(service, /requestAudioFocus/);
  assert.doesNotMatch(service, /AudioFocusRequest/);
  assert.doesNotMatch(service, /OnAudioFocusChangeListener/);
  // Notificação, MediaSession e wake lock continuam.
  assert.match(service, /startForeground/);
  assert.match(service, /new MediaSession/);
  assert.match(service, /PARTIAL_WAKE_LOCK/);
});

test("pausa registra o motivo em Bugs, inclusive sem comando do app", () => {
  assert.match(app, /function notePause\(reason\)/);
  assert.match(app, /pausa sem comando do app \(sistema\/foco de áudio\)/);
  assert.match(app, /enginePause\("botão play\/pause"\)/);
  assert.match(app, /userPause\("notificação\/controles do Android"\)/);
});

test("Discord no mobile: bloqueado, com aviso Disponível apenas no PC", () => {
  assert.match(app, /const discordBlocked = !bridge;/);
  assert.match(app, /"Disponível apenas no PC"/);
  assert.match(app, /d\.enabled, true, discordBlocked/);
  assert.match(app, /id="discord-connect"\$\{discordBlocked \? " disabled" : ""\}/);
  assert.doesNotMatch(app, /Só no computador/);
});

test("ícone Android sobrescreve o robô do template em drawable-v24", () => {
  const hook = read("scripts/android-icon-hook.mjs");
  assert.match(hook, /write\("drawable-v24\/ic_launcher_foreground\.xml", FOREGROUND\)/);
  assert.match(hook, /write\("drawable\/ic_launcher_foreground\.xml", FOREGROUND\)/);
});

test("versão 1.0.1 em tudo", () => {
  assert.equal(JSON.parse(read("package.json")).version, "1.0.1");
  assert.match(read("app/version.js"), /MUUX_VERSION = "1\.0\.1"/);
  assert.match(read("app/sw.js"), /muux-1\.0\.1/);
  assert.match(read("src-tauri/Cargo.toml"), /version = "1\.0\.1"/);
  assert.match(read("src-tauri/tauri.conf.json"), /"version":"1\.0\.1"/);
  assert.equal(JSON.parse(read("plugins/muux-login/package.json")).version, "1.0.1");
});
