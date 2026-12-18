# OxeChat e ciclo de vida de agentes na 1.6.24

Base local `b3bc3a816` (beta 3). O escopo é o desktop. A referência de desenho foi o Code OSS
`e5a173e92971e1dcba5338057f77b8f3824e8886`, em especial o Agent Host, o armazenamento de sessões,
os observadores de mudanças e o acompanhamento do turno. Os números abaixo medem somente OXESpace.

## Decisões e reversão

| Onda | Comportamento no código | Validação ou limite |
|---|---|---|
| A | Checkpoints classificam falhas de captura e finalização. `undoIncomplete` avisa no editor de prompt e mantém os arquivos ao editar. | Campo opcional no JSON do turno. Nenhuma migração de tabela. Mantidos os limites de 200 arquivos, 2 MiB por arquivo, 32 MiB e 5 s. Não recupera arquivos de um checkpoint que falhou. |
| B | `ThreadHistory.readSince` verifica o limite pelo índice de revisão e ordena até 500 eventos por posição no JS. | 501 registros exigem reset integral. A opção existente `oxe.thread.delta=off` no armazenamento local do renderer usa a leitura completa. |
| C | A galeria limita leituras automáticas durante streaming, combina revisões pendentes e verifica a existência das raízes em lotes assíncronos de quatro. | Mudanças de escopo descartam a resposta antiga. Mantida a autorização na resolução e no acesso ao arquivo. |
| D | O último consumidor libera o fluxo rápido. Ocultar a janela retira os alvos, cancela o quadro e descarta os buffers locais. Ao voltar, a janela reassina e relê o estado. | O histórico, as aprovações e o encerramento continuam independentes do fluxo visual. |
| E | O cache de Changes é separado por ponte e limitado a 40 conversas e 16 MiB estimados. | É uma estimativa de dados retidos. O heap total inclui o painel ativo e pode ultrapassar esse limite. |
| F | Contador e painel compartilham leituras por conversa, atualização e local. Um novo aviso durante a leitura agenda uma atualização posterior. | Desinscrição impede trabalho pendente e descarte incorreto. Uma operação Git já enviada ao main pode terminar. |
| G | O monitor Rust monta uma árvore por coleta, usa a data de início para descartar relações impossíveis e seleciona amostras antes de montar a resposta. | O inventário inicial continua global. Windows mantém Job Objects. Em Unix o código elimina a nova enumeração por grupo. Medir nesses sistemas antes de estimar economia. |
| H | A compactação experimental lê o banco em outra thread. O escritor verifica digest, sequência da base e identidade do registro antes de instalar e podar em uma transação. | Uma tarefa por banco. Sem fila. Base inicial, importação, truncamento, falta de memória e atraso de 1.024 revisões mantêm a via síncrona. |
| I | O journal de desempenho aceita os nomes fixos `stream:ipc`, `stream:commit`, `stream:first` e `stream:frame`. | Respectivamente envio do main até o recebimento, recebimento até o commit do React, primeiro trecho observado desde o início da mensagem até o commit e oportunidade do quadro seguinte. Não mede o instante físico de exibição. |
| J | A abertura de runtime verifica o proprietário antes e depois de esperas, protege conexões em curso da suspensão e invalida adaptadores antigos. | Testar substituição de geração, encerramento, troca de conta e revogação do proxy. |
| K | O piloto do Codex reutiliza o RPC ocioso da mesma sessão para listar modelos. | A configuração do proxy e as credenciais de execução MCP pertencem ao processo. Compartilhamento entre conversas depende de outro contrato de isolamento. |
| L | Perfis de MCP por projeto selecionam um subconjunto de servidores gerenciados para Claude, Codex e Antigravity. | Chaves confiáveis e permitidas. Servidores nativos do usuário fora desse escopo podem continuar ativos. Terminais independentes não recebem o perfil do chat. |
| M | Isolamento incremental por worker de leitura, usando a mesma fronteira de confiança de outros workers do main. | Sem novo daemon ou migração de toda a execução dos agentes. O worker não executa ferramentas nem recebe autorização para escrever. |
| N | A varredura existente observa turnos sem atividade útil por cinco minutos. Registra silêncio e retorno do provider, sem disparar novo envio. | Exclui solicitações pendentes, aprovação e finalização. Silêncio é um sinal para investigação. A execução pode continuar normalmente. |
| O | Comparação local e testes de recuperação com perfis descartáveis. | A qualificação do instalador e a matriz de sistemas permanecem separadas desta evidência. |

