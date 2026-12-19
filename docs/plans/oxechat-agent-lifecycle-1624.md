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

## Depois da beta 4 · busca e ciclo de vida

Base `9e5d95e09` (1.6.24-beta.4), implementação local até `41371dba0`. Avaliação em Windows 11 x64, Core i7-11370H, oito processadores lógicos, 16 GiB, Node 22.22.2 e Rust 1.88.0. Testes no código candidato em worktree. O executável da beta instalada não foi modificado.

### O que muda

- A busca de conteúdo dos dois consumidores desktop usa `session.search` com `progressive: true`. A busca local por título continua imediata. O índice FTS e seu único escritor passam a um worker iniciado sob demanda. A descoberta usa o daemon Rust quando disponível. Sem daemon, a enumeração ocorre no worker. Clientes antigos ainda podem solicitar a busca direta em Rust com índice vazio. A pesquisa incremental evita essa segunda leitura dos históricos. Os ensaios usam perfis distintos.
- O consumidor descarta respostas de consultas antigas e cancela a renovação ao desmontar. Há no máximo uma leitura pendente por assinatura, até 480 leituras, espaçadas progressivamente até 1,5 s. A ingestão compartilhada para ao fim de uma fatia após quatro segundos sem interesse dos clientes progressivos. Uma requisição legada pode concluir a passagem. O worker pode ser retirado após 60 s sem consulta. Operações SQLite em andamento não são interrompidas no meio de uma transação.
- Cada passagem reaproveita o inventário em vez de reordená-lo por bloco. O próximo bloco do mesmo arquivo volta ao fim da rodada. O orçamento nominal de 12 ms não é garantia de duração máxima de uma transação. As gravações da fatia são atômicas. Em erro, o próximo inventário parte das posições confirmadas. A fonte JSONL é somente leitura. Não há alteração do banco principal, schema 123 ou protocolo do PTY.
- O leitor JS usa blocos de 64 KiB e reúne bytes até completar uma linha. Uma linha fragmentada aguarda novo append. O limite de um registro é 8 MiB incluindo a quebra. Registros acima do limite são omitidos do índice e da busca direta, preservando as mensagens seguintes. O worker registra o descarte sem conteúdo. É uma limitação funcional a revisar antes da promoção. A busca direta do daemon verifica a conexão entre arquivos, linhas e blocos descartados. Desconexão do transporte e troca de consulta no renderer são eventos distintos.
- A timeline ignora reentregas já cobertas sem agendar outro quadro e mantém os alvos ao editar o rascunho. O indicador de atividade pausa a animação fora da área visível. Os testes de reentregas e edições medem chamadas agendadas, sem inferir redução de CPU na instalação.
- O supervisor libera a entrada da conversa excluída. O relay de MCP devolve o orçamento de bytes quando uma chamada é cancelada antes da ativação. O [ensaio de 1, 3 e 5 clientes](../validation/claude-mcp-profile.md) justifica manter o piloto opcional. Não houve mudança de autorização ou compartilhamento de processos entre provedores.

### Evidência de correção e reprodução

No teste de caracterização inicial, três cenários falharam na base. O índice marcava conclusão antes da última mensagem de um arquivo de vários blocos, não avançava em uma linha de 600 KiB e não retomava uma linha grande após receber a quebra final. Os testes cobrem ainda CRLF, Unicode, encerramento do agendador, reinício do worker, rollback injetado por trigger SQLite e preservação da entrada quando um arquivo existente não aparece no inventário.

O diagnóstico inicial de cinco pares com 60 arquivos e 36 mil mensagens em memória mediu o maior tempo síncrono de cada rodada, com execução alternada no Node e todas as mensagens contabilizadas. Na base, 252–273 ms. Na primeira correção, 16–28 ms. Essa medição antecede o worker e o agrupamento de transações. Não estima latência de rede, redução total de CPU ou velocidade do aplicativo inteiro.

Os antigos benchmarks de busca que herdavam as raízes dos providers misturavam dados sintéticos com fontes locais. Não usar esses tempos para comparar versões. O novo teste confere as raízes e o número de arquivos. Manter índices, credenciais, caminhos privados e transcrições fora dos relatórios.

