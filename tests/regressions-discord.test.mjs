import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const app = readFileSync(new URL("../app/app.js", import.meta.url), "utf8");
const main = readFileSync(
  new URL("../src-tauri/src/main.rs", import.meta.url), "utf8");
const discord = readFileSync(
  new URL("../src-tauri/src/discord.rs", import.meta.url), "utf8");

test("Discord no Tauri usa o Application ID registrado", () => {
  assert.match(discord, /APPLICATION_ID: &str = "1584779703330275521"/);
  assert.match(main, /mod discord;/);
  assert.match(main, /discord::connect\(\)/);
  assert.match(main, /discord::set_activity\(activity\)/);
  assert.doesNotMatch(main, /Discord ainda não portado/);
});

test("pipe IPC, handshake, SET_ACTIVITY e Discord fechado sem travar", () => {
  assert.match(discord, /discord-ipc-\{i\}/);
  assert.match(discord, /OP_HANDSHAKE/);
  assert.match(discord, /"SET_ACTIVITY"/);
  assert.match(discord, /DISCORD_NOT_RUNNING/);
  assert.match(discord, /muux:discord-status/);
});

test("seção Discord desbloqueada e reconexão automática", () => {
  assert.doesNotMatch(app, /BLOCKED_SECTIONS = new Set\(\["import", "discord"\]\)/);
  assert.match(app, /"Conectar com Discord", "Mostrar o que estou ouvindo"\]/);
  assert.match(app, /settings\.discord\.enabled && !discordUserDisconnected/);
});

test("conectar ao Discord não bloqueia a thread principal", () => {
  // Comando síncrono do Tauri roda na thread da janela; o IPC do
  // Discord é bloqueante, então precisa ser async + spawn_blocking.
  assert.match(main, /async fn discord_connect/);
  assert.match(main, /spawn_blocking\(discord::connect\)/);
  assert.match(main, /async fn discord_activity/);
  assert.match(main, /async fn discord_disconnect/);
  // Uma tentativa por vez e prazo total, não por pipe.
  assert.match(discord, /CONNECTING: AtomicBool/);
  assert.match(discord, /let deadline = Instant::now\(\)/);
  assert.match(discord, /WaitNamedPipeW/);
  assert.match(app, /let discordConnecting = false;/);
  assert.doesNotMatch(app, /attempt < 3/);
});

test("presença não segura o lock de estado durante a escrita", () => {
  // Com o Discord aberto, conectar sucede e a presença é publicada
  // na abertura. Se write_all bloquear com o lock de STATE preso, a
  // consulta de status trava junto e a janela congela ao entrar.
  assert.match(discord, /WRITING: AtomicU64/);
  assert.match(discord, /try_clone\(\)/);
  const inner = discord.slice(discord.indexOf("fn set_activity_inner"));
  const cloneAt = inner.indexOf("try_clone()");
  const writeAt = inner.indexOf("writer.write_all");
  assert.ok(cloneAt >= 0 && writeAt > cloneAt);
  // Consulta de status também fora da thread da janela.
  assert.match(main, /async fn discord_status/);
  assert.match(main, /spawn_blocking\(discord::status_value\)/);
});

test("desconectar não fica preso em pipe que o Discord parou de ler", () => {
  // write_all sem prazo no disconnect travava desconectar e a
  // reconexão (connect chama disconnect_inner) se o Discord
  // parasse de ler. Limpeza com espera máxima e vaga de escrita
  // liberada por geração.
  assert.match(discord, /recv_timeout\(Duration::from_millis\(300\)\)/);
  assert.match(discord, /generation \+ 1, 0, Ordering::SeqCst/);
});
