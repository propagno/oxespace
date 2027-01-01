# Factory v1 no OXESpace

A Factory coordena trabalho local no processo principal. O painel pode ser
fechado durante uma execução autorizada. O coordenador continua sendo a
conversa original. O Main interrompe a execução quando perde autoridade.
O merge é humano. Nenhuma opção ativa auto-merge, deploy ou release.

## Ativação e limites

Ative o MCP interno e deixe o grupo Factory sob demanda. Autorize Delegation
no projeto e no destino. No Chat, adicione a pasta e abra Factory ao lado
do seletor de projeto na nova conversa ou acima do compositor de uma conversa
existente. Não é necessário abrir o modo Code. A execução exige uma sessão
viva sem pai na raiz principal cadastrada do projeto. Um terminal presente no
catálogo não comprova suporte ao protocolo, autenticação ou modelo disponível.

O Main fornece os projetos por window.oxe.factory.projects(). Para a mesma
raiz, o seletor usa o nome do Chat e preserva a chave de execuções existentes
do Code. Se um plano ou modelo foi salvo primeiro pelo Chat, abrir a pasta
no Code preserva a chave do Chat e respeita o limite de acesso do Code.
Projetos de Chat ocultos e agentes pessoais não são destinos do catálogo.
Uma worktree secundária não é redirecionada silenciosamente à raiz principal.

Procure factory em oxespace_tools_search com includeExternal falso. Se a sessão
não descobrir o grupo, confira a política do projeto e reconecte o cliente.
Não há garantia de atualização dinâmica de sessões já abertas. Consulte também
oxespace_list_agents, oxespace_oxeagents e oxespace_delegation_preflight.

O contrato está em shared/types/factory.ts. Os nove exemplos em
tests/fixtures/factory.ts são exclusivos de teste. Use workspaceId explicitamente
com window.oxe.factory. A listagem entrega um snapshot por página. get retorna o
cursor da revisão. onChanged retorna uma função de remoção e informa apenas o
workspace, a execução e a revisão. Após uma lacuna consulte events, retomando com
nextCursor. Se resyncRequired for verdadeiro, recarregue get.

## Plano

1. Leia oxespace_factory com capabilities para obter planSchema e com
   recommendations para consultar papéis, capacidade e sinais do manifesto em HEAD.
   Quando a branch local atual é compatível, recommendations inclui base com
   baseRef e baseSha observados. O valor null indica base indisponível. A ação
   validate recusa BASE_CHANGED se o SHA divergir da branch consultada.
   baseStatus igual a unavailable permite planejar sem confirmar a base.
   Confira o repositório antes de solicitar a decisão. A execução confere
   o SHA novamente, mesmo depois da validação do plano.
   A descoberta usa nomes de arquivos e a presença de scripts. Não interpreta o
   conteúdo de instruções como permissões. Revise as regras do projeto separadamente.
2. Valide o plano com oxespace_factory_plan e validate. A validação não cria
   tarefas. propose grava a primeira revisão. revise exige a proposta completa,
   expectedRevision e planRevision. Uma nova revisão exige outra decisão.
   A pessoa pode usar saveTemplate na ponte para gravar um modelo imutável por
   nome e workspace. A ação template devolve o conteúdo para uma nova proposta.
3. Use request_decision no MCP para registrar request_approval no domínio.
   Apenas o renderer principal pode registrar approve pela ponte. A aprovação
   coloca a execução em paused com motivo APPROVED. O modelo chama start
   sobre essa revisão. A decisão do plano não autoriza executar npm nem publicar.
4. Cada comando recebe um requestId. Repita a mesma chave apenas com o mesmo
   conteúdo. Em STALE_REVISION, releia antes de decidir. O identificador de operação
   referencia a solicitação original. Acompanhe o resultado em get e events.

Os papéis aceitam claude, codex e antigravity quando o perfil é compatível.
O modelo default representa a escolha padrão do perfil sem modelo fixo.
A referência personal:<slug> só é resolvida no Main. O escopo deve ser ativo ou
fixado no workspace. Um agente arquivado, com conta personalizada ou incompatível
é recusado. O briefing inclui o prompt do perfil, o texto do agente e apenas as
skills explicitamente selecionadas. Notas pessoais e memória ficam de fora.
O limite de 2.000 caracteres é o do bootstrap de Delegation. O hash vincula
papel, modelo, comando, briefing e skills. Uma mudança exige revalidação.
Não coloque segredos, caminhos locais ou conversas privadas nos campos do plano.

## Execução e recuperação

O Main reserva a tentativa no SQLite antes de solicitar uma Thread. O serviço
Delegation aplica as regras de origem, opt-in, orçamento, checkout e admissão.
Uma chave já reservada exige reconciliação com a tarefa existente. Não existe
garantia de execução externa exatamente uma vez. Se o resultado continuar
desconhecido, inspecione Delegation antes de autorizar outro plano.

