// Muux para Windows e Linux (Tauri v2).
// Sem embutir um navegador inteiro: usa o WebView do sistema
// (WebView2 no Windows, WebKitGTK no Linux).
// O frontend continua sendo app/, servido em http://localhost:47821
// pelo servidor loopback local,
// para o player incorporado do YouTube aceitar o embed (erro 153).
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::time::Duration;
use tauri::{WebviewUrl, WebviewWindowBuilder};

mod discord;

const PORT: u16 = 47821;
const BROWSER_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 \
    (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36";

// Mesma tabela de app/stream.js (PLAYER_USER_AGENTS):
// UA fiel ao cliente InnerTube declarado; cliente nativo não manda Origin.
fn player_user_agent(client: &str) -> Option<&'static str> {
    Some(match client {
        "ANDROID_VR" => "com.google.android.apps.youtube.vr.oculus/1.65.10 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip",
        "IOS" => "com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iPhone OS 18_3_2 like Mac OS X)",
        "ANDROID" => "com.google.android.youtube/20.10.38 (Linux; U; Android 14) gzip",
        "VISIONOS" => "com.google.visionos.youtube/1.02 (RealityDevice14,1; U; CPU visionOS 2_0 like Mac OS X)",
        "IOS_MUSIC" => "com.google.ios.youtubemusic/7.27.0 (iPhone16,2; U; CPU iPhone OS 18_1_0 like Mac OS X)",
        "TVHTML5" => "Mozilla/5.0 (SMART-TV; Linux; Tizen 6.5) AppleWebkit/538.1 (KHTML, like Gecko) SamsungBrowser/4.0 TV Safari/538.1",
        _ => return None,
    })
}

fn http_client() -> reqwest::Client {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .build()
        .expect("cliente HTTP")
}

// ---------- InnerTube (sem CORS) ----------
#[tauri::command]
async fn innertube(endpoint: String, payload: Value) -> Result<Value, String> {
    const ALLOWED: [&str; 6] = [
        "search", "browse", "next", "player", "guide",
        "music/get_search_suggestions",
    ];
    if !ALLOWED.contains(&endpoint.as_str()) {
        return Err(format!("Endpoint não permitido: {endpoint}"));
    }
    let client_name = payload["context"]["client"]["clientName"]
        .as_str()
        .unwrap_or("");
    let mut req = http_client()
        .post(format!(
            "https://music.youtube.com/youtubei/v1/{endpoint}?prettyPrint=false"
        ))
        .timeout(Duration::from_secs(10))
        .header("Content-Type", "application/json")
        .json(&payload);
    if endpoint == "player" {
        if let Some(ua) = player_user_agent(client_name) {
            req = req.header("User-Agent", ua);
        } else {
            req = req.header("Origin", "https://music.youtube.com");
        }
    } else {
        req = req.header("Origin", "https://music.youtube.com");
    }
    let resp = req.send().await.map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("HTTP {}", resp.status().as_u16()));
    }
    resp.json().await.map_err(|e| e.to_string())
}

// ---------- Download de áudio (ranges, UA fiel) ----------
#[derive(Deserialize)]
struct Range {
    start: Option<i64>,
    end: Option<i64>,
    client: Option<String>,
}

