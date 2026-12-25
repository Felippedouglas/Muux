// Build do PC via Tauri. Copia os instaladores gerados para
// dist-artifacts/.
import { execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const alvo = process.argv[2]; // win | linux
// fileURLToPath, não .pathname: no Windows o pathname vem como
// "/D:/a/..." e qualquer cwd derivado dele é inválido.
const raiz = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const icons = path.join(raiz, "src-tauri", "icons");
for (const nome of ["icon.png", "icon.ico"]) {
  const b64 = path.join(icons, `${nome}.b64`);
  if (fs.existsSync(b64)) {
    fs.writeFileSync(path.join(icons, nome),
      Buffer.from(fs.readFileSync(b64, "utf8").replace(/\s/g, ""), "base64"));
  }
}

const env = { ...process.env };
// AppImage no runner do GitHub: sem FUSE utilizável, o linuxdeploy
// precisa rodar extraído; NO_STRIP evita o strip quebrar no runner.
if (alvo === "linux") {
  env.APPIMAGE_EXTRACT_AND_RUN = "1";
  env.NO_STRIP = "true";
  // appimagetool recusa AppDir com arquivo sem leitura para
  // "others" (ex.: .desktop 0660 com umask restritivo).
  process.umask(0o022);
}

// Se o cargo não estiver no PATH, instala o Rust via rustup aqui.
function temCargo() {
  try {
    execSync("cargo --version", { stdio: "ignore", env });
    return true;
  } catch {
    return false;
  }
}
if (!temCargo()) {
  const cargoBin = path.join(os.homedir(), ".cargo", "bin");
  if (process.platform === "win32") {
    const init = path.join(os.tmpdir(), "rustup-init.exe");
    execSync(
      `powershell -NoProfile -Command "Invoke-WebRequest -Uri https://win.rustup.rs/x86_64 -OutFile '${init}'"`,
      { stdio: "inherit", env });
    execSync(`"${init}" -y --profile minimal --default-toolchain stable`,
      { stdio: "inherit", env });
  } else {
    execSync(
      "curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal --default-toolchain stable",
      { stdio: "inherit", env, shell: "/bin/bash" });
  }
  env.PATH = `${cargoBin}${path.delimiter}${env.PATH || ""}`;
  if (!temCargo()) throw new Error("cargo não encontrado após instalar o Rust");
}

if (alvo === "linux" && process.env.CI) {
  execSync("sudo apt-get update && sudo apt-get install -y " +
    "libwebkit2gtk-4.1-dev libappindicator3-dev librsvg2-dev " +
    "patchelf libgtk-3-dev libsoup-3.0-dev libfuse2t64 file " +
    "build-essential libssl-dev libxdo-dev",
    { stdio: "inherit", env });
}
execSync("npm install --no-audit --no-fund",
  { cwd: raiz, stdio: "inherit", env });
execSync(`npm run build:${alvo}`,
  { cwd: raiz, stdio: "inherit", env });
const bundle = path.join(raiz, "src-tauri", "target", "release", "bundle");
const destino = path.join(raiz, "dist-artifacts");
fs.mkdirSync(destino, { recursive: true });
let copiados = 0;
for (const sub of ["nsis", "appimage", "deb"]) {
  const dir = path.join(bundle, sub);
  if (!fs.existsSync(dir)) continue;
  for (const arquivo of fs.readdirSync(dir)) {
    // bundle/appimage também contém Muux.AppDir/ e tools/:
    // só os instaladores (arquivos) vão para dist-artifacts/.
    if (!fs.statSync(path.join(dir, arquivo)).isFile()) continue;
    fs.copyFileSync(path.join(dir, arquivo), path.join(destino, arquivo));
    copiados++;
    console.log("artefato:", arquivo);
  }
}
if (!copiados) throw new Error(`nenhum instalador gerado em ${bundle}`);