| Motivo | Ação |
|---|---|
| CONCURRENCY_LIMIT | Aguardar capacidade. Os limites de Delegation são 4 por projeto e 12 globais. |
| WORKER_ACCEPTANCE_REQUIRED | Conferir login, confiança e aceite do worker. |
| REPORT_DECISION_REQUIRED | Inspecionar o relatório e decidir em Delegation. Um revisor envia PASS ou FAIL na primeira linha. |
| JOB_CONFIRMATION_REQUIRED | Revisar o comando e o checkout na central de aprovações e retomar. |
| JOB_SCOPE_REQUIRED | Registrar a pasta exata da verificação como projeto autorizado. Retomar pela conversa original. |
| JOB_ACCESS_REQUIRED | Revisar o acesso da sessão e do destino de npm test. A espera anterior ao lançamento não consome tentativas. |
| AUTHORITY_REQUIRED | Retomar na conversa original com sessão verificada. Delegation pode exigir reassociação humana. |
| DELEGATION_RECOVERY_REQUIRED | Tratar a tarefa interrompida ou bloqueada em Delegation antes de retomar. |
| REQUIREMENT_FAILED | Consultar evidence e solicitar request_correction para o SHA e a prova de falha. |
| SPAWN_UNKNOWN ou REMOTE_UNKNOWN | Consultar a operação original e reconciliar. Não reenviar efeitos por tentativa e erro. |
| BASE_CHANGED ou HEAD_CHANGED | Inspecionar o novo estado e preparar uma nova proposta. |
| HUMAN_MERGE_REQUIRED | Conferir as proteções na forge e aguardar a decisão humana. |

pause impede novas admissões. cancel pede a parada das tarefas vinculadas.
O processo conserva arquivos, branches, provas e histórico. Um reinício não
restaura tokens. resume tenta reassociar apenas a mesma origem, segundo a política
de Delegation. retry repete uma falha operacional dentro do limite. Uma falha de
qualidade exige request_correction com nodeId, candidateSha e evidenceId.
A correção automática é restrita a um autor. Quando há ambiguidade ou orçamento
esgotado, cancele e faça outra proposta.

Uma aresta de código entre autores usa o commit aprovado do antecessor.
Cada autor aceita no máximo uma base direta. O nó integrate reúne os autores
em ordem de plano, preservando a ancestralidade. Para vários autores é criada
uma worktree temporária exclusiva. Um conflito interrompe a execução e conserva
a árvore. Não há resolução automática. A verificação git-diff testa apenas
espaços e marcadores de conflito. Para regressão funcional selecione npm-test.
Este job exige confirmação do comando npm test no SHA observado e um escopo
de BackgroundManager válido para o diretório exato. Revise os scripts antes de
autorizar. O modo de análise não constitui um sandbox do sistema operacional.

## GitHub

A entrega exige acesso completo e confirmação por efeito. O alvo suportado é um
único origin HTTPS em github.com. O projeto propagno/oxespace é bloqueado.
A referência remota é factory/<runId>. O push usa o SHA, sem força. A criação
de PR consulta primeiro base e head. Uma resposta perdida exige observação.
A consulta usa gh diretamente, sem o cache do painel. Fork, alvo divergente ou
ausência de SHA de merge impedem confirmação. O resumo de checks usa o rollup
observado e deixa a ausência de checks como desconhecida. Não determina sozinho
as regras da organização nem a posição na fila. request_merge inicia acompanhamento
humano. Só uma leitura positiva da PR esperada com mergeCommit.oid marca merged.

## Exemplo sanitizado

Abaixo estão chamadas após a proposta, com identificadores sintéticos. Os
recibos de domínio ficam no campo result da resposta MCP.

```json
{"name":"oxespace_factory_control","arguments":{"action":"request_decision","requestId":"ask1","runId":"r1","expectedRevision":1,"planRevision":1}}
{"workspaceId":"w1","runId":"r1","revision":2,"planRevision":1,"operationId":"op2","summary":"request_approval","status":"pending_confirmation"}
{"name":"oxespace_factory_control","arguments":{"action":"start","requestId":"begin1","runId":"r1","expectedRevision":3,"planRevision":1}}
{"workspaceId":"w1","runId":"r1","revision":4,"planRevision":1,"operationId":"op4","summary":"start","status":"in_progress"}
{"name":"oxespace_factory","arguments":{"action":"events","runId":"r1","limit":10}}
```

## Persistência, desativação e testes

As migrações 124 e 125 são aditivas sobre a instalação base 123. Nós e arestas
ficam na revisão e no snapshot. Tentativas, provas, modelos, intenções remotas e
histórico ficam no SQLite local. Decisões constam no histórico transacional.
Não há expiração automática nem remoção automática das worktrees. Para desativar,
cancele as execuções e desligue o grupo Factory no projeto. Preserve o banco e
os arquivos para recuperação. Não faça downgrade do schema.

