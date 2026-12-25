// Discord Rich Presence: protocolo IPC local do Discord,
// implementado em Rust e sem dependências.
// Frames com header de 8 bytes (op + tamanho, little-endian) +
// JSON, sobre named pipe (Windows) ou socket Unix (Linux).
//   op 0 = handshake { v: 1, client_id }
//   op 1 = frame (SET_ACTIVITY; READY chega como evt "READY")
//   op 2 = close (Discord recusou)
// Discord fechado não trava nada: connect responde
// DISCORD_NOT_RUNNING e o frontend tenta de novo sozinho depois.

use serde_json::{json, Value};
use std::io::{Read, Write};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::Emitter;

// Aplicativo "Muux" registrado no Discord.
// Application ID é identificador público, não é segredo.
pub const APPLICATION_ID: &str = "1584779703330275521";

const OP_HANDSHAKE: i32 = 0;
const OP_FRAME: i32 = 1;
const OP_CLOSE: i32 = 2;
const MAX_FRAME_BYTES: i32 = 1024 * 1024;

#[cfg(windows)]
type Stream = WinPipe;
#[cfg(not(windows))]
type Stream = std::os::unix::net::UnixStream;

// Named pipe do Windows com I/O OVERLAPPED (assíncrono).
//
// Por que não std::fs::File: File é I/O síncrono, e operações
// síncronas no mesmo objeto de arquivo são SERIALIZADAS pelo
// Windows — inclusive entre handles duplicados (try_clone). A
// thread leitora bloqueada em ReadFile segurava o objeto, e o
// WriteFile do SET_ACTIVITY nunca saía: app "conectado" (READY
// chegou, escrito antes do leitor nascer), presença "enviada"
// nos logs, mas nada chegava ao Discord, nenhuma resposta,
// nada exibido. O diagnóstico em Node funcionava porque socket
// do Node é overlapped. Com FILE_FLAG_OVERLAPPED, leitura e
// escrita concorrentes no mesmo pipe são o uso normal.
#[cfg(windows)]
struct WinPipe {
    handle: isize,
}

#[cfg(windows)]
unsafe impl Send for WinPipe {}
#[cfg(windows)]
unsafe impl Sync for WinPipe {}

#[cfg(windows)]
#[repr(C)]
struct Overlapped {
    internal: usize,
    internal_high: usize,
    offset: u32,
    offset_high: u32,
    event: isize,
}

#[cfg(windows)]
#[link(name = "kernel32")]
extern "system" {
    fn CreateFileW(
        name: *const u16, access: u32, share: u32,
        security: *const u8, disposition: u32, flags: u32,
        template: isize,
    ) -> isize;
    fn ReadFile(
        handle: isize, buffer: *mut u8, to_read: u32,
        read: *mut u32, overlapped: *mut Overlapped,
    ) -> i32;
    fn WriteFile(
        handle: isize, buffer: *const u8, to_write: u32,
        written: *mut u32, overlapped: *mut Overlapped,
    ) -> i32;
    fn GetOverlappedResult(
        handle: isize, overlapped: *const Overlapped,
        transferred: *mut u32, wait: i32,
    ) -> i32;
    fn CreateEventW(
        security: *const u8, manual_reset: i32,
        initial_state: i32, name: *const u16,
    ) -> isize;
    fn WaitForSingleObject(handle: isize, milliseconds: u32) -> u32;
    fn CloseHandle(handle: isize) -> i32;
    fn DuplicateHandle(
        process: isize, source: isize, target_process: isize,
        target: *mut isize, access: u32, inherit: i32, options: u32,
    ) -> i32;
    fn GetCurrentProcess() -> isize;
    fn GetLastError() -> u32;
    fn WaitNamedPipeW(name: *const u16, timeout_ms: u32) -> i32;
}

#[cfg(windows)]
impl WinPipe {
    fn open(path: &str) -> std::io::Result<WinPipe> {
        const GENERIC_READ: u32 = 0x8000_0000;
        const GENERIC_WRITE: u32 = 0x4000_0000;
        const OPEN_EXISTING: u32 = 3;
        const FILE_FLAG_OVERLAPPED: u32 = 0x4000_0000;
        let wide: Vec<u16> = path.encode_utf16().chain([0]).collect();
        let handle = unsafe {
            CreateFileW(
                wide.as_ptr(), GENERIC_READ | GENERIC_WRITE, 0,
                std::ptr::null(), OPEN_EXISTING,
                FILE_FLAG_OVERLAPPED, 0,
            )
        };
        if handle == -1 {
            return Err(std::io::Error::last_os_error());
        }
        Ok(WinPipe { handle })
    }