Para reproduzir na worktree com dependências e toolchain instaladas, usar o binário da compilação em `OXESPACE_RUST_PTY_DAEMON` e deixar `OXESPACE_PACKAGED_EXECUTABLE` ausente ao testar o build local. Executar sequencialmente.

```text
cargo test --locked --manifest-path native/Cargo.toml -p oxed-search
npm run build:rust-daemon
cargo test --locked --manifest-path native/Cargo.toml -p oxe-pty-daemon -- --test-threads=1
npm run build
node node_modules/vitest/vitest.mjs run --maxWorkers=1 tests/integration/session-search.test.ts tests/integration/session-search-worker.test.ts tests/thread-content-search.test.tsx tests/unit/synthetic-perf-env.test.ts
node node_modules/@playwright/test/cli.js test --config playwright.tools.config.ts --workers=1 perf/search-history.spec.ts oxechat-sync.spec.ts
```

Para a escada de encerramento executar `quit-many-shells.spec.ts` com a mesma configuração e `OXE_QUIT_LADDER=1`. O teste de restauração normal aguarda os painéis visíveis. A escada confirma os PIDs distintos de todos os shells antes de fechar. O ensaio de streaming usa `oxechat-stream-perf.spec.ts` e `OXE_CHAT_BENCH=1`. O piloto de 2,7 GiB requer `OXE_SEARCH_SUSTAINED=1` na busca e condições de memória e disco adequadas. Os ensaios sintéticos não requerem login.


### Validação do candidato no Windows

Aplicativo Electron compilado na worktree e perfis descartáveis. Uma rodada por tamanho, cinco aquecimentos e 40 consultas por caminho quente, alternando acerto e ausência. A contagem de arquivos e os marcadores dos dois providers são asserções do teste. O tempo até concluir inclui descoberta e consultas a cada 150 ms. A primeira resposta pode ser parcial. Usar `OXE_SEARCH_OBSERVE=1` para habilitar o histograma do main, descontando a resolução de 20 ms conforme `shared/perfLoop.ts`. CPU acumulada e variação de RSS incluem o worker e outras atividades do processo principal. O delta de RSS não é pico, memória exclusiva nem retenção após ociosidade.

| Fontes | Primeira resposta | Índice pronto | p95 de consulta positiva / negativa | Atraso do main p95 / máximo | CPU main | Δ RSS main |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 0 | 63,7 ms | 252 ms | sem acerto / 3,4 ms | 11,3 / 11,3 ms | 187 ms | +11,2 MiB |
| 50 | 81,6 ms | 287 ms | 2,7 / 1,5 ms | 12,2 / 12,2 ms | 297 ms | +23,6 MiB |
| 500 | 78,8 ms | 2.503 ms | 2,1 / 1,6 ms | 14,3 / 31,3 ms | 1.610 ms | +35,3 MiB |

Com zero arquivos a consulta pelo marcador também falha em encontrá-lo, como esperado. Seu p95 foi de 11,8 ms. O máximo da consulta negativa foi de 91,6 ms. Com 50 fontes o máximo positivo foi de 66,4 ms. Investigar cauda em aberturas frias. Em 500 fontes (7.049.839 bytes), antes e depois de agrupar as transações, ainda com binário de depuração e sem observador, a passagem caiu de 7.954 para 2.524 ms e o p95 quente de 2,4 para 2,2 ms. São duas iterações locais da candidata, insuficientes para atribuir o mesmo ganho à atualização da beta. A rodada com daemon release e observador consta da tabela.

No cenário sintético de streaming com 12 envios, o p95 do Enter à mensagem do usuário ficou em 28,6 ms, até o primeiro quadro da resposta em 67,3 ms e da digitação em 15,2 ms. Entre 240 trechos, IPC até o quadro teve p95 de 24,5 ms. A meta anterior de 20 ms para a mensagem do usuário segue aberta. O agente real e a rede ficam fora desses números. O teste de atividade em português e inglês, nos temas claro e escuro, passou nas quatro combinações. O cenário de sincronização via preload também passou.

