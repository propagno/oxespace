# Factory no OxeChat

Consulte a [W7 com a validação do Codex, zoom nativo, acessibilidade e desempenho](w7/README.md) e a [W6 com o roteiro de avaliação](w6/README.md). Os resultados abaixo registram as etapas anteriores.

## Uso

Abra Factory em Agentes ou na barra de Trabalho delegado. Em uma conversa com a ponte disponível, use Factory acima do compositor. Ao receber uma mudança de proposta do Main, o Chat oferece **Revisar plano** para a execução daquele projeto. O evento v1 identifica o projeto e a execução. Ele não identifica a conversa que criou a proposta.

Escolha uma execução na fila. Na Equipe, confira os responsáveis, entradas, permissões, entregáveis, critérios e limites. Quando a revisão estiver disponível, use **Editar papel** para alterar a responsabilidade e o entregável. Se o Main oferecer perfis alternativos, selecione um e valide as alterações. Uma revisão concorrente preserva a seleção para consulta. Confira os campos antes de reaplicar na versão atual. A nova proposta precisa de aprovação própria.

Para guardar uma versão validada, expanda **Salvar plano como modelo** e dê um nome ao modelo. Ele fica no projeto e não cria um agente pessoal. A opção só aparece com a operação correspondente na ponte. Um nome já usado para outro plano não é sobrescrito.

No Fluxo, as linhas contínuas indicam dependência de código e as tracejadas indicam controle. Use Tab e Enter ou Espaço para abrir um nó. O gate abre a evidência quando há uma falha. Com várias, abre a lista filtrada dos requisitos reprovados. Escape volta ao resumo e outro Escape fecha o painel. A aba Evidências mostra os identificadores disponíveis para a tentativa. Pedir correção depende de uma ação autorizada, requisito reprovado e evidência vinculada ao SHA atual. A aba Atividade pagina o histórico e permite filtrar por origem e tipo.

Com o motor habilitado, aprovar deixa o plano em pausa até a sessão coordenadora solicitar o início pelo MCP. O painel oferece os comandos informados em `allowedActions` para a pessoa. Se apenas a sessão puder solicitar a correção, copie o pedido com os identificadores da prova e do SHA e envie na conversa original. Para tarefas vinculadas, abra o resumo de alterações, os eventos ou Trabalho delegado. A aprovação do plano não concede autorização de publicação. As solicitações de entrega da sessão passam pela confirmação do Main. Abertura de PR, CI e entrada na fila não confirmam integração.

## Validação local

Use os arquivos canônicos do backend em `shared/types/factory.ts` e `tests/fixtures/factory.ts`. Os testes integrados usam os módulos `service`, `policy`, `runtime`, `engine`, `identity`, `attempts` e `evidence` de `electron/main/services/factory` e as migrações `124_factory.sql` e `125_factory_runtime.sql` de `electron/main/db/migrations`. Na validação em worktrees separadas, use cópias idênticas temporárias nesses caminhos. Esses arquivos pertencem à frente de backend. O teste Playwright também precisa do preload com a API Factory.

- `npm run test:electron -- --maxWorkers=1 tests/unit/factory-ui.test.tsx tests/unit/factory-levels.test.ts tests/unit/factory-service-ui.test.tsx tests/unit/factory-lifecycle.test.tsx` valida o renderer, o algoritmo de níveis, o serviço SQLite e a recuperação no motor real. O último caso usa um repositório Git temporário, agentes determinísticos e uma forge simulada. Só o merge local nesse repositório é executado.
- `npm run test:e2e -- e2e/factory-panel.spec.ts` usa o Electron com dados sintéticos de conversa e uma notificação do processo principal.
- `node tests/fixtures/factory-preview.mjs` gera quatro capturas sintéticas no subdiretório `w7`. Se necessário, aponte `FACTORY_CHROMIUM` para o executável Chromium local. O script usa um bundle de teste em diretório temporário, sem perfil do aplicativo ou IPC real.
- As medidas do script incluem agendamento do navegador e Playwright. A primeira renderização mede a página de teste até dois frames. A abertura inclui escolher a execução. A atualização mede mudança de um nó e uma rajada de 100 revisões até a última etiqueta aparecer e dois frames. O fechamento aguarda a remoção da assinatura. Os números não são um benchmark do Chat completo.

## Limites e reversão

O snapshot permite consultar as evidências do candidato atual. O painel distingue parecer e job, mostra a fonte, a tentativa, o resultado e o resumo disponível. A referência de correção guarda o SHA anterior. O serviço não retorna todas as provas anteriores, comando, código de saída ou log completo por job. O resumo de diff e os eventos de tarefa dependem do vínculo de Delegation. O contrato não informa o ID da conversa coordenadora, método de merge, branches de todos os autores ou tentativa e responsável por evento. Os filtros de atividade usam tipo e origem. A validação local não usa contas externas, sessão Codex autenticada nem uma PR real.

Sem a ponte, a entrada contextual desaparece e o painel informa a indisponibilidade. Para reverter apenas a interface, remova as três entradas em ThreadSidebar, ThreadView e DelegatedWorkDialog e o diretório de componentes Factory junto com seus testes de interface. Fechar ou remover o painel não cancela execuções nem altera o banco.

