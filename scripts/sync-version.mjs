// Versão exibida sempre igual à do package.json: gera app/version.js
// e o nome do cache do service worker. Roda no pretest e no cap sync.
import { readFileSync, writeFileSync } from "node:fs";
const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
writeFileSync(new URL("../app/version.js", import.meta.url),
  `// Gerado por scripts/sync-version.mjs a partir do package.json. Não editar.\nexport const MUUX_VERSION = "${version}";\n`);
const swUrl = new URL("../app/sw.js", import.meta.url);
writeFileSync(swUrl, readFileSync(swUrl, "utf8").replace(/const CACHE = "muux-[^"]+";/, `const CACHE = "muux-${version}";`));