    fn try_clone(&self) -> std::io::Result<WinPipe> {
        const DUPLICATE_SAME_ACCESS: u32 = 2;
        let mut target: isize = 0;
        let ok = unsafe {
            DuplicateHandle(
                GetCurrentProcess(), self.handle, GetCurrentProcess(),
                &mut target, 0, 0, DUPLICATE_SAME_ACCESS,
            )
        };
        if ok == 0 {
            return Err(std::io::Error::last_os_error());
        }
        Ok(WinPipe { handle: target })
    }

    // Uma operação overlapped completa: dispara, espera o evento
    // e devolve bytes transferidos. ERROR_MORE_DATA (pipe em modo
    // mensagem, buffer menor que a mensagem) devolve o que coube;
    // o resto vem na próxima leitura.
    fn overlapped(
        &self,
        start: impl FnOnce(*mut Overlapped) -> i32,
    ) -> std::io::Result<u32> {
        const ERROR_IO_PENDING: u32 = 997;
        const ERROR_MORE_DATA: u32 = 234;
        const ERROR_BROKEN_PIPE: u32 = 109;
        const ERROR_PIPE_NOT_CONNECTED: u32 = 233;
        let event = unsafe {
            CreateEventW(std::ptr::null(), 1, 0, std::ptr::null())
        };
        if event == 0 {
            return Err(std::io::Error::last_os_error());
        }
        let mut overlapped = Overlapped {
            internal: 0, internal_high: 0, offset: 0,
            offset_high: 0, event,
        };
        let started = start(&mut overlapped);
        let mut transferred: u32 = 0;
        let result = if started != 0
            || unsafe { GetLastError() } == ERROR_IO_PENDING
        {
            unsafe { WaitForSingleObject(event, u32::MAX) };
            let ok = unsafe {
                GetOverlappedResult(
                    self.handle, &overlapped, &mut transferred, 0)
            };
            if ok != 0 {
                Ok(transferred)
            } else {
                match unsafe { GetLastError() } {
                    ERROR_MORE_DATA => Ok(transferred),
                    ERROR_BROKEN_PIPE | ERROR_PIPE_NOT_CONNECTED => Ok(0),
                    code => Err(std::io::Error::from_raw_os_error(code as i32)),
                }
            }
        } else {
            match unsafe { GetLastError() } {
                ERROR_BROKEN_PIPE | ERROR_PIPE_NOT_CONNECTED => Ok(0),
                code => Err(std::io::Error::from_raw_os_error(code as i32)),
            }
        };
        unsafe { CloseHandle(event) };
        result
    }
}

#[cfg(windows)]
impl Read for WinPipe {
    fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
        if buffer.is_empty() {
            return Ok(0);
        }
        let handle = self.handle;
        let ptr = buffer.as_mut_ptr();
        let len = buffer.len() as u32;
        let n = self.overlapped(|overlapped| unsafe {
            ReadFile(handle, ptr, len, std::ptr::null_mut(), overlapped)
        })?;
        Ok(n as usize)
    }
}

#[cfg(windows)]
impl Write for WinPipe {
    fn write(&mut self, buffer: &[u8]) -> std::io::Result<usize> {
        if buffer.is_empty() {
            return Ok(0);
        }
        let handle = self.handle;
        let ptr = buffer.as_ptr();
        let len = buffer.len() as u32;
        let n = self.overlapped(|overlapped| unsafe {
            WriteFile(handle, ptr, len, std::ptr::null_mut(), overlapped)
        })?;
        if n == 0 {
            return Err(std::io::Error::new(
                std::io::ErrorKind::WriteZero, "pipe fechado"));
        }
        Ok(n as usize)
    }

