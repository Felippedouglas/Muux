package com.felippedouglas.muux.login;

import android.app.Dialog;
import android.os.Handler;
import android.os.Looper;
import android.view.ViewGroup;
import android.view.Window;
import android.webkit.CookieManager;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.util.HashMap;
import java.util.Map;

/**
 * Login Spotify/YouTube na página oficial, dentro de uma WebView do
 * próprio app (como o Metrolist). A sessão (cookie) é lida do
 * CookieManager do aparelho e devolvida uma única vez para a
 * interface guardar localmente; nada é registrado em log. Sair
 * apaga os cookies do serviço.
 */
@CapacitorPlugin(name = "MuuxLogin")
public class MuuxLoginPlugin extends Plugin {

    private static MuuxLoginPlugin instance;
    private Dialog dialog;
    private Handler handler;
    private Runnable poll;

    private static String loginUrl(String provider) {
        if ("spotify".equals(provider)) {
            return "https://accounts.spotify.com/login?continue=https%3A%2F%2Fopen.spotify.com%2F";
        }
        return "https://accounts.google.com/ServiceLogin?service=youtube"
                + "&continue=https%3A%2F%2Fmusic.youtube.com%2F";
    }

    private static String[] cookieUrls(String provider) {
        if ("spotify".equals(provider)) {
            return new String[]{"https://open.spotify.com", "https://accounts.spotify.com"};
        }
        return new String[]{"https://music.youtube.com", "https://www.youtube.com",
                "https://accounts.google.com"};
    }

    private Map<String, String> readCookies(String provider) {
        Map<String, String> cookies = new HashMap<>();
        CookieManager manager = CookieManager.getInstance();
        for (String url : cookieUrls(provider)) {
            String header = manager.getCookie(url);
            if (header == null) continue;
            for (String part : header.split(";")) {
                int eq = part.indexOf('=');
                if (eq > 0) {
                    cookies.put(part.substring(0, eq).trim(), part.substring(eq + 1).trim());
                }
            }
        }
        if ("spotify".equals(provider)) {
            cookies.keySet().retainAll(java.util.Arrays.asList("sp_dc", "sp_key", "sp_t"));
        }
        return cookies;
    }

    private boolean ready(String provider, Map<String, String> cookies) {
        if ("spotify".equals(provider)) {
            return cookies.containsKey("sp_dc") && !cookies.get("sp_dc").isEmpty();
        }
        boolean sapisid = cookies.containsKey("SAPISID")
                || cookies.containsKey("__Secure-3PAPISID");
        return sapisid && cookies.containsKey("LOGIN_INFO");
    }

    private String cookieHeader(Map<String, String> cookies) {
        StringBuilder sb = new StringBuilder();
        for (Map.Entry<String, String> entry : cookies.entrySet()) {
            if (sb.length() > 0) sb.append("; ");
            sb.append(entry.getKey()).append("=").append(entry.getValue());
        }
        return sb.toString();
    }


