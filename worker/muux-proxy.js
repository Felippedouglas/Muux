// Proxy próprio do Muux (Cloudflare Worker, plano gratuito).
// Só repassa chamadas anônimas ao InnerTube do YouTube Music e
// devolve o cabeçalho CORS que o site publicado precisa.
// Como publicar: dash.cloudflare.com -> Workers -> Create ->
// cole este arquivo -> Deploy. Depois ponha a URL do Worker em
// MUUX_WEB_PROXY, em app/api.js.
const ALLOWED_ORIGINS = [
  "https://felippedouglas.github.io",
  "http://localhost:47821",
  "http://127.0.0.1:47821",
];
export default {
  async fetch(request) {
    const origin = request.headers.get("Origin") || "";
    const cors = {
      "Access-Control-Allow-Origin":
        ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0],
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    };
    if (request.method === "OPTIONS") {
      return new Response(null, { headers: cors });
    }
    const url = new URL(request.url);
    const target = url.searchParams.get("url") || "";
    if (!target.startsWith("https://music.youtube.com/youtubei/v1/")) {
      return new Response("destino não permitido", { status: 400, headers: cors });
    }
    const upstream = await fetch(target, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        "Origin": "https://music.youtube.com",
        "Referer": "https://music.youtube.com/",
        "Accept-Language": "pt-BR,pt;q=0.9",
      },
      body: await request.text(),
    });
    return new Response(upstream.body, {
      status: upstream.status,
      headers: { ...cors, "Content-Type": "application/json" },
    });
  },
};