#[tauri::command]
async fn download_audio(url: String, range: Option<Range>) -> Value {
    let parsed = match reqwest::Url::parse(&url) {
        Ok(u) => u,
        Err(_) => return json!({ "ok": false, "message": "URL inválida." }),
    };
    let host = parsed.host_str().unwrap_or("");
    let allowed = host == "googlevideo.com"
        || host.ends_with(".googlevideo.com")
        || [
            "yt.chocolatemoo53.com",
            "inv.nadeko.net",
            "invidious.nerdvpn.de",
            "invidious.privacyredirect.com",
        ]
        .contains(&host);
    if parsed.scheme() != "https" || !allowed {
        return json!({ "ok": false, "message": "Host não permitido." });
    }
    let ua = range
        .as_ref()
        .and_then(|r| r.client.as_deref())
        .and_then(player_user_agent)
        .unwrap_or(BROWSER_UA);
    let mut req = http_client().get(parsed).header("User-Agent", ua);
    let bounds = range
        .as_ref()
        .and_then(|r| Some((r.start?, r.end?)));
    if let Some((start, end)) = bounds {
        req = req.header("Range", format!("bytes={start}-{end}"));
    }
    let resp = match req.send().await {
        Ok(r) => r,
        Err(e) => return json!({ "ok": false, "message": e.to_string() }),
    };
    let status = resp.status().as_u16();
    if status != 200 && status != 206 {
        return json!({ "ok": false, "message": format!("HTTP {status}") });
    }
    let expected = resp.content_length();
    let mime = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("audio/mp4")
        .to_string();
    let mut bytes = match resp.bytes().await {
        Ok(b) => b.to_vec(),
        Err(e) => return json!({ "ok": false, "message": e.to_string() }),
    };
    if status == 200 {
        if let Some((start, end)) = bounds {
            let want = (end - start + 1).max(0) as usize;
            if bytes.len() > want {
                bytes = bytes[start.max(0) as usize..start.max(0) as usize + want].to_vec();
            }
        }
    }
    json!({
        "ok": true,
        "data": STANDARD.encode(&bytes),
        "bytes": bytes.len(),
        "expectedBytes": expected,
        "mime": mime,
    })
}

// ---------- Fetch do import (hosts restritos) ----------
#[derive(Deserialize)]
struct ImportRequest {
    url: String,
    method: Option<String>,
    headers: Option<HashMap<String, String>>,
    body: Option<String>,
}

#[tauri::command]
async fn import_fetch(request: ImportRequest) -> Value {
    const HOSTS: [&str; 9] = [
        "open.spotify.com", "api.spotify.com", "music.youtube.com",
        "raw.githubusercontent.com", "code.thetadev.de",
        "yt.chocolatemoo53.com", "inv.nadeko.net",
        "invidious.nerdvpn.de", "invidious.privacyredirect.com",
    ];
    let url = match reqwest::Url::parse(&request.url) {
        Ok(u) => u,
        Err(_) => return json!({ "status": 0, "data": null }),
    };
    if url.scheme() != "https" || !HOSTS.contains(&url.host_str().unwrap_or("")) {
        return json!({ "status": 0, "data": null });
    }
    let method = request
        .method
        .as_deref()
        .unwrap_or("GET")
        .parse::<reqwest::Method>()
        .unwrap_or(reqwest::Method::GET);
    let mut req = http_client().request(method, url);
    let mut has_ua = false;
    if let Some(headers) = &request.headers {
        for (k, v) in headers {
            if k.eq_ignore_ascii_case("user-agent") {
                has_ua = true;
            }
            req = req.header(k, v);
        }
    }
    if !has_ua {
        req = req.header("User-Agent", BROWSER_UA);
    }
    if let Some(body) = request.body {
        req = req.body(body);
    }
    let resp = match req.send().await {
        Ok(r) => r,
        Err(_) => return json!({ "status": 0, "data": null }),
    };
    let status = resp.status().as_u16();
    let text = resp.text().await.unwrap_or_default();
    let data: Value = serde_json::from_str(&text).unwrap_or(Value::String(text));
    json!({ "status": status, "data": data })
}

// ---------- Discord Rich Presence (discord.rs) ----------
// Discord fechado responde
// DISCORD_NOT_RUNNING sem travar; o frontend tenta de novo sozinho.
// Comandos assíncronos + spawn_blocking: o IPC do Discord é
// bloqueante (pipe + espera pelo READY) e comando síncrono do
// Tauri roda na thread principal — travaria a janela inteira
// ("Não está respondendo") até o Discord responder.
#[tauri::command]
async fn discord_connect() -> Value {
    tauri::async_runtime::spawn_blocking(discord::connect)
        .await
        .unwrap_or_else(|_| json!({ "ok": false, "status": "disconnected" }))
}

