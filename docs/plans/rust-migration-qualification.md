# Migração para Rust · Qualificação local da 1.6.16

Na base 1.6.18, a [prioridade P0 passa a ser a experiência conversacional do OxeChat](oxechat-performance-1618.md). Os resultados abaixo continuam como histórico de qualificação.

Base 6237d7a67fc6fd248a193fd47f4e83053b920daa, 5.157 arquivos versionados. Windows x64, i7-11370H, 16 GB, Git 2.53.0.windows.2, Electron 44.12.2. A instalação original serve de controle. Os processos de teste usam pipes e tokens próprios. Nenhuma alteração de conta ou de perfil instalado.

## Decisões por onda

| Onda | Resultado técnico | Decisão operacional |
| --- | --- | --- |
| 0 | Fases Git no diário, script de comparação dos daemons e cenário de contagem simultânea no Vitest | Separar tempo do serviço de tempo até a pintura. Evitar incluir conteúdo ou caminhos nos registros. |
| 1A | Capacidade checkedWorktreeDiff no hello. Resumo contra HEAD valida o índice e os totais. Recusa stage, erro, conversão ambígua ou mais de 300 entradas. | Usar a consulta Git completa quando faltar capacidade ou cobertura. O Git continua responsável por escritas e comparações com outros refs. |
| 1B | Um cálculo de resumo por daemon em spawn_blocking. Saturação devolve worktree_diff_busy. O cliente usa Git nesse caso. | Sem fila adicional. Desconexão antes do início evita o trabalho. Um cálculo em andamento ainda pode terminar após o cliente sair. |
| 2A | Compartilhar leituras pendentes por raiz e invalidar após mutações. Pré-filtrar interseções de arquivos antes de consultar checkouts. | Manter a consulta de colisões independente e incluir todos os arquivos novos. Alterações externas sem evento dependem da próxima leitura. |
| 2B | Janela de 200 eventos por época e revisão, até 8 conversas com até 1 MiB de candidatos cada. Reutilizar extração e revalidar alvos no disco. | Não persistir um segundo índice nem ampliar o protocolo de mídia sem perfil indicando gargalo. |
| 3A | Contar edições sem guardar o histórico do algoritmo de Myers. Desfazer ainda usa a implementação que produz blocos. | Manter em TypeScript enquanto a medição do painel não justificar transporte adicional. |
| 3B | gitStatus nativo ainda não cobre integralmente o índice. | Manter porcelain v2. Exigir paridade e p95 pelo menos 20% melhor em árvores limpas e sujas antes de habilitar. |
| 4 | Validar compatibilidade com o binário anterior e empacotar candidato local. | Não ampliar o canal sem concluir as verificações abaixo. |

## Como repetir

Usar duas worktrees descartáveis da mesma revisão, uma limpa e uma com uma linha adicional em cada um dos 40 primeiros arquivos .ts de src em ordem do git ls-files. Preservar LF nesses arquivos para testar o cálculo nativo. A conversão CRLF divergente aciona a rota conservadora. O script somente lê as duas árvores. Rodar sem builds concorrentes.

```powershell
npm.cmd run build
npm.cmd run build:rust-daemon
$old = "$env:LOCALAPPDATA/Programs/OXESpace/resources/bin/oxe-pty-daemon.exe"
node scripts/bench-rust-git.mjs $old out/native/oxe-pty-daemon.exe ../oxe-rust-qualification ../oxe-rust-control
$env:OXE_BENCH_CHANGED_COUNT='1'
node_modules/.bin/vitest.cmd run tests/unit/oxe-git-ipc-latency.test.ts -t 'benchmarks four' --maxWorkers=1 --silent=false --reporter=verbose
$env:OXESPACE_RUST_PTY_DAEMON=$old
$env:OXESPACE_TEST_LEGACY_DAEMON='1'
node_modules/.bin/vitest.cmd run tests/integration/rust-pty-daemon.test.ts -t worktreeDiffSummary --maxWorkers=1
```

Executar as verificações regulares em outro shell sem essas variáveis. O ensaio de branch dispara resumo e branch na mesma conexão e mede cada resposta pelo seu ID. O ensaio de status compara RPC local e processo Git com --no-optional-locks. Ambos incluem transporte. Os primeiros dois ciclos são aquecimento e os 90 seguintes são alternados em três blocos. O teste de contagem usa quatro consumidores simultâneos com cache vazio em cada ciclo.

