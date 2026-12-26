# Muux 1.0.2

Correções:

- Web: corrigidos os erros de CORS que impediam o catálogo de carregar
  no navegador. Como o YouTube não libera a leitura direta por outro
  site, a versão web agora busca o catálogo por proxies CORS públicos,
  com reserva entre eles: se um estiver fora do ar ou no limite de
  uso, o próximo assume, e o que funcionou fica como preferido na
  sessão. Só as buscas anônimas passam por esses proxies — login,
  importação e suas sessões continuam fora da web e nunca saem do
  aparelho. Se todos os proxies falharem, a tela mostra o erro e
  oferece baixar o aplicativo, como antes.