O worker requer `OXE_JOURNAL_WORKER=1`. A consulta de catálogo requer `OXESPACE_CODEX_LIVE_CATALOG=1`.
Os perfis opcionais usam `OXESPACE_CLAUDE_MCP_PROFILE`, `OXESPACE_CODEX_MCP_PROFILE` ou
`OXESPACE_ANTIGRAVITY_MCP_PROFILE` com JSON de duas propriedades, por exemplo
`{"rootPath":"/tmp/demo","servers":["docs"]}`. O caminho precisa coincidir com o projeto e a chave
precisa existir. Remova as variáveis e reinicie o processo para reverter os pilotos. Reverter o patch
restaura os caminhos anteriores das demais ondas. Os snapshots são compatíveis com o formato anterior.
Não ativar os pilotos por padrão sem validar a distribuição, falhas e o benefício líquido.

## Medições locais

Windows x64, i7-11370H, aproximadamente 16 GiB de RAM, Electron 44.12.2 e Node embarcado 24.23.0.
O script `scripts/bench-thread-seek.mjs` usa arquivo temporário, cache SQLite de 4 MiB,
12.500 registros sintéticos e três aquecimentos seguidos por 40 pares alternados por tamanho.
Confere igualdade de todos os resultados completos. O plano original neste banco já usava o índice
de revisão e uma árvore temporária. No perfil instalado o plano anterior varria a conversa por posição.

| Eventos após o cursor | p50 anterior em ms | p50 novo em ms | p95 anterior em ms | p95 novo em ms |
|---|---:|---:|---:|---:|
| 0 | 0,053 | 0,082 | 0,077 | 0,105 |
| 1 | 0,072 | 0,097 | 0,106 | 0,141 |
| 177 | 1,694 | 1,146 | 2,796 | 2,057 |
| 499 | 5,999 | 3,341 | 7,728 | 4,257 |
| 500 | 5,805 | 3,450 | 7,793 | 4,583 |
| 501 | 5,851 | 0,138 | 7,741 | 0,273 |
| 12.500 | 49,493 | 0,144 | 53,748 | 0,629 |

O custo da consulta adicional aparece nos deltas pequenos. Acima de 500 a medida cobre a decisão
de reset e exclui o carregamento posterior da janela. Esta tabela não mede a latência do chat inteiro.

No banco instalado aberto em modo somente leitura, três aquecimentos e 25 pares por caso compararam
os hashes dos resultados completos dentro da mesma transação de leitura. No histórico com 12.923 eventos
o SQLite selecionou a chave de posição na consulta antiga e o índice de revisão nas duas novas consultas.

| Eventos após o cursor | p50 anterior em ms | p50 novo em ms | p95 anterior em ms | p95 novo em ms |
|---|---:|---:|---:|---:|
| 0 | 39,494 | 0,061 | 42,482 | 0,128 |
| 1 | 39,196 | 0,103 | 53,516 | 0,254 |
| 211 | 39,186 | 0,676 | 46,129 | 1,678 |
| Reset | 4,002 | 0,029 | 5,196 | 0,047 |

## Comparação integrada no Windows

As duas compilações de produção usaram o mesmo lockfile. Cinco pares alternaram a ordem de execução
da base e da candidata. Cada abertura usou um perfil novo, um aquecimento e cinco envios com resposta
simulada pelo teste Electron. Foram 25 envios medidos por versão e 20 marcadores por envio. Os pilotos
ficaram desativados. Percentis por observação, usando o posto superior para p95.