#[tauri::command]
async fn discord_activity(activity: Option<Value>) -> Value {
    tauri::async_runtime::spawn_blocking(move || discord::set_activity(activity))
        .await
        .unwrap_or_else(|_| json!({ "ok": false, "status": "disconnected" }))
}

#[tauri::command]
async fn discord_disconnect() -> Value {
    tauri::async_runtime::spawn_blocking(discord::disconnect)
        .await
        .unwrap_or_else(|_| json!({ "ok": false, "status": "disconnected" }))
}

// Assíncrono também: a consulta de status a cada 15s não pode
// rodar na thread da janela nem esperar lock segurado por I/O.
#[tauri::command]
async fn discord_status() -> Value {
    tauri::async_runtime::spawn_blocking(discord::status_value)
        .await
        .unwrap_or_else(|_| json!({ "status": "disconnected" }))
}

// ---------- Login de importação ----------
// Janela separada com data_directory próprio e leitura de cookies
// do WebView. Import por arquivo continua disponível.
#[tauri::command]
fn import_login(provider: String) -> Value {
    let _ = provider;
    json!({ "ok": false,
            "message": "Login de importação ainda não portado para o Tauri." })
}

#[tauri::command]
fn import_logout(provider: String) -> Value {
    let _ = provider;
    json!({ "ok": true })
}

// Ouvir junto como servidor local: portar desktop/listen-host.js
// (HTTP/WebSocket na rede local) para Rust. As rotas por código,
// WebRTC e relay, que rodam no frontend, não dependem disto.
#[tauri::command]
fn listen_host_start() -> Value {
    json!({ "ok": false,
            "message": "Servidor local ainda não portado para o Tauri." })
}

#[tauri::command]
fn listen_host_stop() -> Value {
    json!({ "ok": true })
}

// Atualização: usar o plugin oficial tauri-plugin-updater apontando
// para as releases do GitHub (assinatura própria do Tauri), em vez
// do desktop/updater.js. Até lá, "sem atualização" é a resposta.
#[tauri::command]
fn update_check() -> Value {
    json!({ "ok": true, "available": false })
}

#[tauri::command]
fn update_download_install(payload: Value) -> Value {
    let _ = payload;
    json!({ "ok": false,
            "message": "Atualização ainda não portada para o Tauri." })
}

#[tauri::command]
fn update_cleanup() -> Value {
    json!({ "ok": true })
}

// Servidor loopback próprio (substitui o plugin localhost): em dev
// (tauri dev) os assets NÃO são embutidos no binário — quem serve é o
// dev server da CLI — então o plugin respondia 500. Aqui servimos do
// disco quando a pasta app/ existe ao lado (dev) e dos assets
// embutidos no build de produção.
fn mime_for(path: &str) -> &'static str {
    match path.rsplit('.').next().unwrap_or("") {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" | "webmanifest" => "application/json; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "ico" => "image/x-icon",
        "woff2" => "font/woff2",
        _ => "application/octet-stream",
    }
}

// Reserva HTTP da ponte (bridge.js): POST /__muux/<comando> com os
// mesmos argumentos do IPC. Existe porque o frontend roda em
// http://localhost:47821, origem remota para o Tauri — se o IPC/ACL
// recusar, a API continua acessível pela mesma origem da página.
fn dispatch_http_command(cmd: &str, args: &Value) -> Result<Value, String> {
    let get = |k: &str| args.get(k).cloned().unwrap_or(Value::Null);
    Ok(match cmd {
        "innertube" => {
            let endpoint = get("endpoint").as_str().unwrap_or("").to_string();
            tauri::async_runtime::block_on(innertube(endpoint, get("payload")))?
        }
        "download_audio" => {
            let url = get("url").as_str().unwrap_or("").to_string();
            let range: Option<Range> =
                serde_json::from_value(get("range")).unwrap_or(None);
            tauri::async_runtime::block_on(download_audio(url, range))
        }
        "import_fetch" => {
            let request: ImportRequest = serde_json::from_value(get("request"))
                .map_err(|e| e.to_string())?;
            tauri::async_runtime::block_on(import_fetch(request))
        }
        "discord_connect" => discord::connect(),
        // null = limpar, objeto = publicar. Some(Null) também
        // serializava null, mas a intenção fica explícita aqui.
        "discord_activity" => {
            let activity = get("activity");
            discord::set_activity(if activity.is_null() {
                None
            } else {
                Some(activity)
            })
        }
        "discord_disconnect" => discord::disconnect(),
        "discord_status" => discord::status_value(),
        "import_login" => {
            import_login(get("provider").as_str().unwrap_or("").to_string())
        }
        "import_logout" => {
            import_logout(get("provider").as_str().unwrap_or("").to_string())
        }
        "listen_host_start" => listen_host_start(),
        "listen_host_stop" => listen_host_stop(),
        "update_check" => update_check(),
        "update_download_install" => update_download_install(get("payload")),
        "update_cleanup" => update_cleanup(),
        _ => return Err(format!("Comando desconhecido: {cmd}")),
    })
}

