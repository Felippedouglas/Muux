// Regressões de layout: ações do artista,
// numeração de Top músicas, barra duplicada, artista no player e
// transição/espaço reservado das prévias da letra.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseSearchSuggestions } from "../app/api.js";

const app = readFileSync(new URL("../app/app.js", import.meta.url), "utf8");
const css = readFileSync(new URL("../app/styles.css", import.meta.url), "utf8");
const html = readFileSync(new URL("../app/index.html", import.meta.url), "utf8");
const icons = readFileSync(new URL("../app/icons.js", import.meta.url), "utf8");

test("play grande do artista sempre presente e ações quebram de linha", () => {
  assert.match(app, /\(tracks\?\.length \|\| isArtist\)/);
  assert.match(css, /\.page-head \.actions \{\s*\n\s*flex-wrap: wrap;/);
});

test("Top músicas numerada automaticamente, inclusive no Mostrar mais", () => {
  assert.match(app, /\/top\|mais ouvidas\|popular\/i\.test\(section\.title/);
  assert.match(app, /section\._numbered = true/);
  assert.match(app, /offset \+ i \+ 1/);
});

test("progresso do miniplayer sem top herdado (sem barra duplicada)", () => {
  assert.match(css, /#mini-progress \{ top: auto; bottom: 6px; \}/);
});

test("artista sob o título no miniplayer e no expandido", () => {
  assert.match(css, /#mini-artist, #now-artist \{ display: block;/);
  assert.match(app, /item\?\.artist \|\| item\?\.artistName/);
});

test("prévia acima do título reserva espaço e rola na troca", () => {
  assert.match(css, /#expanded-lyric-line\[hidden\] \{ display: block; visibility: hidden; \}/);
  assert.match(app, /className = "lyric-roll"/);
  assert.match(app, /translateY\(110%\)/);
});

test("cartão Letra rola na troca de linha com altura estável", () => {
  assert.match(css, /\.lyrics-preview \{[^}]*min-height: 172px;/);
  assert.match(css, /@keyframes lyric-roll-in/);
  assert.match(app, /box\.classList\.add\("is-rolling"\)/);
});

test("sem visualizer e foto do artista é a do perfil", () => {
  assert.doesNotMatch(css, /#visualizer/);
  assert.match(app, /item\.type === "artist" && item\.browseId \? ` data-artist-photo=/);
  assert.match(app, /observeArtistPhotos,[\s\S]{0,120}?observeLazyCatalog\(feed\)/);
  // Foto conferida pelo nome do cabeçalho e sem repetir entre
  // artistas distintos; paginação observa os cards novos.
  assert.match(app, /sameArtistName\(name, data\?\.header\?\.title\)/);
  assert.match(app, /artistPhotoClaims/);
  assert.match(app, /data-artist-name=/);
});

// Voltar no player mobile não sai do app.
test("voltar do aparelho fecha a camada do topo antes de sair", () => {
  assert.match(app, /addListener\?\.\("backButton", \(\) => handleNativeBack\(\)\)/);
  assert.match(app, /function handleNativeBack\(\) \{[\s\S]*?if \(closeTopOverlay\(\)\) return;/);
  assert.match(app, /if \(navIndex > 0\) \{ history\.back\(\); return; \}/);
  assert.match(app, /if \(activeView !== "home"\) \{ goToView\("home"\); return; \}/);
  assert.match(app, /capApp\?\.exitApp\?\.\(\);/);
});

test("camadas empilham no histórico: player, letra/fila, menu e modal", () => {
  assert.match(app, /pushOverlay\("expanded"\)/);
  assert.match(app, /pushOverlay\("drawer"\)/);
  assert.match(app, /pushOverlay\("menu"\)/);
  assert.match(app, /pushOverlay\("modal"\)/);
  assert.match(app, /function closeTopOverlay\(\) \{\s*\n\s*const name = overlayStack\.pop\(\);/);
});

test("plugin App do Capacitor entra no APK para interceptar o voltar", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.match(pkg.devDependencies["@capacitor/app"], /^8\./);
  assert.match(pkg.devDependencies["@capacitor/core"], /^8\./);
});

test("voltar entre abas troca de vista em vez de ficar morto", () => {
  assert.match(app, /history\.pushState\(\{ muux: 0, depth: 0, view: name \}, ""\)/);
  assert.match(app, /ev\.state\?\.view && targetDepth === 0/);
});

// Capa quebrada, artista sem dados,
// letra pura apagada e ícone Android azul genérico.
test("capa do player tem cadeia de reserva até a miniatura do vídeo", () => {
  assert.match(app, /function coverCandidates\(track, size = 544\)/);
  assert.match(app, /i\.ytimg\.com\/vi\/\$\{videoId\}\/mqdefault\.jpg/);
  assert.match(app, /setCoverImg\(\$\("#mini-cover"\), track, 120, \$\("#mini-cover-fallback"\)\)/);
  assert.match(app, /img\.onerror = \(\) => \{/);
});

test("faixa incompleta é completada ao tocar (capa, artista, álbum)", () => {
  assert.match(app, /async function ensureTrackDetails\(track\)/);
  assert.match(app, /afterAudioStarted\(currentTrack\(\)\)/); // áudio primeiro, detalhes depois
  assert.match(app, /await ensureTrackDetails\(track\);/);
});

test("prévia de letra pura destaca a primeira linha", () => {
  assert.match(app, /preview-line\$\{i === 0 \? " is-active" : ""\}/);
});

test("ícone Android é gerado no build sem falha silenciosa", () => {
  const script = readFileSync(new URL("../scripts/android-icons.py", import.meta.url), "utf8");
  assert.match(script, /ic_launcher_foreground\.png/);
  assert.match(script, /mipmap-anydpi-v26/);
  assert.match(script, /#E60914/);
  // O workflow de release é aplicado manualmente no GitHub (a
  // integração não altera workflows), então o teste não pode
  // depender do conteúdo dele no repositório: isso derrubava o
  // job de testes antes de qualquer build.
});

test("troca de faixa zera o progresso na hora e pré-busca a próxima", () => {
  assert.match(app, /track\.videoId !== lastLoadedVideoId/);
  assert.match(app, /setProgressUi\(store\.position, track\.durationSeconds \|\| 0\)/);
  assert.match(app, /schedulePrefetchWindow\(\)/);
  assert.match(app, /playProxyStreaming/);
});

test("Configurações: itens separados e Acessibilidade funcional", () => {
  assert.doesNotMatch(app, /Importar, downloads e ouvir junto/);
  for (const key of ["prefs", "accessibility", "discord", "bugs"]) {
    assert.match(app, new RegExp(`\\["${key}",`));
  }
  assert.match(app, /settings-accessibility-title/);
  assert.match(app, /"Conectar com Discord"/);
  assert.doesNotMatch(app, /Discord — Ouvindo Muux/);
  assert.match(app, /a11y-contrast/);
  // Ícone e título no mesmo centro vertical, inclusive o Sobre.
  assert.match(css, /\.settings-card-titles \{[^}]*justify-content: center;[^}]*min-height: 40px;/);
  assert.match(css, /\.settings-nav-text \{[^}]*justify-content: center;[^}]*min-height: 40px;/);
  assert.match(css, /body\[data-text-size="maior"\]/);
  assert.match(css, /body\.a11y-reduce-motion/);
  assert.match(css, /body\.a11y-large-targets/);
  assert.match(css, /body\.a11y-visible-focus/);
});

test("topo tem ícone user com menu flutuante; Downloads vira playlist Baixadas", () => {
  const html = readFileSync(new URL("../app/index.html", import.meta.url), "utf8");
  assert.match(html, /id="mobile-user"[^>]*aria-haspopup="menu"/);
  assert.match(html, /data-icon="user"/);
  assert.doesNotMatch(html, /id="(top|mobile)-settings"/);
  assert.match(app, /function openUserMenu\(anchor = null\)/);
  for (const section of ["stats", "main"]) {
    assert.match(app, new RegExp(`go\\("${section}"\\)`));
  }
  // Flutuante ancorado, sem modal/fundo: força fora do bottom sheet,
  // fecha clicando fora (document) e no próprio ícone (toggle).
  assert.match(app, /\{ floating: true, userMenu: true \}/);
  assert.match(app, /menuForceFloating/);
  assert.match(app, /#top-user, #mobile-user/);
  // Toggle: clicar no ícone com o menu aberto fecha.
  assert.match(app, /menu\.classList\.contains\("is-user-menu"\)\) \{\s*closeMenu\(\);/);
  assert.doesNotMatch(app, /openModal\("Menu"/);
  // Voltar das páginas do menu reabre o flutuante sem o clique
  // borbulhar para o "clique fora" do document fechar na hora.
  assert.doesNotMatch(app, /fromUserMenu/);
  // Configurações sem Downloads/Importar/Ouvir junto/Estatísticas.
  assert.doesNotMatch(app, /\["downloads", "download", "Downloads"/);
  assert.match(app, /kind: "downloads", id: "downloads", title: "Baixadas"/);
  assert.match(app, /async function renderDownloadsPage\(\)/);
  assert.match(css, /#menu\.is-user-menu/);
});

test("Ouvir junto recriado: hero, código de 4 dígitos, avançado recolhido", () => {
  assert.doesNotMatch(app, /settings-listen-title/);
  assert.match(app, /class="listen-page"/);
  assert.match(app, /class="listen-hero"/);
  assert.match(app, /<details class="listen-advanced">/);
  assert.match(app, /id="listen-create">/);
  assert.match(css, /\.listen-page \{[^}]*width: 100%;/); // largura total
});

test("Ouvir junto: título uma vez, principal simples, avançado recolhido", () => {
  const fn = app.slice(app.indexOf("function listenCardHtml"), app.indexOf("function listenTransport"));
  assert.doesNotMatch(fn, /settings-card-head/);
  assert.doesNotMatch(fn, /Sem relay alcançável/);
  assert.doesNotMatch(fn, /Direto entre aparelhos/);
  assert.match(fn, /listen-page/);
  assert.match(fn, /id="listen-create"/);
  assert.match(fn, /id="listen-join"/);
  assert.match(fn, /<details class="listen-advanced">/);
  // Relay, Wi-Fi e convite direto dentro do avançado recolhido.
  const adv = fn.slice(fn.indexOf("listen-advanced"));
  for (const id of ["listen-relay", "listen-host-local", "listen-invite",
    "listen-webrtc-host", "listen-webrtc-join", "listen-webrtc-accept"]) {
    assert.match(adv, new RegExp(`id="${id}"`));
  }
  assert.match(css, /\.listen-room-code \{[^}]*font-size: 56px;/);
  assert.match(css, /\.listen-create \{ background: var\(--red\);/);
});

test("prévia Discord e miniplayer truncam sem estourar", () => {
  assert.match(css, /\.discord-card \{[^}]*max-width: 100%;[^}]*box-sizing: border-box;[^}]*overflow: hidden;/);
  assert.match(css, /\.discord-preview-col \{[^}]*min-width: 0;/);
  assert.match(css, /#mini-text \{[^}]*flex: 1 1 auto;[^}]*min-width: 0;[^}]*overflow: hidden;/);
  assert.match(css, /#mini-title, #mini-artist \{[^}]*white-space: nowrap;[^}]*text-overflow: ellipsis;/);
  assert.match(css, /#player \{ overflow: hidden; \}/);
});

test("play vira spinner enquanto carrega; erro enxuto sem jargão", () => {
  assert.match(app, /let playLoading = false;/);
  assert.match(app, /icon\("loader-circle", 24, "play-spinner"\)/);
  assert.match(app, /loading \? "Carregando música" : playing \? "Pausar" : "Tocar"/);
  assert.match(app, /playLoading = Boolean\(autoplay && track\);/);
  // Apertar de novo carregando cancela sem tocar depois.
  assert.match(app, /if \(playLoading && !isPlaying\(\)\) \{\s*loadToken \+= 1;/);
  assert.match(css, /\.play-spinner \{ animation: play-spin/);
  // Arco fino com degradê, sem preenchimento.
  assert.match(icons, /"loader-circle":\s*'<path fill="none"[^>]*opacity="1"\/>/);
  assert.doesNotMatch(icons, /"loader-circle":\s*'<circle/);
  assert.match(css, /#mini-artist \.marquee-inner button \{\s*white-space: nowrap;/);
  assert.match(app, /Não foi possível reproduzir a música/);
  assert.match(app, /o serviço de música não respondeu/);
  assert.doesNotMatch(app, /player incorporado foi recusado|pôde ser reproduzida no player incorporado/);
});

test("spinner no play/pause enquanto a faixa carrega, erro com motivo", () => {
  // Um único botão play/pause reaproveitado: miniplayer, expandido,
  // barra do PC e rodapé da letra trocam o ícone juntos.
  assert.match(app, /playLoading = Boolean\(autoplay && track\);/);
  assert.match(app, /icon\("loader-circle", 24, "play-spinner"\)/);
  assert.match(app, /aria-busy/);
  assert.match(app, /"Carregando música"/);
  assert.match(css, /\.play-spinner \{ animation: play-spin/);
  // Erro terminal avisa com motivo enxuto, sem código cru.
  assert.match(app, /Não foi possível reproduzir a música/);
  assert.match(app, /playbackErrorReason\(\{ code/);
  assert.match(app, /status: stream\?\.status/);
});

test("buffer: pool standby pré-carrega a janela e troca instantânea", () => {
  // Pool fixo: +1, +2, +3, -1 e o reserva da intenção.
  assert.match(app, /const STANDBY_POOL_SIZE = 5/);
  assert.match(app, /let standbyPool = Array\.from/);
  assert.match(app, /slot\.readyState >= 2 \|\| slot\.src === source\.src/);
  assert.match(app, /audioEl = slot/);
  // O que tocava entra no pool como faixa de trás.
  assert.match(app, /standbyPool\.push\(old\)/);
  assert.match(app, /preloadWindowIndices\(\{/);
  assert.match(app, /prefetchQueue = \[\.\.\.desiredWindow\]/);
  // spinner em todos os botões play (mini, expandido, barra, letra)
  assert.match(app, /\$\$\("\[data-play-icon\]"\)/);
});

test("letra baixa junto e funciona offline na baixada", () => {
  assert.match(app, /const lyricsPromise = fetchLyricsData\(track\)/);
  assert.match(app, /lyrics: dl\.normalizeDownloadLyrics\(lyricsData/);
  assert.match(app, /async function readDownloadLyrics\(track\)/);
  assert.match(app, /async function completeDownloadLyrics\(track, knownData = null\)/);
  // Offline sem letra guardada: indisponível sem tentar rede.
  assert.match(app, /cachedIds\.has\(track\.videoId\)\) &&\s*navigator\.onLine === false/);
  // Apagar o download apaga a letra junto (mesmo registro).
  assert.match(app, /await dl\.deleteDownload\(item\.videoId\);/);
});

test("dados: baixada/cache local primeiro, cache LRU e economia automática", () => {
  // Arquivo local conferido no IndexedDB antes de qualquer rede.
  assert.match(app, /async function localEntryFor\(track\)/);
  assert.match(app, /const local = await localEntryFor\(track\);\s*if \(local\?\.entry\?\.blob/);
  assert.match(app, /local \(\$\{local\.via\}\) em/);
  // Cache de ouvidas com limite, LRU, uso e limpar nas Configurações.
  assert.match(app, /Dados e cache/);
  // Slider preciso no lugar do input, com espaço livre do
  // aparelho e teto de 2 GB limitado ao que cabe.
  assert.match(app, /id="cache-limit-slider"/);
  assert.doesNotMatch(app, /id="cache-limit-value"(?![-\w])/); // só o rótulo -label
  assert.doesNotMatch(app, /id="cache-limit-unit"/);
  // Livre real só com plugin nativo; na cota do navegador o
  // rótulo é "disponível para o Muux", sem fingir livre do celular.
  assert.match(app, /Espaço livre no aparelho:/);
  assert.match(app, /Espaço disponível para o Muux:/);
  assert.match(app, /source: "native"/);
  assert.match(app, /source: "estimate"/);
  assert.match(app, /storageInfo\(\)/);
  assert.match(app, /navigator\.storage\?\.estimate/);
  assert.match(app, /cacheSliderMaxMb\(/);
  assert.match(css, /\.cache-limit-slider::-webkit-slider-thumb/);
  assert.match(app, /id="cache-clear"/);
  assert.match(app, /planCacheEviction\(/);
  assert.match(app, /scheduleCacheTrack\(currentTrack\(\)\)/);
  // Economia automática com aviso; em economia sem prefetch de rede.
  assert.match(app, /Dados móveis: economia de dados ativada\./);
  assert.match(app, /Wi-Fi: economia de dados desativada\./);
  assert.match(app, /navigator\.connection/);
  assert.match(app, /networkType\(\)/);
  assert.match(app, /lowQuality: dataSaverActive\(\)/);
});

test("letra maximizada: play branco, scale, transição do anel e slider", () => {
  // Hover preso do toque não pinta o play branco de vermelho.
  assert.match(css, /\.lyrics-foot-play:hover[\s\S]*?background: #fff; color: #000;/);
  assert.match(css, /#controls \.play-btn-large:hover/);
  // Linha atual com scale + transição (tela cheia e prévia).
  assert.match(css, /#drawer\[data-tab="lyrics"\] \.lyric-line\.is-active \{ transform: scale\(1\.045\); \}/);
  assert.match(css, /\.lyrics-preview \.preview-line\.is-active \{ --line-scale: 1\.04; \}/);
  // Anel entre trechos entra e sai com transição.
  assert.match(css, /@keyframes lyric-gap-in/);
  assert.match(css, /\.lyric-gap\.is-leaving/);
  assert.match(app, /classList\.add\("is-leaving"\)/);
  // Slider do rodapé da letra busca de verdade.
  assert.match(html, /id="lyrics-progress-input" type="range"/);
  assert.match(app, /"#lyrics-progress-input"/);
});

test("auditoria: indisponível na plataforma bloqueia com opacity, sem texto", () => {
  // Web: login importar e Discord já nascem disabled.
  assert.match(app, /data-import-login="\$\{provider\}" \$\{bridge \? "" : "disabled"\}/);
  assert.match(app, /btn\.disabled = !discordAvailable\(\)/);
  assert.doesNotMatch(app, /Indisponível nesta plataforma/);
  assert.doesNotMatch(app, /Entrar na conta só funciona/);
  // Host Wi-Fi só onde há servidor local (Android/desktop).
  assert.match(app, /id="listen-host-local" \$\{globalThis\.muuxDesktop\?\.listenHostStart/);
  // Botões desabilitados da barra do PC removidos 
  // (dispositivos/miniplayer/tela cheia); letra, fila e volume ficam.
  assert.doesNotMatch(html, /id="bar-(devices|miniplayer|fullscreen)"/);
  assert.match(html, /id="bar-volume"/);
  assert.doesNotMatch(app, /ainda não está disponível\."\)/);
  assert.match(css, /\.is-unavailable \{[^}]*opacity: 0\.35;[^}]*pointer-events: none;/);
});

test("cache: relógio de 10s não reinicia a cada playing e motivo fica em Bugs", () => {
  assert.match(app, /pendingCacheVideoId === track\.videoId\) return/);
  assert.match(app, /cache: guardou/);
  assert.match(app, /cache: não guardou .*economia de dados ativa/);
  // Letra não segura a gravação do áudio.
  assert.match(app, /Promise\.race\(\[\s*\n\s*fetchLyricsData\(track\)/);
});

test("pré-carga: intenção ampla, janela sem corrida e aleatório pré-decidido", () => {
  assert.match(app, /closest\?\.\("\[data-video-id\]"\)/);
  assert.match(app, /const stillWanted = urgent && intentionVideoId === track\.videoId/);
  assert.match(app, /function pruneStandby\(\)/);
  assert.match(app, /function upcomingIndex\(\)/);
  assert.match(app, /index = upcomingIndex\(\); \/\/ a mesma que foi pré-carregada/);
  assert.match(app, /planShuffleAhead\(\{/);
  assert.match(app, /shuffleAhead = shuffleAhead\.slice\(1\)/);
  assert.match(app, /async function runPrefetchQueue\(\)/);
  assert.match(app, /const BLOB_CACHE_MAX = 6/);
  assert.match(app, /const proxyInFlight = new Map\(\)/);
  assert.match(app, /const speculative = \[1, 2, 3\]/);
});

test("player mobile: ações no menu três pontos e origem clicável no topo", () => {
  assert.match(html, /id="expanded-menu-btn"[^>]*aria-haspopup="menu"/);
  assert.match(html, /id="expanded-source" class="expanded-label" disabled>Tocando agora</);
  // Rodapé de ações some só no mobile; botão de menu só aparece lá.
  assert.match(css, /#expanded-menu-btn \{ display: none; \}/);
  assert.match(css, /#player-side \{ display: none; \}\s*\n\s*#expanded-menu-btn \{ display: grid;/);
  // Menu junta o menu da capa (pressão longa) com compartilhar/
  // timer/velocidade, sem tocar/tocar a seguir/
  // adicionar à fila/seguir artista.
  assert.match(app, /function expandedPlayerMenuOptions\(\)/);
  assert.match(app, /return playerMenuOptions\(\)\s*\n\s*\.filter\(\(\[, label\]\) => !EXPANDED_MENU_DROP\.has\(label\)\);/);
  const dropSet = app.match(/EXPANDED_MENU_DROP = new Set\(\[([\s\S]*?)\]\);/)?.[1] ?? "";
  for (const label of ["Tocar", "Tocar a seguir", "Adicionar à fila", "Seguir artista"]) {
    assert.ok(dropSet.includes(`"${label}"`), `EXPANDED_MENU_DROP sem ${label}`);
  }
  // Playlist/fila/letra fora do menu do player: já têm botões
  // visíveis; download com rótulo curto.
  assert.match(app, /!\["Adicionar à playlist", "Fila", "Letra"\]\.includes\(label\)/);
  assert.doesNotMatch(app, /\["list-music", "Fila", \(\) => \{/);
  assert.match(app, /downloadOption\("Baixar", \(\) => downloadTrack\(item\)\)/);
  assert.doesNotMatch(app, /Baixar para ouvir offline/);
  // Pressão longa na capa do expandido abre o mesmo menu mesclado.
  assert.match(app, /el\.closest\("#expanded-cover-wrap, \.expanded-top"\)\) \{\s*\n\s*if \(!currentTrack\(\)\) return false;\s*\n\s*openOptionsMenu\(expandedPlayerMenuOptions\(\), anchor, currentTrack\(\), point\);/);
  // Origem da fila persistida e clicável; sem origem, "Tocando agora".
  assert.match(app, /queueSource: null/);
  assert.match(app, /merged\.queueSource = merged\.queue\.length \? normalizeQueueSource/);
  assert.match(app, /store\.queueSource = normalizeQueueSource\(source\)/);
  assert.match(app, /queueSourceFromPage\(\)/);
  assert.match(app, /queueSourceFromItem\(item\)/);
  assert.match(app, /sourceBtn\.textContent = src \? src\.title : "Tocando agora"/);
  assert.match(app, /\$\("#expanded-source"\)\?\.addEventListener\("click", openQueueSource\)/);
});

test("bottom sheets e menus fecham arrastando para baixo", () => {
  // Menu, fila/letra e modal mobile usam o mesmo gesto.
  assert.match(app, /function attachSheetDrag\(el,/);
  assert.match(app, /attachSheetDrag\(\$\("#menu"\), \{/);
  assert.match(app, /attachSheetDrag\(\$\("#drawer"\), \{/);
  assert.match(app, /attachSheetDrag\(\$\("#modal"\), \{/);
  // Não é só a alça: corpo inteiro com a lista no topo, rolagem
  // interna preservada fora do topo.
  assert.match(app, /scrollEl\.scrollTop > 0/);
  assert.match(app, /handleSelector: "\.sheet-handle, \.menu-head"/);
  // Play e campos nunca iniciam o gesto.
  assert.match(app, /PLAY_SELECTOR\}, input, textarea, select,/);
  // Limiar/flick, animação de saída e clique suprimido após arrastar.
  assert.match(app, /sheetDragShouldClose\(dy, dx, velocity, el\.offsetHeight\)/);
  assert.match(app, /translateY\(105%\)/);
  assert.match(app, /suppressClick = true;/);
  assert.match(css, /\.is-dragging-sheet \{ transition: none;/);
  assert.match(css, /overscroll-behavior: contain;/);
});

test("título da música em font-weight 800 no expandido e no miniplayer", () => {
  assert.match(css, /#now-title \{\n  display: block; text-align: left; font-size: 24px; font-weight: 800;/);
  assert.match(css, /#now-title \{\n    font-family: Arial, Helvetica, sans-serif;\n    font-size: 22px; font-weight: 800;/);
  assert.match(css, /#mini-title \{\n  text-align: left; font-weight: 800; font-size: 15px;/);
});

test("títulos de seção 800, tiles do topo 700 e busca 600", () => {
  assert.match(css, /\.section-head h2, \.player-section-head h2 \{\n  font-size: 22px; font-weight: 800;/);
  assert.match(css, /\.section-head h2 \{\n    font-family: Arial, Helvetica, sans-serif;\n    font-size: 20px; font-weight: 800;/);
  assert.match(css, /\.section-head h2 \{ font-size: 21px; font-weight: 800; \}/);
  assert.doesNotMatch(css, /\.section-head h2[^{]*\{[^}]*font-weight: 600;/);
  assert.match(css, /\.highlight-title \{\n  font-size: 14\.5px; font-weight: 700;/);
  assert.match(css, /\.highlight-title \{\n    font-family: Arial, Helvetica, sans-serif;\n    font-size: 13\.5px; font-weight: 700;/);
  assert.match(css, /\.highlight-title \{ font-weight: 700; \}/);
  assert.match(css, /\.quick-item strong \{\n  font-size: 14px; font-weight: 700;/);
  assert.match(css, /\.search-box input \{\n  flex: 1;[^}]*font-weight: 600;/);
  assert.match(css, /\.hero-search input \{\n  flex: 1;[^}]*font-weight: 600;/);
  assert.match(css, /#top-search-input \{\n    flex: 1;[^}]*font-weight: 600;/);
});

test("troca de faixa começa em 0:00, sem herdar posição", () => {

  assert.match(app, /Pausa da faixa anterior durante a troca não grava/);
  // só a sincronia do Ouvir junto força posição na troca.
  assert.match(app, /let startPosition = forcedPosition !== null \? forcedPosition\n    : trackChanged \? 0 : \(store\.position \|\| 0\)/);
  assert.match(app, /Nova faixa sempre do zero/);
  assert.doesNotMatch(app, /playAudioSource\(track, store\.position/);
});

test("splash MUUX e aviso online/offline", () => {
  assert.match(html, /id="splash"/);
  assert.doesNotMatch(html, /splash-logo/);
  assert.doesNotMatch(css, /splash-inf .inf-track/);
  assert.match(app, /reduced \? 300 : 1400/);
  assert.match(css, /animation: splash-inf 1\.4s/);
  assert.doesNotMatch(html, /<mask/);
  assert.match(html, /class="logo-img" src="symbol\.svg"/);
  // voltar das Configurações só no computador.
  assert.match(app, /section !== "main" && section !== "listen" &&\s*\n\s*platform === "desktop"/);
  assert.match(app, /settings: section/);
  assert.match(app, /ev\.state\?\.view === "settings" && activeView === "settings" &&\s+settingsSection !== "main"/);
  assert.match(css, /\.settings-page:has\(\.listen-page\) \{ max-width: none; \}/);
  assert.match(app, /netBanner\("Você está offline\."\);/);
  assert.match(app, /netBanner\("Conexão retomada\."\);/);
  assert.match(app, /splash\.remove\(\)/);
});

test("seção nunca sem título (Em alta restaurada)", () => {
  assert.doesNotMatch(app, /hideTitle/);
  assert.match(app, /fallback\[list\[0\]\?\.type\] \|\| "Explorar"/);
});

test("busca: um X só, sugestões do catálogo e sem tooltip de arrastar", () => {
  assert.match(css, /::-webkit-search-cancel-button/);
  assert.doesNotMatch(app + html, /Arraste para a biblioteca/);
  assert.match(app, /api\.searchSuggestions\(query\)/);
  assert.match(app, /setTimeout\(\(\) => loadSuggestions\(input\.value, box\), 300\)/);
  const json = { contents: [{ searchSuggestionsSectionRenderer: { contents: [
    { searchSuggestionRenderer: { suggestion: { runs: [{ text: "mixtape " }, { text: "supernova" }] } } },
    { searchSuggestionRenderer: { suggestion: { runs: [{ text: "Mixtape Supernova" }] } } },
    { historySuggestionRenderer: { suggestion: { runs: [{ text: "matuê" }] } } },
  ] } }] };
  assert.deepEqual(parseSearchSuggestions(json), ["mixtape supernova", "matuê"]);
});

test("PC: fila e letra separadas, letra sincronizada karaokê", () => {
  assert.doesNotMatch(html, /drawer-tabs|side-tab-|id="tab-/);
  assert.match(html, /id="now-panel-side-title"/);
  assert.match(app, /now-panel-side-title.*label/s);
  assert.match(css, /#now-panel-side\[data-tab="lyrics"\] \.lyric-line,[\s\S]*font-weight: 900/);
  assert.match(app, /seekToLyric\(Number\(el\.dataset\.time\)\)/);
});

test("sem duplicata de recomendação e ícone do tile de artista centrado", () => {
  assert.match(app, /suppressTitle: \/talvez você também goste\|você também pode gostar\/i/);
  assert.match(app, /suppressTitle\?\.test\(rawTitle\) \? ""/);
  assert.match(css, /\.highlight-tile\.is-artist \.highlight-cover \.cover-fallback \{ display: grid; place-items: center; \}/);
  assert.match(css, /\.highlight-tile\.is-artist \.highlight-cover \.cover-fallback svg \{ width: 22px; height: 22px; display: block; margin: auto; \}/);
});

test("descoberta só no Explorar; home pagina na 1ª abertura", () => {
  const home = app.slice(app.indexOf("async function renderHome"), app.indexOf("// ---------- Explorar/paradas"));
  // A home traz só as primeiras prateleiras; o resto vem do token de
  // continuação, buscado só quando o placeholder entra na tela —
  // visível na primeira abertura, carrega sem trocar de tela.
  assert.match(home, /homeMoreHtml\(homeContinuationToken\)/);
  assert.match(app, /function observeHomeMore\(feed\)/);
  assert.match(app, /api\.homeContinuation\(token\)/);
  assert.doesNotMatch(home, /lazyCatalogHtml\("(explore|charts|releases|moods|podcasts)/);
  assert.match(css, /\.category-card \{[^}]*border: 0;/s);
});

test("home PC: chips, tiles 2 linhas e cor do topo pelo hover", () => {
  assert.match(app, /HOME_CHIPS = \[\["tudo", "Tudo"\], \["musica", "Música"\],\s+\["podcasts", "Podcasts"\], \["audiolivros", "Audiolivros"\]\]/);
  assert.match(app, /data-action="home-chip"/);
  assert.match(app, /wireHomeTopColor\(\)/);
  assert.match(app, /mouseenter.*apply\(tile\)/s);
  assert.match(app, /--home-top-color.*gradientColor\(color\)\.css/);
  assert.match(css, /@property --home-top-color/);
  assert.match(css, /transition: --home-top-color 0\.45s ease/);
  assert.match(css, /\.home-chips \.chip\.is-active \{ background: var\(--text\); color: var\(--bg\); \}/);
  assert.match(css, /@media \(max-width: 1023px\) \{\n  \.home-chips \{ display: none; \}/);
});

test("Explorar após busca limpa o termo; home em cards, lista fora dela", () => {
  assert.match(app, /function openExplore\(\) \{\s+searchQuery = "";/);
  assert.match(app, /b\.dataset\.view === "search" \? openExplore\(\)/);
  assert.match(app, /homeCards: true/);
  assert.match(app, /allTracks && !homeCards/);
  const home = app.slice(app.indexOf("function homeSectionHtml"), app.indexOf("function relatedFromArtistData"));
  assert.doesNotMatch(home, /trackRowHtml/);
  assert.match(app, /cachedExplore\?\.length/);
  assert.match(app, /TTL\.discovery/);
  assert.match(app, /TTL\.charts/);
});

test("painel Tocando agora: seção só aparece pronta, Mostrar mais no fim", () => {
  assert.doesNotMatch(html, /Role para ver/);
  assert.match(html, /id="section-lyrics-preview" hidden/);
  assert.match(html, /id="section-artist" hidden/);
  assert.match(html, /id="section-related" hidden/);
  assert.match(app, /function revealPlayerSection/);
  assert.match(app, /hidePlayerSections\(\);/);
  assert.match(css, /\.player-section\[hidden\] \{ display: none; \}/);
  const related = app.slice(app.indexOf("async function loadRelatedSection"), app.indexOf("// ---------- Fila e letra"));
  assert.doesNotMatch(related, /relatedHead/);
  assert.match(related, /related-more" data-action="expand-section"/);
  assert.ok(related.indexOf("related-extra") < related.indexOf("related-more"));
});

test("miniplayer mobile: adicionar à playlist à esquerda do play", () => {
  const actions = html.slice(html.indexOf('id="player-actions"'), html.indexOf("</footer>"));
  assert.ok(actions.indexOf('id="mini-add-playlist"') > -1);
  assert.ok(actions.indexOf('id="mini-add-playlist"') < actions.indexOf("play-btn-mini"));
  assert.match(actions, /id="mini-add-playlist"[^>]*aria-label="Adicionar à playlist"/);
  assert.match(css, /@media \(min-width: 1024px\) \{ #mini-add-playlist \{ display: none; \} \}/);
  assert.match(app, /#mini-add-playlist"\)\?\.addEventListener\("click"[\s\S]*?openOptionsMenu\(playlistSubmenu\(track\)/);
  assert.match(app, /closest\('\[data-t="play"\], #bar-add, #mini-add-playlist, \[data-listen-open\]'\)/);
});

test("busca filtrada em lista vertical igual a Músicas, Tudo intacto", () => {
  assert.match(app, /sectionsHtml\(sections, \{ endpoint: "search", listRows: Boolean\(filter\) \}\)/);
  assert.match(app, /function itemRowHtml\(item, sectionTitle = ""\)/);
  assert.match(app, /body\.dataset\.rows === "1"/);
  assert.match(css, /\.item-row\.is-artist \.item-row-cover \{ border-radius: 50%; \}/);
  assert.doesNotMatch(css, /\.item-row\.is-video/);
});

test("Tocando agora: skeleton, letra/artista imediatos, sem letra some", () => {
  assert.match(app, /showPlayerSectionSkeleton\("#section-lyrics-preview"\)/);
  assert.match(app, /showPlayerSectionSkeleton\("#section-artist"\)/);
  assert.match(app, /loadLyricsPreviewSection\(\);\s*\n\s*loadArtistSection\(\);/);
  assert.match(app, /if \(!lyricsState\.synced\?\.length && !lyricsState\.plain\) \{\s*\n\s*hidePlayerSection\("#section-lyrics-preview"\);/);
  assert.doesNotMatch(app, /box\.innerHTML = `<p class="muted">Não foi possível carregar a letra\.<\/p>`/);
  assert.match(css, /\.sk-photo \{ height: 160px;/);
});

test("painel PC: seções menores, título numa linha, mobile intacto", () => {
  assert.match(css, /#now-panel \.section-head h2 \{\s*\n\s*font-size: 16px; white-space: nowrap;/);
  assert.match(css, /#now-panel \.shelf \{ grid-auto-columns: 112px; gap: 12px; \}/);
  assert.match(css, /#now-panel \.card-title \{ font-size: 13px;/);
});

test("service worker não serve interface da versão anterior", () => {
  const sw = readFileSync(new URL("../app/sw.js", import.meta.url), "utf8");
  assert.match(sw, /"version\.js"/);
  assert.match(sw, /caches\.open\(CACHE\)\.then\(\(cache\) => cache\.match/);
  assert.doesNotMatch(sw, /caches\.match\(event\.request\)/);
});
