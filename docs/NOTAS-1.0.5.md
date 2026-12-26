# Muux 1.0.5

Correções:

- Player expandido no celular: corrigida a navegação travada no
  topo. Arrastar para baixo agora minimiza o player (antes só pelo
  botão) e a tela volta a rolar normalmente a partir do topo, sem
  travar de novo ao voltar para ele. A causa era um valor invertido
  de direção do gesto no CSS, que entregava o puxar para baixo ao
  navegador e bloqueava a rolagem.