    // Sem FlushFileBuffers: num pipe overlapped a escrita já foi
    // entregue ao Discord quando completa; flush só bloquearia.
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

#[cfg(windows)]
impl Drop for WinPipe {
    fn drop(&mut self) {
        unsafe { CloseHandle(self.handle) };
    }
}

struct State {
    status: &'static str, // disconnected | connecting | connected
    writer: Option<Stream>,
    generation: u64,
    // Última recusa de SET_ACTIVITY pelo Discord. Sem isto, o app
    // mostrava "Conectado" e a presença simplesmente não aparecia.
    presence_error: Option<Value>,
    // Última presença enviada e o desfecho no Discord
    // (enviada/aceita/recusada/limpa), para diagnóstico em Bugs.
    last_presence: Option<Value>,
    // Pipe onde a conexão atual está (0 = cliente principal).
    // Diagnóstico: conectar num pipe 1..9 pode ser outro cliente/
    // conta do Discord, e a presença não aparece no perfil olhado.
    pipe: Option<usize>,
    // Últimos frames recebidos do Discord (op/cmd/evt/nonce/hora),
    // para a captura de Bugs mostrar se a resposta chega.
    last_frames: Vec<Value>,
    // Leitor vivo? Se morrer sem o status cair, a resposta do
    // SET_ACTIVITY nunca é vista e nada é marcado aceito.
    reader_alive: bool,
    reader_note: Option<String>,
}

static STATE: Mutex<State> = Mutex::new(State {
    status: "disconnected",
    writer: None,
    generation: 0,
    presence_error: None,
    last_presence: None,
    pipe: None,
    last_frames: Vec::new(),
    reader_alive: false,
    reader_note: None,
});
static APP: OnceLock<tauri::AppHandle> = OnceLock::new();
static NONCE: AtomicU64 = AtomicU64::new(1);
// Uma tentativa de conexão por vez: a reconexão automática e
// cliques repetidos não empilham tentativas bloqueantes.
static CONNECTING: AtomicBool = AtomicBool::new(false);
// Uma escrita de presença por vez (0 = livre; senão geração+1 da
// conexão dona da escrita): se o Discord parar de ler o pipe, a
// escrita bloqueia na thread dela (spawn_blocking) e as próximas
// são descartadas em vez de empilhar threads presas. Por geração,
// desconectar libera a vaga mesmo com a escrita antiga presa —
// senão a reconexão nunca mais publicaria presença.
static WRITING: AtomicU64 = AtomicU64::new(0);

pub fn set_app_handle(app: tauri::AppHandle) {
    let _ = APP.set(app);
}

fn emit_status(status: &str, error: Option<Value>) {
    if let Some(app) = APP.get() {
        let (presence, pipe, frames, reader_alive, reader_note) = {
            let state = STATE.lock().unwrap();
            (state.last_presence.clone(), state.pipe,
             state.last_frames.clone(), state.reader_alive,
             state.reader_note.clone())
        };
        let _ = app.emit(
            "muux:discord-status",
            json!({
                "status": status,
                "applicationId": APPLICATION_ID,
                "error": error,
                "presence": presence,
                "pipe": pipe,
                "pid": std::process::id(),
                "frames": frames,
                "readerAlive": reader_alive,
                "readerNote": reader_note,
            }),
        );
    }
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

// Resumo exibível da activity (só o que já iria ao perfil).
fn presence_summary(activity: &Option<Value>, result: &str) -> Value {
    match activity {
        Some(value) if !value.is_null() => json!({
            "details": value["details"],
            "state": value["state"],
            "extras": value.get("assets").is_some()
                || value.get("buttons").is_some(),
            "result": result,
            "at": now_ms(),
        }),
        _ => json!({ "details": null, "state": null,
                      "extras": false, "result": "limpa",
                      "at": now_ms() }),
    }
}

fn set_status(status: &'static str, error: Option<Value>) {
    {
        let mut state = STATE.lock().unwrap();
        state.status = status;
        if status != "connected" {
            state.presence_error = None;
        }
    }
    emit_status(status, error);
}

// Classifica a resposta de um SET_ACTIVITY: sucesso (evt nulo com
// data) limpa o erro guardado; evt ERROR vira erro visível, com o
// código e a mensagem que o Discord devolveu.
fn presence_outcome(payload: &Value) -> Option<Result<(), Value>> {
    if payload["evt"] == "ERROR" {
        let data = &payload["data"];
        return Some(Err(json!({
            "code": "DISCORD_ACTIVITY_REJECTED",
            "discordCode": data["code"],
            "message": data["message"].as_str()
                .unwrap_or("Discord recusou a presença"),
        })));
    }
    if payload["cmd"] == "SET_ACTIVITY" && payload["evt"].is_null() {
        return Some(Ok(()));
    }
    None
}

fn note_presence_outcome(generation: u64, nonce: &Value, outcome: Result<(), Value>) {
    let (status, error) = {
        let mut state = STATE.lock().unwrap();
        if state.generation != generation || state.status != "connected" {
            return;
        }
        // Só a resposta do último envio conta: resposta atrasada de
        // um SET_ACTIVITY anterior não pode marcar a presença atual
        // como aceita/recusada.
        let pending = state.last_presence.as_ref()
            .and_then(|presence| presence.get("nonce"));
        if pending != Some(nonce) {
            return;
        }
        match outcome {
            Ok(()) => {
                state.presence_error = None;
                if let Some(presence) = state.last_presence.as_mut() {
                    if presence["result"] != "limpa" {
                        presence["result"] = json!("aceita");
                        presence["at"] = json!(now_ms());
                    }
                }
            }
            Err(error) => {
                state.presence_error = Some(error);
                if let Some(presence) = state.last_presence.as_mut() {
                    presence["result"] = json!("recusada");
                    presence["at"] = json!(now_ms());
                }
            }
        }
        (state.status, state.presence_error.clone())
    };
    emit_status(status, error);
}

// Registra um frame recebido (só op/cmd/evt/nonce/hora — nada de
// dados pessoais) para diagnóstico em Bugs/status.
fn note_frame(generation: u64, op: i32, payload: &Value) {
    let mut state = STATE.lock().unwrap();
    if state.generation != generation {
        return;
    }
    state.last_frames.push(json!({
        "op": op,
        "cmd": payload["cmd"],
        "evt": payload["evt"],
        "nonce": payload["nonce"],
        "at": now_ms(),
    }));
    let excess = state.last_frames.len().saturating_sub(8);
    if excess > 0 {
        state.last_frames.drain(..excess);
    }
}

fn note_reader(generation: u64, alive: bool, note: Option<String>) {
    let mut state = STATE.lock().unwrap();
    if state.generation != generation {
        return;
    }
    state.reader_alive = alive;
    if note.is_some() {
        state.reader_note = note;
    }
}

pub fn status_value() -> Value {
    let state = STATE.lock().unwrap();
    json!({
        "status": state.status,
        "applicationId": APPLICATION_ID,
        "error": state.presence_error.clone(),
        "presence": state.last_presence.clone(),
        "pipe": state.pipe,
        "pid": std::process::id(),
        "frames": state.last_frames.clone(),
        "readerAlive": state.reader_alive,
        "readerNote": state.reader_note.clone(),
    })
}

fn encode_frame(op: i32, payload: &Value) -> Vec<u8> {
    let body = payload.to_string().into_bytes();
    let mut out = Vec::with_capacity(8 + body.len());
    out.extend_from_slice(&op.to_le_bytes());
    out.extend_from_slice(&(body.len() as i32).to_le_bytes());
    out.extend_from_slice(&body);
    out
}

fn pipe_paths() -> Vec<String> {
    (0..10)
        .map(|i| {
            #[cfg(windows)]
            {
                format!(r"\\.\pipe\discord-ipc-{i}")
            }
            #[cfg(not(windows))]
            {
                let base = std::env::var("XDG_RUNTIME_DIR")
                    .or_else(|_| std::env::var("TMPDIR"))
                    .unwrap_or_else(|_| "/tmp".into());
                format!("{base}/discord-ipc-{i}")
            }
        })
        .collect()
}

fn open_pipe(path: &str, wait_ms: u32) -> std::io::Result<Stream> {
    #[cfg(windows)]
    {
        // Abrir named pipe com todas as instâncias ocupadas bloqueia
        // sem prazo no std. WaitNamedPipe limita a espera: pipe
        // inexistente ou ocupado responde rápido em vez de travar.
        let wide: Vec<u16> = path.encode_utf16().chain([0]).collect();
        let available = unsafe { WaitNamedPipeW(wide.as_ptr(), wait_ms) } != 0;
        if !available {
            return Err(std::io::Error::last_os_error());
        }
        WinPipe::open(path)
    }
    #[cfg(not(windows))]
    {
        let _ = wait_ms;
        std::os::unix::net::UnixStream::connect(path)
    }
}

fn clone_stream(stream: &Stream) -> std::io::Result<Stream> {
    #[cfg(windows)]
    {
        stream.try_clone()
    }
    #[cfg(not(windows))]
    {
        stream.try_clone()
    }
}

fn set_read_timeout(stream: &Stream, timeout: Option<Duration>) {
    #[cfg(not(windows))]
    {
        let _ = stream.set_read_timeout(timeout);
    }
    #[cfg(windows)]
    {
        // Named pipe do Windows não tem timeout de leitura no std;
        // a espera pelo READY é limitada pelo canal com prazo.
        let _ = (stream, timeout);
    }
}

// Escrita com prazo: write_all num pipe que o outro lado parou de
// ler bloqueia sem limite. No handshake isso prendia CONNECTING
// para sempre — pill em "Conectando…" e nenhuma nova tentativa.
fn write_frame_timeout(stream: &Stream, frame: Vec<u8>, wait: Duration) -> bool {
    let Ok(mut writer) = clone_stream(stream) else { return false };
    let (tx, rx) = mpsc::channel::<bool>();
    std::thread::spawn(move || {
        let ok = writer.write_all(&frame).and_then(|_| writer.flush()).is_ok();
        let _ = tx.send(ok);
    });
    rx.recv_timeout(wait).unwrap_or(false)
}

// Extrai os frames completos do buffer (header de 8 bytes +
// JSON). Frames coalescidos num chunk só e frame partido entre
// chunks são o normal no pipe: o que sobra fica no buffer.
fn drain_frames(buffer: &mut Vec<u8>) -> Vec<(i32, Value)> {
    let mut frames = Vec::new();
    loop {
        if buffer.len() < 8 {
            break;
        }
        let op = i32::from_le_bytes(buffer[0..4].try_into().unwrap());
        let length = i32::from_le_bytes(buffer[4..8].try_into().unwrap());
        if length < 0 || length > MAX_FRAME_BYTES {
            buffer.clear();
            break;
        }
        if buffer.len() < 8 + length as usize {
            break;
        }
        let raw: Vec<u8> = buffer.drain(..8 + length as usize).skip(8).collect();
        let payload: Value =
            serde_json::from_slice(&raw).unwrap_or(Value::Null);
        frames.push((op, payload));
    }
    frames
}

// Lê frames até o socket cair. READY/ERROR/CLOSE são reportados
// pelo canal durante o handshake; depois, queda vira status.
// Todo frame recebido fica registrado (op/cmd/evt/nonce) e a
// morte do leitor também — sem isto, "resposta não chega" e
// "resposta chega e não é reconhecida" eram indistinguíveis.
fn reader_loop(
    mut reader: Stream,
    generation: u64,
    ready_tx: mpsc::Sender<Result<(), String>>,
) {
    note_reader(generation, true, None);
    let mut buffer: Vec<u8> = Vec::new();
    let mut chunk = [0u8; 8192];
    let mut ready_sent = false;
    let mut death = "conexão encerrada pelo Discord".to_string();
    'outer: loop {
        match reader.read(&mut chunk) {
            Ok(0) => break,
            Err(error) => {
                death = format!("leitura do pipe falhou: {error}");
                break;
            }
            Ok(n) => buffer.extend_from_slice(&chunk[..n]),
        }
        for (op, payload) in drain_frames(&mut buffer) {
            note_frame(generation, op, &payload);
            if op == OP_CLOSE {
                let message = payload["message"]
                    .as_str()
                    .unwrap_or("Discord recusou a conexão")
                    .to_string();
                if !ready_sent {
                    ready_sent = true;
                    let _ = ready_tx.send(Err(format!("REJECTED:{message}")));
                }
                death = format!("Discord fechou a conexão: {message}");
                mark_disconnected(generation, Some(message));
                break 'outer;
            }
            if op == OP_FRAME && payload["evt"] == "READY" && !ready_sent {
                ready_sent = true;
                let _ = ready_tx.send(Ok(()));
            }
            // Resposta do SET_ACTIVITY: sucesso limpa o erro
            // guardado; ERROR (payload recusado) vira status
            // visível em vez de sumir em silêncio.
            if op == OP_FRAME {
                if let Some(outcome) = presence_outcome(&payload) {
                    note_presence_outcome(generation, &payload["nonce"], outcome);
                }
            }
        }
    }
    note_reader(generation, false, Some(death));
    if !ready_sent {
        let _ = ready_tx.send(Err("CLOSED".into()));
    }
    mark_disconnected(generation, None);
}

fn mark_disconnected(generation: u64, message: Option<String>) {
    let was_active = {
        let mut state = STATE.lock().unwrap();
        if state.generation != generation {
            return; // socket antigo, já substituído
        }
        let was = state.status != "disconnected";
        state.status = "disconnected";
        state.writer = None;
        state.pipe = None;
        state.presence_error = None;
        state.reader_alive = false;
        was
    };
    if was_active {
        emit_status(
            "disconnected",
            message.map(|m| json!({ "code": "DISCORD_CLOSED", "message": m })),
        );
    }
}

pub fn connect() -> Value {
    if CONNECTING
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return json!({
            "ok": false, "status": "connecting",
            "applicationId": APPLICATION_ID, "error": null,
        });
    }
    let result = connect_inner();
    CONNECTING.store(false, Ordering::SeqCst);
    result
}

