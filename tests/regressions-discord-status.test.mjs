import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { buildDiscordActivity } from "../app/settings.js";

const read = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");
const app = read("../app/app.js");
const rust = read("../src-tauri/src/discord.rs");

test("Conectado só depois do READY confirmado pelo Discord", () => {
  // Rust: ok/connected só no ramo do READY; fechado = NOT_RUNNING.
  assert.match(rust, /payload\["evt"\] == "READY"/);
  assert.match(rust, /Ok\(Ok\(\(\)\)\) => \{[\s\S]*?"status": "connected"/);
  assert.match(rust, /DISCORD_NOT_RUNNING/);
  // Frontend exige ok + status connected, não só ligar a opção.
  assert.match(app, /result\?\.ok && result\?\.status === "connected"/);
});

test("status não fica Conectado se o pipe morrer", () => {
  // Publicar presença com ok:false derruba o status na hora.
  assert.match(app, /result\.ok === false && discordStatus === "connected"[\s\S]*?discordStatus = "disconnected"/);
  // Consulta periódica ao estado nativo (evento pode não chegar).
  assert.match(app, /bridge\.discordStatus\?\.\(\)/);
  // Desconectar manual não religa sozinho na reconexão automática.
  assert.match(app, /discordUserDisconnected = true;/);
  assert.match(app, /!discordUserDisconnected &&\s*\n?\s*discordStatus === "disconnected"/);
});

test("mobile sem token/gateway, seção explica e não finge", () => {
  assert.equal(existsSync(new URL("../app/discord-gateway.js", import.meta.url)), false);
  assert.doesNotMatch(app, /DiscordGateway|discordMobilePlugin|gateway\.discord/);
  assert.doesNotMatch(read("../app/sw.js"), /discord-gateway/);
  const plugin = read("../plugins/muux-login/android/src/main/java/com/felippedouglas/muux/login/MuuxLoginPlugin.java");
  assert.doesNotMatch(plugin, /discordLogin|discordLogout/);
  assert.match(app, /Disponível apenas no PC/);
  assert.match(app, /Disponível apenas no PC, com o Discord aberto lá/);
  assert.match(app, /sem login e sem abrir o navegador/);
});

test("recusa do Discord vira status e bug visíveis, com republicação simples", () => {
  // Rust captura evt ERROR e o sucesso do SET_ACTIVITY.
  assert.match(rust, /presence_outcome/);
  assert.match(rust, /DISCORD_ACTIVITY_REJECTED/);
  assert.match(rust, /payload\["evt"\] == "ERROR"/);
  assert.match(rust, /presence_error: Option<Value>/);
  // Frontend mostra na pill, registra em Bugs uma vez por erro e
  // republica sem capa/botão em vez de sumir em silêncio.
  assert.match(app, /Presença recusada pelo Discord/);
  assert.match(app, /reportBug\("discord", `Discord recusou a presença:/);
  assert.match(app, /discordExtrasRejectedKey = discordLastTrackKey;/);
  assert.match(app, /noteDiscordPresenceError\(native\.error\)/);
  // Condição de exibição documentada na tela.
  assert.match(app, /compartilhamento de atividade ligado no Discord/);
});

test("prévia avisa quando nada seria exibido (pausado/desconectado)", () => {
  assert.match(app, /Pausado: nada é exibido no Discord/);
  assert.match(app, /Ainda não conectado ao Discord: nada é exibido/);
  assert.match(app, /Continuar mostrando quando pausado/);
});

test("boot com Discord ligado não espera a conexão", () => {
  // Conexão automática adiada para depois da primeira pintura e
  // silenciosa: janela abre mesmo com Discord mudo/fechado.
  assert.match(app, /setTimeout\(\(\) => connectDiscord\(\{ quiet: true \}\), 1500\)/);
});

test("mínimo provado primeiro, capa/botão só enriquecem depois", () => {
  // Publicação envia o essencial antes de qualquer extra.
  assert.match(app, /sendDiscordActivity\(discordActivityEssencial\(activity\)\);/);
  assert.match(app, /discordActivityTemExtras\(activity\)/);
  assert.match(app, /sendDiscordActivity\(fresh, \{ extras: true \}\);/);
  // Extra recusado não tenta de novo na mesma faixa e recusa do
  // mínimo não republica em loop.
  assert.match(app, /discordExtrasRejectedKey !== trackKey/);
  assert.match(app, /discordLastSendWasExtras && discordStatus === "connected"/);
  // Play/pausa/troca continuam disparando a sincronização.
  assert.ok((app.match(/scheduleDiscordSync\(\);/g) || []).length >= 5);
});

test("diagnóstico em Bugs: enviada, aceita e pill honesta", () => {
  assert.match(app, /Presença enviada ao Discord/);
  assert.match(app, /Discord aceitou a presença/);
  assert.match(app, /Exibindo no Discord/);
  assert.match(app, /noteDiscordNative\(native\)/);
  assert.match(app, /noteDiscordNative\(payload\)/);
  // Rust guarda o desfecho e expõe no status/evento.
  assert.match(rust, /last_presence: Option<Value>/);
  assert.match(rust, /presence_summary/);
  assert.match(rust, /"presence": state\.last_presence\.clone\(\)/);
  assert.match(rust, /presence\["result"\] = json!\("aceita"\)/);
  assert.match(rust, /presence\["result"\] = json!\("recusada"\)/);
});

test("sem ciclo essencial/capa: resposta não republica, aceita não se perde", () => {
  // Logs 15:03: alternava capa/botão -> essencial a cada ~4s, sem
  // "aceitou". Causa 1: cada evento de status (emitido a cada
  // resposta do Discord) republicava. Só a transição publica.
  assert.match(app, /const wasConnected = discordStatus === "connected";/);
  assert.match(app, /if \(!wasConnected\) scheduleDiscordSync\(true\);/);
  assert.doesNotMatch(app, /presence\?\.result !== "aceita"\) scheduleDiscordSync/);
  // Causa 2 (corrida): last_presence era gravada DEPOIS de
  // write_all; a resposta chegava antes, marcava a anterior como
  // aceita e era sobrescrita por "enviada". Agora grava antes,
  // com o nonce, e a resposta casa pelo nonce do envio.
  const corpo = rust.slice(rust.indexOf("fn set_activity_inner"));
  const grava = corpo.indexOf("state.last_presence = Some(summary);");
  const escreve = corpo.indexOf("writer.write_all(&frame)");
  assert.ok(grava > 0 && escreve > grava,
    "presença registrada antes da escrita no pipe");
  assert.match(rust, /summary\["nonce"\] = json!\(nonce\);/);
  assert.match(rust, /note_presence_outcome\(generation, &payload\["nonce"\], outcome\)/);
  assert.match(rust, /if pending != Some\(nonce\)/);
  // Sucesso real do Discord: cmd SET_ACTIVITY, evt null, nonce igual.
  assert.match(rust, /payload\["cmd"\] == "SET_ACTIVITY" && payload\["evt"\]\.is_null\(\)/);
  // Recusa de extras: uma republicação por faixa, nunca em ciclo,
  // e com espera (backoff) antes de republicar o essencial.
  assert.match(app,
    /discordExtrasRejectedKey !== discordLastTrackKey\) \{[\s\S]{0,200}?discordStripExtras = true;/);
  assert.match(app, /discordRateGate\.backoff\(DISCORD_MIN_INTERVAL_MS\)/);
});

test("pausar mantém a capa: mesma faixa republica direto com extras", () => {
  // Causa: toda sincronização (pausa/play/seek) republicava o
  // essencial sem imagem primeiro; a capa trocava pelo ícone do
  // app até o enriquecimento de 4s voltar. Mesma faixa agora vai
  // direto com capa/botão; faixa nova segue essencial primeiro.
  assert.match(app, /const mesmaFaixa = Boolean\(trackKey\) && trackKey === discordLastTrackKey;/);
  assert.match(app, /if \(mesmaFaixa && !discordStripExtras\s*\n\s*&& discordActivityTemExtras\(activity\)\s*\n\s*&& discordExtrasRejectedKey !== trackKey\) \{\s*\n\s*sendDiscordActivity\(activity, \{ extras: true \}\);\s*\n\s*return;\s*\n\s*\}/);
  // Reconectar volta ao essencial primeiro.
  assert.match(app, /discordLastTrackKey = ""; \/\/ reconectar volta ao essencial primeiro/);

  const settings = { discord: { enabled: true, showCover: true, showWhenPaused: true } };
  const track = {
    title: "Música", artist: "Cantor",
    thumbnail: "https://i.ytimg.com/vi/abc/hqdefault.jpg",
  };
  const tocando = buildDiscordActivity(settings, track,
    { playing: true, positionSec: 10, durationSec: 200, nowMs: 1_000_000 });
  const pausado = buildDiscordActivity(settings, track,
    { playing: false, positionSec: 10, durationSec: 200, nowMs: 1_000_000 });
  // Pausado mantém a mesma capa, sem timestamps contando.
  assert.equal(pausado.assets.large_image, tocando.assets.large_image);
  assert.equal(pausado.timestamps, undefined);
  assert.ok(tocando.timestamps);
  // showWhenPaused desligado continua limpando na pausa.
  const semMostrar = buildDiscordActivity(
    { discord: { enabled: true, showCover: true, showWhenPaused: false } },
    track, { playing: false, positionSec: 10, durationSec: 200, nowMs: 1_000_000 });
  assert.equal(semMostrar, null);
});
