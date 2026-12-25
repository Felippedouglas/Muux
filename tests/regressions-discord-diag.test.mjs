import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");
const app = read("../app/app.js");
const bridge = read("../src-tauri/bridge.js");
const main = read("../src-tauri/src/main.rs");
const discord = read("../src-tauri/src/discord.rs");
const caps = read("../src-tauri/capabilities/default.json");
const build = read("../src-tauri/build.rs");

test("ponte e permissões do Discord na origem remota", () => {
  // bridge.js expõe os métodos que o frontend procura e é
  // injetada antes dos scripts da página.
  assert.match(bridge, /discordConnect: \(\) => invoke\("discord_connect"\)/);
  assert.match(bridge, /invoke\("discord_activity"/);
  assert.match(bridge, /invoke\("discord_status"\)/);
  assert.match(main, /initialization_script\(include_str!\("\.\.\/bridge\.js"\)\)/);
  // Comandos registrados, declarados no build.rs (permissões
  // allow-*) e liberados para a origem remota nas capabilities.
  for (const cmd of ["discord_connect", "discord_activity",
    "discord_disconnect", "discord_status"]) {
    assert.match(main, new RegExp(`\\b${cmd},`));
    assert.match(build, new RegExp(`"${cmd}"`));
    assert.match(caps, new RegExp(`allow-${cmd.replaceAll("_", "-")}`));
  }
  assert.match(caps, /http:\/\/localhost:47821\/\*/);
});

test("escrita ocupada não finge que enviou a presença", () => {
  // Antes: WRITING ocupado devolvia ok:true sem escrever nada —
  // frontend registrava "enviada" e nada aparecia no perfil.
  assert.match(discord, /DISCORD_WRITE_BUSY/);
  assert.doesNotMatch(discord,
    /compare_exchange\(0, generation \+ 1[\s\S]{0,300}?"ok": true/);
  // Frontend mostra no diagnóstico e tenta de novo (com teto).
  assert.match(app, /result\?\.code === "DISCORD_WRITE_BUSY"/);
  assert.match(app, /discordBusyRetries < 5/);
});

test("handshake e conexão têm prazo, sem prender em Conectando", () => {
  // write_all do handshake sem prazo prendia CONNECTING para
  // sempre; agora escreve com prazo em thread separada.
  assert.match(discord, /fn write_frame_timeout/);
  assert.match(discord, /write_frame_timeout\(&stream, handshake/);
  // Frontend também desiste e volta a "desconectado", para a
  // reconexão de 15s poder agir.
  assert.match(app, /tempo esgotado ao conectar/);
  assert.match(app, /Promise\.race\(\[\s*bridge\.discordConnect\(\)/);
});

test("pipe 0 (cliente principal) espera instância livre", () => {
  // 250ms pulava o discord-ipc-0 ocupado para pipes 1..9 (outro
  // cliente/conta) ou declarava não encontrado com Discord aberto.
  assert.match(discord, /let wait_ms = if index == 0 \{ 1500 \} else \{ 250 \}/);
  assert.match(discord, /open_pipe\(&path, wait_ms\)/);
  // Pipe usado vai no status/evento/conectar para o diagnóstico.
  assert.match(discord, /"pipe": state\.pipe/);
  assert.match(discord, /"pipe": index/);
});

test("reserva HTTP não limpa presença em silêncio", () => {
  // Corpo inválido virava {} e {} sem activity limpava a presença.
  assert.match(main, /corpo inválido/);
  assert.doesNotMatch(main,
    /serde_json::from_slice\(body\)\.unwrap_or\(json!\(\{\}\)\)/);
  // activity null é None explícito, objeto é Some.
  assert.match(main, /if activity\.is_null\(\) \{\s*None/);
});

test("diagnóstico visível na seção Discord, com hora e transporte", () => {
  assert.match(app, /id="discord-diag"/);
  assert.match(app, /function paintDiscordDiag\(\)/);
  assert.match(app, /presença enviada às/);
  assert.match(app, /presença aceita pelo Discord às/);
  assert.match(app, /presença recusada pelo Discord às/);
  assert.match(app, /nada enviado:/);
  assert.match(app, /nada exibido \(/);
  // Ponte registra IPC vs reserva HTTP e o erro do IPC.
  assert.match(bridge, /__discordTransport/);
  assert.match(bridge, /noteTransport\(cmd, "http", error\)/);
  // Rust carimba a hora do desfecho da presença.
  assert.match(discord, /"at": now_ms\(\)/);
  assert.match(discord, /presence\["at"\] = json!\(now_ms\(\)\)/);
});

test("pipe do Windows é overlapped: leitor não bloqueia a escrita", () => {
  // Causa dos logs 15:06 (enviada, nunca aceita, nada exibido):
  // std::fs::File é I/O síncrono e operações síncronas no mesmo
  // objeto de arquivo são serializadas pelo Windows, inclusive
  // entre handles duplicados. O leitor bloqueado em ReadFile
  // segurava o objeto e o WriteFile do SET_ACTIVITY nunca saía.
  // O diagnóstico em Node exibia porque socket do Node é
  // overlapped. Agora o pipe abre com FILE_FLAG_OVERLAPPED.
  assert.match(discord, /FILE_FLAG_OVERLAPPED/);
  assert.match(discord, /fn CreateFileW/);
  assert.match(discord, /impl Read for WinPipe/);
  assert.match(discord, /impl Write for WinPipe/);
  assert.doesNotMatch(discord, /OpenOptions::new\(\)\.read\(true\)\.write\(true\)/);
});

test("frames recebidos e morte do leitor ficam registrados", () => {
  // Sem isto, "resposta não chega" e "chega e não é reconhecida"
  // eram indistinguíveis na captura de Bugs.
  assert.match(discord, /fn note_frame/);
  assert.match(discord, /"frames": state\.last_frames\.clone\(\)/);
  assert.match(discord, /"readerAlive": state\.reader_alive/);
  assert.match(discord, /fn drain_frames/);
  assert.match(app, /Discord respondeu: cmd=/);
  assert.match(app, /leitor do pipe do Discord parou:/);
  // Envio preso no pipe (sem retorno do nativo) também aparece.
  assert.match(app, /envio da presença sem retorno do processo nativo/);
});
