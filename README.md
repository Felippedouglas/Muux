# Muux

Player de música para **Windows, Linux, Android e web**, com catálogo e
reprodução baseados no YouTube Music. Sem servidor próprio: cada aparelho
fala direto com o serviço, e os dados (biblioteca, histórico, downloads e
configurações) ficam no aparelho.

## Recursos

- Busca inteligente (artistas, músicas, álbuns, playlists e podcasts),
  página inicial, explorar, páginas de artista, álbum e playlist.
- Player completo: fila com histórico, letra sincronizada, capa animada,
  reprodução em segundo plano e teclas de mídia.
- Preferência pela versão em áudio da música quando existe uma versão em
  vídeo equivalente.
- Biblioteca local, playlists próprias, favoritos e downloads para ouvir
  offline.
- Importação de playlists do Spotify e do YouTube, com login feito no
  próprio aparelho.
- **Ouvir junto**: crie uma sala, compartilhe o código de 4 dígitos (ou o
  QR code) e ouçam a mesma música, juntos — em qualquer rede, sem conta.
  Qualquer pessoa na sala pode trocar de música, mexer na fila e buscar
  posição para todos; pausar é individual e, ao retomar, a reprodução
  ressincroniza com a sala. Se quem criou a sala sair, outra pessoa assume
  com o mesmo código.
- **Discord Rich Presence** no computador: mostra no perfil o que está
  tocando, conectando direto com o Discord aberto na máquina, sem login e
  sem abrir o navegador. Aparece com uma música tocando e o
  compartilhamento de atividade ligado no Discord (Privacidade de
  atividade).
- Estatísticas de audição (24 horas, 7 dias, mês e total), só com dados do
  aparelho.
- Atualização pelo próprio aplicativo, a partir das releases oficiais
  deste repositório, com confirmação antes de instalar.

## Baixar

Na página de [releases](https://github.com/Felippedouglas/Muux/releases),
pegue o arquivo da sua plataforma:

| Plataforma | Arquivo |
| --- | --- |
| Android | `Muux-<versão>-android.apk` |
| Windows | `Muux_<versão>_x64-setup.exe` |
| Linux | `Muux_<versão>_amd64.AppImage` ou `Muux_<versão>_amd64.deb` |
| Web | `Muux-<versão>-web.zip` (interface/PWA) |

Cada release traz `SHA256SUMS.txt` com as somas de verificação dos
arquivos.

Avisos de instalação:

- **Windows**: o instalador ainda não tem assinatura digital, então o
  SmartScreen pode mostrar "O Windows protegeu o computador". Para
  continuar: **Mais informações → Executar assim mesmo**.
- **Android**: o APK é instalável direto (fora de lojas); o sistema pede
  permissão para instalar de fontes desconhecidas.
- **Linux**: o AppImage pode precisar de permissão de execução
  (`chmod +x Muux_*.AppImage`).

## Limitações

- O Muux usa a API interna (não oficial) do YouTube Music. Não existe API
  oficial para isso, então mudanças do lado do Google podem quebrar busca
  ou reprodução até sair uma correção.
- Na web, o navegador bloqueia as chamadas diretas ao YouTube Music
  (CORS), então o catálogo passa por proxies CORS públicos, com reserva
  entre eles. Proxy público pode ficar lento, bater limite de uso ou
  sair do ar — nesse caso a web mostra o erro e oferece o aplicativo.
  Só as buscas anônimas passam por proxy: login e importação continuam
  fora da web, e nenhuma sessão sai do aparelho. Para a experiência
  completa e estável, use os aplicativos de Windows, Linux ou Android.
- O Discord Rich Presence funciona apenas no aplicativo de PC, com o
  Discord aberto no computador. No site não funciona nem com o Discord
  aberto na mesma máquina (o Discord recusa a conexão vinda do
  navegador), e no celular o Discord de lá não expõe esse canal.
- O Muux não é afiliado ao YouTube, ao Google ou ao Discord.

## Arquitetura

Uma única interface (`app/`, HTML/CSS/JavaScript sem framework) roda em
todas as plataformas:

```text
app/            interface e lógica (player, busca, biblioteca, ouvir junto)
src-tauri/      casca de PC em Tauri v2 (Rust): serve a interface em
                localhost e expõe a ponte nativa (rede sem CORS, download
                de áudio, Discord por IPC local)
plugins/        plugin Capacitor de login/importação e mídia (Android)
scripts/        build e sincronização de versão
tests/          suíte de testes (node --test)
docs/           arquitetura, releases e notas de versão
```

- **PC**: [Tauri v2](https://tauri.app) — instalador leve, sem embutir um
  navegador inteiro.
- **Android**: [Capacitor](https://capacitorjs.com) sobre a mesma
  interface.
- **Ouvir junto**: conexão direta entre os aparelhos (WebRTC), com
  sinalização por broker público e reserva automática quando a rede
  bloqueia a conexão direta. Nenhum áudio passa por servidor do projeto.

Detalhes em [docs/ARQUITETURA.md](docs/ARQUITETURA.md).

## Rodar em desenvolvimento

Pré-requisitos: Node.js 24+ e, para o PC, Rust (rustup). No Windows,
também o Visual Studio Build Tools com C++; no Linux, as bibliotecas do
WebKitGTK (veja o workflow em `.github/workflows/releases.yml`).

```bash
npm install
# ícones do PC (uma vez, antes do primeiro build):
base64 -d src-tauri/icons/icon.png.b64 > src-tauri/icons/icon.png
base64 -d src-tauri/icons/icon.ico.b64 > src-tauri/icons/icon.ico
npm test        # suíte de testes
npm start       # aplicativo de PC (Tauri, modo desenvolvimento)
```

No modo desenvolvimento, alterar arquivos em `app/` recarrega a janela
do aplicativo de PC sozinho.

Android:

```bash
npm install
npx cap add android   # só na primeira vez
npx cap sync android
cd android && ./gradlew assembleDebug
```

Instaladores de PC:

```bash
npm run dist:win     # Windows (NSIS)
npm run dist:linux   # Linux (AppImage e .deb)
```

## Releases

As releases são geradas pelo GitHub Actions a cada envio para a `main`:
testes, APK Android, instalador Windows, AppImage/.deb Linux e pacote web,
publicados juntos com checksums. As notas de cada versão ficam em
`docs/NOTAS-<versão>.md`. Veja [docs/RELEASES.md](docs/RELEASES.md).

## Licença

Ainda não definida.
