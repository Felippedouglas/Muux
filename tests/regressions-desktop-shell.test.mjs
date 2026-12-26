import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const read = (p) => fs.readFileSync(new URL(p, import.meta.url), "utf8");

test("PC é Tauri e a versão acompanha o package.json", () => {
  const pkg = JSON.parse(read("../package.json"));
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/);
  assert.deepEqual(Object.keys(pkg.devDependencies).sort(),
    ["@capacitor/android", "@capacitor/app", "@capacitor/cli", "@capacitor/core", "@tauri-apps/cli"]);
  assert.equal(pkg.build, undefined);
  assert.match(pkg.scripts.start, /tauri dev/);
  assert.equal(fs.existsSync(new URL("../src-tauri", import.meta.url)), true);
  assert.match(pkg.scripts["dist:win"], /dist-tauri/);
  assert.match(pkg.scripts["dist:linux"], /dist-tauri/);
  assert.match(read("../src-tauri/Cargo.toml"), new RegExp(`version = "${pkg.version.replaceAll(".", "\\.")}"`));
});
