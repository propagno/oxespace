# Factory v1 — registro de validação

Branch local feat/factory-integrated, base 5a8cd428bda0ccdbab4a80bdc02c35fcd924242a,
manifesto 1.6.31. As mudanças locais das frentes de backend e frontend
foram reunidas sem alterar a main ou publicar o produto. As rodadas
anteriores com Codex e GitHub privado estão identificadas abaixo.

## Consolidação local

O Chat, a ponte e o Main usam o contrato v1 e as mesmas fixtures de teste.
O ajuste de entrega está incorporado nos componentes e nos catálogos.
Os cenários de aprovação pela interface agora fazem parte da suíte E2E
por padrão. O teste com inferência continua exigindo seleção explícita.
O [guia visual](../factory-preview/README.md) reúne as evidências da frente
de frontend. Para a lista completa de arquivos, consulte o diff da branch
em relação à base indicada acima.

O contrato v1 está em shared/types/factory.ts, blob c4217910. Os cenários
compartilhados estão em tests/fixtures/factory.ts, blob 3b9ff4bf.
Consulte [operação e recuperação](../FACTORY.md) para os exemplos de chamadas.

### Verificação da branch consolidada em 30/12/2026

Passaram verify:mcp, build com orçamento de bundle, typecheck e lint
(323 avisos, nenhum erro). A primeira execução completa de test:electron
teve 16 falhas em nove arquivos. Corrigimos a chave da fila, o texto de
nova tentativa e a resolução do workspace no Chat quando faltam dados da
plataforma. Na rodada com os nove arquivos e a Factory, 110 de 111 testes
passaram. A varredura R13 excedeu 5 s e passou isolada (6/6 no arquivo).

O E2E completo teve 321 aprovações, 15 falhas, 91 casos pulados e um
sem execução. As falhas passaram em rodadas focadas, incluindo os testes
de saída com 16 shells e a galeria. Os testes nativos sintéticos da Factory
agora limitam o Git ao protocolo local e desativam prompts no processo de
teste. O prazo de encerramento do Electron permanece em 15 s. A rodada
final passou duas vezes nos sete casos (14/14) com o comando abaixo.
As suítes completas não foram repetidas após as correções.

~~~sh
npm run test:e2e -- --repeat-each=2 e2e/factory-delivery-stage.spec.ts e2e/factory-integrated.spec.ts e2e/factory-panel.spec.ts e2e/factory.spec.ts e2e/ipc-sender-guard.spec.ts
~~~

## Entrega privada, falhas e estados de publicação

