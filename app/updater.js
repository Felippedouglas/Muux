// Atualização do Muux a partir das releases públicas do GitHub
// (Felippedouglas/Muux). Módulo puro e testável: sem DOM, fetch injetável.
// Aqui nada baixa nem instala sozinho — checkForUpdate só consulta a
// release mais recente e devolve a informação; baixar/instalar é decisão
// do usuário na UI (no desktop, quem baixa é desktop/updater.js).

export const UPDATE_API_URL =
  "https://api.github.com/repos/Felippedouglas/Muux/releases/latest";
export const RELEASES_PAGE_URL =
  "https://github.com/Felippedouglas/Muux/releases/latest";

// Prefixo único aceito para download de artefato: só o repositório
// oficial, só via página de releases. Host estranho nunca passa.
const DOWNLOAD_PREFIX =
  "https://github.com/Felippedouglas/Muux/releases/download/";

// Artefatos publicados em cada release, por plataforma.
// Aceita os nomes que o workflow de release realmente publica
// (ex.: Muux_1.0.1_x64-setup.exe, Muux_1.0.1_amd64.AppImage,
// Muux_1.0.1_amd64.deb, Muux-1.0.1-android.apk) e o esquema
// Muux-<versão>-<plataforma>.<ext>.
const ASSET_PATTERNS = {
  windows: /^Muux[-_].+(?:-windows-x64|_x64-setup)\.exe$/i,
  "linux-appimage": /^Muux[-_].+(?:-linux-x64|_amd64)\.AppImage$/i,
  "linux-deb": /^Muux[-_].+(?:-linux-x64|_amd64)\.deb$/i,
  android: /^Muux-.+-android\.apk$/i,
  web: /^Muux-.+-web\.zip$/i,
};

export const UPDATE_PLATFORMS = Object.freeze(Object.keys(ASSET_PATTERNS));

// "v1.2.3" / "1.2.3" -> { major, minor, patch }. Componentes omitidos
// valem 0 ("1.2" -> patch 0). Qualquer outra coisa -> null.
export function parseVersion(value) {
  if (typeof value !== "string") return null;
  const match = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?$/.exec(value.trim());
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2] ?? 0),
    patch: Number(match[3] ?? 0),
  };
}

export function formatVersion(parsed) {
  if (!parsed) return null;
  return `${parsed.major}.${parsed.minor}.${parsed.patch}`;
}

// -1 se a < b, 0 se iguais, 1 se a > b; null se alguma for inválida.
export function compareVersions(a, b) {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) return null;
  for (const key of ["major", "minor", "patch"]) {
    if (pa[key] !== pb[key]) return pa[key] < pb[key] ? -1 : 1;
  }
  return 0;
}

// URL de download aceita só se for exatamente do repositório oficial:
// https, github.com, caminho /releases/download/... e nome do arquivo
// igual ao esperado (quando informado). Sem credenciais nem porta.
export function isAllowedDownloadUrl(url, expectedName) {
  if (typeof url !== "string" || !url.startsWith(DOWNLOAD_PREFIX)) {
    return false;
  }
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:" || parsed.hostname !== "github.com") {
    return false;
  }
  if (parsed.username || parsed.password || parsed.port) return false;
  if (parsed.search || parsed.hash) return false;
  const rest = parsed.pathname.slice(
    "/Felippedouglas/Muux/releases/download/".length
  );
  // <tag>/<arquivo>: exatamente dois segmentos, nenhum vazio.
  const segments = rest.split("/");
  if (segments.length !== 2 || segments.some((s) => !s)) return false;
  if (expectedName !== undefined) {
    let fileName;
    try {
      fileName = decodeURIComponent(segments[1]);
    } catch {
      return false;
    }
    if (fileName !== expectedName) return false;
  }
  return true;
}

function isSafeAssetName(name) {
  return (
    typeof name === "string" &&
    name.length > 0 &&
    !name.includes("/") &&
    !name.includes("\\") &&
    !name.includes("\0")
  );
}

// Escolhe o artefato da plataforma na release (objeto da API do GitHub).
// Devolve { name, browser_download_url, size } ou null. Asset com URL
// fora do repositório oficial é ignorado, mesmo com nome certo.
export function pickAsset(release, platform) {
  const pattern = ASSET_PATTERNS[platform];
  if (!pattern || !release || !Array.isArray(release.assets)) return null;
  const candidates = release.assets.filter(
    (asset) =>
      asset &&
      isSafeAssetName(asset.name) &&
      pattern.test(asset.name) &&
      isAllowedDownloadUrl(asset.browser_download_url, asset.name)
  );
  if (candidates.length === 0) return null;
  // Se houver mais de um (ex.: resíduo de outra versão), prefere o que
  // carrega a versão da tag no nome.
  const version = formatVersion(parseVersion(release.tag_name));
  const chosen =
    (version &&
      candidates.find((asset) => asset.name.includes(`-${version}-`))) ||
    candidates[0];
  return {
    name: chosen.name,
    browser_download_url: chosen.browser_download_url,
    size: typeof chosen.size === "number" ? chosen.size : null,
  };
}