| Medida | Base p50 / p95 em ms | Candidata p50 / p95 em ms |
|---|---:|---:|
| Enter até mensagem do usuário | 9,1 / 12,0 | 10,0 / 28,5 |
| Enter até primeiro quadro da resposta | 58,8 / 74,4 | 57,6 / 72,9 |
| Item recebido por IPC até quadro com o marcador | 19,8 / 25,0 | 19,4 / 24,8 |
| Intervalo entre quadros observados | 27,0 / 45,0 | 27,0 / 46,8 |
| Digitação durante a resposta | 9,9 / 16,3 | 10,3 / 14,5 |

Três envios da candidata passaram de 20 ms para exibir a própria mensagem. Nenhum da base ultrapassou
esse valor. O p95 continuou abaixo do objetivo inicial de 100 ms, mas a piora precisa de rastreamento
antes de promover a mudança. Não há evidência de aceleração geral do streaming nesse cenário.

O monitor externo amostrou os processos chamados `electron.exe` descendentes do teste a cada 500 ms.
Mediana dos cinco picos de RSS somado de 792,1 para 781,8 MiB e de memória privada comprometida de
589,8 para 561,0 MiB. Foram cinco PIDs nos dois casos. Os valores se sobrepõem entre rodadas e excluem
os servidores MCP reais, os agentes e o daemon. Não estimam economia de RAM residente em Ubuntu.

## Codex real e verificação

Dois perfis de desenvolvimento descartáveis, cada um com projeto Git temporário, acesso de leitura
e quatro prompts sintéticos. A sequência foi resposta curta, tabela de 60 linhas, três blocos de código
e recuperação de contexto. O catálogo experimental estava habilitado. O teste não força uma consulta
de catálogo durante a sessão e, portanto, não mede o benefício do piloto de descoberta de modelos.

| Rodada | Preparação até o envio em ms | Espera entre requisição e primeiro delta em ms | Primeiro IPC até quadro em ms |
|---|---|---|---|
| 1 | 2.951,3 / 180,8 / 132,9 / 123,6 | 12.159,2 / 11.590,9 / 6.738,1 / 6.572,0 | 19 / 14 / 249 / 18 |
| 2 | 2.647,6 / 200,8 / 222,1 / 148,1 | 6.382,4 / 4.220,9 / 5.266,6 / 3.455,1 | 21 / 14 / 15 / 18 |

Os oito turnos terminaram com a sidebar em estado concluído e sem atividade persistente. Os três
turnos posteriores ao inicial de cada perfil registraram reuso do adaptador. Não se trata de uma
comparação antes e depois. O tempo de espera inclui transporte e processamento externo.
No pico de 249 ms chegaram dois trechos antes do primeiro quadro. O primeiro tinha três caracteres,
sem tarefa longa reportada, com intervalo máximo entre callbacks de animação de 21 ms. A segunda
rodada registrou também se o trecho inicial continha só abertura de bloco e o tempo até o próximo
trecho. O cenário não se repetiu e a causa permanece em aberto. Houve sobreposição com o lint na
segunda rodada. Investigar a primeira conexão e o tempo de pré-requisitos antes de ampliar os pilotos.

### Qualificação local

- `npm run build` concluiu com verificação dos bundles e workers. `npm run typecheck` e `npm run lint` passaram. O lint geral emitiu 339 avisos. O ajuste posterior da sonda passou em ESLint e no typecheck E2E.
- A seleção de regressão no Electron teve 367 aprovações e quatro casos condicionais. A repetição dos três arquivos com todas as flags de benchmark e descoberta MCP habilitadas passou nos 18 casos, incluindo os quatro condicionais.
- O worker compilado reabriu uma projeção de 4.608 eventos. Também foram testados resultado obsoleto, digest incorreto, rollback ao falhar a poda e rewind. Esses testes não comprovam melhora líquida da compactação e não substituem testes de queda do sistema operacional.
- No daemon Windows passaram nove testes Rust, onze testes de diagnóstico e três integrações. No cenário de 60 processos curtos houve 44 amostras, sem contadores privados incompletos nem filhos anteriores ao pai.
- Não foram executados a suíte completa de testes do repositório, o aplicativo empacotado, a comparação direta com VS Code, as cargas reais de Claude e Antigravity ou a matriz multiplataforma. Sem alteração do perfil instalado ou publicação.