fn connect_inner() -> Value {
    {
        let state = STATE.lock().unwrap();
        if state.status == "connected" && state.writer.is_some() {
            return json!({
                "ok": true, "status": "connected",
                "applicationId": APPLICATION_ID, "error": null,
                "pipe": state.pipe,
            });
        }
    }
    disconnect_inner();
    set_status("connecting", None);

    let mut saw_pipe = false;
    // Prazo total da tentativa, não por pipe: 10 pipes sem READY
    // não podem somar dezenas de segundos de espera.
    let deadline = Instant::now() + Duration::from_secs(4);
    for (index, path) in pipe_paths().into_iter().enumerate() {
        if Instant::now() >= deadline {
            break;
        }
        // Pipe 0 é o cliente principal (o diagnóstico que exibiu
        // usou ele): espera mais por uma instância livre antes de
        // desistir dele — 250ms pulava para pipes 1..9 ou declarava
        // "não encontrado" com o Discord aberto e ocupado.
        let wait_ms = if index == 0 { 1500 } else { 250 };
        let stream = match open_pipe(&path, wait_ms) {
            Ok(s) => s,
            Err(_) => continue, // pipe inexistente: Discord fechado aqui
        };
        saw_pipe = true;
        let handshake = encode_frame(
            OP_HANDSHAKE,
            &json!({ "v": 1, "client_id": APPLICATION_ID }),
        );
        if !write_frame_timeout(&stream, handshake, Duration::from_millis(700)) {
            continue;
        }
        let generation = {
            let mut state = STATE.lock().unwrap();
            state.generation += 1;
            state.generation
        };
        let reader = match clone_stream(&stream) {
            Ok(r) => r,
            Err(_) => continue,
        };
        set_read_timeout(&reader, None);
        let (tx, rx) = mpsc::channel::<Result<(), String>>();
        std::thread::spawn(move || reader_loop(reader, generation, tx));
        let wait = deadline.saturating_duration_since(Instant::now());
        match rx.recv_timeout(wait.min(Duration::from_secs(3))) {
            Ok(Ok(())) => {
                {
                    let mut state = STATE.lock().unwrap();
                    state.writer = Some(stream);
                    state.pipe = Some(index);
                    state.status = "connected";
                }
                emit_status("connected", None);
                return json!({
                    "ok": true, "status": "connected",
                    "applicationId": APPLICATION_ID, "error": null,
                    "pipe": index,
                });
            }
            Ok(Err(reason)) if reason.starts_with("REJECTED:") => {
                let message = reason.trim_start_matches("REJECTED:").to_string();
                set_status(
                    "disconnected",
                    Some(json!({ "code": "DISCORD_REJECTED", "message": message })),
                );
                return json!({
                    "ok": false, "status": "disconnected",
                    "applicationId": APPLICATION_ID,
                    "code": "DISCORD_REJECTED", "message": message,
                    "error": { "code": "DISCORD_REJECTED", "message": message },
                });
            }
            _ => {
                // Sem READY neste pipe: tenta o próximo. A thread
                // leitora morre quando o socket fecha.
                drop(stream);
                continue;
            }
        }
    }

    let (code, message) = if saw_pipe {
        ("DISCORD_NOT_READY", "Discord não confirmou a conexão")
    } else {
        ("DISCORD_NOT_RUNNING", "Discord não está aberto")
    };
    set_status(
        "disconnected",
        Some(json!({ "code": code, "message": message })),
    );
    json!({
        "ok": false, "status": "disconnected",
        "applicationId": APPLICATION_ID,
        "code": code, "message": message,
        "error": { "code": code, "message": message },
    })
}

