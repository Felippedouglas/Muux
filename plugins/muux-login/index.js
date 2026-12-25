// Ponte JS do plugin nativo (Android). No app, o acesso é por
// Capacitor.Plugins.MuuxLogin; este arquivo só documenta a API:
//   login({ provider: "spotify" | "youtube" }) -> { cookie }
//   logout({ provider }) -> {}
//   networkType() -> { connected, type, metered }
//   mediaUpdate({ title, artist, album, artwork, playing,
//                 position, duration }) -> {} (segundo plano +
//                 notificação de mídia; sem title encerra)
//   evento "mediaAction" -> { action, position? }
export {};
