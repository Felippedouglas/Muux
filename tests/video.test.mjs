import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");

test("áudio primeiro: letra/detalhes/pré-carga só após tocar", () => {
  const app = read("../app/app.js");
  const load = app.slice(app.indexOf("async function loadCurrent"),
    app.indexOf("function onEnded"));
  assert.doesNotMatch(load, /ensureTrackDetails\(track\)|loadLyrics\(\)|ensureEmbedLoading\(\)/);
  assert.match(app, /function afterAudioStarted\(track\) \{[^}]*ensureTrackDetails\(track\)/s);
  assert.match(app, /afterAudioStarted\(currentTrack\(\)\)/);
});

test("mobile: fila no canto direito, abaixo do play/pause", () => {
  const html = read("../app/index.html");
  const css = read("../app/styles.css");
  const controls = html.indexOf('id="controls"');
  const row = html.indexOf('class="expanded-queue-row"');
  assert.ok(row > controls, "linha da fila vem depois dos controles");
  const rowHtml = html.slice(row, html.indexOf('id="player-side"'));
  assert.match(rowHtml, /expanded-queue-btn[^>]*data-open-drawer="queue"/);
  assert.doesNotMatch(rowHtml, /data-video-toggle/);
  assert.match(css, /\.expanded-queue-row \{ display: none; \}/);
  assert.match(css, /\.expanded-queue-btn \{\s+margin-left: auto;/);
});

test("segundo plano: MediaSession web completa + serviço Android", () => {
  const app = read("../app/app.js");
  assert.match(app, /navigator\.mediaSession\.playbackState/);
  assert.match(app, /setPositionState/);
  for (const action of ["play", "pause", "nexttrack", "previoustrack",
      "seekto", "seekbackward", "seekforward", "stop"]) {
    assert.match(app, new RegExp(`on\\("${action}"`));
  }
  assert.match(app, /plugin\.mediaUpdate\(/);
  assert.match(app, /addListener\?\.\("mediaAction"/);
  assert.match(app, /syncMediaSession\(\);/);

  const base = "../plugins/muux-login/android/src/main/";
  const manifest = read(`${base}AndroidManifest.xml`);
  assert.match(manifest, /FOREGROUND_SERVICE_MEDIA_PLAYBACK/);
  assert.match(manifest, /POST_NOTIFICATIONS/);
  assert.match(manifest, /MuuxMediaService[^>]*foregroundServiceType="mediaPlayback"/s);
  const service = read(`${base}java/com/felippedouglas/muux/login/MuuxMediaService.java`);
  assert.match(service, /startForeground\(NOTIF_ID/);
  assert.match(service, /FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK/);
  assert.match(service, /new MediaSession\(this, "Muux"\)/);
  assert.match(service, /Notification\.MediaStyle\(\)/);
  assert.match(service, /PARTIAL_WAKE_LOCK/);
  assert.match(service, /onSkipToNext|ACTION_NEXT/);
  const plugin = read(`${base}java/com/felippedouglas/muux/login/MuuxLoginPlugin.java`);
  assert.match(plugin, /public void mediaUpdate\(PluginCall call\)/);
  assert.match(plugin, /notifyListeners\("mediaAction", data\)/);
  assert.match(plugin, /POST_NOTIFICATIONS/);
});

test("mobile: seções menores, sem fundo nem padding do cartão", () => {
  const css = read("../app/styles.css");
  const mobile = css.slice(css.lastIndexOf("seções do player/página da música menores"));
  assert.match(mobile, /@media \(max-width: 1023px\)/);
  assert.match(mobile, /#expanded-sections \.player-section,[\s\S]*?background: transparent; border: 0;[\s\S]*?padding: 0;/);
  assert.match(mobile, /grid-auto-columns: 124px/);
  assert.match(mobile, /minmax\(118px, 1fr\)/);
  assert.match(mobile, /font-size: 18px/);
  assert.match(mobile, /font-size: 13\.5px/);
});

test("mobile: arrastar para baixo em qualquer ponto do player minimiza", () => {
  const app = read("../app/app.js");
  const css = read("../app/styles.css");
  // No topo o puxar para baixo chega ao JS; rolagem p/ cima nativa.
  assert.match(css, /#expanded-player\.is-at-top \{ touch-action: pan-down pan-x; \}/);
  const gesture = app.slice(app.indexOf("Arrastar para baixo minimiza"),
    app.indexOf("// ---------- Teclado e sessão de mídia ----------"));
  assert.match(gesture, /player\.scrollTop > 0\) return;/);
  // Botão/capa/título também arrastam: só slider e afins ficam fora.
  assert.match(gesture, /closest\("input, select, textarea, \[data-queue-handle\]"\)/);
  assert.doesNotMatch(gesture, /closest\("button/);
  assert.match(gesture, /pullDownShouldClose\(dy, dx, 90\)/);
  assert.match(gesture, /setExpanded\(false\)/);
});

test("sem vídeo no app, só áudio e capa", () => {
  const app = read("../app/app.js");
  const html = read("../app/index.html");
  assert.doesNotMatch(html, /data-video-host|data-video-toggle|video-fullscreen|expanded-canvas/);
  assert.doesNotMatch(app, /Mudar para vídeo|setVideoMode|videoWhenAvailable|pref-canvas/);
  assert.match(app, /Só áudio no card: clipe não/);
  // Tocando agora e player expandido seguem com a capa.
  assert.match(html, /id="now-panel-cover"/);
  assert.match(html, /id="expanded-cover"/);
});