## Evidências dos serviços

- Galeria com SQLite e extrator TypeScript, 360 comparações equivalentes. P95 em ms por append após aquecimento, com compilação concorrente. Texto 31 → 0,63, Markdown 53,9 → 17,8, ferramentas 59,3 → 12, anexos 50,4 → 7,3. O ensaio não inclui pintura nem mede o custo do daemon.
- Checkpoints com SQLite em memória, leitura de arquivo real de 3 mil linhas e hash. Em 90 medições por variante com 950 substituições, p95 de turnsFileStates passou de 83,73 para 12,62 ms em bloco e de 142,08 para 12,73 ms dispersas. Com uma substituição houve ruído, inclusive uma rodada de 11,59 para 13,76 ms. Três repetições de 300 deram 4,84 → 4,43, 8,54 → 8,52 e 10,50 → 9,09 ms. Paridade em 45 exemplos do Rust Anything e mais 500 aleatórios.

## Comparação de release

Tempos em ms. Cada célula apresenta mediana, p95 e máximo. O controle de status é o Git CLI, os demais controles usam o executável instalado da 1.6.16. O resumo nativo do candidato foi validado com 40 adições e nenhuma remoção em todos os ciclos.

| Operação | Controle | Candidato | P95 do candidato por bloco |
| --- | --- | --- | --- |
| Branch concorrente com resumo | 482,33 / 544,39 / 591,90 | 0,80 / 1,87 / 3,72 | 1,27 / 2,81 / 1,68 |
| Resumo de 40 alterações | 482,11 / 543,91 / 591,04 | 370,59 / 435,18 / 460,03 | 449,89 / 428,85 / 422,98 |
| Status com 40 alterações | 103,00 / 130,06 / 205,25 | 309,18 / 373,31 / 404,54 | 373,52 / 362,49 / 350,60 |
| Status limpo | 103,88 / 121,04 / 161,36 | 311,78 / 384,71 / 445,91 | 388,38 / 378,50 / 381,08 |

No roteiro de quatro leituras simultâneas, 360 invocações caíram para 90. O controle registrou 160,83 / 199,14 / 227,49 ms e a leitura compartilhada 89,25 / 108,87 / 134,08 ms. P95 em cada bloco 169,77 → 96,02, 209,07 → 114,28 e 197,47 → 107,93 ms. A economia depende de sobreposição real entre consumidores.

A consulta de branch atende ao limite de 50 ms e à redução mínima de 80%. O resumo caiu 20% contra o daemon anterior. O status nativo fica acima do controle em todas as rodadas. A rota do painel permanece no Git. O binário release cresceu de 7.716.352 para 7.739.392 bytes.

### Eco no terminal

O teste abre um processo Node em PTY real, inicia um resumo e envia uma tecla pela mesma conexão. Confere a resposta do processo para cada tecla. Foram 2 aquecimentos e 90 medidas sequenciais por versão. A instalação registrou 497,85 / 574,55 / 625,87 ms. O candidato final registrou 16,88 / 24,15 / 36,34 ms. Uma primeira execução revelou que o semáforo ainda podia estar ocupado logo após a resposta. A versão final libera a vaga antes de responder. A tabela de branch e status foi medida antes desse ajuste. O eco não mede pintura nem vazão sustentada.

```powershell
$env:OXE_BENCH_PTY_ROOT=(Resolve-Path ../oxe-rust-qualification).Path
foreach ($bin in @("$env:LOCALAPPDATA/Programs/OXESpace/resources/bin/oxe-pty-daemon.exe", "out/native/oxe-pty-daemon.exe")) {
  $env:OXESPACE_RUST_PTY_DAEMON=(Resolve-Path $bin).Path
  node_modules/.bin/vitest.cmd run tests/integration/rust-pty-daemon.test.ts -t 'measures PTY echo' --maxWorkers=1 --silent=false --reporter=verbose
}
```

## Reversão e liberação

Definir individualmente no ambiente do aplicativo e reiniciar. Remover a variável para retomar o comportamento padrão.