// ---------- Recarregamento automático (só desenvolvimento) ----------
// O `tauri dev` só observa src-tauri/: alterar app/ (ex.: extrair um
// ZIP de alterações) não recarregava a janela. Em build de debug com
// a pasta app/ no disco, o servidor injeta no index.html um script
// que consulta /__muux_dev_version (assinatura de mtime/tamanho de
// app/ + bridge.js) e recarrega quando muda e estabiliza. Em
// produção (release) nada disto existe: sem injeção, sem endpoint.
fn dev_app_dir() -> Option<std::path::PathBuf> {
    if !cfg!(debug_assertions) {
        return None;
    }
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../app");
    dir.is_dir().then_some(dir)
}

fn dev_signature(app_dir: &std::path::Path) -> String {
    // FNV-1a sobre caminho + tamanho + mtime de cada arquivo.
    fn mix(hash: &mut u64, bytes: &[u8]) {
        for b in bytes {
            *hash ^= *b as u64;
            *hash = hash.wrapping_mul(0x100000001b3);
        }
    }
    fn walk(dir: &std::path::Path, hash: &mut u64) {
        let Ok(entries) = std::fs::read_dir(dir) else { return };
        let mut paths: Vec<_> = entries.flatten().map(|e| e.path()).collect();
        paths.sort();
        for path in paths {
            if path.is_dir() {
                walk(&path, hash);
            } else if let Ok(meta) = std::fs::metadata(&path) {
                mix(hash, path.to_string_lossy().as_bytes());
                mix(hash, &meta.len().to_le_bytes());
                if let Ok(mtime) = meta.modified() {
                    if let Ok(d) = mtime.duration_since(std::time::UNIX_EPOCH) {
                        mix(hash, &d.as_nanos().to_le_bytes());
                    }
                }
            }
        }
    }
    let mut hash: u64 = 0xcbf29ce484222325;
    walk(app_dir, &mut hash);
    // bridge.js é embutido na compilação (mudou -> tauri dev recompila
    // e reinicia sozinho), mas entra na assinatura por completude.
    let bridge = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("bridge.js");
    if let Ok(meta) = std::fs::metadata(&bridge) {
        mix(&mut hash, &meta.len().to_le_bytes());
        if let Ok(mtime) = meta.modified() {
            if let Ok(d) = mtime.duration_since(std::time::UNIX_EPOCH) {
                mix(&mut hash, &d.as_nanos().to_le_bytes());
            }
        }
    }
    format!("{hash:016x}")
}

