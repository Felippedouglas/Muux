import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const root = new URL("../", import.meta.url);
const read = (rel) => fs.readFileSync(new URL(rel, root), "utf8");

// Deploy no GitHub Pages: workflow separado do de releases, publica
// só a pasta app/ e a interface funciona sob o subcaminho /Muux/.
test("workflow do Pages publica só app/ com permissões mínimas", (t) => {
  // O arquivo é adicionado manualmente no GitHub (o app não tem
  // permissão de Workflows); antes disso, o teste não se aplica.
  if (!fs.existsSync(new URL(".github/workflows/pages.yml", root))) {
    t.skip("pages.yml ainda não adicionado ao repositório");
    return;
  }
  const yml = read(".github/workflows/pages.yml");
  assert.match(yml, /paths:\s*\n\s*- "app\/\*\*"/);
  assert.match(yml, /workflow_dispatch:/);
  assert.match(yml, /contents: read/);
  assert.match(yml, /pages: write/);
  assert.match(yml, /id-token: write/);
  assert.match(yml, /actions\/configure-pages@/);
  assert.match(yml, /actions\/upload-pages-artifact@/);
  assert.match(yml, /path: app/);
  assert.match(yml, /actions\/deploy-pages@/);
  assert.match(yml, /name: github-pages/);
  assert.match(yml, /group: pages/);
  // Ícone montado do .b64 e cache do service worker por commit.
  assert.match(yml, /base64 -d app\/icon\.png\.b64 > app\/icon\.png/);
  assert.match(yml, /muux-pages-\$\{\{ github\.sha \}\}/);
});

test("interface usa caminhos relativos e funciona sob /Muux/", () => {
  const html = read("app/index.html");
  assert.doesNotMatch(html, /(?:href|src)="\//);
  assert.match(html, /href="manifest\.webmanifest"/);
  assert.match(html, /href="icon\.png"/);
  assert.match(html, /href="styles\.css"/);
  assert.match(html, /src="symbol\.svg"/);

  const manifest = JSON.parse(read("app/manifest.webmanifest"));
  assert.equal(manifest.start_url, ".");
  assert.equal(manifest.scope, ".");
  assert.equal(manifest.icons[0].src, "icon.png");

  const app = read("app/app.js");
  assert.match(app, /serviceWorker\.register\("sw\.js"\)/);

  const sw = read("app/sw.js");
  assert.doesNotMatch(sw, /"\//);
});