O piloto pesado passou com 500 arquivos, 2.906.586.904 bytes (2,71 GiB) e os marcadores finais de Claude e Codex. Na primeira passagem a resposta parcial chegou em 226,8 ms e o índice terminou em 337,18 s. CPU do processo principal com worker de 105,03 s e RSS final 90,4 MiB acima do inicial. O atraso do loop principal ficou em 11,05 ms na mediana, 12,08 ms no p95 e 145,54 ms no máximo. Em 40 consultas quentes por caminho, o acerto levou 1,3/2,7/2,8 ms (p50/p95/máximo) e a ausência 1,0/1,7/2,0 ms. O custo inicial e o pico de atraso ainda precisam de perfil. O histórico usa texto sintético repetido. O teste não mede desempenho com transcrições reais, nem interação simultânea com outras ferramentas.

Em leituras agregadas da cache de teste durante essa passagem, as 500 sessões já estavam registradas antes de 31 s. Após cerca de três minutos, a soma de posições confirmadas ainda era de aproximadamente 1,58 GB. A primeira estratégia do renderer, limitada a 120 consultas, podia parar antes de encontrar os últimos resultados. A versão revisada admite 480 consultas (cerca de 12 min com a cadência atual e respostas rápidas). Trocar ou limpar a consulta, desmontar ou receber conclusão encerra a renovação. Uma passagem ainda mais lenta pode exigir nova busca. O teste de massa consulta diretamente o preload a cada 150 ms. Os testes do hook usam relógio simulado e cobrem chegada na 131ª consulta e renovação limitada. Falta repetir a sessão longa de ponta a ponta pela interface.

### Encerramento e recuperação

O controle é outra worktree da base com saídas locais pré-compiladas. Para comparar a mesma sonda, configurar `OXE_QUIT_BUILD_ROOT` com a raiz de um build local confiável, `OXE_QUIT_ROLES=1` e `OXE_QUIT_LADDER=1`. Remover a variável da raiz para testar a candidata. A sonda de papéis consulta os processos a cada 25 ms e pode sofrer atraso sob carga. Preservar o limite de 2.000 ms do lançador. A marca interna `process exit` precede a liberação pelo sistema operacional.

| Rodada | Tempos do lançador em ms | Resultado |
| --- | --- | --- |
| Candidata inicial com daemon de depuração, 1 / 4 / 8 / 16 PIDs confirmados | 538 / 617 / 1.289 / 1.954 | Passou. Saída imediata em 1.366 ms com 12 PIDs observados. Na reabertura havia 16 painéis, 4 rodando, saída em 592 ms. |
| Candidata release, 1 / 4 / 8 / 16 PIDs confirmados | 545 / 608 / 1.837 / 2.680 | Falhou com 16. As duas verificações seguintes da série foram puladas. |
| Candidata release, repetição diagnóstica com 16 | 2.402 | Falhou. Em 656 ms, 16 saídas confirmadas e nenhuma pendência. A sonda registrou a saída de Utility em 1.841 ms, GPU em 1.904 ms e Browser em 2.337 ms. |
| Três pares com 16, base/candidata, candidata/base, base/candidata | Base 1.509 / 1.586 / 1.707. Candidata 1.273 / 1.659 / 1.176 | Os seis passaram. Amostra curta demais para estimar a cauda. |

Os processos observados não ficaram vivos. Isso não prova ausência de processos fora da lista observada. As duas falhas da candidata permanecem contabilizadas. O atraso observado após o evento de saída do Node requer investigação no encerramento do Electron e na contenção no host. Não há evidência suficiente para atribuir a causa a uma regressão específica ou para alterar a política de encerramento.

No build final, uma rodada separada passou com fechamento imediato em 1.226 ms (12 PIDs já iniciados) e reabertura dos 16 painéis com quatro shells ativos, saindo em 399 ms. Nenhum PID observado sobreviveu. Restauração após encerramento normal não comprova recuperação após falha forçada.

### Cobertura e limitações dos controles