const DEV_RELOAD_SCRIPT: &str = r#"<script>
// Recarregamento automático (só dev, injetado pelo servidor local).
(function () {
  // O service worker cachearia a interface antiga (e até o polling):
  // desregistra, limpa os caches e recarrega uma vez sem ele. A
  // página abre com ?muux-dev=1, então o app não registra de novo.
  if ("serviceWorker" in navigator && navigator.serviceWorker.controller
      && !sessionStorage.getItem("muux-dev-sw-cleared")) {
    sessionStorage.setItem("muux-dev-sw-cleared", "1");
    Promise.all([
      navigator.serviceWorker.getRegistrations()
        .then((regs) => Promise.all(regs.map((r) => r.unregister()))),
      window.caches ? caches.keys()
        .then((keys) => Promise.all(keys.map((k) => caches.delete(k))))
        : Promise.resolve(),
    ]).catch(() => {}).then(() => location.reload());
    return;
  }
  sessionStorage.removeItem("muux-dev-sw-cleared");
  let current = null;
  let pending = null;
  async function check() {
    try {
      const res = await fetch("/__muux_dev_version", { cache: "no-store" });
      if (!res.ok) return;
      const sig = (await res.text()).trim();
      if (current === null) { current = sig; return; }
      if (sig === current) { pending = null; return; }
      // Espera a assinatura estabilizar (extração de ZIP mexe em
      // vários arquivos) para recarregar uma vez só, já completo.
      if (pending === sig) { location.reload(); return; }
      pending = sig;
    } catch (e) { /* servidor reiniciando: tenta de novo */ }
  }
  check();
  setInterval(check, 800);
})();
</script>
"#;

fn inject_dev_reload(html: &[u8]) -> Vec<u8> {
    let text = String::from_utf8_lossy(html);
    // Logo após <head>: roda antes de qualquer script do app.
    if let Some(pos) = text.find("<head>") {
        let at = pos + "<head>".len();
        let mut out = String::with_capacity(text.len() + DEV_RELOAD_SCRIPT.len());
        out.push_str(&text[..at]);
        out.push('\n');
        out.push_str(DEV_RELOAD_SCRIPT);
        out.push_str(&text[at..]);
        out.into_bytes()
    } else {
        let mut out = DEV_RELOAD_SCRIPT.as_bytes().to_vec();
        out.extend_from_slice(html);
        out
    }
}

