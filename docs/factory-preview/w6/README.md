# Factory no OxeChat · W6

A meta de 9,5 permanece aberta. A nota 7 anterior foi uma impressão qualitativa. Para fazer uma comparação válida, use a mesma [rubrica](../../plans/factory-w6-ux-ui.md) nas duas versões.

## Percurso

Abra a proposta com **Revisar plano**. Confira na Equipe quem pode escrever, a responsabilidade, o entregável e o perfil. Revise as diferenças antes de validar alterações. Se a versão mudar, confira o rascunho antes de reaplicá-lo. Aprovar o plano não autoriza publicar ou integrar.

No Fluxo, o cabeçalho indica a situação e destaca uma decisão. Use o menu para comandos secundários. Abra a fila para consultar outras execuções. Escolher a execução atual preserva a seleção. Uma falha abre pelo gate ou por **Ver evidência**. Várias falhas abrem a lista filtrada. A folha compacta põe a ação após a prova. O histórico permite filtrar por origem e tipo.

Confira a tentativa e o SHA. Use **Pedir correção** quando autorizado. Se o coordenador precisar agir, copie o pedido e envie pela conversa original. Ao voltar, confira se o novo candidato passou e consulte as provas anteriores separadamente. Uma PR aberta com CI em andamento continua pendente. O cabeçalho só identifica a integração com a confirmação e o SHA de merge. Escape fecha o detalhe e depois o painel.

## Comparação visual

[Antes](before.png) e [depois](after.png) mostram a mesma execução sintética bloqueada em 1440 × 900, com a mesma massa de dados e sem seleção.

| Situação | Desktop | Celular |
| --- | --- | --- |
| Proposta | [Equipe](proposed-1440-overview.png) | [Equipe](proposed-390-overview.png) |
| Falha em 3/4 | [Fluxo](failedGate-1440-overview.png) · [Prova](failedGate-1440-pt-BR-light.png) | [Fluxo](failedGate-390-overview.png) · [Folha](failedGate-390-pt-BR-dark.png) |
| 4/4 com CI pendente | [PT-BR](ciPending-1440-overview.png) · [EN](ciPending-1280-en-dark.png) | [Entrega](ciPending-390-overview.png) |
| Merge confirmado | [PT-BR](merged-1440-overview.png) · [EN](merged-1440-en-light.png) | [Resultado](merged-390-overview.png) |

| Tema regional | Bloqueio | CI pendente |
| --- | --- | --- |
| Xingó | [3/4](failedGate-xingo.png) | [4/4](ciPending-xingo.png) |
| Terracota | [3/4](failedGate-terracota.png) | [4/4](ciPending-terracota.png) |
| Atalaia | [3/4](failedGate-atalaia.png) | [4/4](ciPending-atalaia.png) |
| Xilogravura | [3/4](failedGate-xilogravura.png) | [4/4](ciPending-xilogravura.png) |

As imagens usam fixtures clonados e descrições sintéticas localizadas. A prova de duplicação ilustra o parecer recebido. Os nomes, horários e identificadores não representam atividade de uma pessoa.

## Verificação técnica

- A regressão focal cobre os nove cenários, o seletor de projeto, a revogação de uma decisão, timeout de PR, ordem dos comandos, múltiplas falhas, histórico paginado de mil eventos, Delegation, OxeAgents, visões do app e tokens. Os 600 testes passaram nos nove arquivos. Uma rajada de cem revisões publicou apenas o estado inicial e o final com no máximo três leituras, incluindo a inicial.
- O ciclo do serviço usa SQLite e Git em repositório descartável, agentes determinísticos e uma forge simulada. A execução continua com o painel fechado. A reabertura recupera a falha, o candidato corrigido, a PR pendente e o SHA integrado localmente.
- O renderer de teste verifica leitura e seleção por teclado, retorno de foco, 20 ciclos de abertura por cenário, axe no diálogo de fluxo em quatro cenários, movimento reduzido e largura útil de 640 px. A verificação geométrica amostra os traçados a cada dois pixels com 1, 4 e 12 verificações e compara as posições dos cartões após mudar um estado.
- Passaram as 108 combinações, incluindo 12 variações de fila com título e nome de tarefa longos. A matriz combina nove cenários, dois idiomas, dois modos Mandacaru e três janelas. O teste inspeciona títulos, botões de navegação e nós. Uma janela de 640 px aproxima a largura de 1280 px com zoom de 200%. Falta validar zoom nativo e leitores de tela.

## Integração e limites