- A suíte dirigida no runtime do Electron passou em 22 arquivos com 156 testes aprovados e quatro medições opcionais ignoradas (largura do PTY, contrato de chat opt-in, eco paralelo e eco sob carga Git). Após estender a renovação da consulta, a suíte do hook passou com nove testes, sete já incluídos na primeira contagem. Houve também dois testes do benchmark MCP em Python.
- `cargo test` passou com 40 testes em `oxed-search` e 145 no daemon, com um ignorado no daemon. A rodada do daemon antecede a última proteção de nome de arquivo, coberta na crate de busca. A integração com o daemon compilado em release foi exercitada em `rust-pty-daemon.test.ts`.
- `npm run build:rust-daemon`, `npm run build` e `npm run verify:bundle` passaram. O executável Rust final mediu 7.789 kB ante o limite de 12.288 kB. Um ensaio intermediário estava com o daemon de depuração e foi reprovado por tamanho. A troca pelo artefato de release resolveu a falha, sem alterar a regra.
- `npm run typecheck` completo passou. `npm run lint` terminou com 330 avisos e zero erros. O lint dos dois arquivos editados na última mudança também passou. `rustfmt` passou nos arquivos Rust editados. O comando de Clippy do nightly passou nos dois manifestos, com avisos no workspace. A checagem adicional `-D warnings` falhou em três diagnósticos já presentes em `oxed-protocol` (`codec.rs:120`, `rle_lz.rs:201` e `rle_lz.rs:580`). Os arquivos envolvidos não mudaram. A execução local não comprova que o workflow remoto passou.

### Ativação e retorno

- Na branch de trabalho, as telas desktop usam a busca progressiva. A ponte de compatibilidade permanece para clientes sem a opção. Mudanças na cache de busca não migram mensagens ou conversas. Ao abrir o índice, remover entradas de outras raízes dos providers antes de responder. Um nome de arquivo Unicode sem UUID deve preservar seu identificador completo, mesmo quando o início do sufixo de 36 bytes divide um caractere.
- A liberação depende da revisão do limite de 8 MiB, da validação do worker dentro do pacote, de ensaios com históricos representativos e de estabilidade no encerramento. Manter o MCP sob adesão explícita e os demais padrões de autorização, retenção e desligamento. Não habilitar redução global de caches ou compartilhamento de servidores com base neste ensaio.
- Se houver resultados indevidos ou regressão de confiabilidade, interromper o piloto. Restaurar o conjunto compatível de Electron e binários nativos da referência, sem mexer no banco de conversas ou nos JSONL. A reversão reintroduz os defeitos de busca da beta. O índice de busca é derivado e usa a mesma versão de schema. Verificar novamente os marcadores depois de qualquer reindexação. Preservar os testes isolados.
- Pendências de qualificação incluem 20 ciclos de 16 shells por plataforma, falhas forçadas e recuperação no pacote, carga prolongada de 10 min, 1 h e 8 h, trocas repetidas entre conversas com Changes e amostragem de retenção, medição de custo do observador em pares, testes com providers reais e Ubuntu com MCPs reais. Uma otimização do streaming compartilhado não qualifica automaticamente cada adapter. Ainda faltam as suítes integrais e a matriz de distribuição. Sem publicação ou alteração da instalação.

## Qualificação local do pacote após a beta 4

Base `4b45fc819` da worktree `perf/b4-search`, Windows x64, Core i7-11370H, 16 GiB, Node 22.22.2, Electron 44.12.2. O pacote local mantém a versão 1.6.24-beta.4. As medições são da candidata, sem atualizar a instalação. Rodar as cargas em série. Dados de teste e bancos temporários separados dos perfis do usuário.

### Encerramento e custo de abertura

O teste usa um workspace com 12 painéis e outro com 4. Mede de antes do pedido de saída até o evento de saída do processo lançado. Exige 16 PIDs distintos vivos antes do pedido, saída com código zero em até 2.000 ms, liberação dos pipes e conclusão do fechamento em até 1.000 ms após a saída, sem sobreviventes observados. A sonda agora identifica também o daemon independente pelo descritor do perfil de teste. Somente o PID é utilizado. O modo de fechamento imediato, com inicializações pendentes, e a reabertura com os painéis visíveis continuam como verificações separadas.

