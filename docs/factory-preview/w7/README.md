# Factory no OxeChat · W7

**Objetivo** — identificar o bloqueio, a pessoa ou papel responsável e a próxima ação sem procurar esses dados em outras abas. A meta de 9,5 segue o [plano de avaliação](../../plans/factory-w6-ux-ui.md). A etapa técnica não substitui o teste com participantes.

## O que mudou

- O cabeçalho associa a etapa reprovada ao papel responsável. Quando há várias falhas, mostra a contagem e abre a lista filtrada. O status anuncia mudanças de forma discreta.
- O atalho **Ver evidência** abre o detalhe. Escape retorna ao acionador, inclusive quando a ação principal mudou durante a seleção. Em telas estreitas, os controles têm uma área maior e há espaço entre a ação e os dados técnicos.
- Os cartões usam o texto visível como nome acessível. Os leitores recebem a contagem do gate, o estado e as dependências de código ou controle. Os ícones repetidos ficam fora da leitura.
- A entrada do Chat e o painel agrupam notificações recebidas na mesma rodada do JavaScript. O painel lê a revisão mais recente. A renderização dos dados de cada cartão é memoizada por valores simples, mesmo quando a ponte clona o snapshot. Não há atraso artificial para aguardar novos eventos.

- As mensagens dos dois idiomas estão nos catálogos de Thread. O botão de nova tentativa usa **Tentar de novo**, conforme o glossário do Chat.

- O painel usa o Dialog expansível do aplicativo. Em 1280 × 800 o teste exige que o botão de copiar SHA fique visível antes da rolagem. O redimensionamento conserva a execução.

## Evidências visuais

[W6](before.png) e [W7](after.png) usam a mesma execução, resolução e tema. As imagens usam dados sintéticos localizados. Nenhuma imagem inclui dados da conta do provedor.

| Estado | Desktop | Largura de 390 px |
| --- | --- | --- |
| Proposta | [Equipe](proposed-1440-overview.png) | [Equipe](proposed-390-overview.png) |
| 3/4 bloqueado | [Fluxo](failedGate-1440-overview.png) · [Prova](failedGate-1440-pt-BR-light.png) | [Fluxo](failedGate-390-overview.png) · [Detalhe](failedGate-390-pt-BR-dark.png) |
| CI pendente | [PT-BR](ciPending-1440-overview.png) · [EN](ciPending-1280-en-dark.png) | [Fluxo](ciPending-390-overview.png) |
| Merge confirmado | [PT-BR](merged-1440-overview.png) · [EN](merged-1440-en-light.png) | [Fluxo](merged-390-overview.png) |

## Validação da jornada

- O teste com Codex autenticado abriu um projeto Git temporário com banco e perfil de teste. O modelo descobriu a Factory pelo MCP interno, consultou as capacidades e recomendações, submeteu uma proposta sintética e pediu decisão. A execução terminou em `awaiting_approval`. O teste confirmou o mesmo HEAD, estado da árvore e uma única worktree. Esta rodada usou o cenário de proposta da frente de backend, com workers desativados. Não houve execução livre de uma demanda real nem entrega a uma forge externa.
- A validação de execução com painel fechado, falha 3/4, correção, novo SHA, 4/4 e confirmação de merge usa o serviço, SQLite e Git local com agentes determinísticos e forge simulada. O teste não atribui o resultado dessa etapa ao Codex autenticado.
- Em outro cenário, o painel recebeu uma proposta controlada pelo teste Electron. Confirmou rascunho, mesmo elemento de conversa, posição e foco. A segunda abertura com zoom nativo de 200% verificou nome acessível, largura do painel, detalhe compacto e retorno de foco. O teste do preload rejeitou o projeto ausente e o campo de identidade indevido.
- A matriz passou nas 108 combinações de nove cenários, dois idiomas, claro e escuro e três janelas. O script mede títulos, abas e cartões. A rodada de acessibilidade exercitou quatro combinações, leitura da árvore AX do Chromium, axe no fluxo, teclado e 20 ciclos por combinação. A geometria passou com 1, 4 e 12 verificações. A árvore AX não testa a fala de um leitor de tela.
- A primeira tentativa de rótulo explícito falhou na regra de correspondência do axe. A composição final deriva o nome do conteúdo. Uma rodada intermediária falhou por concatenação no ambiente DOM e por uma negativa de coordenação em um teste do backend. A repetição isolada passou nos 29 testes e a seleção integrada nos 617 testes em 14 arquivos. Com a migração para os catálogos e mais testes de tradução, a seleção passou nos 654 testes de 24 arquivos. Após a adequação final do diálogo, 203 testes de componentes, textos e interface passaram em outra seleção. As duas seleções se sobrepõem. A negativa não foi reproduzida. Sua causa segue indeterminada.

## Desempenho

[Dados brutos](timings.json) de 20 observações por versão, alternando a ordem entre W6 e W7 no mesmo Chromium. Cada cenário começa em página nova. A reabertura usa a mesma página. O p95 corresponde à 19ª amostra ordenada. Os tempos incluem Playwright e a espera por dois quadros. A carga da máquina varia. Compare as versões dentro da mesma rodada.