| Configuração | Efeito |
| --- | --- |
| OXESPACE_NATIVE_GIT_SUMMARY=0 | Consultar Git diretamente, inclusive quando o daemon anuncia suporte |
| OXE_DISABLE_CHANGED_COUNT_DEDUP=1 | Executar leituras de status independentes |
| OXE_DISABLE_COLLISION_PREFILTER=1 | Consultar todas as escritas e resolver raízes pelo Git |
| OXESPACE_DISABLE_INCREMENTAL_GALLERY=1 | Reconstruir a janela inteira sem cache |

Interromper promoção em caso de resultado divergente, vazamento entre worktrees, perda de PTY ou crash. Reverter se o p95 regredir acima de 10% em duas rodadas seguidas. Para o contador de checkpoints, reverter a mudança de chamada em thread-checkpoints.ts e reempacotar. Sem migração de dados.

## Verificação Windows

- Cargo workspace com lockfile, 408 testes aprovados. Após o ajuste do semáforo, os 56 do daemon passaram novamente. Vitest integrado com binário release, 128 testes em 15 arquivos. Os dois benchmarks opcionais foram executados à parte. Cliente novo com daemon instalado da 1.6.16 em processo isolado, 4 cenários aprovados.
- Typecheck de aplicação e E2E, build Electron e verificação de bundle passaram. ESLint nos arquivos alterados sem erros, com quatro avisos de React em ThreadView. O formatador global de Rust acusa diferenças, inclusive em blame_stats.rs fora da mudança.
- O npm ci local descartou a dependência opcional better-sqlite3 depois de uma falha de node-gyp. A cópia local da mesma versão 13.0.3 foi validada no Electron 44.12.2 com ABI 149. Revalidar instalação limpa na CI antes da distribuição.
- Pacote local sem assinatura, produzido com electron-builder --win --dir --publish never --config.npmRebuild=false. Cinco fuses e hash do ASAR aprovados. O SHA-256 do daemon no pacote coincide com o de out/native, DF372E9107755B69706BF157AF9B830AA2D536386AEC71174EAEE51083785126.
- Para Playwright, seguir a cópia isolada em .github/actions/package-electron/action.yml. Somente EnableNodeCliInspectArguments mudou na cópia. Em português, 6 cenários falharam com seletores em inglês. Com OXESPACE_LOCALE=en-US e OXESPACE_PACKAGED_EXECUTABLE apontando para a cópia, 12 passaram na mesma rodada e T3 passou individualmente após corrigir a prontidão do shell e o filtro por caminho do executável. Inicialização até interação de 5.563 ms em uma execução. T3 confirmou uma única instância da cópia e nenhum processo sobrevivente na árvore de teste.

## Verificação Linux

Contêiner Node 22 Bookworm x64 com 3 CPUs virtuais, 5.600 MiB, 768 MiB de memória compartilhada e Xvfb. Instalação com npm ci --ignore-scripts, instalação explícita do Electron e npm run rebuild:native. Após o primeiro build atingir o limite de heap do Node, a compilação com NODE_OPTIONS=--max-old-space-size=4608 passou nos orçamentos do bundle. Build do daemon via npm run build:rust-daemon, 8.303.632 bytes. SHA-256 edbc34eecd1b284dc65dcc47254a7adfc621f222dfef3057383bebde9a3ee4b5. Pacote de diretório criado com electron-builder --linux --dir --publish never --config.npmRebuild=false. Identidade do daemon e cinco fuses conferidos.

Em contêiner sem init, dois processos do teste de encerramento ficaram em estado Z. A repetição com tini -s -- xvfb-run -a coletou os processos encerrados. Os 12 cenários aplicáveis passaram, com uma exclusão prevista para o atualizador do Windows. Boot até interação em 1.838 ms na segunda execução. Verificação de laboratório como root, com ELECTRON_DISABLE_SANDBOX=1 no contêiner. Validar também em desktop com sandbox antes de distribuir.

Em ambos os sistemas o teste T5 confirmou os hooks e o auxiliar de testes precisou encerrar a árvore após o prazo de saída do Electron em pelo menos uma execução. Isso requer investigação antes da promoção. O T3 verifica separadamente o fechamento de um terminal e passou.

## Carga e pendências