Na série inicial houve uma saída em 4.137 ms. Os 16 terminais encerraram em 689 ms na contagem interna, o evento de saída do Node ocorreu aos 840 ms na contagem do observador, o processo de GPU sumiu aos 3.823 ms e o principal aos 4.022 ms. A amostragem das funções do Chromium ocorre a cada 25 ms. Isso localiza a cauda após a drenagem, sem demonstrar que o driver gráfico causou o atraso. Uma das vinte execuções atingiu o orçamento de 1.200 ms com terminais e MCP pendentes.

A fila permitia iniciar todos os painéis de um mesmo workspace ativo simultaneamente. Limitar o lote a quatro no Windows, mantendo a fila oculta unitária, custou cerca de 20 s até dispor dos 16 PIDs. A segunda alternativa conserva o limite de quatro, avança em pares quando há outros workspaces e libera o slot após 350 ms de silêncio, respeitando os limites de 800 ms e 5 s já existentes. O foco recebe prioridade na fila. Reinícios manuais, outros sistemas e a política de preservar sessões permanecem como antes. O limite se aplica a inicializações em estabilização, não à quantidade de shells abertos.

| Medição em ms | Referência, 20 ciclos | Primeiro limite, 3 ciclos | Ajuste final, 20 ciclos |
| --- | ---: | ---: | ---: |
| Saídas em até 2.000 ms | 10 | 3 | 20 |
| Saída p50 | 1.998 | 1.059 | 1.106 |
| Saída p95 | 2.899 | 1.422 | 1.366 |
| Saída máxima | 4.137 | 1.422 | 1.558 |
| Máximo até liberar pipes após saída | 63 | 53 | 57 |
| Tempo até 16 PIDs p50 | sem marca | 20.092 | 10.655 |
| Duração total p50 do cenário, em s | 12,8 | 23,6 | 13,2 |

Percentis por posto mais próximo. Na última série, 17 PIDs acompanhados em cada ciclo, nenhum sobrevivente e nenhuma etapa pendente, com p95 de 508 ms na drenagem dos terminais. Nos testes separados da mesma cópia, saída em 522, 564, 959 e 1.074 ms na sequência de 1, 4, 8 e 16 shells. Encerramento imediato em 954 ms com 6 PIDs de shell conhecidos e reabertura dos 16 painéis em que 4 shells estavam rodando ao fechar em 429 ms. A comparação foi sequencial na mesma máquina, sem controle de carga externa. O p95 de saída observado caiu 52,9%. O tempo total do cenário subiu 0,4 s no p50 e não se mediu o tempo até 16 PIDs na referência. Repetir antes de generalizar.

### Históricos e recuperação

O worker FTS do desktop continua aceitando linhas comuns diretamente. Ao atingir 8 MiB sem quebra, relê somente o registro excepcional em blocos de 64 KiB. Preserva a estrutura e o início das strings, com corte próximo a 128 KiB por string, respeitando escapes e caracteres UTF-8. Reserva uma única projeção de até 1 MiB por vez. Aplica o mesmo parser de conversa e o teto existente de 20 mil unidades UTF-16 por mensagem. O offset gravado corresponde aos bytes originais até a quebra de linha. Na passagem da versão 1 do índice para a 2, apenas arquivos de pelo menos 8 MiB precisam ser reindexados.

Limites conhecidos incluem linhas inválidas, estruturas que ainda excedem 1 MiB depois da projeção e conteúdo além dos prefixos. Um aviso sem o conteúdo acompanha o descarte por excesso da projeção. O arquivo original permanece intacto. Uma linha incompleta aguarda nova varredura. A busca Rust emergencial de clientes antigos ainda omite linhas grandes durante o início a frio. A tela progressiva usa o índice do worker. Não há promessa de busca integral em anexos ou resultados de ferramentas.

O pacote com 500 arquivos sintéticos e 25.924.624 bytes, incluindo duas mensagens maiores que 9 MiB, retornou os marcadores de Claude e Codex nas mensagens grandes e seguintes. Primeira consulta em 93,2 ms, índice completo observado em 3,98 s, p95 de 2,3 ms para 40 consultas com resultado e 2,0 ms para 40 sem resultado. Variação do RSS do processo principal incluindo worker de +33,5 MiB. Não comparar a indexação com o conjunto menor da beta.

