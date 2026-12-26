// Configurações do Muux (ESM puro, testável).
// Por enquanto só a seção do Discord (Rich Presence no desktop):
// defaults, normalização/validação, templates de texto, montagem da
// activity do SET_ACTIVITY e persistência em storage (localStorage).
// Quem conecta no Discord é o processo principal (casca Tauri);
// aqui nada faz rede nem IPC.

export const SETTINGS_KEY = "muux-settings-v1";

// Exibição por plataforma: opção que só faz sentido num
// aparelho só aparece nele — nada é removido do app, é só não
// exibir onde não seria usada. platform: "desktop" | "mobile" |
// "web" (web mostra tudo, como antes).
export const PREF_PLATFORMS = Object.freeze({
  animatedCoverNoMobileData: "mobile", // dados móveis
  lyricsPreview: "mobile", // prévia da letra é do player mobile
  keepScreenOn: "mobile", // tela acesa tocando
});
export function prefVisibleOn(pref, platform) {
  const only = PREF_PLATFORMS[pref];
  return !only || platform === "web" || only === platform;
}

// Limites do Discord: details/state até 128 chars, label do
// botão até 32. Templates são cortados em 128 já na normalização.
const MAX_TEMPLATE = 128;
const MAX_TEXT = 128;
const MAX_BUTTON_LABEL = 32;
const MAX_BUTTON_URL = 512;
// large_image aceita chave de asset ou URL externa direta, mas a
// string tem teto de 256: URL de capa mais longa que isso faz o
// Discord recusar a activity inteira — melhor publicar sem capa.
const MAX_ASSET_IMAGE = 256;

export const DEFAULT_SETTINGS = Object.freeze({
  discord: Object.freeze({
    enabled: false,
    showCover: true,
    showTimestamps: true,
    showWhenPaused: false,
    showListenButton: true,
    detailsTemplate: "{titulo}",
    stateTemplate: "{artista}",
    buttonLabel: "",
    buttonUrl: "",
  }),
  prefs: Object.freeze({
    coverGradient: true,
    miniplayerColor: true,
    playerAnimations: true,
    // Capa animada em loop no fundo do player mobile.
    animatedCover: true,
    animatedCoverNoMobileData: true,
    animatedCoverQuality: "baixa",
    lyricsPreview: true,
    lyricsSize: "normal",
    homeReplay: true,
    homeArtists: true,
    homeForYou: true,
    homeAlbums: true,
    homeTrending: true,
    textSize: "normal",
    highContrast: false,
    reduceMotion: false,
    largeTargets: false,
    visibleFocus: false,
    reduceTransparency: false,
    // Dados e cache: limite do cache de músicas ouvidas (MB,
    // padrão 200, teto 2 GB; 0 desliga) e economia de dados manual (a
    // automática por dados móveis não é preferência salva).
    cacheLimitMb: 200,
    dataSaverManual: false,
    // Reprodução e fila.
    autoplayRadio: true, // ligado por padrão (melhoria nº 6)
    skipExplicit: false,
    videoWhenAvailable: false,
    // Aparência das listas.
    showExplicitBadge: true,
    compactLists: false,
    // Histórico e privacidade.
    saveSearchHistory: true,
    // Avisos do aparelho.
    trackNotifications: false,
    keepScreenOn: false,
    // Atualização do aplicativo.
    checkUpdatesOnOpen: true,
  }),
});

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function cloneDefaults() {
  return { discord: { ...DEFAULT_SETTINGS.discord }, prefs: { ...DEFAULT_SETTINGS.prefs } };
}

function boolOr(value, fallback) {
  return typeof value === "boolean" ? value : fallback;
}

// O Application ID do Muux no Discord é constante do app de desktop
// (casca Tauri) — não é configuração do usuário. Um
// `applicationId` salvo por versões anteriores é descartado aqui na
// normalização, como qualquer chave desconhecida.

// Botão da presence só aceita URL https válida; o resto vira "".
function normalizeHttpsUrl(value, maxLength = MAX_BUTTON_URL) {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  if (!trimmed.startsWith("https://") || trimmed.length > maxLength) return "";
  try {
    const url = new URL(trimmed);
    return url.protocol === "https:" && url.hostname ? trimmed : "";
  } catch {
    return "";
  }
}

function normalizeTemplate(value, fallback) {
  return typeof value === "string" ? value.slice(0, MAX_TEMPLATE) : fallback;
}