Rodar perf-load.spec.ts com playwright.tools.config.ts e OXESPACE_PACKAGED_EXECUTABLE na cópia isolada. Dez terminais, oito geradores, três rodadas. Os volumes contabilizam a saída completa dos painéis e podem incluir o shell. Sem controle pareado da versão anterior nesse ensaio, os valores não demonstram ganho de vazão.

Linux recebeu 160,7 / 160,2 / 160,6 MiB. Mediana e p95 em ms para eco da tecla 165,4 / 471,4 (15 amostras), primeira opção da paleta 80,3 / 132,2 (9 amostras) e troca de workspace 68,9 / 83,5 (6 amostras). Pico de memória de 1.226,6 MB e até 735,8 MB após 10 s. Seis verificações de carga passaram. Priorizar perfil de fila, entrega e pintura sob saída intensa antes de ampliar o escopo Rust.

### Windows sob carga intensa

O mesmo teste executado em cópias isoladas de cada pacote falhou na verificação de volume nas duas versões. Foram três verificações aprovadas, uma falha e duas seguintes sem execução por versão. A tolerância permanece em 10% de 160 MiB. A contagem usa event.data.length e inclui sequências de controle. Não é possível inferir por esses dados se há eventos duplicados, conversão no ConPTY ou acúmulo de saída entre rodadas. Registrar separadamente bytes escritos, frames por sessão e sequência, bytes entregues e atraso da fila antes de atribuir causa.

| Indicador observado | Instalação 1.6.16 | Candidato |
| --- | --- | --- |
| MiB observados por rodada | 217,0 / 260,0 / 299,6 | 239,1 / 279,8 / 248,8 |
| Eco mediana / p95 em ms | 168,3 / 2.986,4 | 173,4 / 2.776,8 |
| Paleta mediana / p95 em ms | 56,7 / 89,6 | 57,7 / 117,2 |
| Troca mediana / p95 em ms | 128,8 / 159,5 | 135,5 / 156,8 |
| Maior pico de memória em MB | 1.226,2 | 1.150,6 |

Há 15 amostras de eco e 9 da paleta por versão. Uma troca do candidato excedeu o prazo de clique e ficou fora das cinco amostras válidas. O p95 da paleta aumentou 31%. A execução foi sequencial e o volume divergiu, portanto não usar essa bateria para aprovar desempenho. Repetir com telemetria e carga equivalente.

### Pendências após a primeira rodada

Manter em laboratório. Faltam resolver a divergência de volume e o encerramento no T5, verificar o custo até a pintura de checkpoints e galeria, concluir a matriz de tamanhos, casos extremos Git, perfis frios e quentes, comparar sessões completas com voluntários por plataforma e qualificar macOS antes de promovê-lo. O ensaio Windows e Linux usou pacotes de diretório sem assinatura. Não houve publicação, rollout nem alteração do aplicativo instalado.

## Segunda rodada · Terminais no Windows

O pacote da segunda rodada está em dist/pty-r2/win-unpacked. O aplicativo instalado foi preservado. A comparação de carga usa cópias dos dois executáveis com o fuse de inspeção ligado e perfis temporários distintos. O pacote Linux descrito acima continua sendo o da primeira rodada.

### Implementação e limites

- O leitor Rust entrega UTF-8 válido por empréstimo e mantém até três bytes incompletos entre leituras. Substitui sequências inválidas sem descartar o texto válido seguinte. Um único assinante recebe a string JSON por transferência de propriedade. Três testes Rust cobrem cortes, rajadas de bytes inválidos e sequência incompleta no fim.
- O Electron avança um índice de descarte no histórico e copia apenas o trecho solicitado nas leituras incrementais. O filtro DA1 evita varreduras quando a resposta não pode estar no lote. Nos microbenchmarks do processo principal, as medianas de nove pares foram 46,92 → 31,35 ms para 250 lotes ANSI de 32 KiB e 49,58 → 0,77 ms para 100 leituras de 1 KiB sobre histórico de 1 MiB. Havia outras tarefas ativas. Esses números não medem a interface.
- A saída do T5 estava bloqueada pela confirmação que aparece com agentes ativos. O teste agora confirma a saída pelo diálogo e exige código de processo zero.
- O pacote Windows passou nas verificações do ASAR e dos cinco fuses. Nos testes direcionados do terminal, 54 passaram em cinco arquivos e um ensaio opcional de eco ficou fora dessa execução.

