import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
const read = (rel) => fs.readFileSync(new URL(rel, import.meta.url), "utf8");
const pkg = JSON.parse(read("../package.json"));

test("desenvolvedor Muux e versão automática", async () => {
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/);
  assert.equal(pkg.author.name, "Muux");
  const { MUUX_VERSION } = await import("../app/version.js");
  assert.equal(MUUX_VERSION, pkg.version);
  assert.match(read("../app/sw.js"), new RegExp(`muux-${pkg.version.replaceAll(".", "\\.")}`));
  assert.doesNotMatch(read("../app/app.js"), /Muux 0\.6\.\d/);
  assert.doesNotMatch(read("../app/index.html"), /Muux 0\.6\.\d/);
});

test("Importar bloqueado, Ouvir junto e Discord liberados; download em todas as plataformas", () => {
  const app = read("../app/app.js");
  assert.match(app, /BLOCKED_SECTIONS = new Set\(\["import"\]\)/);
  assert.match(app, /\["users", "Ouvir junto", \(\) => \{ closeMenu\(\); openListenSheet\(\); \}/);
  assert.match(app, /\["cloud-download", "Importar", null, null, null, true\]/);
  assert.match(app, /"Conectar com Discord", "Mostrar o que estou ouvindo"\]/);
  assert.doesNotMatch(app, /downloadsBlocked/);
  assert.match(app, /const downloadOption = \(label, fn\) => \["download", label, fn\]/);
  // Página do artista (seção "Top músicas") reatribuía
  // `numbered` declarado const e a página não abria.
  assert.match(app, /let \{ numbered = false \} = opts;/);
  assert.match(read("../app/styles.css"), /#menu button:disabled[\s\S]*opacity: 0\.35/);
});

test("mobile: prateleira horizontal sem mini scroll vertical", () => {
  assert.match(read("../app/styles.css"),
    /\.shelf, \.chips, \.page-head \.actions \{[^}]*overflow-y: hidden/);
});
