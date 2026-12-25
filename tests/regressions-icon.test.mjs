import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import test from "node:test";

const root = new URL("../", import.meta.url);
const read = (rel) => fs.readFileSync(new URL(rel, root));
const hash = (buf) => crypto.createHash("md5").update(buf).digest("hex");

// Ícone único do Muux: src-tauri/icons/icon.png (1024) e icon.ico.
// Qualquer outro lugar usa cópia fiel, sem modificar a imagem.
test("app/icon.png é cópia fiel do ícone oficial", () => {
  const oficial = read("src-tauri/icons/icon.png");
  assert.equal(hash(read("app/icon.png")), hash(oficial));
  const b64 = Buffer.from(read("app/icon.png.b64").toString(), "base64");
  assert.equal(hash(b64), hash(oficial));
  const buildB64 = Buffer.from(read("build/icon.png.b64").toString(), "base64");
  assert.equal(hash(buildB64), hash(oficial));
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