fn start_local_server(app: tauri::AppHandle) {
    use std::io::{Read, Write};
    use tauri::Manager;
    let listener = match std::net::TcpListener::bind(("127.0.0.1", PORT)) {
        Ok(l) => l,
        Err(_) => return, // porta ocupada: outra instância já serve
    };
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { continue };
            let app = app.clone();
            std::thread::spawn(move || {
                // Lê cabeçalhos + corpo (POST da ponte pode passar de 8 KiB).
                let mut data: Vec<u8> = Vec::new();
                let mut chunk = [0u8; 8192];
                let mut header_end: Option<usize> = None;
                let mut content_length = 0usize;
                loop {
                    let n = stream.read(&mut chunk).unwrap_or(0);
                    if n == 0 { break; }
                    data.extend_from_slice(&chunk[..n]);
                    if header_end.is_none() {
                        if let Some(pos) = data
                            .windows(4)
                            .position(|w| w == b"\r\n\r\n")
                        {
                            header_end = Some(pos + 4);
                            let head = String::from_utf8_lossy(&data[..pos]);
                            for line in head.lines() {
                                if let Some(v) = line
                                    .to_ascii_lowercase()
                                    .strip_prefix("content-length:")
                                {
                                    content_length =
                                        v.trim().parse().unwrap_or(0);
                                }
                            }
                        }
                    }
                    if let Some(end) = header_end {
                        if data.len() >= end + content_length { break; }
                    }
                    if data.len() > 16 * 1024 * 1024 { break; }
                }
                let req = String::from_utf8_lossy(&data).to_string();
                let method = req.split_whitespace().next().unwrap_or("GET");
                let raw = req.split_whitespace().nth(1).unwrap_or("/");
                let mut path = raw.split(['?', '#']).next().unwrap_or("/").to_string();
                if method == "POST" {
                    if let Some(cmd) = path.strip_prefix("/__muux/") {
                        let cmd = cmd.to_string();
                        let body_start = header_end.unwrap_or(data.len());
                        let body = &data[body_start.min(data.len())..];
                        // Corpo inválido NÃO vira {}: {} sem
                        // "activity" limparia a presença do Discord
                        // em silêncio. Erro visível para a ponte.
                        let args: Value = match serde_json::from_slice(body) {
                            Ok(v) => v,
                            Err(_) if body.is_empty() => json!({}),
                            Err(e) => {
                                let payload = json!({
                                    "error": format!("corpo inválido: {e}")
                                });
                                let bytes = payload.to_string().into_bytes();
                                let head = format!(
                                    "HTTP/1.1 400 X\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
                                    bytes.len());
                                let mut out = head.into_bytes();
                                out.extend_from_slice(&bytes);
                                let _ = stream.write_all(&out);
                                return;
                            }
                        };
                        let (status, payload) =
                            match dispatch_http_command(&cmd, &args) {
                                Ok(v) => (200, v),
                                Err(e) => (500, json!({ "error": e })),
                            };
                        let bytes = payload.to_string().into_bytes();
                        let head = format!(
                            "HTTP/1.1 {status} X\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
                            bytes.len());
                        let mut out = head.into_bytes();
                        out.extend_from_slice(&bytes);
                        let _ = stream.write_all(&out);
                        return;
                    }
                }
                if path == "/" { path = "/index.html".into(); }
                let dev_dir = dev_app_dir();
                if path == "/__muux_dev_version" {
                    let (status, text) = match &dev_dir {
                        Some(dir) => (200, dev_signature(dir)),
                        None => (404, String::new()),
                    };
                    let head = format!(
                        "HTTP/1.1 {status} X\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
                        text.len());
                    let mut out = head.into_bytes();
                    out.extend_from_slice(text.as_bytes());
                    let _ = stream.write_all(&out);
                    return;
                }
                // 1) disco (dev): <manifest>/../app
                let disk = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                    .join("../app")
                    .join(path.trim_start_matches('/'));
                let mut body: Option<Vec<u8>> = if !path.contains("..") {
                    std::fs::read(&disk).ok().or_else(|| {
                        // 2) assets embutidos (produção)
                        app.asset_resolver().get(path.clone()).map(|a| a.bytes)
                    })
                } else { None };
                if dev_dir.is_some() {
                    if path == "/index.html" {
                        body = body.map(|b| inject_dev_reload(&b));
                    } else if path == "/sw.js" {
                        // Em dev, service worker neutro que se
                        // desregistra: cache de interface esconderia
                        // as alterações recém-extraídas.
                        body = Some(b"self.addEventListener('install',()=>self.skipWaiting());self.addEventListener('activate',(e)=>{e.waitUntil((async()=>{const ks=await caches.keys();await Promise.all(ks.map((k)=>caches.delete(k)));await self.registration.unregister();})());});".to_vec());
                    }
                }
                let resp = match body {
                    Some(bytes) => {
                        let head = format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: {}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
                            mime_for(&path), bytes.len());
                        let mut out = head.into_bytes();
                        out.extend_from_slice(&bytes);
                        out
                    }
                    None => b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_vec(),
                };
                let _ = stream.write_all(&resp);
            });
        }
    });
}

fn main() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            innertube,
            download_audio,
            import_fetch,
            discord_connect,
            discord_activity,
            discord_disconnect,
            discord_status,
            import_login,
            import_logout,
            listen_host_start,
            listen_host_stop,
            update_check,
            update_download_install,
            update_cleanup,
        ])
        .setup(|app| {
            discord::set_app_handle(app.handle().clone());
            start_local_server(app.handle().clone());
            // Em dev, ?muux-dev=1 faz o app não registrar o service
            // worker em desenvolvimento.
            let url_text = if dev_app_dir().is_some() {
                format!("http://localhost:{PORT}/?muux-dev=1")
            } else {
                format!("http://localhost:{PORT}")
            };
            let url = url_text.parse().expect("URL local");
            WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url))
                .title("Muux")
                .inner_size(1280.0, 820.0)
                .min_inner_size(420.0, 560.0)
                .background_color(tauri::window::Color(0x12, 0x10, 0x1d, 0xff))
                // Mesma ponte do preload.js, antes de qualquer script.
                .initialization_script(include_str!("../bridge.js"))
                .build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("erro ao iniciar o Muux");
}