pub fn set_activity(activity: Option<Value>) -> Value {
    // NUNCA segurar o lock de STATE durante a escrita no pipe: se o
    // Discord parar de ler, write_all bloqueia sem prazo e, com o
    // lock preso, status_value() (consulta a cada 15s) trava junto
    // — era isso que congelava a janela já ao abrir, mesmo com os
    // comandos assíncronos. Clona o stream sob o lock, solta o lock
    // e só então escreve, nesta thread bloqueante.
    let generation = { STATE.lock().unwrap().generation };
    if WRITING
        .compare_exchange(0, generation + 1, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        // Nunca fingir que enviou: escrita anterior ainda presa no
        // pipe. O frontend mostra no diagnóstico e tenta de novo.
        return json!({
            "ok": false, "status": "connected",
            "applicationId": APPLICATION_ID,
            "code": "DISCORD_WRITE_BUSY",
            "message": "escrita anterior ainda em andamento",
            "error": { "code": "DISCORD_WRITE_BUSY",
                       "message": "escrita anterior ainda em andamento" },
        });
    }
    let result = set_activity_inner(activity);
    // Só libera a própria vaga: se desconectou/reconectou no meio,
    // a vaga atual pode ser de outra conexão.
    let _ = WRITING.compare_exchange(
        generation + 1, 0, Ordering::SeqCst, Ordering::SeqCst);
    result
}