| Inventário em 5a8cd428 | Reuso e evidência |
|---|---|
| threadProviders.ts e workspace-services.ts | Perfis estruturados e ThreadDelegationHost. Teste factory-delegation.native. |
| delegation-application.service.ts e delegation-admission.ts | Admissão existente. Criar o checkout somente após a base de código. Testes factory-git e factory-delegation.native. |
| domain-tool.ts e capability-registry.ts | Grupo próprio sob demanda com teto de 6.500 caracteres. Testes thread-mcp-budget e mcp-coverage. |
| Migrações 029 e 072 | Nenhuma reativação de Work. Testes migrations e r13-work-aliases. |
| github/review.service.ts | Status de painel sem headRefOid não decide entrega. Teste factory-runtime.native com forge controlada. |

```sh
npm run verify:native
npm run verify:mcp
npm run typecheck
npm run lint
npm run test:electron -- tests/mcp-tools-contract.test.ts tests/mcp-coverage.test.ts tests/thread-mcp.test.ts tests/integration/preload-api.test.ts tests/integration/thread-mcp-budget.test.ts tests/unit/tool-groups.test.ts tests/unit/tool-group-off-server.test.ts tests/integration/factory tests/integration/migrations.test.ts tests/integration/db-reopen.native.test.ts tests/integration/db-fresh-migration-transaction.native.test.ts tests/acceptance/f2/r13-work-aliases.test.ts tests/integration/mcp-tool-groups.test.ts tests/unit/mcp-agent-launch.test.ts --maxWorkers=1
npm run build
npm run test:e2e -- e2e/factory.spec.ts
```

As sessões de provedor são simuladas. Os testes de Git usam repositórios
descartáveis. O teste de entrega usa respostas controladas. Nenhuma credencial,
conta paga, PR pública ou publicação é necessária para esses testes.

### Validação opcional com Codex autenticado

Com autorização de consumo, Codex CLI autenticado e build atualizado,
execute em PowerShell em uma sessão sem outra rodada de testes ativa.

```powershell
$env:OXE_FACTORY_LIVE = 'codex'
try { npm run test:e2e -- e2e/factory-live.spec.ts }
finally { Remove-Item Env:OXE_FACTORY_LIVE }
```

O teste abre uma conversa em perfil de aplicativo e Git descartáveis.
Usa a conta local para inferência e responde somente às confirmações
individuais do provedor para Factory, plano e controle. O teste termina
com a proposta aguardando decisão humana. Se a busca no cliente atual
retornar vazia, confira o grupo Factory, a versão do Main e o MCP interno.
Abra uma conversa nova na compilação atual para verificar a descoberta.

### Rodada opcional com workers

Use somente com autorização para consumir a conta Codex no coordenador
e em até oito tarefas no repositório temporário. Em PowerShell, defina
`$env:OXE_FACTORY_WORKERS = '1'` antes do bloco acima e remova a variável
com `Remove-Item Env:OXE_FACTORY_WORKERS` ao terminar.

O teste cria um perfil revisor local ligado ao Codex. Uma revisão do plano
substitui os perfis da proposta e troca o check por `git diff --check`.
O teste atua como usuário do perfil descartável pela ponte da aplicação.
Ele aprova a revisão conferida, responde às confirmações previstas de
ferramentas e permite somente o preparo de orders.json e seu commit
na worktree de implementação. Outros pedidos de execução interrompem o
cenário. Cada relatório é conferido contra o Git antes de sua aprovação.

O arquivo começa com o pedido A. Os revisores conferem a presença de A,
a ausência de duplicatas e a presença de B. O terceiro parecer deve falhar.
A correção deve manter A e incluir B em outro SHA. As tarefas exercitam o
protocolo com critérios sintéticos. Uma aplicação de pedidos offline ainda
precisa de testes funcionais de reconexão, armazenamento e idempotência.

### Aplicação de reservas pelo Chat

Veja o [cenário de reservas offline](validation/factory-reservations.md) para
os resultados, limites e reprodução com coordenador e workers autenticados.

### Validação conjunta com o painel

O painel, a ponte e o Main fazem parte da mesma compilação. Após o build,
os testes locais de integração são executados por padrão na suíte E2E.
Para executar apenas os cenários da Factory, use o comando abaixo.

```powershell
npm run test:e2e -- e2e/factory-integrated.spec.ts e2e/factory-panel.spec.ts e2e/factory-delivery-stage.spec.ts e2e/factory.spec.ts
```

Os casos de aprovação usam Main e SQLite reais com propostas sintéticas,
sem inferência. Os casos de entrega usam estados controlados. A jornada
autenticada acima abre o cartão do Chat. Com workers habilitados, confirma
a revisão pela interface e fecha o painel durante a execução. As capturas
ficam em `test-results/factory-gate-3.png` e `test-results/factory-gate-4.png`.
Copie-as antes do próximo comando Playwright, que limpa a pasta de resultados.

Consulte as [evidências de validação](validation/factory-v1.md) e o
[guia visual](factory-preview/README.md).