### Instrumentação

Antes do IPC do Electron, o novo daemon entregou os 10.000 registros em ordem e uma única vez em cada uma das seis larguras. Com o mesmo milhão de bytes de origem, ConPTY produziu cerca de 1,63 milhão de caracteres em 24 colunas e 980 mil em 120. O número bruto inclui reposicionamento do cursor e controle de tela. Portanto a contagem anterior de caracteres não permite estimar os bytes do gerador.

O roteiro agora identifica cada registro pelo painel, rodada e sequência. Oito geradores aguardam uma barreira de início, emitem registros de 100 bytes com um último registro parcial e confirmam o término da escrita. Cada marcador único representa o tamanho do registro de origem. A métrica não prova a integridade de cada byte após o marcador, a pintura no xterm ou a entrega de trechos no replay. A validação exige pelo menos 90% dos registros equivalentes em cada painel e mantém a tolerância de 10% no total. Atividade sem dados enquanto um painel está oculto não entra no total. O teste inicia as interações nos primeiros 19 s. O tempo até os geradores concluírem a escrita e a leitura estabilizar é reportado à parte.

### Resultado e decisão

Os 59 testes do daemon e os 13 cenários Windows passaram. T3 encerrou a árvore do terminal e T5 saiu com código zero após a confirmação. Em um cenário separado de isolamento, o auxiliar de fechamento atingiu 15 s e acionou o encerramento forçado. O teste de isolamento não comprova saída limpa. ESLint direcionado e TypeScript E2E passaram antes do último ajuste de foco e seletor do teste de carga.

Uma rodada exploratória da candidata registrou 157,2 MiB equivalentes de 160 MiB e nenhum marcador repetido. Em outra execução os geradores não concluíram em 90 s. A tentativa de comparação também revelou que o seletor de retorno identificava o contêiner e o terminal. O teste agora especifica o terminal e posiciona o foco antes de liberar os geradores. A limpeza preserva a falha original se o perfil estiver bloqueado.

Interrompemos a repetição após relato de fechamento do aplicativo instalado. Não ficou demonstrada a causa. Não há três rodadas válidas por versão para comparar latência ou atribuir ganhos ao Rust. Manter em laboratório. Reservar a comparação completa para uma máquina de teste dedicada e verificar separadamente o encerramento no cenário de isolamento. A segunda rodada ainda não foi qualificada no Linux ou macOS.

Para repetir em PowerShell em máquina dedicada, na worktree de integração, com a cópia de teste preparada conforme a seção Windows.

```powershell
$env:OXESPACE_LOCALE='en-US'
$env:OXESPACE_RUST_PTY_DAEMON=(Resolve-Path out/native/oxe-pty-daemon.exe).Path
$env:OXE_BENCH_PTY_WIDTH='1'
node_modules/.bin/vitest.cmd run tests/integration/rust-pty-daemon.test.ts -t 'counts numbered output' --silent=false --maxWorkers=1
Remove-Item Env:OXESPACE_RUST_PTY_DAEMON
$env:OXESPACE_PACKAGED_EXECUTABLE=(Resolve-Path dist/pty-check/OXESpace.exe).Path
$env:OXESPACE_LOAD_ROUNDS='3'
node_modules/.bin/playwright.cmd test --config playwright.tools.config.ts perf-load.spec.ts --workers=1
```

## Terceira rodada · Recuperação do OxeChat

Na abertura, a camada de persistência do Electron verifica turnos em execução, ferramentas pendentes e mensagens em envio mesmo quando a conversa consta como ociosa. A recuperação usa uma transação SQLite por conversa para atualizar o histórico e o registro de operações juntos. Operações abertas sem alteração correspondente no histórico passam a ter resultado desconhecido. A fila conserva o texto de envios sem confirmação para revisão manual. O aplicativo não reenvia mensagens nem executa ferramentas durante essa recuperação.

Os 20 testes em quatro arquivos passaram com um worker. Cinco casos novos cobrem a saída de um processo auxiliar durante uma transação, uma falha durante a recuperação, a fila de envio, operações órfãs e turnos sem conclusão. Uma segunda abertura não repete a recuperação concluída. ESLint direcionado passou.