O teste de recuperação gravou uma fila em envio, uma operação enviada e uma ferramenta em execução. O processo principal verificado da cópia de teste encerrou à força. Duas aberturas preservaram o estado desconhecido sem repetir a operação. O teste também carregou o módulo de checkpoints do pacote. É uma simulação de estado local interrompido, sem garantia de retomada de uma execução externa.

### Integração com provider

Codex real, projeto descartável em modo de leitura, quatro turnos sintéticos sem ferramentas no build local intermediário. Feedback do envio em 17–28 ms. Do primeiro trecho no IPC ao quadro do renderer em 14–22 ms. Primeiro quadro de conteúdo desde o envio em 9.255, 2.878, 4.273 e 2.580 ms, incluindo preparação, transporte e provider. Essa amostra não permite calcular uma distribuição de produção nem extrapolar para Claude ou outros adapters.

### Busca contínua no pacote

A primeira rodada de 10 minutos perdeu o alvo do Playwright após 8,2 minutos. O último marco registrava 937 consultas. A causa permanece indeterminada. Sem evidência para atribuir a interrupção ao sistema, ao renderer ou ao usuário. O teste passou a registrar eventos de ciclo de vida, código de saída e a janela final de latência, sem copiar o conteúdo pesquisado.

A repetição no mesmo pacote Windows completou 1.168 consultas em 10 minutos após indexar 500 arquivos. O teste alternou consultas com e sem resultado e validou providers e contagem do índice em cada resposta, com pausa de 500 ms. O p95 por intervalo de aproximadamente um minuto variou de 1,9 a 2,4 ms. O RSS do processo principal incluindo worker caiu de 191,5 MiB no início para 165,0 MiB no primeiro minuto e chegou a 170,8 MiB no fim. A variação de +5,8 MiB depois do primeiro minuto merece acompanhamento em execuções mais longas. No período das consultas o processo acumulou 6,61 s de CPU. As amostras não medem memória do sistema inteiro, subprocessos nem pico entre coletas. O pedido de saída ocorreu na limpeza após o teste, aos 603.775 ms, e o evento de saída do Node foi registrado aos 603.980 ms com código zero. A repetição aprovada não determina a causa da interrupção anterior.

### Memória do MCP

Medianas em MiB de memória privativa (USS) da árvore de processos, cinco clientes sintéticos. Medir depois da descoberta e após cada cliente usar sua ferramenta. A tabela de 16 MiB por servidor usa cinco rodadas com ordem alternada e a de controle usa três. Os clientes permanecem conectados até o fim de cada rodada.

| Clientes já ativados | Direto 16 MiB | Adiado com cache 16 MiB | Direto 0 MiB | Adiado com cache 0 MiB |
| --- | ---: | ---: | ---: | ---: |
| 0 | 135,10 | 57,88 | 55,16 | 57,99 |
| 1 | 135,11 | 84,48 | 55,17 | 68,52 |
| 2 | 135,12 | 111,03 | 55,18 | 79,05 |
| 3 | 135,13 | 137,63 | 55,19 | 89,60 |
| 4 | 135,13 | 164,16 | 55,20 | 100,18 |
| 5 | 135,14 | 190,71 | 55,20 | 110,73 |

O terceiro cliente ativado ultrapassou o custo direto com 16 MiB por servidor. Sem cache, a descoberta já consumiu 190,33 MiB. O p95 da primeira chamada foi 68,02 ms com cache e 0,52 ms no caminho direto. O custo fixo do processo intermediário permanece após a ativação. Manter o lançamento direto como padrão. A relação observada depende do servidor, da plataforma e do uso por sessão. Não aplicar uma regra automática de três clientes aos serviços reais.

### Como reproduzir e reverter

