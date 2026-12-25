import { MUUX_VERSION } from "./version.js";
// Registro de bugs de todas as ferramentas (Configurações → Bugs).
// Estruturado por área, com horário e nível, teto de entradas e
// repetição agrupada. Nada sensível entra: toda mensagem passa pela
// redação abaixo antes de guardar/exibir/copiar — sem token, cookie,
// senha, e-mail, query de URL nem segredo longo.

export const BUG_AREAS = {
  player: "Player",
  catalogo: "Catálogo",
  busca: "Busca",
  letra: "Letra",
  downloads: "Downloads",
  cache: "Cache",
  importar: "Importar",
  ouvirJunto: "Ouvir junto",
  discord: "Discord",
  biblioteca: "Biblioteca",
  dados: "Dados e cache",
  compartilhar: "Compartilhar",
  sistema: "Sistema",
};

const LEVELS = new Set(["erro", "aviso", "info"]);

// Redige o que nunca pode aparecer num relatório copiado.
export function redactBugText(value) {
  let text = String(value ?? "");
  // URLs: só esquema + host + caminho, sem query/fragmento/usuário.
  text = text.replace(/https?:\/\/[^\s"'<>]+/gi, (url) => {
    try {
      const u = new URL(url.replace(/[),.;]+$/, ""));
      return `${u.protocol}//${u.hostname}${u.pathname === "/" ? "" : u.pathname}`;
    } catch {
      return "[url]";
    }
  });
  // Cabeçalho Bearer/Basic antes dos pares, senão "Authorization:
  // Bearer x" consumiria só a palavra Bearer e vazaria o resto.
  text = text.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/g, "$1 [redigido]");
  // Pares chave=valor / chave: valor de nomes sensíveis.
  text = text.replace(
    /\b(authorization|cookie|set-cookie|token|access[_-]?token|refresh[_-]?token|id[_-]?token|senha|password|secret|client[_-]?secret|api[_-]?key|sp_dc|sapisid|sapisidhash|visitor[_-]?data|potoken|po[_-]?token|session|sid|auth)\b\s*[:=]\s*[^\s,;]+/gi,
    "$1=[redigido]",
  );
  // E-mail.
  text = text.replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, "[e-mail]");
  // Segredos longos (hex/base64/JWT) sem espaços.
  text = text.replace(/\b[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, "[redigido]");
  text = text.replace(/\b[0-9a-f]{32,}\b/gi, "[redigido]");
  text = text.replace(/\b[A-Za-z0-9+/]{40,}={0,2}\b/g, "[redigido]");
  return text.replace(/\s+/g, " ").trim().slice(0, 500);
}

function pad2(n) { return String(n).padStart(2, "0"); }
export function bugStamp(at) {
  const d = at instanceof Date ? at : new Date(at);
  return Number.isNaN(d.getTime())
    ? "--:--:--"
    : `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

// Log em memória da sessão. Repetição idêntica seguida agrupa em
// contagem (×N) em vez de encher a lista.
export function createBugLog(limit = 60) {
  const max = Number.isInteger(limit) && limit > 0 ? limit : 60;
  const entries = [];
  let seq = 0;
  return {
    push({ area = "sistema", level = "erro", message = "" } = {}, at = new Date()) {
      const cleanArea = BUG_AREAS[area] ? area : "sistema";
      const cleanLevel = LEVELS.has(level) ? level : "erro";
      const cleanMessage = redactBugText(message) || "Erro sem detalhes.";
      const last = entries[entries.length - 1];
      if (last && last.area === cleanArea && last.level === cleanLevel
        && last.message === cleanMessage) {
        last.count += 1;
        last.at = at instanceof Date ? at : new Date(at);
        return last;
      }
      const entry = {
        id: ++seq, area: cleanArea, level: cleanLevel,
        message: cleanMessage, count: 1,
        at: at instanceof Date ? at : new Date(at),
      };
      entries.push(entry);
      while (entries.length > max) entries.shift();
      return entry;
    },
    entries() { return [...entries]; },
    clear() { entries.length = 0; },
    get size() { return entries.length; },
  };
}

// Texto de um bug, para copiar individualmente.
export function formatBug(entry, { version = MUUX_VERSION } = {}) {
  const area = BUG_AREAS[entry?.area] || "Sistema";
  const level = entry?.level || "erro";
  const count = entry?.count > 1 ? ` (×${entry.count})` : "";
  return [
    `Muux ${version} — Bug`,
    `Área: ${area}`,
    `Nível: ${level}`,
    `Horário: ${bugStamp(entry?.at)}${count}`,
    `Mensagem: ${redactBugText(entry?.message)}`,
  ].join("\n");
}

// Texto de todos os bugs, para copiar de uma vez.
export function formatAllBugs(entries, { version = MUUX_VERSION, engine = "" } = {}) {
  const list = Array.isArray(entries) ? entries : [];
  const head = [`Muux ${version} — Bugs (${list.length})`];
  if (engine) head.push(`Motor: ${engine}`);
  if (!list.length) return [...head, "Nenhum bug registrado nesta sessão."].join("\n");
  const body = list.map((entry, i) => {
    const area = BUG_AREAS[entry.area] || "Sistema";
    const count = entry.count > 1 ? ` ×${entry.count}` : "";
    return `${i + 1}. [${bugStamp(entry.at)}] ${area} · ${entry.level}${count} — ${redactBugText(entry.message)}`;
  });
  return [...head, ...body].join("\n");
}