```powershell
node_modules/.bin/vitest.cmd run tests/integration/thread-crash-resume.test.ts tests/integration/thread-faults.test.ts tests/thread-crash-recovery.test.ts tests/thread-result-recovery.test.ts --maxWorkers=1
```

A proteção cobre dados já gravados no SQLite. Não restaura memória de processos encerrados nem garante o resultado de ações externas. O teste usou banco temporário e saída explícita de um processo Node sem fechar a conexão. Falta medir o custo de inicialização em históricos grandes e validar a terceira rodada em pacote. O executável Windows da segunda rodada não inclui essas mudanças.

## Quarta rodada · Matriz Git e recuperação empacotada

A base de código e o controle congelado são 1.6.16. A instalação em uso já informava 1.6.17 na investigação de 12/12/2026. Os resultados abaixo comparam os binários da 1.6.16. Os hashes dos binários e a distribuição por bloco estão em dist/priority-r4.jsonl e dist/matrix-r4.jsonl.

### Git

A matriz usou 500, 5.000 e 50.000 arquivos com 0, 1, 40, 301 e 1.001 mudanças. Cada uma das 15 combinações teve primeiro acesso em processo novo e uma repetição quente, sem limpar o cache do sistema. O controle externo foi Git. Todas passaram para o resumo ou a recusa esperada. A versão anterior divergiu nas seis combinações acima de 300 alterações. O status nativo divergiu a 1.001 mudanças em todos os tamanhos. Manter porcelain v2 para status. A alternativa para o resumo lista arquivos novos em lotes de até 500 e propaga erros de listagem. O teste com 501 arquivos valida a contagem em Node.

No caso prioritário de 5.000 arquivos e 40 alterações, usamos primeiro acesso e três blocos alternados de 30 medições quentes. Os números abaixo são em milissegundos.

| Operação | Mediana controle / candidata | p95 controle / candidata | Máximo controle / candidata |
|---|---:|---:|---:|
| Branch concorrente | 292,35 / 0,74 | 429,17 / 1,41 | 484,29 / 1,95 |
| Resumo | 292,06 / 279,67 | 428,93 / 387,70 | 483,93 / 416,11 |
| Status via Git CLI / Rust | 120,08 / 263,59 | 151,93 / 370,06 | 239,91 / 415,15 |

O p95 de branch atingiu a meta de menos de 50 ms e redução de 80%. O resumo melhorou 9,6% no p95. Um caso diferencial inicialmente contou três substituições com retorno de carro isolado onde o Git conta uma. A separação por LF corrigiu a divergência. Os nove casos Rust de resumo habilitados no Windows passaram.

### Recuperação e isolamento

O pacote Windows foi gerado com o main atualizado e o renderer da rodada anterior, com orçamento do bundle e fuses verificados. Hash SHA-256 do daemon Windows 0828e18d2ea37dc466e3279bcf44efc2cf4040387bdc33bc6770624462b871d5. O teste confere o perfil temporário, o binário e a filiação ao lançador antes de o processo principal se encerrar abruptamente. Duas reaberturas comprovaram recuperação da fila e da ferramenta sem duplicação. A suíte integrada passou em 14 arquivos, com 81 testes aprovados e 3 ignorados. Os dois testes de proteção do perfil passaram separadamente.

Na execução anterior às proteções, o log do controle Windows parou no mesmo segundo que o último evento da instalação. O controle registrou 140,8 / 158,9 / 158,5 MiB equivalentes em 160 MiB por rodada. O critério de volume falhou. Não houve diagnóstico conclusivo da causa do encerramento. As cópias empacotadas agora iniciam com atualizações automáticas desativadas no perfil temporário. O roteiro de carga deixou de disparar uma segunda finalização por árvore de processos. Preservar a instalação e não usar o controle que falhou para inferir ganhos de interface.

### Linux x64