- Compilar com binários de release e usar o procedimento de `.github/actions/package-electron` para criar e verificar uma cópia descartável com inspeção. No ensaio local, a junction de dependências produziu avisos de resolução. A medição válida usou uma cópia física das dependências no diretório de montagem. A tentativa inicial com inspeção bloqueada expirou antes da injeção. O pacote final passou nos cinco fuses, na verificação do ASAR e dos binários nativos. A cópia de teste difere em um byte do executável. Não distribuir essa cópia.
- Executar com `OXESPACE_PACKAGED_EXECUTABLE` apontando para a cópia dentro de `dist`, sem override do daemon, e `OXE_QUIT_LADDER=1`, `OXE_QUIT_ROLES=1`, `OXE_SEARCH_LARGE=1`, `OXE_SEARCH_OBSERVE=1`. Usar `node node_modules/@playwright/test/cli.js test --config playwright.tools.config.ts --workers=1 packaged-recovery.spec.ts perf/search-history.spec.ts quit-many-shells.spec.ts`. Para os ciclos, repetir com apenas `quit-many-shells.spec.ts -g "16 confirmed" --repeat-each=20`. Comparar os mesmos binários, com energia e carga controladas. Repetir também em hardware independente.
- O modo `OXE_SEARCH_SOAK_MINUTES` aceita 10, 60 ou 480 no cenário com 500 arquivos. Cada minuto registra latência, RSS e CPU cumulativa do processo principal incluindo worker. Parar se a memória disponível cair abaixo de 1,5 GiB, houver falha de integridade ou crescimento sustentado que comprometa o host. Os registros sintéticos são exclusivos do teste. O ensaio não representa oito horas de uso interativo com agentes.
- Para MCP, executar `python scripts/test-benchmark-lazy-mcp.py` e `python scripts/benchmark-lazy-mcp.py --clients 5 --fixture-mib 16 --rounds 5`. Controle leve com `--fixture-mib 0 --rounds 3`. Usar a configuração direta como padrão. Remover o opt-in do perfil para novos transportes ao interromper o piloto.
- Reverter a política de agendamento separadamente se a latência de abertura ou o encerramento regredir. Para a busca, reverter o worker junto com a lógica de cache. A versão anterior reconstrói o índice derivado ao ver uma versão desconhecida. Nenhuma ação sobre os JSONL ou o histórico de conversas é necessária.

### Cobertura e decisão de promoção

- O ajuste de terminais está em `62b119521`, a busca em `e7a617193`, o benchmark MCP em `f2d203c2d` e o diagnóstico de saída do teste em `1c3e0c047`. O último altera só o observador de teste. Sem mudança na versão ou na instalação do usuário.
- Build de produção, verificação do bundle, typecheck completo, 65 testes focados no Electron e três testes do benchmark em Python passaram. O lint completo terminou com zero erros e 330 avisos. O lint dos arquivos alterados registrou um aviso existente no agendador. O novo diagnóstico também passou no typecheck de E2E e no lint do arquivo.
- O conjunto do pacote com recuperação, três volumes de busca e seis cenários de fechamento passou em 10 de 10. A suíte oficial `packaged-win.spec.ts` no sistema pt-BR falhou em seis seletores que exigem rótulos em inglês. Ao definir `OXESPACE_LOCALE=en-US` com o mesmo pacote, os 13 cenários comuns passaram. O teste opcional do Codex real foi executado separadamente e passou com dois turnos, segundo pedido enfileirado entregue uma única vez e fila final vazia. Para o smoke local, usar `OXESPACE_UPDATE_FEED_URL=http://127.0.0.1:1/` para restringir o atualizador a leitura local. O próprio teste do feed substitui esse URL por seu servidor de loopback.
- O resultado abrange a árvore de distribuição Windows x64 sem assinatura. Não qualifica o instalador, atualização nem rollback reais. O smoke em inglês não certifica a tradução pt-BR. Para validar outra máquina, repetir com o mesmo SHA e confirmar o locale antes de interpretar as falhas do Playwright.
- A CI `ci.yml` aceita `branch` e `packaged_smoke_only=true` no despacho sobre a main. Verificar o SHA efetivo, o pacote Windows e o Linux. Essa execução não inclui automaticamente as 20 repetições nem o ensaio prolongado. O job Rust de nightly rejeita um SHA arbitrário da branch de trabalho. Não apontar o teste para outra revisão para obter um resultado verde.
- Permanecem pendentes Linux, servidores MCP reais no Ubuntu, outros providers, matriz remota, suítes integrais de Electron e E2E, testes de 1 h e 8 h e ensaio de distribuição na versão de lançamento. Manter a promoção bloqueada até a qualificação aplicável e a revisão do fechamento inesperado. Não ativar MCP adiado por padrão.
