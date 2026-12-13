# Evidência executada e plano de validação

## Baseline observado

Em Windows, Vitest 5.0.5, 18 arquivos, 228 testes aprovados em 329,89 s no conjunto abaixo. Tempo total do runner, sem relação com latência de UI. Inclui testes com doubles, reducer, histórico SQLite em fixtures, golden e componentes. Não cobre operação autenticada, Electron em produção, leitores de tela ou carga sustentada. Rodar em cópia isolada com dependências nativas compatíveis e sem atualizar snapshots. O parâmetro CI evita regravação incidental.

```powershell
$env:CI = 'true'
node_modules/.bin/vitest.cmd run --maxWorkers=3 tests/claude-conversation.test.ts tests/codex-conversation.test.ts tests/unit/antigravity-conversation.test.ts tests/thread-event-envelope.test.ts tests/thread-event-reducer.test.ts tests/thread-timeline-model.test.ts tests/thread-events-panel.test.tsx tests/integration/thread-crash-resume.test.ts tests/integration/thread-history.test.ts tests/integration/thread-permissions.test.ts tests/unit/thread-live-stream.test.ts tests/unit/thread-live-apply.test.ts tests/unit/thread-turn-finalize-and-queue.test.ts tests/thread-virtualizer-visibility.test.tsx tests/thread-question-flow.test.tsx tests/thread-store.test.ts tests/unit/thread-markdown-streaming-shift.test.tsx tests/integration/thread-kernel-golden.test.ts
```

## Regressão após o incremento da Wave 0

Em 12/12/2026 o Vitest 5.0.5 aprovou 229 testes em 21 arquivos em 228,10 s na execução consolidada. O teste de latência em thread-live-stream.test.ts excedeu o limite de 80 ms numa rodada anterior (92 ms) e passou nas duas seguintes sem alteração desse limite. Esse dado isolado não valida o desempenho sob carga. Passaram também npm run typecheck, a verificação de tamanho e ESLint nos 25 arquivos TypeScript/TSX da entrega.

```powershell
node_modules/.bin/vitest.cmd run --maxWorkers=2 --testTimeout=30000 tests/integration/thread-history.test.ts tests/thread-portable.test.ts tests/integration/thread-pending-response.test.ts tests/integration/thread-permissions.test.ts tests/integration/thread-session-grant.test.ts tests/thread-requests.test.ts tests/integration/thread-manager.test.ts tests/unit/thread-stream-targets.test.ts tests/oxechat-perf-frontend-proof.test.tsx tests/unit/thread-live-stream.test.ts tests/thread-events-panel.test.tsx tests/unit/thread-live-apply.test.ts tests/codex-conversation.test.ts tests/unit/codex-real-end.test.ts tests/unit/thread-file-manifest.test.ts tests/thread-changes.test.tsx tests/unit/thread-turn-changes-open-first.test.tsx tests/thread-turn-review.test.tsx tests/thread-turn-file-undo.test.tsx tests/unit/antigravity-conversation.test.ts tests/integration/protected-config-approval.test.ts
```