Debian Bookworm com Node 22, Rust 1.88, Xvfb, duas CPUs virtuais, 4.400 MiB de limite de memória e 768 MiB de memória compartilhada. Compilação local do main, preload e daemon com o renderer empacotado anteriormente. Processo root com sandbox Chromium desativado no contêiner. Hash SHA-256 do daemon de 8.815.896 bytes e da cópia empacotada e5f5525e22b9c6607647ec00ae48f2853fc22634cd2908ce3582e80f197a4ad1. Cinco fuses aprovados. A cópia para inspeção difere por um byte.

A primeira suíte deixou dois processos já encerrados em estado Z sob um PID 1 que não recolhia filhos. Com tini -s a suíte inteira passou nos 12 cenários aplicáveis, sem sobreviventes em T3. Um teste exclusivo do Windows ficou fora. O pacote não foi assinado.

| Carga, oito geradores | Com troca de workspace | Sempre visíveis |
|---|---:|---:|
| MiB equivalentes nas três rodadas | 160 / 160 / 157,1 | 160 / 160 / 160 |
| Marcadores repetidos | 0 | 0 |
| Eco mediana / p95 em ms | 132,9 / 8.125,0 | 623,7 / 2.787,2 |
| Paleta mediana / p95 em ms | 166,4 / 686,4 | 178,5 / 306,6 |
| Maior pico de memória em MB | 1.194,5 | 1.270,0 |

As seis verificações passaram em cada cenário. A carga com troca registrou 12 amostras válidas de eco e um timeout de dez segundos, com apenas duas amostras de troca. Na outra execução o roteiro também aguardou a prontidão do terminal ocioso, com 15 amostras válidas de eco. Não atribuir a diferença de latência apenas à troca. Os volumes medem marcadores únicos no IPC ao vivo. Não atestam integridade de cada byte, replay ou pintura. A latência sob carga e a causa dos encerramentos no Windows seguem em aberto.

### Reprodução em PowerShell

Usar a cópia de controle da 1.6.16 com hash de daemon 0e7783fddca722e74a7ba414aaa33536a5e47432a2a881f4a141f9a5975907e6. O aplicativo instalado pode ter mudado de versão.

```powershell
$old = (Resolve-Path dist/baseline*/resources/bin/oxe-pty-daemon.exe).Path
node scripts/bench-rust-matrix.mjs $old out/native/oxe-pty-daemon.exe 1
node scripts/bench-rust-matrix.mjs $old out/native/oxe-pty-daemon.exe 90 5000 40
$env:OXESPACE_PACKAGED_EXECUTABLE = (Resolve-Path dist/recovery-check-r4/OXESpace.exe).Path
node_modules/.bin/playwright.cmd test --config playwright.tools.config.ts packaged-recovery.spec.ts --workers=1
```

### Verificação da interface e decisão de entrega

O comando npm run bench:ui no Linux passou em 19 dos 20 testes. A verificação de primeiro conteúdo falhou e foi repetida isoladamente com os mesmos limites. Medianas a frio em milissegundos que excederam o limite nas duas execuções.

| Superfície | Limite | Primeira | Repetição |
|---|---:|---:|---:|
| OxeChat | 178,7 | 203,9 | 185,9 |
| Configurações de agentes | 54,7 | 79,1 | 64,0 |
| Aparência | 51,7 | 66,8 | 59,6 |

Na primeira execução, OxeQuery a frio e Aparência a quente também excederam o limite. Na repetição, Configurações de agentes a quente excedeu o limite. Com 5 mil eventos, 0 de 150 intervalos de rolagem passaram de 50 ms e a digitação até a pintura durante streaming teve p95 de 41,3 ms. São medições do chat. O ensaio de eco PTY mede outro caminho.

Typecheck do projeto e E2E passaram. ESLint direcionado e controle de tamanho passaram após extrair o auxiliar de socket e preservar a causa do erro de perfil. O pacote Linux reutiliza o renderer da primeira compilação Windows da mesma fonte. O contêiner foi encerrado ao fim das medições.

Manter a qualificação aberta. Não há comparação pareada com a 1.6.17 nem validação do binário consolidado 1.6.18. As medições não comprovam uma regressão causada pelo Rust. Preservar o Git CLI para status. Condicionar a promoção das alterações experimentais do fluxo PTY a uma comparação pareada em ambiente dedicado. Faltam a investigação dos encerramentos, a matriz completa de sessões e pintura, a comparação com voluntários e a qualificação macOS. Esta worktree não publica versões.