Em 30 de dezembro de 2026, o adaptador de GitHub de
`electron/main/services/factory/github.ts` foi executado com Git e GitHub CLI
reais em [um repositório privado de teste](https://github.com/propagno/factory-sandbox-527bf20eb3b3).
O repositório contém apenas orders.json e um workflow de teste. O diretório
de trabalho do OXESpace não foi enviado. O teste chamou o adaptador
diretamente com autorização delimitada ao destino descartável. O fluxo de
confirmações da sessão MCP até um remoto real continua sem teste conjunto.

| Operação | Resultado |
|---|---|
| Base | `1cf791134b481c64f5697183c22e13ff6ef82618` em main |
| Push | `b851fe61b966dcbfe194e50795fdb15c632abc36` em factory/offline-orders, seguido de PR_REQUIRED |
| PR | [#1](https://github.com/propagno/factory-sandbox-527bf20eb3b3/pull/1) aberta uma vez. Repetir create_pr encontrou a mesma PR, sem nova autorização nem envio. |
| CI | [GitHub Actions](https://github.com/propagno/factory-sandbox-527bf20eb3b3/actions/runs/52756989498) passou no candidato. Verificou que orders.json contém exatamente A e B nessa ordem. |
| Decisão | Mesmo com CI aprovado, a Factory não inferiu revisão ou merge. O repositório não exigia revisão e a PR estava limpa. O teste executou o squash externo via gh com --match-head-commit após conferir a base e o head. |
| Observação | A Factory retornou merged apenas com a resposta positiva da forge. [Commit resultante](https://github.com/propagno/factory-sandbox-527bf20eb3b3/commit/b326b4a741902d3af3d0ba6d1935c02864169788) confirmado também na ponta de main. |

O teste isolou a falha de transporte restringindo GIT_ALLOW_PROTOCOL
a file no processo de observação. A primeira consulta HTTPS falhou.
Ao restaurar o acesso, a leitura reencontrou a PR integrada sem envio.
Separadamente, o teste controlado em factory-runtime.native.test.ts perdeu
a resposta da criação da PR e ficou offline durante a reconciliação.
O serviço registrou REMOTE_UNKNOWN e retomou por observação, sem recriar a PR.

### Recuperação

- factory-crash.native.test.ts executa o serviço em um processo filho,
  com SQLite em disco e WAL. O processo sai abruptamente após a reserva,
  sem fechar o banco ou gravar o recibo. Um arquivo exclusivo representa
  o recurso externo. Quando presente, a retomada recupera o ID original.
  Na ausência do recurso, o serviço interrompe em SPAWN_UNKNOWN. Ambos
  os casos verificam integridade do SQLite e uma só tentativa.
- factory-delegation.native.test.ts encerra o registro da sessão coordenadora
  enquanto a tarefa está aceita. Outra sessão da mesma conversa retoma por
  MCP, com token novo e opt-in preservado. O token anterior é recusado.
  Repetir resume mantém a operação e os IDs. Git e Delegation são reais,
  o ThreadManager é controlado. Outra conversa não assume a propriedade.
- O teste de processo não encerra o Electron de uso pessoal. A queda e a
  reconexão foram exercitadas em cenários independentes. Não houve falha
  induzida em uma sessão autenticada de produção.

### Interface de entrega

O ajuste visual de entrega foi aplicado na branch consolidada. Ele deriva os
textos dos dados canônicos e mantém o contrato v1. O painel mostra o passo
pendente em vez de exibir espera pelo merge desde a primeira aprovação local.
Compare a [captura inicial](factory-integrated/factory-gate-4.png) e os
cenários controlados em [português](factory-integrated/push-pt-BR.png) e
[inglês](factory-integrated/push-en.png).

O build combinado passou nos orçamentos de Main, preload e renderer com
424/620, 27/42 e 283/299 kB. Passaram 55 testes da Factory em 11 arquivos.
Os testes de sete estados de entrega em dois idiomas e o teste do painel
passaram. Dois testes de aprovação excederam o prazo no encerramento do
Electron e passaram na repetição com o mesmo limite, junto com os dois
cenários de entrega. A fila de merge foi exercitada com dados controlados.
O typecheck conjunto e o ESLint dos arquivos de teste e de interface
alterados nesta rodada passaram. A suíte completa do produto não foi
repetida nesta rodada. A worktree de frontend permaneceu intacta.

## Aceite por etapa

| Etapa | Evidência | Limites observados |
|---|---|---|
| W0 | Nove cenários e contrato compilados. Preload validado no Electron e acesso do guest negado. | A apresentação do cartão e decisões no Chat pertence ao frontend. |
| W1 | Handlers de proposta e revisão usam SQLite. Codex autenticado enviou a proposta pelo MCP até a espera pela pessoa. | O teste forneceu um plano sintético. A composição livre pelo modelo e os demais provedores continuam sem validação real. |
| W2 | O teste factory-delegation.native usa um repositório temporário, banco SQLite, registros de execução, Delegation e ThreadDelegationHost reais. Duas chamadas start convergem. Há uma Thread de implementação e outra de revisão. A identidade de origem usa thread:<id> e o destino tem ID de workspace próprio. O prompt inclui briefing e skill selecionada, sem a nota privada de teste. | O gerenciador de Threads é simulado. O teste de perda de resposta usa um adaptador controlado. Reinício é testado recriando o serviço, sem matar o SO durante o spawn. |
| W3 | Git real recusa checkout adiantado e árvore suja. A revisão ocorre no commit do autor. O gate real 2/2 usa git-diff e parecer controlado. Em cenário separado, a falha em 3/4 exige prova e SHA para corrigir. O novo candidato chega a 4/4. | npm test em worktree e conflitos entre múltiplos autores ainda precisam de exercícios integrados. |
| W4 | A forge controlada cobre PR existente, CI pendente, fork e SHA trocado. Push, PR, CI e squash externo confirmados em GitHub privado. | Merge externo. Fila e proteções organizacionais sem certificação real. |
| W5 | Migrações, retomada, perda de resposta, correção, cancelamento, bloqueio de filho, escopo e mensagens atrasadas exercitados. Aprovação pelo painel confirmada na cópia combinada. | Queda do processo e reassociação testadas separadamente com adaptadores de teste. |

## Validação integrada do painel e do Main em 30 de dezembro de 2026

Foi usada uma cópia temporária dos arquivos das worktrees locais
`feat/factory-backend` e `feat/factory-frontend`, ambas em `5a8cd428`,
incluindo as mudanças ainda sem commit. O painel FactorySurface tinha blob
`bb2edf26`. A cópia recebeu os componentes React, traduções e testes da
frente visual. Foram mantidos os DTOs, fixtures, preload e Main do backend.
Nenhuma branch foi mesclada. O build e a verificação de bundle passaram.

- `e2e/factory-integrated.spec.ts` passou em inglês e português, nos temas
  claro e escuro respectivamente. Os dois casos levaram 21,9 s. A proposta
  foi criada via IPC nativo. O Chat recebeu a notificação, abriu o grafo e
  preservou o rascunho. O painel solicitou e confirmou a decisão. O teste
  conferiu revisão 3 e três eventos após recarregar a janela.
- `e2e/factory-live.spec.ts` passou em 9,7 min com as três opções indicadas
  no guia. Codex criou a proposta via MCP. O teste revisou perfis e check
  via IPC, abriu o plano no Chat e aprovou a versão 2 no diálogo real.
  O coordenador iniciou e solicitou correção via MCP. O painel ficou
  fechado durante o trabalho e foi reaberto para conferir cada gate.
  As decisões sobre os relatórios usaram a ponte de Delegation.
- [Bloqueio em 3/4](factory-integrated/factory-gate-3.png) na revisão 39
  com candidato `628f212433`. O requisito architecture falhou.
  [Aprovação local em 4/4](factory-integrated/factory-gate-4.png) na
  revisão 74 com candidato `af1622024b`. O Git confirmou ancestralidade.
  O painel mostrou a espera por autorização de push. O rótulo geral
  “Awaiting merge” já aparece antes da publicação. A indicação específica
  no cabeçalho esclarece a pendência. Não houve confirmação de merge.
- O teste verificou oito tarefas distintas e oito turnos de worker
  concluídos. Após encerramento normal e reabertura, o Main exigiu
  autorização, preservando SHA, IDs das tarefas e worktrees.
- Nas tentativas anteriores, o teste recusou um script Node adicional e
  deixou de acompanhar uma leitura de inbox posterior ao relatório. A
  proteção de fechamento reteve o aplicativo. O teste passou a separar a
  verificação de conteúdo da tarefa autora e a acompanhar cada turno até
  o fim. A política do produto permaneceu intacta.
- `npm run test:electron -- tests/unit/factory tests/integration/factory --maxWorkers=1`
  passou com 50 testes em nove arquivos. O cenário de pedidos é sintético,
  sem remoto, com o check determinístico git diff --check.
- `npm run typecheck` e ESLint dos três arquivos E2E alterados passaram.
  A regressão Playwright passou em 49,5 s com cinco testes nos arquivos
  factory-integrated, factory-panel, factory e ipc-sender-guard. O teste
  factory-panel usa fixtures de Chat e leitura simulada. Os dois casos
  factory-integrated e a jornada autenticada usam a ponte nativa.

## Rodada autenticada de 30 de dezembro de 2026

A busca na sessão preexistente retornou zero resultados para `factory`.
Em uma conversa nova no Electron compilado, Codex CLI 0.177.1 autenticado
via ChatGPT encontrou as ferramentas. A primeira tentativa parou na
confirmação do provedor e excedeu o prazo de encerramento. Após limitar
as respostas do teste às confirmações individuais previstas, o Playwright
passou em 1,7 min e a aplicação encerrou normalmente.

O histórico registrou seis chamadas concluídas em ordem, uma busca, duas
consultas da Factory, duas chamadas de plano e uma de controle. O preload
leu uma única execução em `awaiting_approval`. HEAD, estado do checkout e
quantidade de worktrees permaneceram iguais. Nenhuma aprovação de plano
ou execução de worker autenticado fez parte desta primeira rodada.

### Rodada com implementação, correção e reinício

Na mesma base, com `OXE_FACTORY_LIVE=codex` e `OXE_FACTORY_WORKERS=1`,
o Playwright passou em 18,3 minutos. O painel da Factory ficou fechado.
O teste usou a ponte da aplicação para revisar a proposta, conferir e
aprovar o plano sintético e decidir sobre relatórios. O coordenador Codex
recebeu instruções explícitas para iniciar e solicitar a correção por MCP.
Cada tentativa usou uma tarefa autora e três Threads revisoras Codex
com um perfil revisor distinto do autor. O teste conferiu oito IDs de
tarefa diferentes, os conteúdos de orders.json e a limpeza das worktrees.

| Revisão | Evidência observada |
|---|---|
| 5 | Plano revisto e aprovado no ambiente isolado. |
| 40 | Candidato `5191f043f9`, gate 3/4, bloqueado por `REQUIREMENT_FAILED`. O pedido B estava ausente. |
| 42 | Correção vinculada ao requisito, ao SHA e à prova. Gate reiniciado em 0/4. |
| 76 | Candidato `b323620986` descendente do primeiro, A e B presentes, gate 4/4, `awaiting_merge` com `PUSH_REQUIRED`. Nenhum remoto configurado. |
| Reabertura | Electron encerrado e iniciado no mesmo perfil de teste. Estado `interrupted` com `AUTHORITY_REQUIRED`. Mesmo SHA, IDs de tarefas e lista de worktrees. |

Houve tentativas anteriores interrompidas por perfil de teste ausente do
catálogo e confirmações de comandos fora do escopo, com estouro do prazo
de fechamento do Electron. O teste passou a cadastrar um perfil custom
com parentProvider codex e delimitar os comandos Git do autor. Nenhuma
regra de aprovação do produto foi alterada. A rodada exercitou encerramento
ordenado após o gate. A queda abrupta, a reassociação e o GitHub foram
validados separadamente na rodada de entrega privada descrita acima.
Os pareceres são critérios simples sobre um arquivo sintético. O check
determinístico executou git diff --check.

Os dois testes de `factory-git.test.ts` passaram. O transporte de teste
redirecionou a URL de exemplo para um remoto bare temporário e permitiu
somente protocolo local. A perda do recibo após o push resultou em uma
confirmação, um envio e reconciliação em `PR_REQUIRED`. O SHA enviado
era o candidato mesmo com HEAD adiante. A base permaneceu intacta.
A listagem de PRs nesse teste foi simulada. Em consulta separada, o GitHub
CLI autenticado leu uma PR já integrada com os campos usados pelo adapter,
dois SHAs de 40 caracteres e uma lista de checks.

## Verificações

- verify:native passou na ABI 149. verify:mcp passou. O catálogo mudou de
  86 para 90 ferramentas e de 156 para 176 rotas. O grupo básico conservou
  432 tokens. O replay lexical ficou em 20/20 no primeiro resultado.
- Typecheck passou. O lint teve zero erros e 323 avisos no repositório.
  O build verificou Main com 424/620 kB, preload com 27/42 kB,
  renderer com 282/299 kB e 241/241 mapas do Main.
- Uma execução Electron interrompida na primeira falha detectou acesso direto
  ao sistema de arquivos. A correção reutiliza FileSystemService. O teste de
  allowlist passou nas rodadas seguintes.
- A rodada Electron completa com dois workers terminou com 12.841 testes
  aprovados, 141 ignorados, um pendente e duas falhas. A proteção IPC local
  duplicava a central e o teste de atualização do journal esperava a versão
  123. Ambas foram corrigidas. A repetição de 24 arquivos, incluindo os dois
  que falharam, terminou com 252 aprovações e duas exclusões. Não se somam
  os resultados das repetições ao total da rodada completa.
- Playwright completo com um worker terminou com 327 aprovações, 90 exclusões
  e cinco falhas no prazo de encerramento do Electron. Quatro passaram com
  --last-failed. O último, pp-05-7, passou isoladamente com o mesmo prazo.
  O build final passou nos E2Es factory e ipc-sender-guard. Não houve uma
  segunda rodada integral verde depois dessas correções.

### Reprodução das regressões finais

```sh
npm run test:electron -- tests/mcp-tools-contract.test.ts tests/mcp-coverage.test.ts tests/thread-mcp.test.ts tests/integration/preload-api.test.ts tests/integration/thread-mcp-budget.test.ts tests/unit/tool-groups.test.ts tests/unit/tool-group-off-server.test.ts tests/integration/factory tests/integration/migrations.test.ts tests/integration/db-reopen.native.test.ts tests/integration/db-fresh-migration-transaction.native.test.ts tests/acceptance/f2/r13-work-aliases.test.ts tests/integration/mcp-tool-groups.test.ts tests/unit/mcp-agent-launch.test.ts tests/integration/delegation-hosts.test.ts tests/integration/thread-send-origin.native.test.ts tests/unit/oxe490-antigravity-mcp-cross-provider.test.ts tests/integration/fs-allowlist.test.ts tests/integration/thread-journal-integrity.test.ts tests/unit/ipc-sender-guard.test.ts --maxWorkers=1
npm run test:e2e -- e2e/factory.spec.ts e2e/ipc-sender-guard.spec.ts
```

## Arquivos da frente de backend antes da consolidação

- `docs/FACTORY.md`
- `docs/validation/factory-v1.md`
- `docs/validation/mcp-capabilities.md`
- `docs/validation/mcp-coverage-1.4.md`
- `e2e/factory.spec.ts`
- `e2e/factory-live.spec.ts`
- `e2e/factory-integrated.spec.ts`
- `e2e/helpers/factory-workers.ts`
- `electron/main/bootstrap/internal-mcp-and-audit.ts`
- `electron/main/bootstrap/workspace-services.ts`
- `electron/main/db/index.ts`
- `electron/main/db/migrations/124_factory.sql`
- `electron/main/db/migrations/125_factory_runtime.sql`
- `electron/main/ipc/factory.ipc.ts`
- `electron/main/mcp-internal/bootstrap.ts`
- `electron/main/mcp-internal/factory-tools.ts`
- `electron/main/mcp-internal/tool-registry.ts`
- `electron/main/services/conversation/thread-mcp.ts`
- `electron/main/services/delegation/thread-delegation-host.ts`
- `electron/main/services/factory/attempts.ts`
- `electron/main/services/factory/candidate.ts`
- `electron/main/services/factory/engine.ts`
- `electron/main/services/factory/evidence.ts`
- `electron/main/services/factory/github.ts`
- `electron/main/services/factory/host.ts`
- `electron/main/services/factory/identity.ts`
- `electron/main/services/factory/policy.ts`
- `electron/main/services/factory/recommendations.ts`
- `electron/main/services/factory/runtime.ts`
- `electron/main/services/factory/service.ts`
- `electron/main/services/file-system.service.ts`
- `electron/preload/api.ts`
- `shared/locales/en/settings.json`
- `shared/locales/pt-BR/settings.json`
- `shared/mcp-coverage.ts`
- `shared/oxespace-mcp-tools.ts`
- `shared/types/factory.ts`
- `shared/types/ipc.ts`
- `shared/types/mcp-tools.ts`
- `tests/fixtures/factory.ts`
- `tests/integration/factory-crash.native.test.ts`
- `tests/integration/factory-delegation.native.test.ts`
- `tests/integration/factory-git.test.ts`
- `tests/integration/factory-mcp.native.test.ts`
- `tests/integration/factory-runtime.native.test.ts`
- `tests/integration/factory.native.test.ts`
- `tests/integration/mcp-tool-groups.test.ts`
- `tests/integration/migrations.test.ts`
- `tests/integration/thread-journal-integrity.test.ts`
- `tests/integration/thread-mcp-budget.test.ts`
- `tests/unit/mcp-agent-launch.test.ts`
- `tests/unit/tool-group-off-server.test.ts`
- `tests/unit/tool-groups.test.ts`