// Mescla `raw` (qualquer coisa vinda do storage/UI) com os defaults,
// validando tipos. Chaves desconhecidas são descartadas e o resultado
// é sempre um objeto novo e completo.
export function normalizeSettings(raw) {
  const out = cloneDefaults();
  if (!isPlainObject(raw)) return out;
  if (isPlainObject(raw.prefs)) {
    const def = DEFAULT_SETTINGS.prefs;
    for (const key of Object.keys(def)) {
      if (key === "lyricsSize" || key === "textSize" ||
          key === "animatedCoverQuality") {
        const allowed = key === "lyricsSize"
          ? ["pequena", "normal", "grande"]
          : key === "textSize" ? ["normal", "grande", "maior"]
          : ["baixa", "media", "alta"];
        out.prefs[key] = allowed.includes(raw.prefs[key]) ? raw.prefs[key] : def[key];
      } else if (key === "cacheLimitMb") {
        const n = Number(raw.prefs[key]);
        out.prefs[key] = Number.isFinite(n) && n >= 0
          ? Math.min(Math.round(n), 2048) : def[key];
      } else out.prefs[key] = boolOr(raw.prefs[key], def[key]);
    }
  }
  if (!isPlainObject(raw.discord)) return out;
  const d = raw.discord;
  const def = DEFAULT_SETTINGS.discord;
  out.discord = {
    enabled: boolOr(d.enabled, def.enabled),
    showCover: boolOr(d.showCover, def.showCover),
    showTimestamps: boolOr(d.showTimestamps, def.showTimestamps),
    showWhenPaused: boolOr(d.showWhenPaused, def.showWhenPaused),
    showListenButton: boolOr(d.showListenButton, def.showListenButton),
    detailsTemplate: normalizeTemplate(d.detailsTemplate, def.detailsTemplate),
    stateTemplate: normalizeTemplate(d.stateTemplate, def.stateTemplate),
    buttonLabel: typeof d.buttonLabel === "string"
      ? d.buttonLabel.trim().slice(0, MAX_BUTTON_LABEL)
      : "",
    buttonUrl: normalizeHttpsUrl(d.buttonUrl),
  };
  return out;
}

// Nome(s) do artista: aceita track.artists = [{ name }] (formato do
// parser) ou track.artist = "Nome".
function artistNames(track) {
  if (Array.isArray(track?.artists)) {
    const names = track.artists
      .map((a) => (typeof a === "string" ? a : a?.name))
      .filter((name) => typeof name === "string" && name.trim())
      .map((name) => name.trim());
    if (names.length) return names.join(", ");
  }
  return typeof track?.artist === "string" ? track.artist.trim() : "";
}

// Álbum: string ou { name } (formato do parser).
function albumName(track) {
  if (typeof track?.album === "string") return track.album.trim();
  if (typeof track?.album?.name === "string") return track.album.name.trim();
  return "";
}

function trackTitle(track) {
  return typeof track?.title === "string" ? track.title.trim() : "";
}

// Substitui {titulo}, {artista} e {album} (sem diferenciar maiúsculas)
// e limpa o resultado: espaços repetidos somem e separadores que
// sobraram nas pontas (ex.: "Título - " sem artista) são removidos.
// Template vazio ou só com placeholders vazios devolve "".
export function renderTemplate(tpl, track) {
  if (typeof tpl !== "string" || !tpl) return "";
  const values = {
    titulo: trackTitle(track),
    artista: artistNames(track),
    album: albumName(track),
  };
  let out = tpl.replace(/\{(titulo|artista|album)\}/gi,
    (_match, key) => values[key.toLowerCase()]);
  out = out
    .replace(/\(\s*\)|\[\s*\]/g, " ") // parênteses/colchetes vazios
    .replace(/\s+/g, " ")
    .trim();
  // Separadores órfãos nas pontas, repetindo até estabilizar
  // (ex.: "- Título -" -> "Título").
  let previous;
  do {
    previous = out;
    out = out.replace(/^[-–—•·|,/:;]+/, "").replace(/[-–—•·|,/:;]+$/, "").trim();
  } while (out !== previous);
  return out;
}