## Reprodução

1. A partir de uma instalação de dependências compatível com o lockfile, executar `npm run build` e `npm run typecheck`.
2. Para o benchmark de SQL, usar o executável Electron com `ELECTRON_RUN_AS_NODE=1` e o caminho `scripts/bench-thread-seek.mjs`. Retirar a variável ao terminar.
3. Com `OXE_JOURNAL_SMOKE=1`, executar `node scripts/test-electron.mjs --maxWorkers=1 tests/integration/thread-execution-v3.test.ts`. O caso depende do worker de produção compilado.
4. Com `OXE_CHAT_BENCH=1`, `OXE_CHAT_REPORT=1` e a pasta `reports` criada, executar `node node_modules/@playwright/test/cli.js test e2e/oxechat-stream-perf.spec.ts --workers=1`. Guardar cada JSON antes do par seguinte.
5. Repetir a comparação em Linux e macOS. Usar a mesma conta, versão da CLI, conjunto de MCPs e 1, 3 e 5 sessões. Separar repouso, execução e descarte. No Linux registrar PSS e SwapPss. No Windows distinguir RSS, memória comprometida privada e memória residente privada.
6. Rejeitar promoção em caso de desvio de histórico, eventos trocados, ação não autorizada, perda de foco, alteração indevida de arquivos, processo órfão ou regressão reproduzível na cauda de latência.

## Ondas P a Y na beta 3

Base b3bc3a816, sobre a implementação A a O da worktree. O critério é manter a janela visível equivalente à leitura completa, minimizar trabalho de conversas ocultas e deixar o controle de PTY disponível durante operações caras. As mudanças são locais. A comparação usa padrões encontrados em modelService, SessionSummaryNotifier, ChatListRenderer, McpService e WorktreeDiskUsage do VS Code e5a173e9.

| Onda | Caminho e decisão | Verificação |
| --- | --- | --- |
| P e U | ThreadMessageRow projeta propriedades do cartão, preserva ações e usa um índice fraco dos turnos grandes. ThreadTiming conta commits por papel apenas com observador instalado. | thread-render-budget, testes de mensagens e sonda de streaming. Um commit React mede processamento, sem garantir apresentação física do quadro. |
| Q e T | thread.list aceita até 64 IDs validados. Conversas ocultas recebem metadados e invalidam cópias obsoletas. A seleção e o painel secundário mantêm a leitura de conteúdo. A fila serializa por ID, com até quatro leituras e uma atualização posterior por ID. Aprovações, interrupções e falhas dispensam o temporizador de 50 ms. | thread-change-scheduler, oxechat-sync e oxechat-perf-wave6-frontend-proof. Uma descoberta de ID desconhecido ainda sincroniza o catálogo. |
| R | A migração aditiva 123 grava revisão por turno, indexada por conversa. A mesma transação registra a revisão dos eventos. A exclusão de turno troca a época. O cliente solicita turnPatches só se detém os turnos de base. O resultado inclui turnsFromRevision e edições de qualquer idade. A janela de 250 vale só para reconciliação de entrega. | thread-history, thread-journal-integrity, migrations, thread-delta e thread-turn-performance. O cliente anterior continua recebendo o vetor completo. |
| S e X | O renderer contabiliza custos estimados sem serializar snapshots a cada evento. Até 16 MiB para árvores Markdown e 16 MiB para snapshots inativos, com poda para 4 MiB por cache após 20 s fora do chat. As duas conversas abertas são preservadas. | thread-render-budget e thread-snapshot-cache. Estas cotas não incluem o heap inteiro nem processos externos. |
| V e X | O daemon separa leituras interativas de varreduras. Executa no máximo três leituras em conjunto e duas por classe, uma por classe sob pressão. Há reserva de admissão para 24 entradas pequenas de caminhos. Rayon compartilha até quatro workers, com descarte em amostra de pressão ou após 30 s sem uso na próxima coleta. | Testes do daemon e rust-pty-daemon, incluindo 16 shells. Sem amostras o pool pode sobreviver até o fechamento. Trabalho bloqueante já iniciado pode concluir após uma desconexão. |
| W | Piloto explícito de catálogo estático em stdio. O processo por cliente é preservado. A ponte adia o servidor até a primeira chamada elegível e confere a descoberta antes de encaminhar. | [Configuração, restrições e reversão](../validation/claude-mcp-profile.md). Medir custo da ponte com cada CLI antes de promover. |

