# Arquitetura

O Muux não tem servidor próprio. Cada aparelho fala direto com a API
interna do YouTube Music, e todos os dados do usuário (biblioteca,
histórico, downloads, configurações e sessões de importação) ficam no
aparelho.

```text
[Windows] [Linux]        [Android]          [Web/PWA]
   Tauri v2 (Rust)        Capacitor          navegador
        \                    |                  /
         ------ interface única (app/) --------
                          |
              API interna do YouTube Music
```

## Peças

- **`app/`** — interface e lógica em HTML/CSS/JavaScript sem framework:
  player, busca, biblioteca, downloads, letra, estatísticas, importar
  playlists e Ouvir junto. A mesma interface roda em todas as
  plataformas; recursos que só existem numa plataforma aparecem só nela.
- **`src-tauri/`** — casca de PC em Tauri v2. O processo em Rust serve
  a interface em `http://localhost:47821` e expõe a ponte
  `window.muuxDesktop`: chamadas de rede sem CORS, download de áudio em
  trechos, fetch restrito da importação e Discord Rich Presence por IPC
  local com o Discord aberto na máquina.
- **Web/PWA** — sem ponte nativa, o navegador bloqueia a chamada direta
  ao InnerTube (CORS). A camada de dados (`app/api.js`) tenta então uma
  fila de proxies CORS públicos, com reserva entre eles: o que responde
  com JSON do InnerTube vira o preferido da sessão e o que falha entra
  em espera por 1 minuto. Só chamadas anônimas de catálogo/player
  passam por proxy — cookie, login e importação nunca. Todos os
  proxies falhando, a interface mostra o erro e oferece o aplicativo.
  O Discord não funciona na web: o canal WebSocket local do Discord
  desktop é depreciado e recusa a conexão vinda do navegador
  (testado em 2026-12-25); presença é só no aplicativo de PC.
- **Android** — Capacitor sobre a mesma interface, com o plugin local
  `plugins/muux-login` para login de importação (Spotify/YouTube) em
  WebView e controles de mídia do sistema. A sessão fica só no aparelho.

## Ouvir junto

Salas com código de 4 dígitos, sem conta e sem servidor do projeto: os
aparelhos se conectam direto (WebRTC), com sinalização por broker público
e reserva automática quando a rede bloqueia a conexão direta. O
anfitrião é a fonte da verdade (faixa, posição, fila); qualquer pessoa
pode controlar a reprodução para todos, pausar é individual e retomar
ressincroniza com a sala. Se o anfitrião sair, a pessoa mais antiga na
sala assume com o mesmo código. Nenhum áudio passa por servidor nenhum:
cada aparelho reproduz a própria cópia do stream.

## Regras da integração

- Catálogo e stream são caminhos separados, cada um com rotas de reserva
  quando o serviço bloqueia uma delas.
- Respostas da API são normalizadas para modelos próprios do Muux, com
  parser defensivo para campo faltante.
- Cookie ou sessão de uma conta nunca sai do aparelho nem é compartilhado
  com outra pessoa, inclusive no Ouvir junto.
- A versão em áudio é preferida à versão em vídeo da mesma música; vídeo
  só entra quando não há áudio equivalente.