fn set_activity_inner(activity: Option<Value>) -> Value {
    let (mut writer, generation) = {
        let state = STATE.lock().unwrap();
        if state.status != "connected" || state.writer.is_none() {
            return json!({
                "ok": false, "status": state.status,
                "applicationId": APPLICATION_ID,
                "code": "DISCORD_NOT_CONNECTED",
                "message": "Discord não conectado",
                "error": { "code": "DISCORD_NOT_CONNECTED",
                           "message": "Discord não conectado" },
            });
        }
        match state.writer.as_ref().unwrap().try_clone() {
            Ok(clone) => (clone, state.generation),
            Err(e) => {
                return json!({
                    "ok": false, "status": state.status,
                    "applicationId": APPLICATION_ID,
                    "code": "DISCORD_CLOSED", "message": e.to_string(),
                    "error": { "code": "DISCORD_CLOSED",
                               "message": e.to_string() },
                });
            }
        }
    };
    let nonce = format!("muux-{}", NONCE.fetch_add(1, Ordering::Relaxed));
    let mut summary = presence_summary(&activity, "enviada");
    summary["nonce"] = json!(nonce);
    // Registrar ANTES de escrever: a resposta do Discord pode
    // chegar antes de write_all retornar, e o reader marcava a
    // presença anterior como aceita — depois esta sobrescrevia
    // com "enviada" e o "aceitou" nunca aparecia (ciclo de
    // republicação a cada poucos segundos, sem exibição estável).
    {
        let mut state = STATE.lock().unwrap();
        if state.generation == generation {
            state.last_presence = Some(summary);
        }
    }
    let frame = encode_frame(
        OP_FRAME,
        &json!({
            "cmd": "SET_ACTIVITY",
            "args": { "pid": std::process::id(), "activity": activity },
            "nonce": nonce,
        }),
    );
    match writer.write_all(&frame).and_then(|_| writer.flush()) {
        Ok(()) => {
            json!({
            "ok": true, "status": "connected",
            "applicationId": APPLICATION_ID, "error": null,
            })
        }
        Err(e) => {
            // Só derruba o estado se ainda for a mesma conexão.
            let still_current = {
                let mut state = STATE.lock().unwrap();
                if state.generation == generation {
                    state.status = "disconnected";
                    state.writer = None;
                    state.pipe = None;
                    state.presence_error = None;
                    true
                } else {
                    false
                }
            };
            if still_current {
                emit_status(
                    "disconnected",
                    Some(json!({ "code": "DISCORD_CLOSED",
                                 "message": e.to_string() })),
                );
            }
            json!({
                "ok": false, "status": "disconnected",
                "applicationId": APPLICATION_ID,
                "code": "DISCORD_CLOSED", "message": e.to_string(),
                "error": { "code": "DISCORD_CLOSED", "message": e.to_string() },
            })
        }
    }
}