### Compatibilidade e reversão

- A identidade e a ordem dos eventos continuam canônicas. Sem opt-in no cursor, o formato anterior permanece ativo. Uma lacuna, época divergente, posição incompatível ou excesso de alterações requisita uma janela inteira. A preferência local existente `oxe.thread.delta=off` desliga a leitura incremental. Nenhum cliente remoto precisa habilitar a opção.
- A versão 123 mantém o conteúdo anterior, com revisão inicial zero. O mecanismo existente de backup antecede a migração. Para reversão de código, manter o leitor completo e a coluna aditiva. Não diminuir user_version manualmente. Testar o downgrade do pacote separadamente antes da promoção.
- Reverter frontend e ponte como conjunto se houver divergência na seleção ou edição. Remover lazyServers desativa a ativação tardia para os próximos transportes. Nenhuma chamada externa com efeito é repetida como teste de equivalência.
- Reverter o daemon ao artefato compatível anterior se telemetria de saturação ou falhas de leitura crescer. As respostas de fila ocupada são recuperáveis. O protocolo de PTY e os controles de cancelamento permanecem separados destas filas.

### Qualificação Y

Na raiz da worktree, criar a pasta local `dist` e executar `npm run test:electron -- --maxWorkers=1 tests/integration/thread-turn-performance.test.ts` com `OXE_TURN_BENCH=1`. O JSON sai em `dist/turn-deltas.json`. O teste alterna os dois caminhos na mesma versão com cinco aquecimentos e 40 amostras por cenário. SQLite em memória, um turno alterado por conversa, structuredClone e aplicação ao estado em série. Os bytes são uma estimativa JSON de um delta. Não incluem framing, renderização, disco, latência do provider ou custo de uma invocação Electron real.

Windows 11 x64, i7-11370H, 16 GiB, Electron 44.12.2. Três processos sucessivos de teste, 120 pares por linha. Dados sintéticos com CPU compartilhada. A variação entre execuções foi relevante. No primeiro lote de 100 turnos e três conversas o p95 piorou de 3,30 para 3,89 ms. Por isso a tabela agrega todas as amostras, inclusive a primeira. A ordem dos tempos nas colunas é p50 / p95 / p99 em milissegundos por lote. O caminho anterior é o leitor compatível na mesma versão, sem a opção turnPatches.

| Turnos por conversa | Conversas | Vetor completo | Alterações | Bytes JSON por conversa antes → depois |
| --- | --- | --- | --- | --- |
| 100 | 1 | 0,508 / 1,558 / 2,486 | 0,358 / 0,799 / 1,543 | 14470 → 591 |
| 100 | 3 | 1,610 / 3,299 / 5,330 | 1,101 / 2,349 / 4,745 | 14470 → 591 |
| 100 | 5 | 2,625 / 5,627 / 9,038 | 1,922 / 4,057 / 7,036 | 14470 → 591 |
| 100 | 10 | 5,289 / 9,104 / 12,535 | 3,782 / 5,554 / 10,015 | 14470 → 591 |
| 1000 | 1 | 4,060 / 8,050 / 11,199 | 0,789 / 1,752 / 2,067 | 144275 → 599 |
| 1000 | 3 | 13,297 / 21,450 / 41,248 | 2,176 / 4,240 / 6,627 | 144275 → 599 |
| 1000 | 5 | 22,811 / 33,493 / 44,486 | 3,695 / 6,935 / 13,583 | 144275 → 599 |
| 1000 | 10 | 44,319 / 62,361 / 71,973 | 6,835 / 11,606 / 13,142 | 144275 → 599 |
| 5000 | 1 | 24,535 / 41,340 / 49,170 | 0,956 / 2,777 / 3,894 | 740276 → 602 |