| Operação em ms | Mediana W6 | Mediana W7 | p95 W6 | p95 W7 |
| --- | ---: | ---: | ---: | ---: |
| Primeira abertura | 680 | 687,5 | 730 | 711 |
| Reabertura | 255,5 | 259 | 271 | 297 |
| Um cartão | 74,5 | 73,5 | 109 | 87 |
| Rajada de 100 revisões | 69 | 69,5 | 76 | 78 |
| Fechar | 33 | 33 | 35 | 34 |

Na comparação final, nenhum aumento superou 10%. Os resultados variam. Em uma rodada intermediária, antes da migração dos catálogos, o p95 do fechamento subiu de 35 para 51 ms. O conjunto final não comprova ganho consistente de velocidade. Os testes unitários confirmam duas consultas ao serviço para a abertura e a rajada juntas, mais uma única consulta do cartão contextual para 100 notificações síncronas do mesmo plano.

Uma [medição adicional](close-profile.json) comparou 20 fechamentos por versão a partir da tecla Escape. O observador foi instalado antes do pressionamento para registrar a retirada do diálogo do DOM. A primeira instrumentação foi tardia e excedeu o prazo. A rodada corrigida mediu o primeiro callback de animação após a retirada, não a apresentação física da imagem.

| Intervalo em ms | Mediana W6 | Mediana W7 | p95 W6 | p95 W7 |
| --- | ---: | ---: | ---: | ---: |
| Escape até a retirada do DOM | 2 | 2,15 | 4,1 | 4,1 |
| Escape até o próximo quadro | 15,1 | 14,9 | 16,2 | 17,8 |
| Ação completa do Playwright | 33 | 33 | 52 | 49 |

O custo da remoção não explica sozinho o tempo total. As duas versões ficam próximas nesta máquina, sem evidência de que a regressão anterior tenha sido eliminada em outros ambientes.

## Limites da validação geral

A verificação dos módulos nativos passou para ABI 149. O build final manteve a entrada em 283 kB para 299 kB, com 33,15 kB de JS e 12,96 kB de CSS para o painel sob demanda. O typecheck integrado passou. O lint geral registrou 323 avisos e nenhum erro. Após o ajuste do diálogo, o lint focal também passou. No build final, uma execução do teste do preload excedeu o prazo de encerramento do Electron. A repetição dos dois casos de Electron passou em 17,7 s sem alterar prazos.

Os comandos gerais de Electron, E2E, visual e bench:ui foram iniciados com parada na primeira falha. Seus resultados não certificam as suítes completas. Nenhum teste, limite ou imagem de referência foi alterado para permitir uma aprovação.

| Comando | Resultado observado |
| --- | --- |
| test:electron | 4.873 passaram antes da falha de textos fora dos catálogos. Os textos foram migrados. O teste de cópia e o glossário passaram depois. A segunda rodada geral registrou 7.675 aprovações antes de detectar a classe própria no diálogo. A classe foi removida e os testes de aceitação F1 passaram na seleção de 203. Não houve terceira rodada geral. |
| test:e2e | 14 passaram antes de um timeout no diálogo de aprovações. O cenário passou em 4 s na repetição isolada. Outros 409 não rodaram nessa execução. |
| test:visual | 5 passaram e 63 ficaram sem execução. A referência versionada de empty-light-desktop mede 1024 × 728 e a captura atual 1280 × 800. O teste solicita 1280 × 800. A causa da divergência entre ambientes não foi comprovada. |
| test:a11y | Os 4 casos gerais passaram. |
| bench:ui | 2 passaram e 21 ficaram sem execução. Primeiro conteúdo de Chat frio em 299,3 ms para o limite de 192,5 ms. Também houve falhas em Code, Query e Aparência. É uma medição do aplicativo e não da abertura da Factory. |

A primeira verificação TypeScript encontrou TS2345 em `e2e/helpers/factory-workers.ts` do backend. A cópia canônica atualizada já continha a correção quando foi revalidada. A frente de backend foi consultada somente em leitura. O teste com Codex aconteceu antes da migração dos catálogos. Os testes de contrato, teclado e zoom foram repetidos no build final.

## Reprodução

Trabalhe em uma cópia descartável da base 5a8cd428 com as mudanças de frontend e os arquivos canônicos da frente de backend. Consulte o [registro de execução](verificacao.json) para versões, comandos e medições. Não publique nem compartilhe perfis, prompts privados ou credenciais. O teste opcional de provedor usa a conta autenticada com dados sintéticos e consome inferência.

```sh
npm run verify:native
npm run typecheck
npm run lint
npm run build
npm run test:e2e -- e2e/factory-panel.spec.ts e2e/factory.spec.ts
npm run test:a11y
node tests/fixtures/factory-preview.mjs
node tests/fixtures/factory-matrix.mjs
node tests/fixtures/factory-matrix.mjs --bench
node tests/fixtures/factory-matrix.mjs --close-profile
```

O Chromium instalado pode ser selecionado por FACTORY_CHROMIUM. As duas comparações precisam da variável FACTORY_BASELINE com o caminho da pasta que contém Factory da W6. A referência desta execução foi uma cópia local anterior às edições. A reversão envolve os componentes, os catálogos de Thread e os testes, sem modificação da persistência ou das permissões do Main.

## Homologação

A aprovação de 9,5 exige a [rubrica e as seis tarefas](../../plans/factory-w6-ux-ui.md), dois revisores independentes e oito participantes. Faltam essas observações e os testes manuais com leitor de tela. Os testes automáticos não fornecem uma nota de usabilidade.
