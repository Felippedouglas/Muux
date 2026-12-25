import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  DISCORD_MAX_SENDS, DISCORD_MIN_INTERVAL_MS, DISCORD_WINDOW_MS,
  createDiscordRateGate, discordPayloadKey,
} from "../app/discord-rate.js";

const app = readFileSync(new URL("../app/app.js", import.meta.url), "utf8");

// Relógio falso: timers disparam ao avançar o tempo.
function fakeGate() {
  let at = 0;
  let seq = 0;
  const timers = new Map();
  const sent = [];
  const gate = createDiscordRateGate({
    onSend: (activity, opts) => sent.push({ at, activity, ...opts }),
    now: () => at,
    setTimer: (fn, ms) => {
      const id = ++seq;
      timers.set(id, { fn, due: at + ms });
      return id;
    },
    clearTimer: (id) => timers.delete(id),
  });
  const advance = (ms) => {
    const target = at + ms;
    for (;;) {
      const next = [...timers.entries()]
        .filter(([, t]) => t.due <= target)
        .sort((a, b) => a[1].due - b[1].due)[0];
      if (!next) break;
      timers.delete(next[0]);
      at = next[1].due;
      next[1].fn();
    }
    at = target;
  };
  return { gate, sent, advance, now: () => at };
}

const track = (n, extra = {}) => ({
  name: "agora", type: 2, details: `Música ${n}`, state: "Artista",
  timestamps: { start: 1000000 + n * 60000, end: 1200000 + n * 60000 },
  ...extra,
});

test("teto abaixo do limite do Discord (~5/20s)", () => {
  assert.ok(DISCORD_MAX_SENDS < 5);
  assert.equal(DISCORD_WINDOW_MS, 20000);
  assert.ok(DISCORD_MIN_INTERVAL_MS >= 4000);
});

test("estresse: gatilho a cada 100ms por 1 minuto não inunda", () => {
  const { gate, sent, advance } = fakeGate();
  // Seek arrastando + play/pausa + troca rápida: payload novo a
  // cada 100ms durante 60s = 600 ofertas.
  for (let i = 0; i < 600; i += 1) {
    gate.offer(track(i));
    advance(100);
  }
  advance(30000); // deixa a última pendente sair
  // Pior caso teórico do limitador: ~13/min. Longe de milhares e
  // abaixo dos ~15/min que o limite de 5/20s permitiria.
  assert.ok(sent.length <= 16, `enviou ${sent.length} em ~90s`);
  for (let i = 1; i < sent.length; i += 1) {
    assert.ok(sent[i].at - sent[i - 1].at >= DISCORD_MIN_INTERVAL_MS,
      "intervalo mínimo entre envios");
  }
  for (const s of sent) {
    const inWindow = sent.filter(
      (o) => o.at > s.at - DISCORD_WINDOW_MS && o.at <= s.at).length;
    assert.ok(inWindow <= DISCORD_MAX_SENDS, "janela de 20s respeitada");
  }
  // Coalescência: a última presença ofertada é a que fica.
  assert.equal(sent[sent.length - 1].activity.details, "Música 599");
});

test("payload idêntico não republica; limpar sai uma vez só", () => {
  const { gate, sent, advance } = fakeGate();
  assert.equal(gate.offer(track(1)), "enviada");
  advance(10000);
  assert.equal(gate.offer(track(1)), "repetida");
  // Mesma faixa tocando, início quase igual: repetida também.
  const drift = track(1);
  drift.timestamps = { start: drift.timestamps.start + 900,
    end: drift.timestamps.end + 900 };
  assert.equal(gate.offer(drift), "repetida");
  assert.equal(gate.offer(null), "enviada");
  advance(10000);
  assert.equal(gate.offer(null), "repetida");
  assert.equal(sent.length, 2);
});

test("pausar não é deduplicado contra tocando (capa fica)", () => {
  const { gate, sent, advance } = fakeGate();
  const playing = track(2, { assets: { large_image: "https://x/c.jpg" } });
  gate.offer(playing, { extras: true });
  advance(5000);
  const paused = { ...playing };
  delete paused.timestamps;
  assert.equal(gate.offer(paused, { extras: true }), "enviada");
  assert.equal(sent[1].activity.assets.large_image, "https://x/c.jpg");
  assert.notEqual(discordPayloadKey(playing), discordPayloadKey(paused));
});

test("recusa gera espera; reconectar republica sem furar o teto", () => {
  const { gate, sent, advance } = fakeGate();
  gate.offer(track(3));
  gate.backoff(8000);
  assert.equal(gate.offer(track(4)), "aguardando");
  advance(4000);
  assert.equal(sent.length, 1, "backoff segura o reenvio");
  advance(4000);
  assert.equal(sent.length, 2);
  gate.reset();
  // Mesmo payload após reconectar: sai de novo (presença nova),
  // mas só quando o intervalo mínimo permitir.
  gate.offer(track(4));
  advance(DISCORD_MIN_INTERVAL_MS);
  assert.equal(sent[sent.length - 1].activity.details, "Música 4");
});

test("app: todo SET_ACTIVITY passa pelo limitador central", () => {
  assert.match(app, /createDiscordRateGate/);
  assert.match(app, /discordRateGate\.offer\(activity/);
  // Só o envio real chama a ponte; o resto oferece ao limitador.
  const bridgeCalls = app.match(/bridge\.discordSetActivity\(/g) || [];
  assert.equal(bridgeCalls.length, 1);
  assert.match(app, /discordReconnectFailures/);
  assert.match(app, /Math\.min\(60000, 15000 \* 2 \*\*/);
});