O teste de IPC real usa `e2e/oxechat-sync.spec.ts` com perfil e banco descartáveis. Exercita seleção por ID, limites de entrada e ambos os formatos de resposta sem gerar chamadas pagas. A sonda de quadros usa um provider sintético e inclui a cópia de eventos pelo Electron. Medir a memória privada do produto instalado e PSS no Ubuntu com as CLIs reais antes de atribuir economia de RAM ao piloto. Verificar também instalação limpa, atualização e encerramento no pacote assinado.

### Evidência adicional e limite de promoção

O caminho de upgrade foi ensaiado em memória com linha existente no esquema 122 e duas passagens do migrador. A suíte cobre edição profunda, substituição de mesmo tamanho, reabertura, revisão obsoleta, alteração fora de ordem e descarte integral ao receber mais de 500 alterações. O IPC foi exercitado no Electron com mocks nativos desativados, inclusive rejeição de IDs vazios, filtros acima de 64 e opção de patch inválida.

No Windows os 143 testes habilitados do daemon passaram, com um microbenchmark ignorado. A integração Electron com daemon debug e addon de chat release aprovou 11 cenários, incluindo o encerramento de 16 shells e o contrato de chat. Três benchmarks opcionais estavam desligados.

O fechamento do aplicativo completo continua em investigação. Em duas rodadas alternadas com duas conversas vazias e perfis temporários a candidata fechou em 4,56 e 4,42 s, depois em 5,91 e 10,23 s. Na segunda rodada o evento quit ocorreu aos 1,24 e 1,23 s. O processo continuou vivo até 5,81 e 10,02 s. Na base beta 3 sem alterações houve fechamentos de 7,56, 3,87 e 5,06 s e uma execução excedeu o limite de 15 s da proteção do Playwright. O teste do controle terminou como aprovado após a intervenção do helper. Essa execução conta como falha operacional. Carga concorrente variável e poucas amostras impedem concluir ganho ou regressão. Separar em ambiente dedicado o tempo após quit, saída de processos filhos e liberação dos pipes antes da qualificação de produção. A aprovação do cenário de 16 shells não encerra essa investigação.

### Quadros no Electron

Em quatro aberturas alternadas (base, candidata, candidata, base), cada uma com um aquecimento e dez envios, a sonda usou o mesmo código e um provider sintético. A base foi o build local da beta 3 sem as ondas e a candidata inclui A a Y. Os tempos medem a primeira oportunidade observada por requestAnimationFrame, não o monitor físico.

| Intervalo em ms | p50 base | p50 candidata | p95 base | p95 candidata |
| --- | --- | --- | --- | --- |
| Enter até a mensagem do usuário | 8,4 | 9,7 | 21,9 | 24,3 |
| Enter até o primeiro IPC | 40,8 | 40,9 | 49,6 | 53,3 |
| Enter até o primeiro quadro da resposta | 55,6 | 59,6 | 66,3 | 76,1 |
| Trecho IPC até o quadro, 400 itens por versão | 19,4 | 19,6 | 25,4 | 25,1 |
| Digitação durante resposta | 10,0 | 10,4 | 13,7 | 18,6 |

A meta de 30 ms no streaming foi atendida nesta amostra. A de 20 ms para apresentação da mensagem enviada não se sustentou. Em uma execução separada da candidata com 25 envios os p95 foram 18,7 ms para o envio visível, 108,5 ms até a resposta e 29,6 ms para os 500 trechos. A variação entre aberturas e as poucas observações na cauda impedem atribuir uma causa. Antes de promover, ampliar a amostra em máquina dedicada, coletar a trilha do compositor até o primeiro layout e medir o custo de abertura de MCPs reais no Linux. Não inferir economia do processo inteiro pela queda de bytes nos deltas.
