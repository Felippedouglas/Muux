import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  UPDATE_API_URL,
  checkForUpdate,
  compareVersions,
  isAllowedDownloadUrl,
  isTempInstallerName,
  parseSha256Sums,
  parseVersion,
  pickAsset,
  sha256Hex,
} from "../app/updater.js";

const require = createRequire(import.meta.url);

const DOWNLOAD = "https://github.com/Felippedouglas/Muux/releases/download";
const asset = (name, extra = {}) => ({
  name,
  browser_download_url: `${DOWNLOAD}/v1.2.0/${name}`,
  size: 1234,
  ...extra,
});

function release120(assets) {
  return {
    tag_name: "v1.2.0",
    html_url: "https://github.com/Felippedouglas/Muux/releases/tag/v1.2.0",
    published_at: "2026-12-23T12:00:00Z",
    assets: assets ?? [
      asset("Muux-1.2.0-windows-x64.exe"),
      asset("Muux-1.2.0-linux-x64.AppImage"),
      asset("Muux-1.2.0-linux-x64.deb"),
      asset("Muux-1.2.0-android.apk"),
      asset("Muux-1.2.0-web.zip"),
      asset("SHA256SUMS.txt"),
    ],
  };
}

test("parseVersion: aceita v e x.y.z, rejeita lixo", () => {
  assert.deepEqual(parseVersion("v1.2.3"), { major: 1, minor: 2, patch: 3 });
  assert.deepEqual(parseVersion("1.2.3"), { major: 1, minor: 2, patch: 3 });
  assert.deepEqual(parseVersion(" 2.0 "), { major: 2, minor: 0, patch: 0 });
  for (const bad of ["", "v", "1.2.3.4", "1.x.0", "-1.0.0", "beta", null, 12]) {
    assert.equal(parseVersion(bad), null, String(bad));
  }
});

test("compareVersions: ordem semver e inválida", () => {
  assert.equal(compareVersions("1.1.1", "v1.2.0"), -1);
  assert.equal(compareVersions("v1.2.0", "1.2.0"), 0);
  assert.equal(compareVersions("2.0.0", "1.9.9"), 1);
  assert.equal(compareVersions("1.10.0", "1.9.0"), 1);
  assert.equal(compareVersions("x", "1.0.0"), null);
});

test("pickAsset: artefato certo por plataforma", () => {
  const release = release120();
  const expected = {
    windows: "Muux-1.2.0-windows-x64.exe",
    "linux-appimage": "Muux-1.2.0-linux-x64.AppImage",
    "linux-deb": "Muux-1.2.0-linux-x64.deb",
    android: "Muux-1.2.0-android.apk",
    web: "Muux-1.2.0-web.zip",
  };
  for (const [platform, name] of Object.entries(expected)) {
    const picked = pickAsset(release, platform);
    assert.equal(picked.name, name, platform);
    assert.equal(picked.browser_download_url, `${DOWNLOAD}/v1.2.0/${name}`);
    assert.equal(picked.size, 1234);
  }
  assert.equal(pickAsset(release, "macos"), null);
  assert.equal(pickAsset(null, "windows"), null);
  assert.equal(pickAsset({ assets: [] }, "windows"), null);
});

test("pickAsset: rejeita host estranho, http e outro repositório", () => {
  const name = "Muux-1.2.0-windows-x64.exe";
  const urls = [
    `https://exemplo.com/Felippedouglas/Muux/releases/download/v1.2.0/${name}`,
    `http://github.com/Felippedouglas/Muux/releases/download/v1.2.0/${name}`,
    `https://github.com/outro/Muux/releases/download/v1.2.0/${name}`,
    `https://github.com/Felippedouglas/Muux/releases/download/v1.2.0/outro.exe`,
    "https://github.com@exemplo.com/Felippedouglas/Muux/releases/download/v1.2.0/" + name,
  ];
  for (const url of urls) {
    const release = release120([asset(name, { browser_download_url: url })]);
    assert.equal(pickAsset(release, "windows"), null, url);
    assert.equal(isAllowedDownloadUrl(url, name), false, url);
  }
  assert.equal(isAllowedDownloadUrl(`${DOWNLOAD}/v1.2.0/${name}`, name), true);
});

test("parseSha256Sums: formato sha256sum, maiúsculas e lixo", () => {
  const hashA = "A".repeat(64);
  const hashB = "b".repeat(64);
  const sums = parseSha256Sums(
    [
      `${hashA}  Muux-1.2.0-windows-x64.exe`,
      `${hashB} *./Muux-1.2.0-linux-x64.deb`,
      "linha invalida",
      `${"c".repeat(63)}  curto.exe`,
      "",
    ].join("\n")
  );
  assert.equal(sums.get("Muux-1.2.0-windows-x64.exe"), "a".repeat(64));
  assert.equal(sums.get("Muux-1.2.0-linux-x64.deb"), hashB);
  assert.equal(sums.size, 2);
  assert.equal(parseSha256Sums(null).size, 0);
});

