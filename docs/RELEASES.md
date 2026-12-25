# Releases

Uma release por versão (versionamento semântico), reunindo os artefatos
de todas as plataformas, nomeados com a versão:

- Android: `Muux-<versão>-android.apk` (instalável direto; assinatura de
  depuração por enquanto).
- Windows: `Muux_<versão>_x64-setup.exe` (instalador NSIS via Tauri, sem
  certificado de assinatura — o SmartScreen pode avisar na primeira
  instalação).
- Linux: `Muux_<versão>_amd64.AppImage` e `Muux_<versão>_amd64.deb`.
- Web: `Muux-<versão>-web.zip` (interface/PWA).
- `SHA256SUMS.txt` com as somas de verificação de todos os arquivos.

## Como sai uma release

O workflow `.github/workflows/releases.yml` roda a cada envio para a
`main` (e manualmente, por `workflow_dispatch`):

1. Lê a versão do `package.json` da raiz — é a fonte única da versão; a
   interface, o service worker, o Tauri e o Android acompanham.
2. Roda a suíte de testes.
3. Constrói Android, Windows, Linux e o pacote web em paralelo.
4. Publica ou atualiza a release `v<versão>` com os artefatos, os
   checksums e as notas de `docs/NOTAS-<versão>.md`.

Para lançar uma versão nova: suba a versão no `package.json` (e nos
metadados que a acompanham), escreva `docs/NOTAS-<versão>.md` em
linguagem de usuário e envie para a `main`.

No Android, o `versionCode` acompanha a versão (1.0.0 → 10000).