    // Janela de login respeitando a barra de status do aparelho:
    // tema sem fullscreen, conteúdo abaixo da barra de notificações
    // e botão fechar visível (antes cobria até a barra do sistema).
    private Dialog loginDialog(WebView webView, String title) {
        Dialog dialog = new Dialog(getActivity(),
                android.R.style.Theme_Black_NoTitleBar);
        dialog.requestWindowFeature(Window.FEATURE_NO_TITLE);
        android.widget.LinearLayout root = new android.widget.LinearLayout(getActivity());
        root.setOrientation(android.widget.LinearLayout.VERTICAL);
        root.setBackgroundColor(0xFF000000);
        android.widget.LinearLayout bar = new android.widget.LinearLayout(getActivity());
        bar.setOrientation(android.widget.LinearLayout.HORIZONTAL);
        bar.setGravity(android.view.Gravity.CENTER_VERTICAL);
        int pad = (int) (16 * getActivity().getResources().getDisplayMetrics().density);
        bar.setPadding(pad, pad / 2, pad / 2, pad / 2);
        android.widget.TextView label = new android.widget.TextView(getActivity());
        label.setText(title);
        label.setTextColor(0xFFFFFFFF);
        label.setTextSize(17);
        label.setLayoutParams(new android.widget.LinearLayout.LayoutParams(
                0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        android.widget.Button close = new android.widget.Button(getActivity());
        close.setText("✕");
        close.setTextColor(0xFFFFFFFF);
        close.setBackgroundColor(0x00000000);
        close.setOnClickListener(v -> dialog.dismiss());
        bar.addView(label);
        bar.addView(close);
        root.addView(bar);
        webView.setLayoutParams(new android.widget.LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, 0, 1));
        root.addView(webView);
        dialog.setContentView(root);
        Window window = dialog.getWindow();
        if (window != null) {
            window.setLayout(ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.MATCH_PARENT);
            // Não desenhar atrás das barras do sistema.
            window.setFlags(0, android.view.WindowManager.LayoutParams
                    .FLAG_LAYOUT_NO_LIMITS);
            window.clearFlags(android.view.WindowManager.LayoutParams
                    .FLAG_FULLSCREEN);
        }
        return dialog;
    }

    private static String unquoteJs(String value) {
        if (value == null) return "";
        try {
            Object parsed = new org.json.JSONTokener(value).nextValue();
            return parsed instanceof String ? (String) parsed : "";
        } catch (Exception e) {
            return "";
        }
    }

    @PluginMethod
    public void login(PluginCall call) {
        String provider = call.getString("provider", "");
        if (!"spotify".equals(provider) && !"youtube".equals(provider)) {
            call.reject("Serviço desconhecido.");
            return;
        }
        Map<String, String> existing = readCookies(provider);
        if (ready(provider, existing)) {
            JSObject result = new JSObject();
            result.put("cookie", cookieHeader(existing));
            call.resolve(result);
            return;
        }
        getActivity().runOnUiThread(() -> {
            WebView webView = new WebView(getActivity());
            WebSettings settings = webView.getSettings();
            settings.setJavaScriptEnabled(true);
            settings.setDomStorageEnabled(true);
            // O Google recusa login em WebView com UA padrão
            // ("disallowed_useragent"); UA de navegador desktop é o
            // caminho usado pelos clientes alternativos.
            settings.setUserAgentString(
                    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
                            + "(KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36");
            CookieManager.getInstance().setAcceptCookie(true);
            CookieManager.getInstance().setAcceptThirdPartyCookies(webView, true);
            webView.setWebViewClient(new WebViewClient());
            dialog = loginDialog(webView,
                    "spotify".equals(provider) ? "Entrar no Spotify" : "Entrar no YouTube");
            dialog.setOnDismissListener(d -> {
                if (handler != null && poll != null) handler.removeCallbacks(poll);
                call.reject("Login cancelado.");
            });
            dialog.show();
            webView.loadUrl(loginUrl(provider));

            handler = new Handler(Looper.getMainLooper());
            poll = new Runnable() {
                @Override
                public void run() {
                    Map<String, String> cookies = readCookies(provider);
                    if (ready(provider, cookies)) {
                        JSObject result = new JSObject();
                        result.put("cookie", cookieHeader(cookies));
                        dialog.setOnDismissListener(null);
                        dialog.dismiss();
                        call.resolve(result);
                        return;
                    }
                    handler.postDelayed(this, 1000);
                }
            };
            handler.postDelayed(poll, 1000);
        });
    }

    @PluginMethod
    public void logout(PluginCall call) {
        String provider = call.getString("provider", "");
        CookieManager manager = CookieManager.getInstance();
        for (String url : cookieUrls(provider)) {
            String header = manager.getCookie(url);
            if (header == null) continue;
            for (String part : header.split(";")) {
                int eq = part.indexOf('=');
                if (eq > 0) {
                    String name = part.substring(0, eq).trim();
                    manager.setCookie(url, name + "=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/");
                }
            }
        }
        manager.flush();
        call.resolve();
    }

    // ---------- Segundo plano: MediaSession + notificação ----------
    // A interface manda o estado da faixa; o serviço em primeiro
    // plano mantém o áudio vivo com tela desligada/fora do app e
    // mostra os controles no visualizador do aparelho. Os toques
    // de lá voltam como evento "mediaAction" para a interface.
    @Override
    public void load() { instance = this; }

    static void dispatchMediaAction(String action, double positionSeconds) {
        MuuxLoginPlugin plugin = instance;
        if (plugin == null) return;
        JSObject data = new JSObject();
        data.put("action", action);
        if (positionSeconds >= 0) data.put("position", positionSeconds);
        plugin.notifyListeners("mediaAction", data);
    }

    @PluginMethod
    public void mediaUpdate(PluginCall call) {
        instance = this;
        String title = call.getString("title", "");
        if (title == null || title.isEmpty()) {
            MuuxMediaService.stop(getContext());
            call.resolve();
            return;
        }
        // Android 13+: sem permissão de notificação o visualizador
        // de mídia não aparece; pede uma vez, ao tocar a 1ª música.
        if (android.os.Build.VERSION.SDK_INT >= 33 && getActivity() != null
                && getContext().checkSelfPermission(
                        "android.permission.POST_NOTIFICATIONS")
                        != android.content.pm.PackageManager.PERMISSION_GRANTED) {
            androidx.core.app.ActivityCompat.requestPermissions(getActivity(),
                    new String[]{"android.permission.POST_NOTIFICATIONS"}, 7711);
        }
        MuuxMediaService.update(getContext(), title,
                call.getString("artist", ""), call.getString("album", ""),
                call.getString("artwork", ""), call.getString("nextArtwork", ""),
                Boolean.TRUE.equals(call.getBoolean("playing", false)),
                call.getDouble("position", 0.0), call.getDouble("duration", 0.0));
        call.resolve();
    }

    // ---------- Economia de dados: tipo real da rede ----------
    // O WebView nem sempre informa navigator.connection.type;
    // aqui o Android diz se é Wi-Fi, dados móveis ou ethernet e
    // se a rede é medida (metered).
    @PluginMethod
    public void networkType(PluginCall call) {
        JSObject result = new JSObject();
        try {
            android.net.ConnectivityManager cm = (android.net.ConnectivityManager)
                    getContext().getSystemService(android.content.Context.CONNECTIVITY_SERVICE);
            android.net.Network network = cm != null ? cm.getActiveNetwork() : null;
            android.net.NetworkCapabilities caps =
                    network != null ? cm.getNetworkCapabilities(network) : null;
            if (caps == null) {
                result.put("connected", false);
                result.put("type", "none");
                result.put("metered", false);
            } else {
                String type = "unknown";
                if (caps.hasTransport(android.net.NetworkCapabilities.TRANSPORT_WIFI)) {
                    type = "wifi";
                } else if (caps.hasTransport(android.net.NetworkCapabilities.TRANSPORT_CELLULAR)) {
                    type = "cellular";
                } else if (caps.hasTransport(android.net.NetworkCapabilities.TRANSPORT_ETHERNET)) {
                    type = "ethernet";
                }
                result.put("connected", true);
                result.put("type", type);
                result.put("metered", !caps.hasCapability(
                        android.net.NetworkCapabilities.NET_CAPABILITY_NOT_METERED));
            }
        } catch (Exception e) {
            result.put("connected", true);
            result.put("type", "unknown");
            result.put("metered", false);
        }
        call.resolve(result);
    }

    // ---------- Dados e cache: espaço livre do aparelho ----------
    // StatFs do volume onde o app guarda os dados: é o espaço
    // que o cache de músicas pode de fato ocupar. A interface
    // mostra o livre e limita o slider do cache a ele (teto 2 GB).
    @PluginMethod
    public void storageInfo(PluginCall call) {
        JSObject result = new JSObject();
        try {
            java.io.File dir = getContext().getFilesDir();
            android.os.StatFs stat = new android.os.StatFs(dir.getAbsolutePath());
            result.put("freeBytes", stat.getAvailableBytes());
            result.put("totalBytes", stat.getTotalBytes());
        } catch (Exception e) {
            result.put("freeBytes", -1);
            result.put("totalBytes", -1);
        }
        call.resolve(result);
    }

    // ---------- Ouvir junto: celular como servidor local (Wi-Fi) ----------
    private java.net.ServerSocket listenServer;
    private Thread listenThread;
    private final java.util.Set<java.net.Socket> listenClients =
            java.util.Collections.synchronizedSet(new java.util.HashSet<>());
    private String listenRoomCode;
    private java.net.Socket listenHostSocket;
    private String listenStateJson;

    @PluginMethod
    public void listenHostStart(PluginCall call) {
        try {
            if (listenServer == null || listenServer.isClosed()) {
                listenServer = new java.net.ServerSocket(8787);
                listenThread = new Thread(this::listenAcceptLoop);
                listenThread.setDaemon(true);
                listenThread.start();
            }
            JSObject result = new JSObject();
            result.put("ok", true);
            result.put("port", 8787);
            com.getcapacitor.JSArray addresses = new com.getcapacitor.JSArray();
            java.util.Enumeration<java.net.NetworkInterface> interfaces =
                    java.net.NetworkInterface.getNetworkInterfaces();
            while (interfaces.hasMoreElements()) {
                java.util.Enumeration<java.net.InetAddress> addrs =
                        interfaces.nextElement().getInetAddresses();
                while (addrs.hasMoreElements()) {
                    java.net.InetAddress addr = addrs.nextElement();
                    if (!addr.isLoopbackAddress()
                            && addr instanceof java.net.Inet4Address) {
                        addresses.put("ws://" + addr.getHostAddress() + ":8787");
                    }
                }
            }
            result.put("addresses", addresses);
            call.resolve(result);
        } catch (Exception e) {
            JSObject result = new JSObject();
            result.put("ok", false);
            result.put("message", "Não foi possível abrir o servidor local.");
            call.resolve(result);
        }
    }

    @PluginMethod
    public void listenHostStop(PluginCall call) {
        try {
            if (listenServer != null) listenServer.close();
        } catch (Exception ignored) { }
        listenServer = null;
        call.resolve();
    }

    private void listenAcceptLoop() {
        while (listenServer != null && !listenServer.isClosed()) {
            try {
                java.net.Socket socket = listenServer.accept();
                listenClients.add(socket);
                Thread t = new Thread(() -> listenClientLoop(socket));
                t.setDaemon(true);
                t.start();
            } catch (Exception e) {
                return;
            }
        }
    }

    private void listenSend(java.net.Socket socket, String json) {
        try {
            byte[] payload = json.getBytes(java.nio.charset.StandardCharsets.UTF_8);
            java.io.OutputStream out = socket.getOutputStream();
            synchronized (socket) {
                if (payload.length < 126) {
                    out.write(new byte[]{(byte) 0x81, (byte) payload.length});
                } else {
                    out.write(new byte[]{(byte) 0x81, 126,
                            (byte) (payload.length >> 8), (byte) payload.length});
                }
                out.write(payload);
                out.flush();
            }
        } catch (Exception ignored) { }
    }

    private void listenBroadcast(String json, java.net.Socket except) {
        synchronized (listenClients) {
            for (java.net.Socket client : listenClients) {
                if (client != except) listenSend(client, json);
            }
        }
    }

    private void listenHandle(java.net.Socket socket, String text) {
        try {
            org.json.JSONObject msg = new org.json.JSONObject(text);
            String type = msg.optString("type");
            if ("create".equals(type)) {
                String alphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
                StringBuilder code = new StringBuilder();
                java.security.SecureRandom random = new java.security.SecureRandom();
                for (int i = 0; i < 6; i++) {
                    code.append(alphabet.charAt(random.nextInt(alphabet.length())));
                }
                listenRoomCode = code.toString();
                listenHostSocket = socket;
                listenStateJson = null;
                listenSend(socket, "{\"type\":\"room\",\"code\":\"" + listenRoomCode
                        + "\",\"isHost\":true,\"members\":[{\"name\":\""
                        + msg.optString("name", "Anfitrião")
                        + "\",\"isHost\":true}],\"state\":null}");
            } else if ("join".equals(type)) {
                if (listenRoomCode == null
                        || !listenRoomCode.equalsIgnoreCase(msg.optString("code"))) {
                    listenSend(socket,
                            "{\"type\":\"error\",\"message\":\"Sala não encontrada.\"}");
                    return;
                }
                listenSend(socket, "{\"type\":\"room\",\"code\":\"" + listenRoomCode
                        + "\",\"isHost\":false,\"members\":[],\"state\":"
                        + (listenStateJson == null ? "null" : listenStateJson) + "}");
            } else if ("state".equals(type) && socket == listenHostSocket) {
                listenStateJson = msg.optJSONObject("state") != null
                        ? msg.optJSONObject("state").toString() : null;
                listenBroadcast(text, socket);
            } else if ("suggest".equals(type) && listenHostSocket != null) {
                listenSend(listenHostSocket, text);
            }
        } catch (Exception ignored) { }
    }

    private void listenClientLoop(java.net.Socket socket) {
        try {
            java.io.InputStream in = socket.getInputStream();
            // Handshake WebSocket (HTTP upgrade).
            StringBuilder headers = new StringBuilder();
            int matched = 0;
            while (matched < 4) {
                int b = in.read();
                if (b < 0) return;
                headers.append((char) b);
                matched = (b == '\r' || b == '\n') ? matched + 1 : 0;
            }
            String key = null;
            for (String line : headers.toString().split("\r\n")) {
                if (line.toLowerCase().startsWith("sec-websocket-key:")) {
                    key = line.substring(line.indexOf(':') + 1).trim();
                }
            }
            if (key == null) return;
            String accept = android.util.Base64.encodeToString(
                    java.security.MessageDigest.getInstance("SHA-1").digest(
                            (key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
                                    .getBytes(java.nio.charset.StandardCharsets.UTF_8)),
                    android.util.Base64.NO_WRAP);
            java.io.OutputStream out = socket.getOutputStream();
            out.write(("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n"
                    + "Connection: Upgrade\r\nSec-WebSocket-Accept: " + accept
                    + "\r\n\r\n").getBytes(java.nio.charset.StandardCharsets.UTF_8));
            out.flush();
            // Frames.
            while (true) {
                int b0 = in.read();
                int b1 = in.read();
                if (b0 < 0 || b1 < 0) return;
                int opcode = b0 & 0x0f;
                boolean masked = (b1 & 0x80) != 0;
                long length = b1 & 0x7f;
                if (length == 126) {
                    length = (in.read() << 8) | in.read();
                } else if (length == 127) {
                    length = 0;
                    for (int i = 0; i < 8; i++) length = (length << 8) | in.read();
                }
                byte[] mask = new byte[4];
                if (masked) {
                    int read = 0;
                    while (read < 4) read += in.read(mask, read, 4 - read);
                }
                byte[] payload = new byte[(int) length];
                int read = 0;
                while (read < length) {
                    int n = in.read(payload, read, (int) length - read);
                    if (n < 0) return;
                    read += n;
                }
                if (masked) {
                    for (int i = 0; i < payload.length; i++) {
                        payload[i] ^= mask[i % 4];
                    }
                }
                if (opcode == 0x8) return;
                if (opcode == 0x1) {
                    listenHandle(socket, new String(payload,
                            java.nio.charset.StandardCharsets.UTF_8));
                }
            }
        } catch (Exception ignored) {
        } finally {
            listenClients.remove(socket);
            try { socket.close(); } catch (Exception ignored) { }
        }
    }

    // ---------- Download de áudio completo (ranges) ----------
    // Busca nativa sem CORS, em ranges de 1 MiB, devolvendo base64.
    // É o caminho do download/cache: o fetch da WebView tomava 403
    // do googlevideo além do primeiro MiB.
    @PluginMethod
    public void downloadAudio(PluginCall call) {
        String url = call.getString("url", "");
        int start = call.getInt("start", 0);
        int end = call.getInt("end", -1);
        // UA fiel ao cliente que resolveu a URL (mesma tabela de
        // app/stream.js): URL de cliente nativo com UA de navegador
        // é incoerente e o googlevideo responde 403.
        String client = call.getString("client", "");
        String userAgent =
                "VISIONOS".equals(client)
                        ? "com.google.visionos.youtube/1.02 (RealityDevice14,1; U; CPU visionOS 2_0 like Mac OS X)"
                : "IOS".equals(client)
                        ? "com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iPhone OS 18_3_2 like Mac OS X)"
                : "ANDROID".equals(client)
                        ? "com.google.android.youtube/20.10.38 (Linux; U; Android 14) gzip"
                : "ANDROID_VR".equals(client)
                        ? "com.google.android.apps.youtube.vr.oculus/1.65.10 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip"
                : "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 "
                        + "(KHTML, like Gecko) Chrome/138.0.0.0 Mobile Safari/537.36";
        new Thread(() -> {
            try {
                java.net.HttpURLConnection conn =
                        (java.net.HttpURLConnection) new java.net.URL(url).openConnection();
                conn.setConnectTimeout(15000);
                conn.setReadTimeout(60000);
                conn.setRequestProperty("User-Agent", userAgent);
                if (end >= start) {
                    conn.setRequestProperty("Range", "bytes=" + start + "-" + end);
                }
                int status = conn.getResponseCode();
                if (status != 200 && status != 206) {
                    call.reject("HTTP " + status);
                    return;
                }
                java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
                try (java.io.InputStream in = conn.getInputStream()) {
                    byte[] buf = new byte[65536];
                    int n;
                    while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                }
                byte[] bytes = out.toByteArray();
                // Servidor que ignora o Range devolve o arquivo
                // inteiro (200): fatia o trecho pedido.
                if (status == 200 && end >= start
                        && bytes.length > end - start + 1) {
                    bytes = java.util.Arrays.copyOfRange(
                            bytes, start, Math.min(bytes.length, end + 1));
                }
                JSObject result = new JSObject();
                result.put("data", android.util.Base64.encodeToString(
                        bytes, android.util.Base64.NO_WRAP));
                result.put("bytes", bytes.length);
                result.put("mime", conn.getContentType());
                call.resolve(result);
            } catch (Exception e) {
                call.reject(e.getMessage() != null ? e.getMessage() : "Download falhou.");
            }
        }).start();
    }

    // ---------- Atualização dentro do app (APK da release oficial) ----------
    // Baixa o APK para o cache próprio, confere o SHA256 quando
    // informado, apaga instaladores temporários antigos e abre o
    // instalador do Android (que pede confirmação ao usuário).
    // Só aceita URL da release oficial do Muux no GitHub.
    @PluginMethod
    public void installUpdate(PluginCall call) {
        String url = call.getString("url", "");
        String name = call.getString("name", "");
        String sha256 = call.getString("sha256", "");
        if (url == null || !url.startsWith(
                "https://github.com/Felippedouglas/Muux/releases/download/")
                || name == null || !name.matches("Muux-[0-9.]+-android\\.apk")
                || !url.endsWith("/" + name)) {
            JSObject bad = new JSObject();
            bad.put("ok", false);
            bad.put("message", "Endereço de atualização não reconhecido.");
            call.resolve(bad);
            return;
        }
        new Thread(() -> {
            java.io.File dir = new java.io.File(
                    getContext().getCacheDir(), "muux-updates");
            java.io.File apk = new java.io.File(dir, name);
            try {
                if (!dir.exists()) dir.mkdirs();
                java.io.File[] old = dir.listFiles();
                if (old != null) {
                    for (java.io.File f : old) {
                        if (!f.getName().equals(name)) f.delete();
                    }
                }
                java.net.HttpURLConnection conn =
                        (java.net.HttpURLConnection) new java.net.URL(url).openConnection();
                conn.setConnectTimeout(20000);
                conn.setReadTimeout(120000);
                conn.setInstanceFollowRedirects(true);
                int status = conn.getResponseCode();
                if (status != 200) throw new java.io.IOException("HTTP " + status);
                java.security.MessageDigest digest =
                        java.security.MessageDigest.getInstance("SHA-256");
                try (java.io.InputStream in = conn.getInputStream();
                     java.io.FileOutputStream out =
                             new java.io.FileOutputStream(apk)) {
                    byte[] buf = new byte[65536];
                    int n;
                    while ((n = in.read(buf)) > 0) {
                        out.write(buf, 0, n);
                        digest.update(buf, 0, n);
                    }
                }
                if (sha256 != null && !sha256.isEmpty()) {
                    StringBuilder hex = new StringBuilder();
                    for (byte b : digest.digest()) {
                        hex.append(String.format("%02x", b));
                    }
                    if (!hex.toString().equalsIgnoreCase(sha256.trim())) {
                        apk.delete();
                        JSObject bad = new JSObject();
                        bad.put("ok", false);
                        bad.put("message",
                                "O arquivo baixado não confere. Tente de novo.");
                        call.resolve(bad);
                        return;
                    }
                }
                android.net.Uri uri = androidx.core.content.FileProvider
                        .getUriForFile(getContext(),
                                getContext().getPackageName()
                                        + ".fileprovider", apk);
                android.content.Intent intent = new android.content.Intent(
                        android.content.Intent.ACTION_VIEW);
                intent.setDataAndType(uri,
                        "application/vnd.android.package-archive");
                intent.addFlags(android.content.Intent.FLAG_GRANT_READ_URI_PERMISSION);
                intent.addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(intent);
                JSObject ok = new JSObject();
                ok.put("ok", true);
                call.resolve(ok);
            } catch (Exception e) {
                try { apk.delete(); } catch (Exception ignored) { }
                JSObject bad = new JSObject();
                bad.put("ok", false);
                bad.put("message", "Não foi possível baixar a atualização.");
                call.resolve(bad);
            }
        }).start();
    }
}
