// Ponte nativa do aplicativo de PC.
// Injetada pelo Rust antes de qualquer script da página
// (initialization_script), então app/ não muda nada: ele continua
// enxergando window.muuxDesktop com os mesmos métodos e formatos.
//
// O frontend é servido em http://localhost:47821, que para o Tauri é
// origem REMOTA: window.__TAURI__ pode não existir (só
// __TAURI_INTERNALS__, e mesmo assim sujeito a ACL). Por isso esta
// ponte nunca pode lançar erro na injeção — se lançar, muuxDesktop
// nunca é definido e o app cai no fetch direto, bloqueado por CORS,
// sem carregar conteúdo nenhum. Reserva: os mesmos comandos via
// POST /__muux/<comando> no servidor loopback que serve a página.
(() => {
  const ipcInvoke = () => {
    const core = window.__TAURI__?.core;
    if (core?.invoke) return (cmd, args) => core.invoke(cmd, args);
    const internals = window.__TAURI_INTERNALS__;
    if (internals?.invoke) return (cmd, args) => internals.invoke(cmd, args);
    return null;
  };

  const httpInvoke = async (cmd, args) => {
    const resp = await fetch(`/__muux/${cmd}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(args ?? {}),
    });
    const data = await resp.json().catch(() => null);
    if (!resp.ok) {
      throw new Error(data?.error || `HTTP ${resp.status}`);
    }
    return data;
  };

  // Diagnóstico do caminho Discord: qual transporte respondeu
  // (IPC direto ou reserva HTTP) e o erro do IPC, se houve. A
  // seção Discord das Configurações mostra isso — sem registrar,
  // uma recusa de ACL sumia e ninguém sabia por onde foi.
  const noteTransport = (cmd, via, error) => {
    if (!cmd.startsWith("discord_")) return;
    window.muuxDesktop.__discordTransport = {
      cmd, via, at: Date.now(),
      error: error ? String(error?.message || error) : "",
    };
  };

  const invoke = async (cmd, args) => {
    const ipc = ipcInvoke();
    if (ipc) {
      try {
        const result = await ipc(cmd, args);
        noteTransport(cmd, "ipc");
        return result;
      } catch (error) {
        // ACL/IPC recusou (origem remota): cai para o loopback,
        // mas o erro fica registrado para o diagnóstico.
        noteTransport(cmd, "http", error);
      }
    } else {
      noteTransport(cmd, "http");
    }
    return httpInvoke(cmd, args);
  };

  const statusListeners = new Set();
  try {
    window.__TAURI__?.event
      ?.listen("muux:discord-status", (event) => {
        for (const cb of statusListeners) {
          try { cb(event.payload); } catch { /* ouvinte quebrado */ }
        }
      })
      ?.catch?.(() => {});
  } catch { /* sem eventos nesta origem; status segue por consulta */ }

  window.muuxDesktop = {
    innertube: (endpoint, payload) => invoke("innertube", { endpoint, payload }),
    discordConnect: () => invoke("discord_connect"),
    discordSetActivity: (activity) =>
      invoke("discord_activity", { activity: activity ?? null }),
    discordDisconnect: () => invoke("discord_disconnect"),
    discordStatus: () => invoke("discord_status"),
    importLogin: (provider) => invoke("import_login", { provider }),
    importLogout: (provider) => invoke("import_logout", { provider }),
    importFetch: (request) => invoke("import_fetch", { request }),
    downloadAudio: (url, range) => invoke("download_audio", { url, range }),
    listenHostStart: () => invoke("listen_host_start"),
    listenHostStop: () => invoke("listen_host_stop"),
    updateCheck: () => invoke("update_check"),
    updateDownloadInstall: (payload) =>
      invoke("update_download_install", { payload }),
    updateCleanup: () => invoke("update_cleanup"),
    __discordTransport: null,
    onDiscordStatus: (callback) => {
      if (typeof callback !== "function") return () => {};
      statusListeners.add(callback);
      return () => statusListeners.delete(callback);
    },
  };
})();