O cartão inicial aumentou a altura do Chat e deslocou a conversa em 9 px no primeiro E2E. O cartão final mantém uma linha com o objetivo e o botão de revisão. Use **Factory · v1** ou a versão indicada para consultar projeto, papéis, verificações e escrita. O teste Electron passou em 12,7 s após o ajuste. Ele confere o mesmo elemento, posição exata, rascunho e foco. Usa o preload do backend e uma resposta de teste do Main no canal de consulta.

A verificação nativa passou no ABI 149. O lint geral concluiu com 323 avisos e nenhum erro antes do último ajuste do cartão. O typecheck final e o ESLint focal passaram após o ajuste. O build final passou com 283 kB na entrada do renderer para o limite de 299 kB. A abertura da Factory carrega um módulo separado de 33,43 kB de JS e 12,17 kB de CSS. A execução focal no Electron usou um único worker. Não houve repetição integral das suítes gerais de Electron, E2E, visual, acessibilidade e bench:ui nesta etapa. [As falhas e limitações da etapa anterior](../README.md#regressões-gerais-e-comparação) continuam abertas. Nenhum limite foi alterado.

## Tempo observado

[20 medições alternadas por versão](timings.json) no Chromium local. Valores em ms. Abertura fria significa página nova. A quente reutiliza a página após fechar o painel. A abertura inclui o clique de entrada, a escolha da execução e a espera de dois quadros. O fechamento mede a tecla Escape até remover a assinatura e apresentar dois quadros. A rajada envia cem revisões consecutivas. O p95 é a 19ª observação ordenada.

| Operação | Mediana anterior | Mediana W6 | p95 anterior | p95 W6 |
| --- | ---: | ---: | ---: | ---: |
| Primeira abertura | 803,5 | 826,5 | 917 | 991 |
| Reabertura | 329,5 | 329,5 | 379 | 393 |
| Uma atualização | 86,5 | 91,5 | 106 | 104 |
| Rajada | 82 | 87 | 95 | 112 |
| Fechar | 34 | 50 | 70 | 67 |

Dois aumentos superaram 10%. O fechamento subiu 16 ms na mediana, aproximadamente um quadro a 60 Hz. O p95 caiu 3 ms. Na rajada, os dois maiores tempos da W6 foram 112 ms e o terceiro foi 97 ms. A mediana aumentou 5 ms. A medição inclui o agendamento de quadros e o acionamento pelo Playwright. Não isola o custo do React. Antes de homologar desempenho, medir no Electron com o mesmo perfil de carga e identificar os quadros que consomem mais tempo. O comparativo usa a entrada comum da Factory, sem o cartão contextual do Chat.

## Avaliação com pessoas

Use a [ficha dos revisores](avaliacao.csv) e o [registro anônimo de sessões](sessoes.csv). Os campos estão vazios. Dois revisores devem pontuar os cinco critérios de cada dimensão na ordem do plano, com 0, 1 ou 2. Ausência de evidência fica em branco e impede o cálculo. Resolver divergências por nova observação. Somar os cinco valores de cada dimensão e aplicar o peso indicado em percentual. Exigir nota ponderada de pelo menos 9,5 sem arredondamento, mínimo de 9 em cada dimensão e aprovação dos critérios críticos.

Alterne a ordem das versões para oito participantes. Registre as seis tarefas por versão, com quatro pessoas habituadas e quatro iniciantes, nos dois idiomas e com tecnologia assistiva. Exigir 7 de 8 reconhecendo estado, responsável e decisão em cinco segundos, 7 de 8 localizando a prova sem ajuda em dez segundos, 46 de 48 tarefas independentes e nenhuma decisão perigosa ou confusão entre PR e merge. Para leitores de tela, contar a partir do anúncio e avaliar os tempos separadamente.

## Reprodução e reversão

Use os contratos canônicos e o ambiente isolado descritos [na etapa anterior](../README.md). Com Chromium do Playwright instalado ou FACTORY_CHROMIUM apontando para o executável local, rode os comandos abaixo. O comparativo usa FACTORY_BASELINE apontando para uma pasta com a subpasta Factory da versão anterior. A versão pré-W6 estava em trabalho local. Para novas comparações, arquive a pasta src/components/Factory antes de editar.

```sh
node tests/fixtures/factory-preview.mjs
node tests/fixtures/factory-matrix.mjs
node tests/fixtures/factory-matrix.mjs --bench
```

Não há mudança de IPC, persistência ou autorização nesta etapa. Para reverter a interface, restaure a cópia anterior dos componentes e repita o percurso do Chat. Não altere execuções ou provas. O evento v1 identifica projeto e execução, sem identificar a conversa de origem. O histórico informa origem, sem autor individual ou tentativa em cada evento. O resumo usa as verificações observadas no candidato. A sessão real com provedor externo continua pendente.