## Resultados locais

Medições em milissegundos do renderer de teste, com uma observação por cenário. A página de teste inicial contém a entrada da Factory. A abertura inclui a seleção do run. Não há amostra anterior equivalente de primeira renderização do app no mesmo ambiente.

| Cenário | Página inicial | Abrir | Um nó | 100 revisões | Fechar |
| --- | ---: | ---: | ---: | ---: | ---: |
| [3/4, PT-BR claro 1440×900](failedGate-1440-pt-BR-light.png) | 809 | 987 | 105 | 88 | 12 |
| [4/4, EN escuro 1280×800](ciPending-1280-en-dark.png) | 274 | 620 | 67 | 62 | 16 |
| [Detalhe, PT-BR escuro 390×844](failedGate-390-pt-BR-dark.png) | 295 | 553 | 29 | 82 | 18 |
| [Merge, EN claro 1440×900](merged-1440-en-light.png) | 276 | 615 | 78 | 80 | 16 |

A prévia percorreu os cinco esquemas regionais em cada cenário, verificou a largura da página e confirmou zero assinaturas após três reaberturas adicionais por cenário. As capturas são do Mandacaru. A auditoria automática axe com regras WCAG A e AA passou nas quatro renderizações do fluxo. Também foram verificados Enter, Espaço, Escape, devolução de foco e a largura dos cartões em 640×400, área útil equivalente à janela 1280×800 ampliada em 200%. Essa simulação não cobre todos os efeitos do zoom nativo.

O build de referência marcou 282 kB para a entrada do renderer e 1135 kB para index e vendor. O build da implementação marcou 283 kB e 1135 kB. A superfície lazy mediu 25,83 kB de JS e 3,95 kB de CSS. Os limites originais passaram.

| Etapa | Evidência | Limite |
| --- | --- | --- |
| W0 | Contrato e fixtures idênticos aos do backend. Regressão de APP_VIEWS passou. | Sem captura anterior do Chat real. |
| W1 | Proposta, decisão, revisão após aprovação, salvamento de modelo e recuperação passaram com o serviço SQLite. | A resolução dos perfis foi simulada. |
| W2 | Motor real no teste integrado, com painel fechado durante a execução. | Host de tarefas determinístico em lugar de uma conta Codex. |
| W3 | Falha com 3/4 por um pedido duplicado em arquivo Git. A correção muda o SHA, reinicia as verificações e chega a 4/4. | A verificação local lê o conteúdo do commit. O teste não inicia um job remoto. |
| W4 | Abertura de PR não exibe integração. O teste confirma o SHA após fast-forward no repositório descartável e reconciliação pelo motor. | Push, PR, revisão e CI simulados. Nenhuma forge externa. |
| W5 | A regressão final passou em 597 testes de nove arquivos, incluindo 30 testes específicos da Factory. Os E2E de delegação e do painel e os quatro testes gerais de acessibilidade também passaram. | A auditoria automática não substitui a revisão manual com leitor de tela. |

## Regressões gerais e comparação

O teste `factory-panel.spec.ts` passou em 13,6 segundos com renderer e preload reunidos em diretório descartável. O Playwright abriu a proposta recebida por evento, selecionou o nó com Espaço, voltou com Escape e verificou o mesmo elemento da conversa, a rolagem, o rascunho e a devolução do foco. A conversa e a resposta ao canal `factory:get` usaram dados de teste. A integração com SQLite e Git foi exercitada separadamente em `factory-lifecycle.test.tsx`.

As duas suítes gerais foram iniciadas com parada na primeira falha para limitar o uso de memória. A suíte Electron passou em 467 testes antes de um timeout em `policy-change-gate.test.ts`. Todos os 33 casos desse arquivo passaram na repetição isolada. Na suíte E2E geral, nove casos passaram e o fluxo de teclado de `approvals.spec.ts` excedeu o prazo ao aguardar o texto de um diálogo. O caso passou em 8,3 segundos na repetição isolada. Os 412 casos restantes não foram executados nessa rodada. Essas repetições não comprovam aprovação das suítes completas.

A suíte visual parou após quatro aprovações e uma falha no workspace claro compacto, com 80 pixels diferentes para tolerância de 60. Uma repetição falhou no encerramento do Electron. Outra reproduziu a diferença em controles de Code. Ficaram 64 casos sem execução. A cópia isolada do commit 5a8cd428 reproduziu a falha de encerramento e gerou a mesma imagem de diferenças, com SHA-256 CCB36845575608D07273AA901CD51E043965FEEBDA35C2DF5922096B3D1ACCF7.

O bench:ui parou após dois casos aprovados e uma falha em desempenho percebido, com 21 casos sem execução. O primeiro conteúdo do Chat frio mediu 349,9 ms para o limite de 192,5 ms. Code, Query e Ajustes também excederam limites. Na cópia isolada de 5a8cd428, o mesmo teste falhou, com 363 ms na primeira medida do Chat frio. A carga e a memória disponível variaram entre as rodadas. Não é possível atribuir o custo à Factory com essas medições. Nenhum baseline foi alterado.