// SHA256SUMS.txt no formato sha256sum: "<hash>  <arquivo>" (ou
// "<hash> *<arquivo>"). Devolve Map nome -> hash minúsculo; linhas
// inválidas são ignoradas e "./" inicial do nome é removido.
export function parseSha256Sums(text) {
  const sums = new Map();
  if (typeof text !== "string") return sums;
  for (const line of text.split(/\r?\n/)) {
    const match = /^([0-9a-fA-F]{64})[ \t]+\*?(.+?)\s*$/.exec(line.trim());
    if (!match) continue;
    const name = match[2].replace(/^\.\//, "");
    if (!isSafeAssetName(name) || sums.has(name)) continue;
    sums.set(name, match[1].toLowerCase());
  }
  return sums;
}

// Instalador temporário do Muux (para limpeza da pasta de updates).
// Aceita o sufixo ".part" do download interrompido. Nome com caminho
// nunca é reconhecido: a limpeza só olha nomes dentro da pasta dela.
export function isTempInstallerName(name) {
  if (!isSafeAssetName(name)) return false;
  return /^Muux-.+\.(?:exe|apk|AppImage|deb)(?:\.part)?$/i.test(name);
}

// SHA-256 em hexadecimal minúsculo via WebCrypto; null quando a
// plataforma não oferece crypto.subtle (ex.: contexto não seguro).
export async function sha256Hex(data) {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle || !data) return null;
  try {
    const digest = await subtle.digest("SHA-256", data);
    return [...new Uint8Array(digest)]
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");
  } catch {
    return null;
  }
}

function notesUrlOf(release) {
  const url = release?.html_url;
  if (
    typeof url === "string" &&
    url.startsWith("https://github.com/Felippedouglas/Muux/releases/")
  ) {
    return url;
  }
  return RELEASES_PAGE_URL;
}

function erro(message) {
  return {
    status: "erro",
    version: null,
    asset: null,
    sha256: null,
    notesUrl: RELEASES_PAGE_URL,
    publishedAt: null,
    message,
  };
}

// Busca o SHA256SUMS.txt da release e devolve o hash do artefato, ou
// null se não der (a UI decide se instala sem conferir; o desktop só
// abre o instalador se o hash informado conferir).
async function fetchAssetSha256(release, asset, fetchImpl) {
  const sumsAsset = (release.assets ?? []).find(
    (a) =>
      a &&
      a.name === "SHA256SUMS.txt" &&
      isAllowedDownloadUrl(a.browser_download_url, a.name)
  );
  if (!sumsAsset) return null;
  try {
    const response = await fetchImpl(sumsAsset.browser_download_url);
    if (!response?.ok) return null;
    const sums = parseSha256Sums(await response.text());
    return sums.get(asset.name) ?? null;
  } catch {
    return null;
  }
}

// Consulta a release pública mais recente e compara com a versão atual.
// Nunca lança: qualquer falha vira { status: "erro", message } com
// mensagem curta em pt-BR. status: "atualizado" | "disponivel" | "erro".
// Em "disponivel", asset é o artefato da plataforma (ou null se a
// release não tiver um) e sha256 é o hash esperado dele (ou null).
export async function checkForUpdate({ currentVersion, platform, fetchImpl } = {}) {
  if (!parseVersion(currentVersion)) {
    return erro("Não foi possível identificar a versão atual do Muux.");
  }
  if (!ASSET_PATTERNS[platform]) {
    return erro("Atualização não disponível para esta plataforma.");
  }
  const doFetch = fetchImpl ?? globalThis.fetch;
  if (typeof doFetch !== "function") {
    return erro("Não foi possível verificar atualizações agora.");
  }

  let response;
  try {
    response = await doFetch(UPDATE_API_URL, {
      headers: { Accept: "application/vnd.github+json" },
    });
  } catch {
    return erro("Sem conexão para verificar atualizações.");
  }
  if (!response?.ok) {
    if (response?.status === 404) {
      return erro("Nenhuma versão pública do Muux foi encontrada.");
    }
    if (response?.status === 403 || response?.status === 429) {
      return erro("Muitas consultas ao GitHub. Tente de novo mais tarde.");
    }
    return erro("Não foi possível verificar atualizações agora.");
  }

  let release;
  try {
    release = await response.json();
  } catch {
    return erro("Resposta inesperada do GitHub ao verificar atualizações.");
  }
  const latest = parseVersion(release?.tag_name);
  if (!latest) {
    return erro("Resposta inesperada do GitHub ao verificar atualizações.");
  }

  const version = formatVersion(latest);
  const base = {
    version,
    notesUrl: notesUrlOf(release),
    publishedAt:
      typeof release.published_at === "string" ? release.published_at : null,
  };

  if (compareVersions(version, currentVersion) <= 0) {
    return {
      ...base,
      status: "atualizado",
      asset: null,
      sha256: null,
      message: "O Muux já está na versão mais recente.",
    };
  }

  const asset = pickAsset(release, platform);
  if (!asset) {
    return {
      ...base,
      status: "disponivel",
      asset: null,
      sha256: null,
      message: `A versão ${version} está disponível, mas sem instalador para esta plataforma.`,
    };
  }
  return {
    ...base,
    status: "disponivel",
    asset,
    sha256: await fetchAssetSha256(release, asset, doFetch),
    message: `Versão ${version} disponível.`,
  };
}