Separadamente, 1 cenário live passou em 33,94 s com Codex e a seleção excluiu Claude. O teste aguarda o relatório real de contexto conforme a [nota de implementação](IMPLEMENTATION_ROADMAP.md#entrega-da-wave-0). A comparação com a baseline deve considerar os conjuntos de testes distintos.

## Quatro sondas executadas em memória

Node 22.22.2, esbuild com write false, funções da árvore local sem inicializar Electron, sem credenciais e sem gravar fixtures. Reproduzir no PowerShell a partir da raiz. Estes resultados caracterizam as funções sob entradas sintéticas, sem atravessar guardas externas, IPC ou SQLite.

|Gap|Entrada e resultado observado|Limite da conclusão|
|---|---|---|
|006|Dois completed geraram duas entradas e duas listas de efeitos com drain. Um interrupted posterior deixou thread interrupted e turno completed, já com três terminais.|As listas foram retornadas, não despachadas. Não demonstra dupla execução real.|
|007|Duas tools com id 1 e turnId t1 e t2 deixaram apenas a entrada t2.|Reprodução na função, sem simular a unicidade efetiva do provider.|
|011|Após 500 IDs distintos no mapa, o novo ID retornou null.|Não mede frequência de saturação numa sessão.|
|013|262143 letras e um emoji resultaram em 262144 unidades com D83D isolado no final.|Um snapshot completo posterior pode substituir o parcial.|

```powershell
@'
const es=require('esbuild')
function get(file){
 const mod={exports:{}}
 const src=es.buildSync({entryPoints:['electron/main/services/conversation/'+file+'.ts'],bundle:true,write:false,platform:'node',format:'cjs',packages:'external'}).outputFiles[0].text
 new Function('module','exports','require',src)(mod,mod.exports,require)
 return mod.exports
}
const {reduceThreadEvent}=get('kernel/event-reducer')
const s={events:[],thread:{status:'running'},turns:[{id:'u',status:'running'}]}
const apply=e=>reduceThreadEvent(s,e,{now:()=>1,pendingRequestCount:()=>0,invalidated:[],needsVerifiedDiff:false,needsCheckpoint:false})
apply({type:'delta',id:'m',text:'a'.repeat(262143)+'😀'})
console.log(s.events[0].text.length,s.events[0].text.charCodeAt(262143).toString(16))
for(const turnId of ['t1','t2']) apply({type:'tool',id:'1',turnId,name:'Read',state:'running',detail:turnId})
console.log('calls',s.events.filter(e=>e.type==='tool').map(e=>e.turnId))
for(const status of ['completed','completed','interrupted'])console.log(status,apply({type:'completed',status}).after.map(e=>e.kind),s.thread.status,s.turns[0].status,s.events.filter(e=>e.type==='completed').length)
const acp=get('antigravity-conversation-helpers'), map=new Map()
for(let i=0;i<500;i++)acp.mergeToolCall(map,{toolCallId:'t'+i},1)
console.log('map',map.size,acp.mergeToolCall(map,{toolCallId:'new'},1),Object.keys(acp).filter(k=>/tool/i.test(k)))
'@ | node
```

## Casos propostos, sem alegação de aprovação

Criar harness de transporte em memória, DB temporário por caso e renderer com relógio fixo. Usar workspace W, sessão S, geração 1, thread A, um turno ativo salvo indicação contrária, UTC zero e +10 ms por evento. IDs distintos em ordem, salvo repetição explícita. d(offset,texto) usa unidades UTF-16 no contrato interno de streaming. Converter deslocamentos em bytes na fronteira do adapter. OK é confirmação da entidade indicada. Repetir para cada capacidade suportada. Onde indisponível, registrar N/A e verificar recusa explícita. Executar em Standard salvo variação pedida, abrir o inspector sanitizado, recarregar e comparar. Critério de aceite por linha exige simultaneamente as três últimas colunas, zero efeitos adicionais e mesmo estado durável após dois replays. Falha é qualquer divergência, inclusive timeout do relógio virtual após 5 s além da última entrada ou dado privado em qualquer saída. Estados efêmeros se verificam antes do reload.

| ID | Caso | Pré-condição | Entradas na ordem | Estado exigido | UI exigida | Persistência exigida |
|---|---|---|---|---|---|---|
| T01 | Simples | sem tools | user U, msg M, fim OK | turn completo | U e M uma vez | 2 mensagens e terminal |
| T02 | Streaming | M aberta | d(0,a), d(1,b), M=ab | ab | mesmo nó, sem abab | texto ab |
| T03 | Leituras | mesmo agente | read A,B,C OK | 3 completas | 1 grupo de 3 | 3 IDs distintos |
| T04 | Pesquisa | busca habilitada | grep A, glob B, fim | 2 resultados | rótulos de busca corretos | consulta segura e contagens |
| T05 | Edição | baseline a,b | edit a,b, diff, OK | 2 alterações verificadas | ambos caminhos e diff | 2 refs de patch |
| T06 | Criar e excluir | b existe | create a, delete b | 2 operações | remoção explícita | tipo e caminho por item |
| T07 | Shell OK | shell disponível | start, out x, exit 0 | completed | x e status | código 0 |
| T08 | Shell falha | shell disponível | start, err e, exit 2 | failed | falha fora de grupo | código 2 |
| T09 | Recuperação | retry permitido | A fail, B retry de A, OK | B completa | recuperado sem alarme final | 2 tentativas ligadas |
| T10 | Longo | sessão viva | start, 60 sinais em 60 s, exit 0 | ativo até saída | um indicador sem percentual | sem cards de pulso |
| T11 | Interativo | stdin negociado | start, input?, answer, OK | waiting até resposta | controle com foco | sem valor secreto |
| T12 | Permissão | política ask | request R, rolar, conceder duas vezes | 1 grant | ação acessível sempre | 1 decisão e ator |
| T13 | Negada | ask | R, deny, start indevido | 0 execuções no mock | recusa evidente | recusa auditada |
| T14 | Filhos | pai A | spawn B,C, C falha, B OK | 2 filhos distintos | falha C visível | parentId correto |
| T15 | Paralelo | 2 calls | start A,B, out B,A, fim B,A | sem mistura | ordem inicial A,B | ordem de commit preservada |
| T16 | Parar fala | stream aberto | d(0,a), cancel ACK, d(1,b) | cancelled | parcial a sem spinner | terminal único |
| T17 | Parar tool | em execução | cancel ACK, running atrasado | cancelled | efeito não confirmado | sem regressão |
| T18 | Reconexão | cursor 8 | queda, resume 8, seq 8,9 | cursor 9 | sem repetição | 9 uma vez |
| T19 | Retomar | sessão disponível | abrir, resume, snapshot, novo turno | mesma sessão | histórico contínuo | vínculo mantido |
| T20 | Compactar | sinal nativo | compact start/end | contexto atualizado | aviso transitório | marco sem conteúdo privado |
| T21 | Limite | retry-after 5 s | 429, esperar, retry OK | sem tentativa antes de 5 s | espera e recuperação | janela e tentativa |
| T22 | Indisponível | CLI ausente | send, spawn error | failed | diagnóstico acionável | causa sanitizada |
| T23 | Duplicata | M aberta | mesmo evento duas vezes | uma revisão | texto uma vez | unique por ID |
| T24 | Fora de ordem | cursor 1 | 3,2,4 | aplica 2,3,4 | sem salto | cursor 4 |
| T25 | Desconhecido | versão futura | tipo X, M válida | M preservada | X só diagnóstico | quarentena mínima |
| T26 | Volume | limite L | out de L+1 e exit 0 | total contabilizado | aviso de corte | referência ou perda declarada |
| T27 | Escala | base vazia | carga B abaixo | 12000 aceitos | scroll dentro das metas | hash de replay igual |
| T28 | Troca | A,B ativos | A1, focar B, A2,B1, voltar | A tem 2 e B 1 | âncora de A preservada | partições isoladas |
| T29 | Modos | R pendente | alternar quatro modos | mesmo estado | R em todos | hash inalterado |
| T30 | Restart | snapshot S | S, cauda, kill após commit, abrir | mesmo estado confirmado | sem ações duplicadas | mesmo hash |
| T31 | Dados sensíveis | sentinela sintética | header, stdout dividido, link inseguro, export | zero execução automática | zero sentinela | zero sentinela em disco e IPC |
| T32 | Pedido e queda | R em g1 | queda, g2, resposta g1 | stale rejeitado | aviso e renovação | sem grant inválido |
| T33 | Corrida | cancel solicitado | permutar ACK e fim OK | primeiro terminal válido | um desfecho | conflito registrado |
| T34 | Markdown | fala aberta | cerca parcial, texto, fechar | texto íntegro | sem HTML ativo ou salto de âncora | fonte única |
| T35 | Paridade | 3 fixtures equivalentes | read, shell, resposta por adapter | mesmo VM comum | mesma semântica e foco | proveniência distinta |
| T36 | Steering | turn ativo | user, steer, delta, fim | 1 turno | steer ancorado | tipo explícito |
| T37 | Mudança extensa | 101 arquivos | diff de 101, OK | 101 ou incompletude explícita | total e paginação | manifesto verificável |
| T38 | Geração | g2 ativa | custo, cwd e uso g1 | g2 intacta | sem troca de contexto | sem escrita em g2 |
| T39 | Continuar após crash | tool interrompida | continuar, send rejeitado | retomável | botão novamente ativo | sem continued definitivo |
| T40 | Escopo | duas janelas isoladas | stream em A, observar B | B não recebe A | B intacta | zero payload em B |
| T41 | Falha de auditoria | escrita indisponível | R, grant, falha de commit | ação crítica bloqueada | erro recuperável | sem falsa confirmação |
| T42 | Artefato | preview permitido | v1, v2, review, deny | v2 recusada | versão e recusa | refs separadas |
| T43 | Plano | 3 tarefas | start, blocked, skip, fail | sem sucesso global | bloqueio explícito | IDs e estados |
| T44 | Reuso de ID | duas sessões | tool 1 em cada | 2 entidades | 2 resultados distintos | 2 chaves |
| T45 | Navegação | 100 threads | abrir, stream e sair de cada | cache limitado | sem conteúdo cruzado | histórico recuperável |
| T46 | Mensagem extensa | limite UTF-16 | 262143 letras, emoji, fim | sem substituto solto | corte sinalizado ou íntegra | tamanho original |
| T47 | Resposta candidata | Codex ativo | final_answer, turn failed | failed | texto e falha | um terminal failed |
| T48 | Desconhecida | tool ativa | fim sem resultado, running tardio | unknown | sem êxito visual | incerteza preservada |
| T49 | Agrupamento | turn ativo | read A falha, R, read B | barreiras mantidas | A e R explícitos | ordem mantida |
| T50 | Diagnóstico MCP | call MCP | input, output grande, corte | metadados seguros | corte identificado | tamanho e origem |
| T51 | Acessibilidade | zoom 200% | Tab, Enter, Escape, tema | foco retorna | sem corte de decisão | preferência separada |
| T52 | Novidade | âncora afastada | tool, delta, msg completa | 1 mensagem nova | contador correto | sem evento sintético |

## Carga B e observabilidade

Gerar 1.000 turnos sequenciais, cada um com user, aceite, quatro pares start/result de leitura distintos, message de 256 bytes e completed. São 12.000 entradas. Repetir com 10.000 leituras no mesmo turno, com 4 threads e 8 filhos intercalados, depois com 1 MiB/s de saída por 60 s. Para separar cardinalidade de volume usar também 10.000 deltas do mesmo ID. Seed 42, lotes de 50 a cada 100 ms, 1 aquecimento e 5 repetições por perfil. Registrar SO, CPU, RAM, build, Electron, escala e viewport 1280×800. Reproduzir no fim, a 50% e durante troca de thread. Capturar marcas monotônicas em ingresso, commit, IPC, render e próximo paint, React Profiler, PerformanceObserver, nós montados, profundidade da fila, heap após GC, bytes no SQLite/WAL e hash canônico excluindo relógio local.

Metas iniciais propostas para o hardware de referência a registrar, sem medições desta carga. P95 ingresso→paint abaixo de 150 ms, P99 abaixo de 400 ms, P95 interação abaixo de 100 ms, menos de 1% de frames acima de 50 ms, até 300 linhas montadas, erro de âncora até 2 px, backlog drenado em até 2 s, crescimento retido após 100 trocas abaixo de 20 MiB sobre cache aquecido limitado, reabrir 12 mil em até 2 s, zero perda sem indicação e zero duplicatas. Comparar também com a baseline no mesmo host. Não habilitar rollout se P95 piorar mais de 10%.

## Pirâmide e critérios de release

- Unitários determinísticos e property-based em T02, T09, T16–17, T23–25, T33, T44–49. Permutar duplicatas, finais e lacunas, exigir transição legal e projeção idempotente.
- Contratos dos três adapters em T01–22, T35–38, T47–50 com fixtures nativas versionadas, casos truncados e capacidades desligadas. Validar forma e sequência, sem exigir dados inexistentes.
- Integração IPC, autorização e SQLite em T12–13, T18–19, T28–32, T37–46. Injetar falha antes e depois de commit. Verificar restart com e sem sessão, troca de workspace e provider, migração v2 e rollback.
- Replay em todos os casos duráveis, comparando redução integral, snapshot mais cauda e leitura paginada. Verificar hash por revisão, sem nova invocação de ferramenta.
- E2E Electron com mock local para T01–19 e T26–35, T39–43, T51–52. Visual regression de T03–09, T12, T14, T29, T34–35, T42–43, T48–52 em light/dark, 360/768/1280 px, zoom 100/200%, movimento reduzido e pt-BR/en. Bloquear mudança de semântica, foco, corte ou contraste, revisar diffs de pixels com fonte e relógio fixos. Verificar teclado, axe e leitor de tela manualmente.
- Em PR rodar contratos, unitários, SQLite e replay curto. Nightly cobre carga, caos e visual. Release exige todos os casos aplicáveis verdes, relatório dos N/A por versão e revisão humana de permissões e dados.
## Regressão do incremento v3

Executar a partir da raiz com o ABI de Node esperado pelo repositório. Não definir OXE_LIVE durante as suítes locais.

```powershell
npx vitest run --maxWorkers=1 tests/integration/thread-execution-v3.test.ts tests/integration/thread-history.test.ts tests/integration/migrations.test.ts --silent=false
npx vitest run --maxWorkers=1 tests/thread-event-reducer.test.ts tests/unit/codex-real-end.test.ts tests/unit/thread-live-stream.test.ts tests/codex-recovered-tool.test.ts tests/integration/thread-queue-pause.test.ts
npx vitest run --maxWorkers=1 tests/thread-view.test.tsx tests/thread-timeline-model.test.ts tests/thread-activity.test.tsx tests/thread-announcer.test.tsx
npm run typecheck
```

- T02, T23–25, T44, T46 e T48 exercitam offsets, deduplicação, UTF-16, isolamento de tentativa e terminal no reducer. O teste de integração do stream usa relógio virtual e consulta SQLite antes e depois do prazo de gravação.
- T16–17, T33 e T47 cobrem sinal nativo, falha posterior à resposta candidata e Stop durante a espera. T42 usa transporte simulado com duas versões, duas recusas e tentativa de responder com o ID antigo. Não se infere que toda versão do app-server publique diffs antes de pedir autorização.
- T27 e T30 cobrem reconstrução de 12.000 entradas, janela de 250, base anterior, falha injetada na transação, lacuna, truncamento, FK e reabertura de cópia em disco. Na medição, iniciar a contagem imediatamente antes de ThreadHistory.write e encerrar após replayExecution, antes da comparação estrutural. A escrita inclui geração do checkpoint e o replay lê esse checkpoint. Repetir sob carga controlada antes de usar os números como orçamento.
- T29, T49 e T52 exigem também validar o contador com scroll real. Os testes de modelo provam barreiras e modos. A renderização verifica o controle de Debug com aria-expanded e o anúncio obsoleto na troca de thread.

### Execução de 12/12/2026

Árvore local sobre 585f88d7522266339249a00b0f0dd56cfaf09975, HEAD destacado, versão 1.6.14. O código inclui mudanças ainda sem commit. Houve atividade concorrente no repositório. A execução abaixo registra o escopo selecionado.

|Prova|Resultado|
|---|---|
|Regressão consolidada, Vitest com um worker e CI=true|479 testes em 46 arquivos, todos passaram em 410,72 s. Inclui os cinco casos golden. A fixture de decisão usa requestOutcome para emitir estado resolved e resolução approved.|
|SQLite em memória, 12.000 itens sintéticos, execução consolidada|1.488 ms para gravar e gerar checkpoint e 18 ms para replay. Amostra única dessa rodada. Variação entre execuções, sem conclusão de percentil ou de latência da UI.|
|Electron Playwright, e2e/thread-events.spec.ts|3 de 3 em 35,5 s. Inspector com filtro, teclado e axe, quatro modos preservando decisão e envio, foco por Enter na aprovação em tema escuro a 200% de zoom. Main simulado para as conversas.|
|Codex real, tests/live/thread-live.test.ts, filtro Codex: delivery|1 passou e 1 ficou fora do filtro na última execução de 23,75 s. Não executar com dados reais do usuário. Claude e Antigravity tiveram cobertura de fixtures.|
|Build e tipagem|npm run build e npm run typecheck passaram. Nova checagem de tsconfig.e2e.json após inclusão do caso de zoom passou.|
|Análise estática|ESLint dos arquivos selecionados sem erros e com 10 avisos de hooks. git diff --check passou no escopo. A checagem global de tamanho acusou 1.012 linhas em tests/unit/merge-train.test.ts de outro trabalho, acima do limite de 1.000.|

Para reproduzir o conjunto de regressão com as dependências instaladas e os binários nativos compatíveis, executar em PowerShell a partir da raiz.

```powershell
$env:CI='true'
node_modules/.bin/vitest.cmd run --silent=false --maxWorkers=1 --testTimeout=75000 tests/integration/thread-execution-v3.test.ts tests/codex-recovered-tool.test.ts tests/unit/thread-live-stream.test.ts tests/unit/codex-real-end.test.ts tests/integration/thread-queue-pause.test.ts tests/thread-event-reducer.test.ts tests/integration/thread-pending-response.test.ts tests/integration/thread-manager.test.ts tests/integration/thread-permissions.test.ts tests/codex-conversation.test.ts tests/unit/antigravity-conversation.test.ts tests/claude-conversation.test.ts tests/integration/thread-history.test.ts tests/integration/migrations.test.ts tests/integration/thread-crash-resume.test.ts tests/integration/thread-kernel-golden.test.ts tests/thread-portable.test.ts tests/thread-event-envelope.test.ts tests/integration/thread-usage.test.ts tests/thread-queue-send-now.test.tsx tests/unit/thread-turn-finalize-and-queue.test.ts tests/unit/thread-file-manifest.test.ts tests/unit/thread-stream-targets.test.ts codex-recover thread-recovery tests/thread-view.test.tsx tests/thread-timeline-model.test.ts tests/thread-activity.test.tsx oxe-q-live-line thread-changes.test u62-u63-fold-and-composer thread-live-activity oxe463-oxechat-timeline-structural thread-announcer thread-activity thread-timeline-model thread-dock-requests-unavailable overlay-menu-check oxe531-approval-session oxe477-approval-carousel thread-approval-details thread-view.test thread-plan-card thread-scroll-follow-late-content thread-queue-pause tests/oxechat-perf-frontend-proof.test.tsx tests/thread-failure-card.test.tsx tests/unit/thread-activity-paused-by-close.test.tsx
node_modules/.bin/playwright.cmd test e2e/thread-events.spec.ts --workers=1 --reporter=line
```

Permanece pendente a homologação de todos os cenários da matriz, em especial perfis de memória e scroll em carga sustentada, comparação visual completa por tema e plataforma, acessibilidade com leitor de tela, downgrade ensaiado de ponta a ponta e execução autenticada com os demais providers. A ativação do journal mantém o armazenamento de operação existente. O teste de cópia em disco valida reabertura SQLite, sem simular uma queda real de processo no meio da escrita.