fn disconnect_inner() {
    let (writer, generation) = {
        let mut state = STATE.lock().unwrap();
        let generation = state.generation;
        state.generation += 1; // invalida a thread leitora antiga
        state.status = "disconnected";
        state.pipe = None;
        state.presence_error = None;
        state.last_presence = None;
        (state.writer.take(), generation)
    };
    // Libera a vaga de escrita desta conexão mesmo se uma escrita
    // antiga estiver presa num pipe que o Discord parou de ler.
    let _ = WRITING.compare_exchange(
        generation + 1, 0, Ordering::SeqCst, Ordering::SeqCst);
    if let Some(mut stream) = writer {
        let clear = encode_frame(
            OP_FRAME,
            &json!({
                "cmd": "SET_ACTIVITY",
                "args": { "pid": std::process::id(), "activity": null },
                "nonce": format!("muux-{}", NONCE.fetch_add(1, Ordering::Relaxed)),
            }),
        );
        // Limpar a presença não pode travar desconectar/reconectar:
        // se o Discord parou de ler o pipe, write_all bloqueia sem
        // prazo. Escreve numa thread e espera no máximo 300ms —
        // no caminho normal a limpeza sai na hora e na ordem; se
        // travar, segue em frente (fechar a conexão também limpa).
        #[cfg(not(windows))]
        let shutdown_handle = stream.try_clone().ok();
        let (tx, rx) = mpsc::channel::<()>();
        std::thread::spawn(move || {
            let _ = stream.write_all(&clear);
            let _ = stream.flush();
            let _ = tx.send(());
        });
        let _ = rx.recv_timeout(Duration::from_millis(300));
        // Fecha a conexão de verdade (a thread leitora segura um
        // clone do socket; sem shutdown ela e a conexão vazam).
        #[cfg(not(windows))]
        if let Some(socket) = shutdown_handle {
            let _ = socket.shutdown(std::net::Shutdown::Both);
        }
    }
}

