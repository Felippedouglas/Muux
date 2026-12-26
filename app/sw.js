// Cache apenas da interface (arquivos do próprio Muux). As respostas do
// catálogo têm cache próprio com TTL em app/cache.js (localStorage).
const CACHE = "muux-2.0.0";
const FILES = ["./", "index.html", "styles.css", "app.js", "api.js", "parser.js", "lyrics.js", "icons.js", "player-helpers.js", "color.js", "library.js", "cache.js", "home-feed.js", "stream.js", "settings.js", "embed.js", "import.js", "downloads.js", "listen.js", "listen-webrtc.js", "data-saver.js", "bugs.js", "version.js", "full-audio.js", "audio-version.js", "listen-relay.js", "listen-peer.js", "qr.js", "updater.js", "discord-rate.js", "insights.js", "icon.png", "manifest.webmanifest"];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) =>
    // reload: nunca montar o cache novo com arquivo velho do
    // cache HTTP do navegador.
    cache.addAll(FILES.map((file) => new Request(file, { cache: "reload" })))));
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return; // rede normal p/ o resto
  // Só o cache da versão atual: caches.match() procuraria também no
  // cache antigo e serviria a interface anterior (ex.: versão
  // exibida velha) depois de atualizar.
  event.respondWith(
    caches.open(CACHE).then((cache) => cache.match(event.request).then((cached) =>
      cached || fetch(event.request).then((res) => {
        cache.put(event.request, res.clone());
        return res;
      })))
  );
});
