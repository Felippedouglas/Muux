import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import test from "node:test";

const root = new URL("../", import.meta.url);
const read = (rel) => fs.readFileSync(new URL(rel, root));
const hash = (buf) => crypto.createHash("md5").update(buf).digest("hex");

// Ícone único do Muux: src-tauri/icons/icon.png (1024) e icon.ico.
// Qualquer outro lugar usa cópia fiel, sem modificar a imagem.
// No repositório os binários vão como .b64 (o envio só aceita texto)
// e o workflow monta os arquivos; o teste compara os .b64 decodificados.
const fromB64 = (rel) => Buffer.from(read(rel).toString(), "base64");
test("app/icon.png é cópia fiel do ícone oficial", () => {
  const oficial = fromB64("src-tauri/icons/icon.png.b64");
  assert.equal(hash(fromB64("app/icon.png.b64")), hash(oficial));
  assert.equal(hash(fromB64("build/icon.png.b64")), hash(oficial));
  // Localmente, os binários montados também são cópias fiéis.
  for (const rel of ["app/icon.png", "src-tauri/icons/icon.png"]) {
    if (fs.existsSync(new URL(rel, root))) {
      assert.equal(hash(read(rel)), hash(oficial));
    }
  }
});

test("favicon e manifest usam o ícone oficial", () => {
  const html = read("app/index.html").toString();
  assert.match(html, /rel="icon" href="icon\.png" type="image\/png"/);
  const manifest = JSON.parse(read("app/manifest.webmanifest").toString());
  assert.deepEqual(manifest.icons, [
    { purpose: "any", sizes: "1024x1024", src: "icon.png", type: "image/png" },
  ]);
  assert.doesNotMatch(html, /icon\.svg/);
});