pub fn disconnect() -> Value {
    disconnect_inner();
    emit_status("disconnected", None);
    json!({
        "ok": true, "status": "disconnected",
        "applicationId": APPLICATION_ID, "error": null,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frame_header_little_endian() {
        let frame = encode_frame(0, &json!({ "v": 1, "client_id": "123" }));
        assert_eq!(&frame[0..4], &0i32.to_le_bytes());
        let length = i32::from_le_bytes(frame[4..8].try_into().unwrap());
        assert_eq!(length as usize, frame.len() - 8);
        let payload: Value = serde_json::from_slice(&frame[8..]).unwrap();
        assert_eq!(payload["client_id"], "123");
    }

    #[test]
    fn erro_do_discord_vira_erro_visivel() {
        let payload = json!({
            "cmd": "SET_ACTIVITY", "evt": "ERROR",
            "data": { "code": 4000, "message": "invalid activity" },
            "nonce": "muux-1",
        });
        let outcome = presence_outcome(&payload).unwrap().unwrap_err();
        assert_eq!(outcome["code"], "DISCORD_ACTIVITY_REJECTED");
        assert_eq!(outcome["discordCode"], 4000);
        assert_eq!(outcome["message"], "invalid activity");
    }

    #[test]
    fn sucesso_do_set_activity_limpa_o_erro() {
        let payload = json!({
            "cmd": "SET_ACTIVITY", "evt": null,
            "data": { "name": "Muux", "type": 2 }, "nonce": "muux-2",
        });
        assert!(presence_outcome(&payload).unwrap().is_ok());
        // READY e outros eventos não são resposta de presença.
        assert!(presence_outcome(&json!({ "evt": "READY" })).is_none());
    }

    #[test]
    fn frames_coalescidos_e_partidos() {
        // READY e a resposta do SET_ACTIVITY no mesmo chunk, e a
        // resposta partida em dois chunks: os dois têm de sair.
        let ready = encode_frame(1, &json!({
            "cmd": "DISPATCH", "evt": "READY", "nonce": null,
        }));
        let resposta = encode_frame(1, &json!({
            "cmd": "SET_ACTIVITY", "evt": null,
            "data": { "name": "Muux", "type": 2,
                      "details": "Pós (Ao Vivo)",
                      "state": "Felipe e Rodrigo" },
            "nonce": "muux-7",
        }));
        let mut buffer = ready.clone();
        buffer.extend_from_slice(&resposta);
        let frames = drain_frames(&mut buffer);
        assert_eq!(frames.len(), 2);
        assert_eq!(frames[0].1["evt"], "READY");
        assert_eq!(frames[1].1["nonce"], "muux-7");
        assert!(presence_outcome(&frames[1].1).unwrap().is_ok());
        assert!(buffer.is_empty());

        let mut buffer = resposta[..10].to_vec();
        assert!(drain_frames(&mut buffer).is_empty());
        buffer.extend_from_slice(&resposta[10..]);
        let frames = drain_frames(&mut buffer);
        assert_eq!(frames.len(), 1);
        assert_eq!(frames[0].1["cmd"], "SET_ACTIVITY");
    }

    #[test]
    fn pipe_paths_discord_ipc_0_a_9() {
        let paths = pipe_paths();
        assert_eq!(paths.len(), 10);
        assert!(paths[0].contains("discord-ipc-0"));
        assert!(paths[9].contains("discord-ipc-9"));
    }
}