// Monta a activity do SET_ACTIVITY do Discord, ou null quando a
// presence deve sumir (desativada, sem faixa, pausado sem
// showWhenPaused, ou nada para mostrar).
//   settings: objeto (parcial ou completo) — é normalizado aqui.
//   track:    { title, artists: [{ name }] | artist, album, thumbnail }
//   playback: { playing, positionSec, durationSec, nowMs }
export function buildDiscordActivity(settings, track, playback) {
  const { discord } = normalizeSettings(settings);
  if (!discord.enabled || !isPlainObject(track)) return null;

  const playing = Boolean(playback?.playing);
  if (!playing && !discord.showWhenPaused) return null;

  const title = trackTitle(track);
  // details/state precisam de 2 a 128 caracteres: texto de 1
  // caractere (título/artista curto) ganha um espaço para não
  // derrubar a activity inteira.
  const text = (value) => {
    const cut = value.slice(0, MAX_TEXT);
    return cut.length === 1 ? `${cut} ` : cut;
  };
  let details = text(renderTemplate(discord.detailsTemplate, track));
  const state = text(renderTemplate(discord.stateTemplate, track));
  // A música sempre vai em details: template vazio/sem resultado
  // (ex.: Linha 1 apagada nas configurações) não pode virar uma
  // presença sem o conteúdo principal — é o que a prévia mostra.
  if (!details) details = text(title);
  if (!details && !state) return null;

  // name sobrescreve o nome exibido no topo do card: com type 2
  // (Listening), o Discord mostra "Ouvindo agora" em vez de
  // "Ouvindo Muux" (nome do aplicativo registrado).
  const activity = { name: "Muux", type: 2 }; // 2 = Listening
  if (details) activity.details = details;
  if (state) activity.state = state;

  // Timestamps só tocando: pausado com showWhenPaused mostra a faixa
  // sem contagem (senão o Discord seguiria contando na pausa).
  const durationSec = Number(playback?.durationSec);
  if (discord.showTimestamps && playing && Number.isFinite(durationSec) && durationSec > 0) {
    const positionSec = Math.min(
      Math.max(Number(playback?.positionSec) || 0, 0),
      durationSec,
    );
    const nowMs = Number.isFinite(Number(playback?.nowMs)) && playback?.nowMs > 0
      ? Number(playback.nowMs)
      : Date.now();
    const start = Math.round(nowMs - positionSec * 1000);
    const end = start + Math.round(durationSec * 1000);
    // end no passado (posição no fim/duração errada) pode derrubar
    // a exibição: sem timestamps válidos, publica sem eles.
    if (start > 0 && end > nowMs + 1000) {
      activity.timestamps = { start, end };
    }
  }

  // Capa: só URL https (o Discord busca a imagem; http é recusado).
  if (discord.showCover && typeof track.thumbnail === "string") {
    const cover = normalizeHttpsUrl(track.thumbnail, MAX_ASSET_IMAGE);
    // Sem large_text: o Discord exibe esse texto como uma linha
    // extra (o álbum) embaixo dos cantores. O card fica título +
    // uma linha de cantores, cortada com "..." pelo próprio
    // Discord quando não cabe.
    if (cover) activity.assets = { large_image: cover };
  }

  const listenCode = String(playback?.listenCode || "").replace(/\D/g, "").slice(0, 4);
  if (discord.showListenButton && listenCode.length === 4) {
    activity.buttons = [{
      label: "Ouvir junto",
      url: `https://felippedouglas.github.io/Muux/?sala=${listenCode}`,
    }];
  } else if (discord.buttonLabel && discord.buttonUrl) {
    activity.buttons = [{ label: discord.buttonLabel, url: discord.buttonUrl }];
  }

  return activity;
}

// Payload mínimo provado no Discord real: só nome/tipo/details/
// state/timestamps, sem capa nem botão. É o que vai primeiro em
// toda publicação — presença visível com música/artista antes de
// qualquer extra que o Discord possa recusar. Capa/botão só
// enriquecem depois, sem nunca derrubar o que já está exibido.
export function discordActivityEssencial(activity) {
  if (!isPlainObject(activity)) return null;
  const essencial = { name: activity.name, type: activity.type };
  if (activity.details) essencial.details = activity.details;
  if (activity.state) essencial.state = activity.state;
  if (activity.timestamps) essencial.timestamps = activity.timestamps;
  if (activity.buttons) essencial.buttons = activity.buttons;
  return essencial;
}

export function discordActivityTemExtras(activity) {
  return Boolean(isPlainObject(activity)
    && (activity.assets || activity.buttons));
}

function resolveStorage(storage) {
  if (storage) return storage;
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null; // localStorage pode lançar em contextos restritos
  }
}

// Lê e normaliza as configurações salvas. Storage ausente, JSON
// corrompido ou qualquer erro devolve os defaults.
export function loadSettings(storage) {
  try {
    const store = resolveStorage(storage);
    const raw = store?.getItem(SETTINGS_KEY);
    if (!raw) return cloneDefaults();
    return normalizeSettings(JSON.parse(raw));
  } catch {
    return cloneDefaults();
  }
}

// Normaliza e salva; devolve o objeto normalizado (o que vale de
// fato), mesmo se o storage falhar.
export function saveSettings(storage, settings) {
  const normalized = normalizeSettings(settings);
  try {
    resolveStorage(storage)?.setItem(SETTINGS_KEY, JSON.stringify(normalized));
  } catch {
    // Storage cheio/indisponível: a configuração vale só nesta sessão.
  }
  return normalized;
}