test("isTempInstallerName: só instaladores do Muux, sem caminho", () => {
  for (const ok of [
    "Muux-1.2.0-windows-x64.exe",
    "Muux-1.2.0-linux-x64.AppImage",
    "Muux-1.2.0-linux-x64.deb",
    "Muux-1.2.0-android.apk",
    "Muux-1.2.0-windows-x64.exe.part",
  ]) {
    assert.equal(isTempInstallerName(ok), true, ok);
  }
  for (const bad of [
    "Muux-1.2.0-web.zip",
    "SHA256SUMS.txt",
    "outro-1.2.0.exe",
    "../Muux-1.2.0-windows-x64.exe",
    "pasta/Muux-1.2.0-windows-x64.exe",
    "",
    null,
  ]) {
    assert.equal(isTempInstallerName(bad), false, String(bad));
  }
});

test("sha256Hex: hash conhecido de 'abc'", async () => {
  const data = new TextEncoder().encode("abc");
  assert.equal(
    await sha256Hex(data),
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
  );
});

const jsonResponse = (body, { ok = true, status = 200 } = {}) => ({
  ok,
  status,
  json: async () => body,
  text: async () => JSON.stringify(body),
});

test("checkForUpdate: atualizado quando a release é igual ou anterior", async () => {
  const fetchImpl = async (url) => {
    assert.equal(url, UPDATE_API_URL);
    return jsonResponse(release120());
  };
  const same = await checkForUpdate({
    currentVersion: "1.2.0",
    platform: "windows",
    fetchImpl,
  });
  assert.equal(same.status, "atualizado");
  assert.equal(same.version, "1.2.0");
  assert.equal(same.asset, null);

  const newer = await checkForUpdate({
    currentVersion: "1.3.0",
    platform: "windows",
    fetchImpl,
  });
  assert.equal(newer.status, "atualizado");
});

test("checkForUpdate: disponível traz asset, hash, notas e data", async () => {
  const hash = "d".repeat(64);
  const fetchImpl = async (url) => {
    if (url === UPDATE_API_URL) return jsonResponse(release120());
    if (url.endsWith("/SHA256SUMS.txt")) {
      return {
        ok: true,
        status: 200,
        text: async () => `${hash.toUpperCase()}  Muux-1.2.0-windows-x64.exe\n`,
      };
    }
    throw new Error(`url inesperada: ${url}`);
  };
  const result = await checkForUpdate({
    currentVersion: "1.1.1",
    platform: "windows",
    fetchImpl,
  });
  assert.equal(result.status, "disponivel");
  assert.equal(result.version, "1.2.0");
  assert.equal(result.asset.name, "Muux-1.2.0-windows-x64.exe");
  assert.equal(result.sha256, hash);
  assert.equal(
    result.notesUrl,
    "https://github.com/Felippedouglas/Muux/releases/tag/v1.2.0"
  );
  assert.equal(result.publishedAt, "2026-12-23T12:00:00Z");
});

test("checkForUpdate: disponível sem instalador da plataforma", async () => {
  const release = release120([asset("Muux-1.2.0-web.zip")]);
  const result = await checkForUpdate({
    currentVersion: "1.1.1",
    platform: "windows",
    fetchImpl: async () => jsonResponse(release),
  });
  assert.equal(result.status, "disponivel");
  assert.equal(result.asset, null);
  assert.match(result.message, /sem instalador/);
});

test("checkForUpdate: 404, limite, offline e resposta quebrada viram erro em pt-BR", async () => {
  const base = { currentVersion: "1.1.1", platform: "windows" };

  const notFound = await checkForUpdate({
    ...base,
    fetchImpl: async () => jsonResponse({}, { ok: false, status: 404 }),
  });
  assert.equal(notFound.status, "erro");
  assert.match(notFound.message, /Nenhuma versão pública/);

  const limited = await checkForUpdate({
    ...base,
    fetchImpl: async () => jsonResponse({}, { ok: false, status: 403 }),
  });
  assert.equal(limited.status, "erro");
  assert.match(limited.message, /Muitas consultas/);

  const offline = await checkForUpdate({
    ...base,
    fetchImpl: async () => {
      throw new TypeError("fetch failed");
    },
  });
  assert.equal(offline.status, "erro");
  assert.match(offline.message, /Sem conexão/);
  assert.doesNotMatch(offline.message, /fetch failed/);

  const broken = await checkForUpdate({
    ...base,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => {
        throw new SyntaxError("Unexpected token");
      },
    }),
  });
  assert.equal(broken.status, "erro");
  assert.match(broken.message, /Resposta inesperada/);

  const noTag = await checkForUpdate({
    ...base,
    fetchImpl: async () => jsonResponse({ assets: [] }),
  });
  assert.equal(noTag.status, "erro");
});
