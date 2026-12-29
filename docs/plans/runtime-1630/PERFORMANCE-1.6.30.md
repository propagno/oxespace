# OXESpace 1.6.30 · Encerramento e diagnóstico de abertura

28/12/2026 · Windows x64, i7-11370H, 8 CPUs lógicas, 15,79 GiB de RAM, Electron 44.12.2. Base `v1.6.30` (`a40bc0c91`). Execuções locais na mesma máquina compartilhada, perfis descartáveis, um worker e zero retentativas automáticas. A instalação de uso diário continuou ativa.

## Encerramento pelo Windows

Na validação anterior, um erro EBUSY ao remover o diretório de teste coincidiu com um daemon órfão, 16 PowerShell e 16 OpenConsole. A árvore pertencia ao perfil temporário. O erro original foi perdido. Essa ocorrência não demonstra que um fechamento normal da aplicação deixe PTYs vivos. Um daemon destacado pode preservar sessões após uma queda para permitir reconexão.

O controle sem depurador da janela mede a saída dos 16 shells e do daemon antes da limpeza. A confirmação exige a sequência de pedido, resposta e desconexão. A espera de stdio após o observador terminar fica limitada a três segundos. Em falha, o lançador aguarda até cinco segundos pela saída do filho que iniciou. A limpeza usa o endpoint derivado do perfil temporário, valida credencial, PID e versão no handshake e pede shutdown autenticado. Não inicia outro daemon. Só remove o perfil depois da limpeza. Em falha dupla mantém os dois erros e, se a identidade não for confirmada, conserva o descritor para investigação.

A política de encerramento e recuperação de sessões reais permanece intacta. Não há migração de banco nem alteração do protocolo Rust.

| Ensaio | Resultado |
|---|---|
| Falha induzida no observador após capturar 17 processos, na instalação e no pacote U | Erro primário preservado, sem EBUSY e zero dos 17 PIDs vivos após a limpeza em cada execução |
| Perfil inválido e falha do teste | Descritor de outro perfil rejeitado antes da conexão e preservação dos dois erros e do descritor |
| Pacote experimental T, janela sem depurador | 704 e 675 ms, confirmações em 388 e 359 ms, zero sobreviventes |
| Pacote final U, janela sem depurador | 821 ms, confirmação em 457 ms, desconexão em 458 ms, código zero e zero sobreviventes |
| Recuperação empacotada U | Envio interrompido preservado e sem duplicação ao reabrir |

A falha foi induzida em cópia local do observador PowerShell, após identificar os 16 shells e o dono. A versão permanente do teste de integração simula a perda do cliente e uma exceção durante o uso do perfil. Uma falha do próprio processo de testes ainda pode impedir a limpeza local.

## Inicialização

T antecipou os imports de mídia, auditoria, canais e delegação. Comparação de duas séries de dez pares com ordem alternada. Cada célula em milissegundos apresenta a mediana da versão instalada seguida da mediana de T. As fases são concorrentes.

| Indicador | Primeira série | Segunda série |
|---|---:|---:|
| Serviços do workspace | 864,5 → 401,5 | 359,5 → 275 |
| MCP e auditoria | 24,5 → 468 | 19,5 → 49 |
| IPC completo | 1.368 → 1.349 | 664 → 650 |
| Primeira pintura de conteúdo | 2.472,5 → 2.377,5 | 1.481 → 1.493 |
| Interação | 2.542 → 2.469,5 | 1.531 → 1.532,5 |

T ganhou até a interação em 5/10 pares em cada série. As medianas das diferenças pareadas foram +53 e −7,5 ms. O trabalho mudou de intervalo e a latência total não teve ganho consistente. A antecipação de imports foi retirada. O experimento local está em `dist/experiment-T.patch`.

U mantém a ordem de registro original. Um único carregamento do módulo de conversas alimenta o catálogo de modelos e o gerenciador. Há dois novos intervalos no diagnóstico existente. `thread-runtime-import` inclui a espera assíncrona pelo módulo. `thread-manager-create` mede a construção síncrona após os pré-requisitos. Não somar essas medidas a workspace ou IPC. Não são coletados IDs de conversa, caminhos ou conteúdo.

| Perfil U | Importação | Criação do gerenciador | IPC | Interação |
|---|---:|---:|---:|---:|
| Vazio | 40 | 16 | 1.008 | 2.175 |
| 30 projetos | 44 | 9 | 563 | 1.471 |
| Uma raiz indisponível | 44 | 9 | 557 | 1.400 |

Uma observação por cenário. As oito aberturas do teste específico de U tiveram mediana de 1.575,8 ms até interação. A janela pronta passou com 1.280,4 e 1.442,8 ms nas séries aquecidas. A interação reprovou com 1.591,3 e 1.556,3 ms contra 1.500 ms. Não elevar o limite. A primeira pintura de conteúdo já atingiu mediana de 1.535,1 ms. A mediana do intervalo entre a janela pronta e essa pintura foi 192,4 ms, e da pintura até a interação foi 30,4 ms. Da navegação ao fim da resposta do documento foram 429,9 ms. Os intervalos são calculados por abertura e suas medianas não são aditivas. Priorizar o carregamento do documento local e o trabalho anterior à pintura. Esses tempos não identificam sozinhos a causa. No teste de 5.000 eventos o p95 de digitação até pintura durante streaming foi de 38,4 ms.

## Reprodução e limites

Usar as configurações Windows da seção de reprodução de [PERFORMANCE-beta1.md](PERFORMANCE-beta1.md) com versão 1.6.30 e executáveis correspondentes. Gerar uma cópia de inspeção verificada para Playwright, mantendo o executável original separado para o fechamento pela janela. Nunca usar o perfil do usuário. Não sobrepor builds à carga. No laboratório foram compilados main e preload em produção, com o renderer e os componentes nativos inalterados da instalação verificada. Pacote em diretório, sem assinatura ou publicação.

```powershell
$env:OXESPACE_REQUIRE_RUST_DAEMON='1'
$env:OXE_BENCH_QUIT_16='1'
node scripts/test-electron.mjs tests/integration/disposable-pty.test.ts tests/unit/quit-marks.test.ts tests/startup-timing.test.ts tests/runtime-diagnostics.test.ts --maxWorkers=1
$env:OXESPACE_PACKAGED_VERSION='1.6.30'
$env:OXE_BOOT_PAINT='1'
$env:OXESPACE_PERF_GATE='1'
$settings = @('--config','playwright.tools.config.ts','--workers=1','--retries=0')
npx playwright test @settings e2e/quit-many-shells.spec.ts -g 'Windows window close'
npx playwright test @settings e2e/perf/workspace-startup.spec.ts e2e/packaged-recovery.spec.ts
npx playwright test @settings e2e/perf-benchmark.spec.ts -g 'boot: window interactive' --repeat-each=2
npx playwright test @settings e2e/perf-benchmark.spec.ts -g 'thread: 5,000 events'
```

Validação dirigida de U com 151 testes em dez arquivos. Após o ajuste de encadeamento de erros, os 33 testes de encerramento e PTY passaram novamente. Também passaram a verificação de tamanho, o lint dos arquivos alterados e a checagem de tipos da aplicação e dos testes de ponta a ponta. Sem suíte global, Linux, macOS, providers reais ou estabilidade de oito horas nesta rodada. Os dados locais agregados estão em `dist/result1631.json`. Para reverter, retirar o conjunto de diagnóstico de inicialização e reconstruir main e pacote. A correção da infraestrutura de testes pode ser mantida de forma independente.

## Continuação · Documento, composição e alternância

O controle U é o pacote do commit `51524b1f6`. V restringiu a entrega de eventos de cabeçalhos aos subframes HTTP e HTTPS no Electron, preservando a verificação de loopback. A hipótese era reduzir a espera de recursos locais pelo processo principal. V foi **retirado**. A árvore final usa o mesmo código de produção de U. O commit `33e5ceed4` contém os novos testes. As alterações desta rodada são de qualificação.

### Experimento descartado

Em cinco perfis novos da cópia de inspeção da instalação, o início da resposta ocorreu entre 6 e 8 ms após a navegação e o fim entre 359 e 564 ms. O intervalo inclui a entrega no Chromium e pode coincidir com trabalho de inicialização. Não mede isoladamente a velocidade do disco ou a rede. O painel de diagnóstico registra agora os limites da resposta, o DOM interativo e o fim de DOMContentLoaded na referência de tempo do processo principal, sem endereços nem conteúdo.

Cada série abaixo usou dez pares com perfis vazios, alternando a ordem e mantendo todas as amostras. Tempos em ms. A diferença por par é V menos o controle. As séries ocorreram sob cargas distintas e não devem ser combinadas.

| Controle | Interação mediana do controle | Interação mediana de V | Mediana das diferenças | Vitórias de V | Diferença pareada no fim da resposta desde a navegação |
|---|---:|---:|---:|---:|---:|
| U | 2.191,5 | 2.257,5 | −6 | 5/10 | 0 |
| Instalação | 1.493,5 | 1.478 | +35 | 4/10 | +27 |

Em um trace separado de V, o Chromium registrou 152,27 ms de avaliação de módulos, 54,13 ms de layout, 38,30 ms de atualização da árvore de estilos e 1,58 ms de pintura. Os intervalos podem se sobrepor. Uma única amostra não identifica qual dependência deve sair da inicialização.

### Memória do processo principal

Nos três testes de V com dez conversas, os crescimentos ajustados foram +24,0, +1,5 e +1,9 MiB. O primeiro reprovou. Nessa execução o RSS cresceu 9,0 MiB e a geração jovem física caiu 15,0 MiB. A subtração explica o resultado do limite de 8 MiB. Ela não comprova 24 MiB de alocações nativas. A próxima dezena acrescentou respectivamente +0,5, +6,5 e +3,0 MiB ajustados. Essa segunda dezena é diagnóstica.

O teste curto passou a registrar contadores do Electron por tipo de processo nos três pontos com `OXE_MAIN_MEMORY_TRACE=1`. Mantém o limite, a fórmula, a coleta de lixo e as esperas originais. Memória privada e RSS são visões diferentes do mesmo processo. Não somar as duas. O teste de abertura relata ambas as métricas mesmo quando a primeira falha, mantendo o erro de cada uma.

Na coleta de cinco minutos de V com `OXE_ALLOCATOR_PROFILE=1`, 1.310 visitas a dez conversas terminaram com RSS +9,25 MiB, heap +1,03 MiB e geração jovem −14,50 MiB desde a primeira visita ao conjunto. A meta de +8 MiB ajustados reprovou com +23,75 MiB. Cinco segundos depois, o RSS caiu de 187,69 para 166,53 MiB e a memória privada do processo principal de 166,6 para 143,9 MiB. A liberação tardia não substitui a leitura que reprovou. A amostragem de alocadores interfere no processo e foi mantida fora da série de abertura.

### Revalidação do pacote U

Nos arquivos locais, W identifica a rodada com os novos testes sobre U, sem alteração no aplicativo. Nas oito aberturas, a mediana foi 1.469,5 ms. O critério do projeto descarta a primeira partida de cada lote e a pior das três aquecidas. Janela pronta passou com 1.112,8 e 1.355,4 ms. A interação passou com 1.436,6 e reprovou com 1.550,9 ms. Nas mesmas oito partidas, o SQLite levou de 186 a 256 ms e a criação do gerenciador de conversas de 14 a 409 ms. Uma partida de 1.770 ms teve criação de apenas 16 ms. Esse trecho sozinho não explica toda a variação.

| Cenário | Início da resposta | Fim da resposta | DOMContentLoaded | SQLite | Gerenciador | Interação |
|---|---:|---:|---:|---:|---:|---:|
| Perfil novo | 7 | 397 | 919 | 240 | 348 | 1.745 |
| 30 projetos | 9 | 228 | 486 | 10 | 36 | 1.269 |
| Uma raiz indisponível | 8 | 206 | 427 | 11 | 7 | 1.075 |

Tempos em ms, uma execução por cenário em ordem fixa. As três primeiras colunas usam a origem da navegação, SQLite e gerenciador são durações e a interação é relativa ao início do processo. As etapas se sobrepõem. As duas últimas partidas reutilizam o banco. A diferença não mede o efeito de adicionar projetos.

Ao abrir dez conversas em U, o processo principal passou com +1,9 MiB ajustados e a dezena adicional consumiu +4,8 MiB ajustados. No mesmo ensaio, a memória privada do renderer passou de 82,0 para 118,0 e 120,2 MiB. Priorizar a separação do custo fixo da primeira abertura da retenção por conversa. Medir também as etapas internas de criação do gerenciador antes de mover a limpeza de dados ou a recuperação de sessões.

Na verificação curta de U com 280 visitas em um minuto, a variação ajustada foi +2,07 MiB e o heap cresceu 0,52 MiB. A memória privada do renderer foi de 117,8 MiB após a abertura para 95,7 MiB após 30 segundos em repouso. Essa amostra não substitui um ensaio de cinco minutos ou de oito horas. O teste de pré-visualização validou o carregamento do subframe local e a preservação da restrição de scripts em U e V.

### Reprodução da rodada

Usar a configuração e os executáveis de inspeção indicados acima, um único worker e perfis descartáveis. A comparação de laboratório alternou os executáveis a cada par e manteve os tempos de cada abertura, sem o descarte da regra de publicação. Os testes oficiais continuam aplicando essa regra. Os valores de W no arquivo local `dist/results-1630-followup.json` representam U com o diagnóstico novo. O patch de V está em `dist/experiment-V.patch`, fora da entrega.

```powershell
npx playwright test @settings e2e/preview-frame-headers.spec.ts
npx playwright test @settings e2e/perf/workspace-startup.spec.ts
npx playwright test @settings e2e/perf-benchmark.spec.ts -g 'boot: window interactive' --repeat-each=2
$env:OXE_MAIN_MEMORY_TRACE='1'
npx playwright test @settings e2e/perf-benchmark.spec.ts -g 'memory: main process with 10 Threads open'
$env:OXE_THREAD_SOAK_MINUTES='1'
$env:OXE_THREAD_SOAK_IDLE='1'
npx playwright test @settings e2e/perf-benchmark.spec.ts -g 'memory: sustained conversation switching'
```

Para a coleta separada de alocadores em V foram usados cinco minutos com `OXE_ALLOCATOR_PROFILE=1`. A execução de diagnóstico do Chromium usou `OXE_BOOT_TRACE=1` em `e2e/perf/startup-trace.spec.ts`. Os 71 testes dirigidos passaram, incluindo suspensão de agentes e descarte de processos ociosos. Passaram a checagem de tamanho, o lint dos quatro arquivos TypeScript e a verificação de tipos com as opções estritas do projeto E2E aplicada aos quatro arquivos e suas dependências. A rodada não qualifica providers reais, Linux, macOS ou estabilidade prolongada.

## Retenção de conversas e SQLite · Candidata X

Base `d2662888c`. Controle U e pacote X no Windows x64, versão 1.6.30. Main e preload produzidos com electron-vite, renderer e componentes nativos da mesma instalação. A alteração de produção fica em `electron/main/services/conversation/thread-retention.ts`. As transações e a ordem da recuperação foram preservadas. A limpeza continua respeitando as mesmas regras de retenção de checkpoints e operações. Quando a transação não exclui nada, ela deixa de executar `wal_checkpoint(TRUNCATE)` e `optimize`. Se qualquer uma das tabelas tiver exclusões, a manutenção anterior continua ativa. SQLite conserva o checkpoint automático e o fechamento normal. Não há mudança de schema, formato, IPC ou código Rust. Para reverter, remover a condição de saída antecipada e reconstruir o pacote.

### Causa e custo de fechamento

O gerenciador executa a retenção ainda no construtor de `ThreadOrchestrator`, antes de recuperar operações interrompidas. Uma limpeza vazia podia forçar, na thread principal, a consolidação de todo o log gerado pela criação do banco. A medição do componente usou Electron, a versão do better-sqlite3 do projeto e arquivos temporários em disco. Foram medidos os pragmas diretamente, em três processos com quatro criações e quatro reaberturas cada. Na criação, só a consolidação levou de 247 a 413 ms, mediana de 299 ms naquele lote. Na reabertura, mediana de 0,15 ms. O custo varia com o disco e a carga.

Em outra rodada, dez pares em ordem alternada, cada banco foi fechado, reaberto e conferido com `integrity_check` e versão 123. Medianas em ms.

| Etapa | Controle | X |
|---|---:|---:|
| Criação e migrações | 226,60 | 230,93 |
| Retenção vazia após criar | 14,45 | 0,40 |
| Fechamento do banco novo | 3,89 | 15,05 |
| Soma por execução de criação, retenção e fechamento | 244,08 | 246,71 |
| Retenção vazia na reabertura | 1,54 | 0,46 |

A mudança tira trabalho da inicialização. Parte do custo reaparece ao fechar a última conexão. Não se demonstrou redução de tempo total no microbenchmark. Outra hipótese, agrupar o SQL de migração, reduziu a leitura mediana de 11,91 para 1,23 ms em oito bancos por variante. A abertura caiu apenas de 265,15 para 260,18 ms, sem controlar diferenças entre ASAR e arquivo solto. Essa alteração ficou fora do pacote.

### Validação integrada e decisão

X fica isolada em `perf/1631-wal-experiment`. A branch de integração mantém a política SQLite anterior. O objetivo era reduzir o tempo de abertura sem transferir o problema para o encerramento. Os ganhos locais não se traduziram em resultados suficientes para ativação.

Duas séries independentes de dez pares por série, perfis novos, ordem alternada e ordem inicial invertida na segunda série. Medianas em ms. As diferenças são calculadas por par, X menos U. Na primeira série houve build concorrente. A segunda iniciou com verificação de CPU e RAM, mas a CPU chegou a 99% durante a carga. Resultados nessa máquina compartilhada não isolam causalidade.

| Série | Criação do gerenciador U → X | Interação U → X | Diferença pareada de interação | Pares mais rápidos até interação |
|---|---:|---:|---:|---:|
| Primeira | 21 → 8 | 2.018,5 → 2.215,5 | +222,5 | 4/10 |
| Segunda | 19,5 → 7 | 1.821 → 1.849,5 | +65 | 4/10 |

X reduziu a criação do gerenciador nos 20 pares. Na segunda série, o encerramento observado pelo lançador de testes teve mediana de 566,5 ms com U e 667 ms com X, diferença pareada de +80 ms. Esse intervalo inclui o Playwright e difere do fechamento pelo sistema operacional.

Os quatro lotes oficiais de X reprovaram a meta de 1.500 ms. Os tempos de interação pelo critério do projeto foram 2.501,9, 2.615,3, 2.221,1 e 2.114,3 ms. A janela nativa com 16 shells encerrou em 1.130 e 1.280 ms. O daemon respondeu em 652 e 740 ms. Cada teste acompanhou 17 processos sem sobreviventes. Recuperação após interrupção e as três configurações de workspace passaram. Foram aprovados 91 testes dirigidos em oito arquivos, lint dos arquivos alterados, tamanho, verificação de tipos dirigida, limites de bundle e verificação da distribuição nativa. Não houve qualificação de outras plataformas, uso de providers reais nem suíte global.

### Renderer

O novo teste opcional `memory: renderer retention across a fixed set of conversations` cria dez conversas sem executar providers. Faz uma primeira abertura seguida de seis passagens pelas dez conversas. A contagem expressa seleções, incluindo a repetição inicial. Captura contadores de DOM, tamanho do heap antes e depois da coleta explícita e contadores de processos sem capturar texto. O último ponto inclui 15 segundos de repouso. A coleta altera o perfil de alocação, por isso o teste é separado do orçamento de latência e da medição sem GC no renderer.

Em X, entre as seleções 11 e 61, os nós se mantiveram em 968 e 969 nas duas execuções. Os ouvintes de eventos passaram de 382 para 387 em ambas. O heap pós-coleta passou de 16,63 para 17,34 MiB e de 16,69 para 17,41 MiB. Após repouso restaram 17,37 e 17,15 MiB. Esse recorte não demonstra crescimento de árvores DOM, nem exclui retenção lenta em chats extensos.

No controle U, nas mesmas seleções, 968 nós estáveis, 382 a 387 ouvintes e 16,59 a 17,32 MiB de heap pós-coleta. Após repouso, 17,35 MiB e 84,9 MiB privados no renderer. Esses contadores não isolam classes ou origens de alocação. Investigar os cinco ouvintes e comparar com históricos preenchidos antes de alterar caches ou árvores React.

Para reproduzir, usar o ambiente de inspeção isolado da seção de reprodução deste relatório, sem rodar builds simultâneos. Os comandos abaixo pressupõem `$settings` já definido. As amostras locais estão em `dist/results-1630-X.json`. Os benchmarks de componente nesse arquivo usam `k=0` para controle e `k=1` para X.

```powershell
$env:OXE_RENDERER_RETENTION='1'
npx playwright test @settings e2e/perf-benchmark.spec.ts -g 'memory: renderer retention'
npx playwright test @settings e2e/perf-benchmark.spec.ts -g 'boot: window interactive' --repeat-each=2
npx playwright test @settings e2e/quit-many-shells.spec.ts -g 'Windows window close' --repeat-each=2
npx playwright test @settings e2e/packaged-recovery.spec.ts
node scripts/test-electron.mjs tests/integration/thread-retention.test.ts tests/integration/db-fresh-migration-transaction.native.test.ts --maxWorkers=1
```

## Rodada Y · contenção do WAL e custo do renderer

A partir de `a5fcc1807`, correção `ea1d55498` e diagnóstico `98012872e`. Ambiente e isolamento da primeira seção. A máquina teve outros trabalhos ativos. A comparação de componente alternou a ordem das quatro variantes em seis rodadas, com banco novo por execução, sem descarte de aquecimento. As amostras locais e os comandos de laboratório estão em `dist/results-1630-Y.json` e `dist/dbY.cjs` na worktree de qualificação.

### Retenção do histórico

O checkpoint TRUNCATE pode aguardar leitores durante o timeout inteiro. Em uma reprodução isolada com timeout original de 5.000 ms, a chamada de retenção levou 5.527 ms. O leitor abriu uma transação, leu uma linha e manteve a versão antiga enquanto o escritor adicionava outra. No experimento pareado, reduzimos o timeout de ambas as conexões de escrita para 350 ms apenas no trecho de contenção do laboratório. As esperas medidas incluem o escalonamento e a execução do SQLite.

| Componente, mediana em ms | Controle U | Candidata Y |
| --- | ---: | ---: |
| Retenção durante leitura concorrente | 463,99 | 1,35 |
| Retenção inicial sem disputa | 13,88 | 14,53 |
| Abertura de banco novo | 202,60 | 210,72 |
| Fechamento da conexão após nova tentativa | 1,98 | 1,74 |

A mudança limita a espera por locks a zero apenas no checkpoint e na atualização opcional de estatísticas. A transação de exclusão continua usando o timeout original. A conexão recupera o valor anterior em `finally`. O leitor manteve sua versão, o WAL foi truncado depois da liberação do leitor e o banco reabriu com as duas linhas, versão 123 e verificação de integridade aprovada. Os testes cobrem também a falha das duas operações opcionais. O trabalho de disco segue síncrono. Leitores persistentes podem adiar a redução do WAL até outra varredura ou reabertura. Sem mudança de esquema ou formato, o rollback consiste em reverter `ea1d55498`.

As medianas sem disputa não sustentam uma aceleração geral. O bloqueio foi reproduzido em laboratório. Sua relação com o encerramento lento observado pelo Playwright permanece indeterminada. Não foi adicionada outra camada nativa. A política de espera é local à conexão SQLite já existente.

Duas alternativas ficaram no laboratório.

- Migração em memória seguida de serialização para um arquivo temporário novo e reabertura, 190,65 ms. Altera a versão anterior observada pelo aplicativo de 0 para 123. Faltam garantias de publicação atômica e equivalência de inicialização.
- Worker separado para executar a manutenção sem disputa, 103,23 ms até a conclusão da varredura, incluindo criação e saída do worker. A primeira oportunidade de executar um callback no processo principal chegou em 1,20 ms após começar a criação. O custo adicional e a coordenação de encerramento precisam de validação antes de adotar outra conexão.

### Renderer do controle U

Uma execução diagnóstica com dez conversas vazias, 121 seleções e GC explícita encontrou 968 nós do DOM nas seleções 11, 31, 61, 91 e 121. A diferença de cinco ouvintes, de 382 para 387 entre 11 e 31, persistiu sem novos aumentos. A inspeção via CDP por tipo e alvo coincidiu com o registro único de `src/lib/userActivity.ts` na primeira consulta de inatividade. São `keydown`, `pointerdown`, `wheel` e `focus` na janela e `visibilitychange` no documento. O heap pós-coleta passou de 16,52 para 17,80 MiB e ficou em 17,52 MiB após 15 s. Não há evidência de multiplicação desses ouvintes com a troca de conversa. A origem do crescimento residual do heap continua aberta. Nesse diagnóstico, o fechamento via Playwright levou 4.814 ms com sequência interna de 399 ms.

Com `OXE_BOOT_TRACE=1` e `OXE_BOOT_CPU_PROFILE=1`, o teste de composição cruza amostras do V8 com janelas de avaliação de módulos na thread principal do renderer. O relatório agrega por categoria, sem exportar pilhas, URLs ou nomes de funções. As três execuções de perfil novo registraram 386/486, 141/207 e 68/136 amostras no grupo de entrada. Os tempos acumulados dos spans foram 291,67, 122,33 e 81,85 ms. Podem existir spans aninhados. Os contadores de amostras contam cada instante uma única vez. O profiler altera a carga e a atribuição por arquivo não identifica o módulo original dentro do bundle. Reproduzir com o mesmo ambiente isolado, fora dos testes de latência.

```powershell
$env:OXE_BOOT_TRACE='1'
$env:OXE_BOOT_CPU_PROFILE='1'
npx playwright test @settings e2e/perf/startup-trace.spec.ts --repeat-each=3
Remove-Item Env:OXE_BOOT_TRACE, Env:OXE_BOOT_CPU_PROFILE
node scripts/test-electron.mjs tests/integration/thread-retention.test.ts tests/unit/startup-module-samples.test.ts --maxWorkers=1
```

### Qualificação Windows da candidata Y

O pacote local usa a mudança de produção de `ea1d55498`, com main e preload recompilados e o renderer da 1.6.30 preservado. A primeira preparação local falhou por falta do package.json na pasta temporária. A segunda recriou o diretório de produção com versões verificadas pelo lockfile. Passaram a verificação dos bundles, da distribuição Rust e das cinco configurações do Electron. A cópia de inspeção difere em um byte do executável local. O teste de encerramento mediu o executável sem depurador, com a cópia para preparar o perfil. Sem assinatura, publicação ou mudança na instalação corrente.

- Duas execuções de fechamento pelo Windows com 16 shells restaurados levaram 999 e 551 ms. Confirmações do daemon em 415 e 253 ms. Nenhum dos 17 processos monitorados por execução ficou vivo.
- O teste de encerramento forçado recuperou o envio interrompido e a ferramenta uma única vez. O resultado se limita à simulação do pacote.
- A primeira bateria de abertura reprovou nas duas séries de quatro perfis novos. A segunda passou em ambas sem alteração do pacote ou do limite. O critério existente retira a primeira e a pior amostra restante de cada série. A tabela separa o resultado do critério e a distribuição bruta. Não considerar o objetivo de 1.500 ms estabilizado.

| Interação em ms | Critério da série 1 | Critério da série 2 | Mediana bruta | Máximo | Dentro da meta |
| --- | ---: | ---: | ---: | ---: | ---: |
| Primeira bateria | 1.632,7 | 2.094,1 | 1.970,6 | 3.134,2 | 0/8 |
| Repetição | 1.265,3 | 1.492,2 | 1.369,7 | 1.599,0 | 6/8 |

O diagnóstico de `5f069d9af` comparou cinco pares de perfis novos e reabertos, sempre nessa ordem. A mediana de interação foi 1.421,7 ms na criação e 1.132,5 ms na reabertura, com diferença pareada mediana de 257,2 ms. A fase do banco passou de 214,8 para 12,5 ms. As cinco reaberturas ficaram abaixo de 1.500 ms. A ordem, o aquecimento de caches e a carga da máquina também afetam esses tempos. O próximo experimento deve separar a criação do esquema das demais diferenças de primeiro uso.

| OxeChat sintético, p95 bruto em ms | Digitação | Quadro de rolagem | Inserção | Digitação em streaming |
| --- | ---: | ---: | ---: | ---: |
| U, 5 mil eventos | 22,5 | 26,3 | 126,9 | 35,2 |
| Y, 5 mil eventos | 25,3 | 20,4 | 116,7 | 32,7 |
| Y, 12 mil eventos | 21,5 | 20,4 | 96,8 | 35,6 |

Uma execução por linha, 39 teclas por cenário, 150 quadros sem ultrapassar 50 ms em cada linha e 6 ou 30 inserções para 5 ou 12 mil eventos. Em Y com 12 mil eventos, o maior tempo de tecla durante streaming foi 70,5 ms. O cenário adicional de uma resposta com o mesmo ID, 90 partes e 38 teclas, registrou p95 de 36,9 ms. As diferenças entre U e Y não provam ganho da mudança no SQLite.

### Isolamento dos perfis de benchmark

Foram removidos 98 perfis descartáveis identificados pelos horários da worktree, marcadores de teste e ausência de processos. O primeiro ensaio de limpeza automática falhou por consultar o processo depois da desconexão do Playwright. Os resultados dessa tentativa foram excluídos da comparação e seus três perfis temporários foram removidos. A correção guarda o processo antes do fechamento e verifica a identidade do diretório antes de removê-lo. A limpeza cobre perfis criados pelo par `launchApp` e `killApp` e pelo novo diagnóstico. Não varre perfis externos. Falhas antes da entrega do processo ou saída não confirmada podem deixar temporários. As repetições válidas de abertura, reabertura e históricos não deixaram perfis desse tipo.

Reprodução na cópia de inspeção isolada, usando a configuração da seção anterior. Manter as medições em série.

```powershell
$env:OXE_BOOT_REOPEN='1'
npx playwright test @settings e2e/perf/startup-reopen.spec.ts --repeat-each=5
$env:OXE_TIMELINE_12K='1'
npx playwright test @settings e2e/perf-benchmark.spec.ts -g 'thread: (5,000|12,000) events'
```

Aprovação local de 102 testes em 11 arquivos, ESLint e TypeScript dirigidos, além do limite de tamanho do repositório. Permanecem fora desta rodada a suíte completa, o instalador assinado, os providers reais, Linux, macOS e o ensaio prolongado. A variação de inicialização impede afirmar estabilidade para release.

## Rodada Z · criação transacional do banco no primeiro uso

Base Y em `62669965e`. A execução de 123 migrações em um perfil vazio ocupava o processo principal durante a navegação inicial. O atalho usa o esquema SQL gerado da execução canônica das migrações sobre um banco em memória. O pacote lê o arquivo local de cerca de 60 KiB. Não há inclusão de banco do usuário, novos processos, serviço Rust nem escritor concorrente.

### Critérios de segurança e compatibilidade

- A versão anterior continua sendo 0 em uma criação nova. A aplicação verifica também se o catálogo está vazio dentro da própria transação. Bancos na versão 0 com objetos preexistentes seguem a recuperação antiga, e upgrades passam pelas migrações numeradas e pelo backup existente.
- A criação ocorre em uma única transação. A versão do esquema é verificada antes da adaptação de plataforma, seguida da verificação de chaves estrangeiras. Um erro interrompe a abertura e desfaz a criação. Não há tentativa de recriar um banco que possa conter dados.
- Os perfis e relógios iniciais são derivados de uma base sintética. Defaults de horário continuam sendo avaliados em cada instalação. A tabela de sequências conserva o contador inteiro. O FTS5 cria as próprias tabelas auxiliares. A leitura de SQL uniformiza quebras CRLF em LF para preservar o texto do esquema entre checkouts. Não há alteração de dados já salvos em disco.
- A base comum inclui os perfis de shell anteriores à adaptação POSIX. A migração 046 original aplica Bash e os ajustes de Copilot no Linux e no macOS. Nenhuma migração entre 047 e 123 altera esses perfis. A configuração de plataforma foi simulada em testes no Windows. As execuções nativas nesses sistemas continuam pendentes.
- A fonte é a sequência numerada de migrações. A versão 123 do SQL inicial fica congelada quando a versão do produto avança. As migrações posteriores são executadas pelo mesmo runner. O teste diferencial confronta esquema completo, versão e conteúdo de todas as tabelas com os do replay integral, comparando relógios por tipo. O teste de geração compara o arquivo com a saída de `tests/helpers/initial-schema.ts` enquanto a versão é 123. Não editar o SQL gerado manualmente.
- Para rollback, reverter o commit do bootstrap. O esquema resultante tem a mesma versão de antes. Não é necessário apagar bancos ou regredir o número de versão.

### Resultados

Windows x64 no mesmo equipamento, um worker, sem alteração nos limites. No teste de componente, 12 pares em ordem alternada depois de um par de aquecimento. Electron em modo Node, driver better-sqlite3, SQL local, novo arquivo em cada amostra seguido de reabertura. O protótipo de componente antecedeu a salvaguarda de versão adicional. O pacote final inclui essa salvaguarda e a adaptação POSIX. Não comparar os valores absolutos do componente com os do aplicativo.

| Medida | Y, mediana | Z, mediana | Mediana de Z menos Y por par | Pares mais rápidos |
| --- | ---: | ---: | ---: | ---: |
| Criação, componente | 223,84 ms | 35,93 ms | −191,28 ms | 12/12 |
| Reabertura, componente | 6,82 ms | 9,07 ms | +2,00 ms | 4/12 |
| Banco, aplicativo | 237,5 ms | 44 ms | −193,5 ms | 10/10 |
| Registro de IPC | 859,5 ms | 659 ms | −197,5 ms | 9/10 |
| Janela pronta | 1.654,5 ms | 1.507 ms | −189,5 ms | 9/10 |
| Interação | 1.757,5 ms | 1.686 ms | −113,5 ms | 7/10 |

A comparação integrada alternou a ordem de Y e Z em dez pares de perfis novos. Nenhuma amostra foi descartada. A primeira pintura com conteúdo passou de 1.719 para 1.587 ms de mediana. As fases se sobrepõem e não devem ser somadas. O registro de app pronto, anterior ao trecho otimizado, oscilou de 447,5 para 507,5 ms de mediana. Apenas uma das dez aberturas de Z neste comparativo atingiu a meta de interação. A melhora no componente é consistente. A reabertura não usa o atalho e não há evidência de ganho nessa operação.

O teste de release separado fez duas séries de quatro aberturas. A janela pronta passou em ambas (1.431,4 e 1.308,9 ms). A interação **reprovou** na primeira série (1.539,2 ms) e passou na segunda (1.399,8 ms). Os valores de critério seguem a regra do projeto descrita na rodada Y. Entre as oito medições brutas de interação, quatro cumpriram 1.500 ms, com mediana de 1.492,6 e máximo de 1.801,6 ms.

Em outro teste, os cinco pares de criação e reabertura de Z apresentaram medianas de 43,6 e 13,1 ms no banco, e de 1.609,9 e 1.477,4 ms até interação. Quatro das cinco reaberturas cumpriram 1.500 ms. Nenhum perfil temporário ficou após os testes de abertura e reabertura. O próximo diagnóstico deve isolar os 682,5 ms medianos entre a navegação e a entrada do renderer na série pareada. Esse intervalo inclui entrega do documento, carregamento e avaliação de módulos.

No pacote Z, o fechamento sem depurador com 16 shells levou 889 ms e a confirmação do daemon Rust chegou em 441 ms. Nenhum dos 17 processos monitorados permaneceu vivo. A recuperação forçada de envio e ferramenta passou. O executável local não foi assinado nem publicado. A cópia de inspeção difere do executável verificado apenas pelo byte de inspeção do Electron.

### Escopo da validação e OxeChat real

O primeiro pacote foi descartado antes das medições para incluir a adaptação POSIX. As medições de Z usaram o pacote seguinte. Depois disso, o teste de ordenação sinalizou que a referência à migração 046 do bootstrap aparecia antes da 001 no arquivo do runner. A criação de bancos vazios foi extraída para `electron/main/db/initial-schema.ts` sem mudar a ordem das migrações ou o teste. A compilação final `9e9a815c5` passou em 215 testes de 18 arquivos, na verificação de tamanho, TypeScript e ESLint dirigidos e na verificação dos bundles. O ESLint registrou dois avisos existentes sobre diretivas sem uso. Foram recompilados main e preload, mantendo o renderer de produção da versão 1.6.30.

Dos 359 arquivos JS, CJS e SQL do main e preload comparados entre a compilação final e o pacote medido, apenas `out/main/index.js` mudou. O SQL inicial é idêntico. Os tempos do pacote antecedem a extração do helper. Requalificar o pacote final antes de promover.

O teste com a conta Codex usou a compilação final pelo lançador de desenvolvimento, perfil e repositório temporários, acesso somente leitura e quatro prompts sintéticos. O critério de conclusão, os marcadores de resposta, a retomada de contexto e os indicadores de atividade passaram. Tempos em ms.

| Turno | Confirmação | Runtime até pedido | Pedido até primeiro delta | IPC até primeiro quadro | Envio até primeiro quadro |
| --- | ---: | ---: | ---: | ---: | ---: |
| Resposta curta | 48,5 | 4.083,9 | 12.751,1 | 31 | 16.899 |
| Tabela | 48,5 | 219,4 | 4.107,5 | 17 | 4.372 |
| Blocos de código | 37,4 | 222,9 | 7.543,5 | 62 | 7.856 |
| Retomada | 49,2 | 613,9 | 6.535,7 | 31 | 7.207 |

Uma amostra por cenário. A janela entre pedido e delta inclui rede e provider. O primeiro turno teve 1.183,5 ms de pré-requisitos, 2.176,1 ms de espera restante da conexão e 711,2 ms de envio no adaptador. Nos três turnos seguintes, a sessão foi reutilizada e a espera restante ficou entre 1,5 e 2,3 ms. Houve 996,8 ms de leitura Git no primeiro turno. Esses números não demonstram ganho da alteração no banco sobre o provider. O quadro de 62 ms no turno com código sugere investigar a primeira renderização de conteúdo formatado. Não há amostras suficientes para estimar p95 por tipo de resposta.

### Reprodução

Usar o mesmo isolamento de perfis descrito acima e um worker por execução. Dados locais agregados em `dist/results-1630-Z.json`. Os scripts de laboratório `dist/benchZ.cjs` e `dist/qa/compare-z.spec.ts` usam artefatos locais. Uma nova comparação precisa recriar as cópias de inspeção dos dois pacotes. Usar o teste com conta somente com autorização explícita e sem a configuração de pacote.

```powershell
node scripts/test-electron.mjs tests/integration/db-fresh-migration-transaction.native.test.ts tests/integration/db-replay.native.test.ts tests/integration/db-reopen.native.test.ts tests/integration/migrations.test.ts tests/unit/migration-numbering.test.ts --maxWorkers=1
npx playwright test @settings e2e/perf-benchmark.spec.ts -g 'boot: window interactive' --repeat-each=2
$env:OXE_BOOT_REOPEN='1'
npx playwright test @settings e2e/perf/startup-reopen.spec.ts --repeat-each=5
npx playwright test @settings e2e/packaged-recovery.spec.ts
npx playwright test @settings e2e/quit-many-shells.spec.ts -g 'Windows window close'
```

Não houve execução da suíte completa, teste de oito horas, outros providers reais, qualificação nativa de Linux e macOS ou publicação. A abertura inicial ainda é um bloqueio de promoção.

## AA · Preferências do renderer e conexão dos providers

28/12/2026, Windows x64 nas condições do cabeçalho. Controle de código `d96cbb052`, candidata `1626a7e66`. Validação local em série, sem alterar a instalação. A candidata foi executada com o lançador de desenvolvimento, renderer de produção e perfis temporários. Esse caminho inicia a navegação depois do registro dos serviços. O pacote sobrepõe essas etapas. Os tempos abaixo não qualificam o pacote.

### Decisão e escopo

O renderer agora usa o estado que o Zustand já hidratou de forma síncrona. O merge valida aparência e movimento também na versão atual das preferências. O primeiro acesso à barra lateral registra `oxe:restore-sidebar` sem valores privados. Um perfil sem preferência ou histórico não grava três chaves de colapso até a primeira escolha. A migração dos perfis antigos continua disponível. Mudanças locais de apresentação e diagnóstico em TypeScript, sem novo IPC, processo, dependência ou migração de banco. O custo observado não justifica atravessar uma fronteira nativa.

Na cópia de inspeção Y, três perfis de CPU atribuíram 154, 170 e 157 amostras à função que restaura a barra. São amostras durante a avaliação, não milissegundos de CPU exclusivos. Em seis pares exploratórios fora do pacote, a restauração levou de 1 a 4 ms. Antecipar o catálogo de inglês por modulepreload mudou a mediana de entrada até renderização de 51,5 para 65,5 ms. Experimento descartado.

Quatro pares adicionais com ordem alternada, sem aquecimento dedicado, um perfil novo por abertura e uma recarga com preferências gravadas. Combinações de inglês e português, claro e escuro, superfície pura, Flexoki e movimento reduzido. Mesma base de processo principal. O renderer de controle recebeu uma marca de duração no mesmo ponto. Os contadores de leitura foram instrumentados só na recarga.

| Métrica | Controle | AA |
| --- | ---: | ---: |
| Leituras de oxe-settings por recarga | 5 | 1 |
| Chaves iniciais de colapso persistidas | 3 | 0 |
| Mediana da restauração da barra | 1 ms | 1 ms |
| Mediana da entrada até renderização | 39 ms | 37 ms |
| Mediana até interação | 2.140 ms | 2.160 ms |

Pares até interação em ms, controle → AA, 2.103 → 2.189, 2.138 → 2.131, 2.142 → 1.667 e 2.156 → 2.371. Sem benefício demonstrado no total. A meta de 1.500 ms continua pendente. No teste independente com serviços reais e sem provider, o perfil novo levou 2.312 ms, a reabertura com 30 projetos levou 1.417 ms e a abertura com uma raiz indisponível levou 2.092 ms. A barra ocupou respectivamente 4,4, 2,5 e 1,2 ms.

### Primeiro turno

O teste de providers agora atribui intervalos de criação de processo, verificação de conta, sessão e catálogo à mesma tentativa. Sequências incompletas ou misturadas são descartadas. Fases ausentes ficam nulas. O tempo após conexão pode se sobrepor ao envio. Políticas de conta, configuração e ordem de abertura permanecem iguais.

Um teste Codex real, quatro mensagens sintéticas com o mesmo adaptador após a conexão inicial. Tempos em ms. O intervalo até o pedido inclui RPCs ao processo do provider e não representa CPU exclusiva do OXESpace.

| Turno | Até pedido | Pedido até primeiro delta | IPC até texto visível |
| --- | ---: | ---: | ---: |
| Curto | 2.747,5 | 8.717 | 23 |
| Tabela | 158,9 | 4.038,1 | 16 |
| Código | 160 | 9.527,4 | 251 |
| Retomada de contexto | 150,7 | 4.256,2 | 15 |

No primeiro turno, Git (737,9 ms) e a validação compartilhada da conta (721,5 ms) se sobrepuseram. Restaram 1.973 ms de conexão após pré-requisitos. Handshake de 816,5 ms, sessão de 1.161,6 ms e catálogo de 9,9 ms, dos quais 4,9 ms após conexão. A variação frente a Z não estabelece causalidade. No turno com código, dois lotes precederam o primeiro texto, o primeiro fragmento tinha três caracteres e o último lote chegou 24 ms antes do texto visível. Nenhuma tarefa longa foi registrada nesse intervalo. Falta reproduzir a separação entre lotes em replay antes de atribuir a espera ao renderer ou ao provider.

### Verificação e retomada

158 testes dirigidos em 13 arquivos, E2E de preferências, E2E com 30 projetos e Codex real aprovados. ESLint e tipos no escopo alterado, verificação de tamanho, build do renderer e verify:bundle aprovados. O primeiro build esgotou o heap de 2.850 MiB. A repetição com 4.096 MiB passou. A checagem de tipos dirigida incluiu a declaração existente em approvalsMock.ts. Sem suíte integral, outros providers reais, teste prolongado, novo pacote, validação multiplataforma ou publicação. Para reverter, retirar a alteração do renderer e dos stores em `1626a7e66`. Não há conversão de dados a desfazer.

Reprodução dos cenários permanentes após build, um worker por vez, com os mesmos perfis isolados. A comparação local usou `dist/qa/paired-aa.spec.ts` e os agregados estão em `dist/results-1630-AA.json`, ambos fora do Git. O cenário com conta requer autorização e ambiente de desenvolvimento.

```powershell
node scripts/test-electron.mjs tests/navigation-prefs.test.ts tests/unit/chat-launch-phases.test.ts tests/native-account.test.ts tests/unit/codex-model-fallback.test.ts tests/codex-conversation.test.ts --maxWorkers=1
$env:OXE_BOOT_PAINT='1'
npx playwright test --config playwright.tools.config.ts --workers=1 --retries=0 e2e/perf/startup-preferences.spec.ts e2e/perf/workspace-startup.spec.ts
$env:OXE_CHAT_LIVE='codex'
npx playwright test --config playwright.tools.config.ts --workers=1 --retries=0 e2e/oxechat-codex-live.spec.ts -g 'OxeChat live codex conversation'
```

## AB–AE · Abertura local e consultas Git por turno

29/12/2026 · Windows x64, base `330f1b61a`, mesmo equipamento do cabeçalho. Todas as rodadas usaram perfis descartáveis e um worker. A carga da máquina variou, inclusive com builds de outros projetos. Não interpretar as diferenças entre séries como efeito causal.

### Abertura com serviços reais

O executável instalado já antecipava a navegação. O lançador local com o renderer compilado e serviços reais só começava a navegar ao fim dos registros de IPC e no Windows dependia exclusivamente de ready-to-show. Agora segue o mesmo caminho do pacote. O preload aguarda o resultado de inicialização e a janela só aparece depois da prontidão. Servidor de desenvolvimento e mocks mantêm o comportamento anterior. Nenhum pressuposto de equivalência de desempenho entre ASAR e diretório local.

Em AB, seis aberturas por variante, controle primeiro. Mediana de interação de 2.571 para 2.197,5 ms. A mudança corrige uma diferença do laboratório. Em AC, uma passagem pelo event loop depois da abertura do banco e antes da avaliação dos serviços, sem temporizador fixo, também aplicável ao pacote. Seis execuções, mediana de 1.722,5 ms. A amostra AC isolada não serve para escolher a variante.

Em AD, seis pares alternados em perfis novos, sem aquecimento separado. Duas cópias de teste da mesma compilação local, com a expressão de setImmediate omitida apenas no controle. A primeira tentativa de montagem do controle encerrou antes da medição porque os chunks referenciavam a entrada original. A coleta válida preservou o nome index.js em diretórios distintos.

| Intervalo em ms | Controle | Com setImmediate |
| --- | ---: | ---: |
| Mediana até a janela pronta | 1.757 | 1.677,5 |
| Mediana até interação | 2.105 | 1.997 |
| Mediana até o início da resposta do documento desde a navegação | 457,5 | 431,5 |

Diferenças de interação por par em ms, candidata menos controle, −150, −235, −236, −170, −226 e +76. Mediana das diferenças de −198 ms. Resultado favorável em cinco de seis pares, insuficiente para aprovar a meta de 1.500 ms.

### Consultas de branch

As verificações automáticas de início e fim de turno resolviam HEAD e liam evidências mesmo quando a conversa não tinha uma base capturada. O observador ignorava o resultado. Em um repositório sem commits, a leitura direta de HEAD não resolve a referência e a consulta podia criar dois processos. A seleção agora descarta os lugares fora do repositório ou sem base apenas para essa verificação, depois das gravações pendentes. A leitura solicitada pela pessoa, o diff, os checkpoints e os controles de configuração Git permanecem completos. A mudança acontece antes da criação dos processos, no orquestrador TypeScript. Trocar o executor por Rust não eliminaria consultas desnecessárias.

No teste optativo de provider, o lançador observa até 32 processos Git iniciados pelo processo principal entre persistência e prontidão. Apenas categorias fixas e durações são registradas. A janela pode incluir consultas concorrentes. Não somar esses tempos nem atribuir todo processo observado ao turno.

Uma conversa sintética Codex por variante em modo leitura, cada uma com quatro mensagens e repositório novo sem commits, com 300 arquivos fora da pasta aberta. Foram usados o mesmo lançador e as mesmas verificações, sem esvaziar caches do sistema. Resultados em ms.

| Turno | Processos Git antes → depois | Leitura Git antes → depois | Até pedido antes → depois | IPC até texto antes → depois |
| --- | --- | --- | --- | --- |
| Inicial | 5 → 3 | 1.850,7 → 974,0 | 3.761 → 3.375,2 | 54 → 40 |
| Tabela | 3 → 1 | 612 → 330,3 | 624,4 → 345,6 | 36 → 26 |
| Código | 3 → 1 | 929,2 → 243,9 | 949 → 253,7 | 231 → 23 |
| Contexto | 3 → 1 | 314,7 → 268,3 | 321,8 → 282,8 | 37 → 22 |

O total observado caiu de 14 para 6. O Git ainda busca a configuração e identifica o repositório na partida, e executa status em cada turno. A primeira conexão após pré-requisitos levou 1.819,6 ms no controle e 2.000,3 ms na candidata. A consulta do catálogo de modelos variou de 52,4 para 370,5 ms. Não há evidência de melhora da conexão nem do streaming. A preparação local inclui esperas de RPC. A redução da quantidade de processos só está demonstrada neste cenário. Um repositório com HEAD legível já tinha um caminho sem subprocessos na observação de branch.

O teste com 30 projetos e o de banco incompatível passaram nas duas variantes. Na segunda execução, o encerramento do processo no caso do banco incompatível levou 2.711 ms. Na abertura com uma raiz indisponível, a navegação começou após 2.127 ms e a interação chegou em 3.777 ms. Foram observadas outras cargas e a execução seguinte esperou a memória se recuperar. A causa permanece em aberto.

### Validação e reprodução

A suíte dirigida no runtime Electron passou em 17 arquivos, com 118 testes aprovados e um benchmark opcional de resumo de projeto desativado. Inclui as verificações A14 e A15, a barreira IPC, aprovações dos handlers de origem, perfis isolados e consulta de conta. Os testes novos exercitam a leitura manual de uma branch sem commits e a fila de escrita que cria a base antes da observação automática. O build de main e preload reutilizou o renderer da rodada AA. A verificação de bundle, o lint dos arquivos TypeScript modificados, a sintaxe do lançador e os limites de tamanho passaram. Para repetir o núcleo dos testes na worktree após build, sem instância de uso diário como alvo, usar um worker. O teste de provider exige uma conta autorizada e perfil de laboratório.

```powershell
node scripts/test-electron.mjs tests/integration/thread-place-drift-scope.native.test.ts tests/acceptance/f4/a14-place-diff.native.test.ts tests/acceptance/f4/a15-branch-drift.native.test.ts tests/unit/preload-services-ready.test.ts tests/unit/e2e-mode.test.ts tests/unit/ipc-sender-guard.test.ts --maxWorkers=1
$env:OXE_BOOT_PAINT='1'
npx playwright test --config playwright.tools.config.ts --workers=1 --retries=0 e2e/perf/workspace-startup.spec.ts e2e/perf/startup-preferences.spec.ts e2e/acceptance/T87-startup-failure.spec.ts
$env:OXE_CHAT_LIVE='codex'
npx playwright test --config playwright.tools.config.ts --workers=1 --retries=0 e2e/oxechat-codex-live.spec.ts -g 'OxeChat live codex conversation'
```

Artefatos de laboratório locais fora do Git em `dist/results-1630-AB.json`, `dist/qa/paired-ad.spec.ts` e `dist/verify-AB.ps1`. Para rollback do agendamento, remover a espera de um ciclo antes do carregamento dos serviços. Para reverter a seleção de lugares, restaurar a leitura padrão de `queuePlaceRead`. Não há mudança de banco, formato persistido ou política de autorização.

### AE · Qualificação do pacote Windows x64

Candidata local com `17cc29bd3` e `fe4020646`, executável gerado por electron-builder em modo diretório, sem publicação. A cópia de inspeção habilitou o depurador para Playwright. O fechamento nativo usou o executável original sem depurador. O lançador de laboratório está em `dist/validateAF.ps1`. O verificador nativo passou com ABI 149.

| Série de quatro aberturas | Janela pronta, p95 do critério | Interação, p95 do critério | Interação, máximo bruto | Resultado |
| --- | ---: | ---: | ---: | --- |
| 1 | 1.265,8 ms | 1.477,2 ms | 3.505,7 ms | Passou |
| 2 | 1.511,0 ms | 1.603,8 ms | 1.840,1 ms | Reprovada |

O critério existente de 1.500 ms exclui a primeira amostra e a pior das três seguintes por métrica. Restam apenas dois valores por série. Com as oito aberturas incluídas, seis passaram de 1.500 ms até interação e a mediana foi de 1.554,2 ms. A maior demora ocorreu na primeira abertura, com 1.394,8 ms só até app-ready. O resultado ainda não é consistente.

Três pares independentes de abertura e reabertura passaram nos testes funcionais, sem perfis temporários remanescentes. Medianas de interação de 1.670,5 e 1.607,8 ms respectivamente. Uma reabertura chegou a 2.194,6 ms. A recuperação após encerramento forçado passou com a mensagem interrompida e a ferramenta presentes uma única vez. A primeira operação de checkpoint com carregamento do módulo nativo levou 86,6 ms.

No teste com 16 shells restaurados, a preparação por Playwright fechou em 1.212 ms. A medição obrigatória via CloseMainWindow até WaitForExit levou **6.786 ms** para um limite de 2.000 ms. Código de saída zero, 17 processos acompanhados, nenhum remanescente. O daemon confirmou em 744 ms e houve desvinculação em 754 ms, ambos desde o pedido interno ao daemon. O relógio externo inclui trabalho anterior e posterior a esse pedido. A evidência não permite atribuir o restante ao Chromium ou ao daemon. É preciso correlacionar os marcos de aceitação da janela, sequência interna e saída do processo na próxima coleta.

A checagem de tipos dirigida do produto e E2E passou. A checagem estendida incluindo o teste de integração encontrou dois erros na fixture de aceitação existente, sem alteração em `tests/acceptance/f4/fixtures/thread-fixture.ts`. Na linha 51 o fechamento retorna Database e na 54 o adaptador simulado carece de evidence. A suíte completa, outros providers reais, Linux, macOS e a execução de oito horas ficaram fora desta rodada.

O destino compartilhado de node_modules ficou incompleto durante a rodada. A primeira tentativa de empacotar parou antes dos testes. Apenas a junção desta worktree foi redirecionada para dependências de outra worktree com o mesmo lockfile, após preservar a anterior em `dist/prior-dependency-link-AB`. Foram verificadas 353 versões de produção, cinco ferramentas e a compatibilidade nativa. O pacote anterior de laboratório foi arquivado com compactação NTFS e hash conferido. A instalação em uso permaneceu intacta.

**Decisão de qualificação** — manter a candidata fora de promoção até que abertura e encerramento atendam aos critérios. Os resultados de Git justificam revisar a alteração isoladamente, com nova verificação em repositórios com histórico. Não há ganho demonstrado de memória ou de latência do provider nesta rodada.

## AG · Sincronização de projetos e encerramento sem depurador

29/12/2026, Windows x64, base de código `fe4020646`, Electron 44.12.2, mesma máquina compartilhada. Os testes em perfis temporários usaram um worker. As medições desta rodada separam tempo da rotina, janela interativa e saída externa.

### MCP · reconciliação sem gravações redundantes

A inicialização executa `primeConfigs()` e volta a reconciliar os projetos quando o RPC confirma a porta. A segunda passagem é necessária para corrigir portas antigas. Antes, mesmo uma reconciliação idêntica regravava o arquivo de cada projeto e o registro de chaves gerenciadas. Agora a rotina compara o texto lido nessa própria passagem com o conteúdo que escreveria. O campo `updatedAtMs` do registro local passa a refletir a última materialização ou reparo. Nenhum consumidor desse campo fora da rotina foi encontrado no repositório.

As verificações de política e confiança, escopo, porta, entradas manuais, arquivo de exclusões do Git e sincronização das aprovações existentes continuam em todas as passagens. Sem cache entre chamadas, compartilhamento de credenciais ou nova interface. Alterações continuam usando o caminho de escrita existente. A rotina ainda tem leituras síncronas, inclusive em volumes lentos.

| Uma reconciliação estável em 30 projetos | Controle | Candidata |
| --- | ---: | ---: |
| Escritas de configuração e registro | 60 | 0 |
| Mediana | 158,5 ms | 37,3 ms |
| Máximo e p95 observado | 193,7 ms | 54,3 ms |

Medição local da rotina TypeScript via Vitest no Node do Electron. SQLite em memória e diretórios reais temporários, um servidor interno sintético confiável, sem Claude externo nem processos de IA. Antes de medir, materializar os arquivos e guardar os textos de referência. Dois pares de aquecimento, doze pares medidos com ordem alternada, um `syncAll()` por amostra. Contar apenas `writeFileSync` para `.mcp.json` e `.oxespace/mcp-managed.json`. Validar após cada amostra a igualdade dos 30 arquivos de projeto. A candidata ganhou nos doze pares. P95 pelo posto mais próximo com 12 amostras coincide com o máximo. A redução de 76,5% na mediana desta operação não permite inferir o ganho na abertura completa, o consumo de memória ou a latência de um modelo.

Para reproduzir, a cópia de controle em `dist/baselineAG.ts` usa o arquivo original da base, apenas com os imports relativos redirecionados. A comparação usa `dist/benchAG.test.ts` e `dist/benchAG.config.ts`, com amostras em `dist/syncAG.ndjson` fora do Git. O teste permanente `tests/integration/mcp-sync-idempotent.test.ts` usa datas fixas de modificação, verifica reparo de registro ausente e inválido, preservação de alterações manuais, troca de porta, rejeição de segredos em configuração sem confiança e remoção após revogação.

### Janela nativa do Windows

O teste mantém o limite de 2.000 ms de CloseMainWindow até WaitForExit. Captura os handles antes da solicitação, sem depurador no executável medido. As diferenças entre saídas usam os horários do Windows. O observador omite durações inválidas ou se o relógio civil divergir do cronômetro em 25 ms ou mais. As medições internas usam o relógio monotônico do processo principal. Os dois grupos não são somados. Atrasos de escalonamento podem afetar o observador. O rastreamento da aplicação exige `OXESPACE_QUIT_TRACE=1`. A observação dos filhos gráficos exige `OXE_QUIT_ROLES=1`, com saída limitada a papéis e tempos.

| Execução com 16 shells | Último shell | Daemon saiu | GPU saiu | Principal saiu | Janela até retorno do Windows | Confirmação RPC |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Controle anterior | 399 | 624 | 1.559 | 1.704 | 1.735 | 493 |
| AG 1 | 313 | 2.075 | 2.965 | 3.133 | 3.169 | 751 |
| AG 2 | 446 | 679 | 1.024 | 1.197 | 1.213 | 548 |
| AG série isolada 1 | 286 | 655 | 1.058 | 1.193 | 1.247 | 556 |
| AG série isolada 2 | 128 | 460 | 786 | 883 | 920 | 329 |

Valores em ms. As primeiras duas execuções AG coincidiram em parte com a repetição de testes de política. Na primeira, o guard respondeu em 13 ms, a sequência interna durou 827 ms após aceitação e o processo principal ainda saiu 1.058 ms após o daemon. O intervalo entre último shell e daemon foi de 1.762 ms. O horário de saída da GPU é uma correlação e não determina qual processo bloqueou outro. Em todas as amostras houve confirmação e saída com código zero, sem sobreviventes entre os 17 processos observados. O excesso permanece registrado. O diagnóstico não modifica o protocolo, o prazo nem a política de encerramento.

### Critérios na candidata AG

Duas séries de quatro aberturas falharam. O p95 de interação usado pelo critério foi de 1.936,9 e 1.645,1 ms, com a regra de descarte descrita em AE. Mediana bruta de 1.842 ms nas oito aberturas. A mediana do trabalho adiado foi de 10 ms em perfil vazio. A economia medida em 30 projetos não resolve a abertura nesse perfil. Os números da rodada AE foram melhores, sob carga diferente. Não houve comparação pareada do pacote inteiro.

A resposta persistida e o estado da fila foram recuperados após encerramento forçado, mas o rascunho esperado ficou vazio na primeira reabertura. A verificação de recuperação completa falhou. O teste simula uma gravação direta no armazenamento do renderer enquanto o aplicativo está ativo. Os dados não distinguem uma gravação posterior do aplicativo de uma gravação que ainda não chegou ao disco.

As mudanças desta etapa estão em `644a1adee` e `be664176e`. Nos testes dirigidos, um caso novo inicialmente tentou retirar confiança mantendo um segredo. O teste agora verifica a recusa e só então remove o segredo. Três casos de política excederam 5 s sob carga. A repetição serial dos três arquivos afetados passou com 51 testes, sem mudar limites. Os outros sete arquivos passaram na execução anterior, totalizando 179 casos distintos. Lint, tamanho, verificação dirigida de tipos, verificação nativa e de bundle passaram. Para reverter, desfazer a mudança de sincronização e a de instrumentação separadamente. Não há migração de armazenamento.

## AH · Preservação de rascunhos ao atualizar a lista

O store usava o catálogo local como se fosse uma resposta completa após falha de leitura, inclusive quando a lista local estava vazia. Além disso, recriava o objeto de rascunhos mesmo quando nada era removido. Isso notificava a assinatura que agenda uma gravação com atraso de 400 ms. Um objeto vazio pode remover a chave inteira. A nova implementação mantém a referência durante falhas e enquanto nenhuma remoção for necessária. Uma consulta bem-sucedida ainda retira IDs ausentes e mantém os rascunhos de conversas novas. O formato, o limite de tamanho, a expiração, o debounce e o fechamento continuam iguais.

Dois testes novos falharam na implementação anterior e passaram após a correção. Os 54 casos de `tests/thread-store.test.ts` e `tests/thread-drafts.test.ts` passaram. Esta evidência confirma os defeitos na atualização da lista. Não identifica de forma conclusiva a causa da falha de recuperação em AG.

## AJ · Requalificação em Windows após a correção de rascunhos

Código `638e12020`. O primeiro build da interface excedeu 2.300 MiB de heap do Node. Uma tentativa posterior manteve a saída antiga e foi descartada antes do teste. A interface válida foi gerada com o Node 24.23.0 integrado ao Electron, com compressão de ponteiros, heap limitado a 3.080 MiB e dois threads para as ferramentas do build. O lançamento foi supervisionado e a data do novo index.html foi comparada com a do código antes de testar. O pacote win-unpacked foi gerado com electron-builder sem publicação. Lint e checagem de tipos dirigidos da interface passaram. Os limites de tamanho passaram em 3.792 arquivos e a verificação de bundle incluiu os workers de renderização e dados.

| Ensaio | Resultado |
| --- | --- |
| Recuperação após encerramento forçado | 3/3 passaram com rascunho, resposta, operação e fila preservados conforme o contrato de recuperação, sem repetição no segundo reinício |
| Janela pronta para exibição, p95 do critério | 1.433,1 e 1.148,8 ms |
| Interação, p95 do critério | 1.535,9 e 1.325,2 ms, primeira série reprovada |
| Interação bruta, 8 aberturas | Mediana 1.346,3 ms, duas acima de 1.500 ms |
| Fechamento nativo, 16 shells | 723 e 604 ms, confirmações em 381 e 275 ms, nenhum sobrevivente e ambos com código zero |
| Saídas do último shell, daemon, GPU e processo principal | 225, 457, 615 e 700 ms na primeira execução. 123, 340, 474 e 571 ms na segunda |

Não houve teste pareado das duas compilações sob a mesma carga. App-ready passou de 534 ms em AG para 365 ms em AJ, antes mesmo da atuação do store. A mediana de IPC passou de 722 para 511 ms. Esses resultados impedem atribuir os ganhos globais à correção. A reprodução do defeito na unidade e as três recuperações aprovadas justificam manter a proteção. O rollback é isolado ao filtro de rascunhos e não exige alteração de dados.

### Decisão e continuidade

**Manter fora de promoção** enquanto a meta de abertura e a estabilidade de fechamento sob carga permanecerem inconsistentes. Nenhuma política de encerramento foi relaxada. As rodadas não exercitaram clientes de IA reais, Linux, macOS, instalador e atualização, oito horas de carga ou a suíte completa. A recuperação usa uma conversa sintética e não comprova reconexão de uma execução remota.

1. No primeiro frame, medir os imports do núcleo e do workspace com perfis vazios e com 30 projetos. Em AJ, as medianas de 162 e 226 ms se sobrepõem. Separar tarefas indispensáveis, ativação sob demanda e trabalho ociável. Manter a barreira de IPC e os testes de falha de inicialização. O teste anterior de antecipar todos os imports continua inconclusivo.
2. No fechamento, comparar as saídas do dono das sessões e do processo gráfico com e sem carga concorrente controlada. Medir o intervalo pós-resposta do daemon antes de mudar o caminho Rust. Manter o veto da janela, a confirmação autenticada, zero sobreviventes e limite de 2 s.
3. No primeiro turno, comparar conexões frias, ativas e retomadas de diferentes providers. A fila MCP já admite três inicializações, reserva uma vaga interativa e compartilha a conexão por ID. Medir colisões entre IDs distintos no mesmo destino remoto antes de implementar exclusão por destino. Manter isolamento por conta, perfil, projeto e política.
4. No renderer, usar a identidade de dados inalterados para evitar notificações redundantes. Verificar renderizações, tempo de layout e p95 até texto visível sem coalescer os eventos persistidos de aprovações, falhas ou conclusão.

Os dados filtrados estão em `dist/results-1630-AG.json` nesta worktree. Scripts locais de reprodução em `dist/validateAJ.ps1`, `dist/retryAJ.ps1` e `dist/renderer-AJ.cjs`. O pacote válido fica em `dist/qaAJ-package/win-unpacked`. Os comandos dos cenários usam Playwright com `playwright.tools.config.ts`, um worker, zero retentativas e os executáveis verificados pelo teste de fuses. Os testes correspondem a `e2e/packaged-recovery.spec.ts`, `e2e/perf-benchmark.spec.ts` e `e2e/quit-many-shells.spec.ts`. Os dados e perfis são de laboratório e os artefatos de build não fazem parte do Git.

## AK — Inicialização, OxeChat, MCP e qualificação de encerramento

Candidata local `625131c9c`, base `7048c8238`, versão de pacote 1.6.30. Escopo de laboratório em Windows x64. Os resultados de AJ são referências históricas na mesma máquina, sem controle da carga dos demais aplicativos. Em particular, uma diferença entre as rodadas não estabelece causalidade.

| Onda | Mudança ou decisão | Evidência e restrição |
| --- | --- | --- |
| A | Varredura das skills no primeiro uso ou após a primeira tela interativa. Exportação, migração de hooks e atualização começam em turnos distintos do event loop. | A fila usa um prazo alternativo de 3 s após o agendamento e interrompe novos passos no encerramento. MCP local e RPC continuam na abertura. A duração de `deferred-init` passou a excluir as etapas agendadas. |
| B | Separação dos tempos nativos de parada e liberação no observador do fechamento. Teste de uma leitura Git aceita antes do encerramento. | A resposta da leitura pode chegar depois do ACK. Encerrar o canal no ACK perderia esse retorno. A sonda em memória com leitura artificialmente bloqueada mediu mediana de 264 ms até o sinal interno em cinco amostras. Não mede ConPTY ou a saída do processo. |
| C | Reaplicar limites de snapshots ao liberar um painel ou trocar de conversa. | Preservar painéis ativos. O limite de cache não estabelece um teto para a memória privada de Chromium ou dos providers. |
| D | Ordenar as partidas MCP concorrentes pelo destino HTTP/SSE, com fila limitada e cancelamento. | A chave usa origem e caminho. Credenciais, clientes e autorização permanecem separados. Destinos distintos conservam paralelismo. A fila pode aumentar a espera no mesmo destino. |
| E | Evitar consultas ao catálogo quando nenhuma entrada é utilizável e consultar artefatos Claude apenas para Claude. Medir preparação do MCP, configuração e início do adapter. | Marcas opcionais, correlacionadas por turno, sem payload. Não somar intervalos sobrepostos. |
| F | Compartilhar índice de prompts entre navegador e minimapa, com reaproveitamento durante deltas que preservam os prompts. | Em 1.001 turnos, 5 aquecimentos e 50 amostras, p95 de reconstrução de 0,259 a 0,437 ms em duas rodadas e consulta de 0,0007 ms. A consulta isolada exclui o custo de validar a reutilização e não mede frames. |
| G | Suspender a montagem da faixa do minimapa quando o contêiner tem até 960 px. | Teste de redimensionamento para 961 px e navegação, mantendo a regra de CSS e o navegador de prompts. |
| H | Preservar a busca padrão em TypeScript e o pré-filtro opcional do daemon. | Comparação integrada abaixo. Não há justificativa para criar outro índice persistente ou ampliar a ativação neste momento. |

### Busca do inspetor com SQLite e daemon

Rodar com `OXE_BENCH_CHAT=1` e `OXESPACE_RUST_PTY_DAEMON` apontando para o executável compilado, usando `node scripts/test-electron.mjs tests/integration/history-prefilter-bench.test.ts --maxWorkers=1 --reporter=verbose`. A fixture usa SQLite em memória, 5.000 eventos sintéticos, incluindo acentos e emoji, leitura de envelopes, serialização, RPC local e refinamento em TypeScript. Dois aquecimentos e 20 pares por filtro com ordem alternada, p95 pelo 19º valor ordenado. As 132 leituras foram comparadas à página de referência e as 66 nativas exigiram retorno do daemon. Medida de serviço com daemon aquecido, exclui disco, renderer e início do processo.

| Correspondências | TS p50 / p95 (ms) | Rust via RPC p50 / p95 (ms) | Variação p50 |
| --- | --- | --- | --- |
| 0 | 52,45 / 63,11 | 30,43 / 37,43 | −42,0% |
| 10 | 53,67 / 57,91 | 29,31 / 34,41 | −45,4% |
| 4.990 | 55,43 / 59,84 | 67,68 / 74,06 | +22,1% |

Essa medição se aplica à pesquisa de eventos do inspetor. Para testar a rota opcional preservando o inventário padrão, definir `OXE_RUST_CHAT=resources,history`. Para voltar ao padrão, remover a variável. Antes de ampliar a ativação, avaliar filtros frequentes, páginas próximas do limite e o custo da revalidação em dados representativos.

### I — Qualificação parcial e decisão de release

**Não promover.** Rodada de 29/12/2026 em Windows x64 com Core i7-11370H, cerca de 16 GiB de RAM, Electron 44.12.2 e outras aplicações, compilações e testes concorrentes. A CPU do sistema chegou a 100% e houve leituras abaixo de 1 GiB de RAM disponível. O impacto dessa concorrência não foi isolado. Os números a seguir descrevem o ambiente observado e não provam regressão sobre AJ.

Pacote de produção local sem assinatura, gerado em diretório com o lockfile, 353 pastas de produção conferidas e módulos nativos disponíveis na worktree. A compilação do renderer foi feita com o Node embutido no Electron, heap limitado a 3.080 MiB e limite de residência do compilador de 1.360 MiB. O pacote gerado não carrega esses limites. `verify:bundle` passou com 1.131 kB de 1.600 kB para o boot. Integridade e fuses conferidos. O executável de teste difere por um byte para o inspetor. Ambos os arquivos `app.asar` têm o mesmo SHA-256, `5166bdd01f2dc09a08090031bc2e42c81ebad58457f2e357e5d3af4ee1260d78`. O programa instalado não foi substituído.

| Verificação | Resultado |
| --- | --- |
| Recuperação forçada em perfil descartável | 3/3 passaram, inclusive envio e ferramenta interrompidos. Seis esperas de fechamento do Playwright de 3,05 a 13,26 s. Não atesta retomada de um provider real. |
| Abertura | 2 séries reprovadas. Em 8 aberturas, mediana até app-ready de 1.818 ms e até interação de 3.174 ms. Todas acima de 1.500 ms. Valores do gate de interação de 4.314 e 2.387 ms. |
| Fechamento com 16 shells, executável sem inspetor | 4 tentativas reprovadas, 2 com medidas de 14.098 e 2.601 ms acima de 2.000 ms. Nessas duas, ACK em 750 e 427 ms e zero sobreviventes entre os 17 processos monitorados. As outras duas falharam durante o encerramento de preparação e no observador. Não há tempos de saída válidos para elas. |
| Memória do renderer | 61 seleções de 10 conversas sintéticas. Da seleção 11 ao repouso de 15 s, memória privada de 81,43 para 86,97 MiB, heap pós-GC de 16,21 para 17,29 MiB, 951 para 960 nós, 380 para 386 ouvintes. O cenário é diagnóstico. Não estabelece vazamento nem estabilidade prolongada. |
| Streaming de código | 150 envios espaçados em 36 ms. Uma execução concluída em 7.365 ms, com CPU acumulada de 9.180 ms no renderer, 2.960 ms no processo gráfico e 601 ms no principal. CPU de processo pode exceder tempo de parede. Sem conclusão de ganho relativo. |
| Timeline com 5.000 eventos | Nas duas execuções, 10 linhas montadas, nenhum frame acima de 50 ms em 150 frames por execução. p95 de tecla até pintura durante streaming de 43,5 e 48,0 ms. p95 bruto de append de 172,5 e 140,0 ms. As duas falharam no encerramento. A primeira não registrou um código de saída confirmado e a segunda excedeu o prazo original. |
| Alternância sustentada | Tentativa de 5 minutos interrompida por menos de 1 GiB disponível. Última amostra com 190 visitas, RSS de 163,31 MiB e heap de 21,84 MiB no principal. Segunda tentativa sem margem para iniciar. Nenhuma qualificação de 8 h. |

A partir de `131144644`, o teste acompanha o evento de saída do processo original, mantém os prazos e reprova fechamento que necessite intervenção. O observador de janela registra a diferença entre relógios e continua descartando offsets quando a diferença alcança 25 ms. Na tentativa de 2.601 ms, diferença de 12 ms, último shell em 347 ms, processo dono dos PTYs em 599 ms, Utility em 2.128 ms, GPU em 2.436 ms e Browser em 2.558 ms. O intervalo de 1.959 ms entre dono dos PTYs e Browser justifica perfilar o encerramento do Chromium. Não identifica o componente causal nem justifica matar processos antecipadamente.

### Verificações e retomada

- Electron com um worker, 70 testes de inicialização e encerramento, 52 de estado e apresentação e 232 de providers e MCP. O teste integrado de histórico passou separadamente. Após a revisão do observador, 34 passaram em duas suítes, incluindo a reexecução da suíte de quit. Não somar as repetições como cobertura adicional.
- Rust em modo de teste com rustc 1.88 e dependências em cache, 19 testes e 2 sondagens manuais. Rustfmt, lint direcionado, limites de arquivo e verificação de diff passaram, com avisos de lint preexistentes. Build via Cargo em ambiente limpo, Clippy completo e suíte integral permanecem pendentes. A checagem TypeScript de `tsconfig.e2e.json` passou. A de `tsconfig.json` foi interrompida pela proteção de memória com 1.013 MiB livres e não foi confirmada. Não houve benchmark com provider real nesta rodada.
- Os logs de laboratório estão em `dist` nesta worktree, incluindo `results-1630-AK.json`, `run.log`, `guards.log`, `histAK.log`, `provDE.log`, `renderer-wave-final.log`, `lifeB-probe.log`, `observedAK.log`, `cleanCloseAK.log` e `cleanTimelineAK.log`. Não publicar perfis nem logs privados.
- Em Windows dedicado, executar em processo próprio o comando abaixo. O executor verifica fuses e igualdade dos arquivos da aplicação, bloqueia duas execuções simultâneas na mesma worktree, usa perfis isolados e registra cada cenário em `dist/qual/chat-*/status.json`. O modo `-VerifyOnly` foi exercitado. Os cenários desta rodada foram executados com Playwright diretamente, um worker e zero retentativas. Retirar `-VerifyOnly` para executar toda a sequência. Usar `-Minutes 480` só após aprovação dos testes curtos e em máquina dedicada.

```powershell
pwsh -NoProfile -File scripts/qualify-chat-packaged.ps1 -Executable dist/qaAK-package/win-unpacked/OXESpace.exe -InspectorCopy dist/qaAK-inspect/OXESpace.exe -Minutes 5 -VerifyOnly
```

- A tentativa de comparação pareada não encontrou dois intervalos seguidos com CPU abaixo de 60% e mais de 3.200 MiB disponíveis em quatro minutos. Repetir a abertura em pares AJ, AK, AK, AJ em condições equivalentes. Registrar carga e memória, separar fase do Chromium e importações do workspace. Medir primeiro turno real com perfis isolados e autorização de cada provider, sem compartilhar credenciais. Repetir com múltiplos MCPs ativos e com suspensão. Revalidar teclado e ambas as aparências e línguas em aplicativo real.
- A matriz Rust do workflow `nightly.yml` verifica o SHA da main ou o de `integration/stable-1619` em modo full ou stress. Na inspeção, as referências remotas estavam em `a40bc0c91` e `6912faa6d`, respectivamente. Nenhuma era esta candidata. A segunda tem histórico divergente. Necessária integração autorizada para qualificar o SHA correto em Linux e macOS x64/ARM64 e Windows x64. A matriz nativa não substitui o teste de instalador, upgrade ou carga prolongada.
- Rollback do produto por reversão seletiva de `584c65cfc` (inicialização), `f2d09ede1` (coordenação MCP), `d45427790` (preparação dos providers) e `4d4b4ff87` (renderer). Nenhuma migração de dados. Manter o diagnóstico e os testes de regressão.

## AL — Navegação durante streaming e diagnóstico de abertura e saída

Windows x64, 29/12/2026, mesma máquina de AK, base `93528bca4`. Mudanças locais, sem alteração de esquema, políticas de encerramento ou ativação de novos caminhos Rust.

- `1a8c719b7` divide o intervalo até `app-ready` em entrada no main, preparação, lock, preparação dos diagnósticos e espera do Electron. A primeira parcela inclui Chromium e importações estáticas. Não somá-la novamente ao total. Com `OXESPACE_QUIT_TRACE=1`, o teste de fechamento nativo distingue fim da sequência, eventos do Electron, saída JS e término observado no Windows. Uma marca ausente ou diferença de 25 ms ou mais entre os relógios durante o trecho medido invalida a correlação. O limite de 2 s segue vigente.
- `a4628c42d` encerra a leitura do resumo ao encontrar a primeira linha útil. O minimapa reutiliza os botões cujos dados permanecem iguais. Os atalhos usam a navegação da última renderização confirmada. Em `tests/ui/thread-minimap-stream.test.tsx`, 3.000 prompts, 23 botões e 32 atualizações de resposta produziram zero novas formatações no minimapa. A edição de um prompt visível produziu uma. O teste cobre teclado e clique.
- Decisão de arquitetura para o resumo do OxeChat (P1). A leitura desnecessária ocorria no renderer a cada mudança de linhas. Interromper a varredura e reutilizar o resultado evita atravessar IPC, worker ou FFI. Rever se perfis do aplicativo ainda apontarem o resumo como custo dominante. Reversão independente de cada commit, sem migração de dados.

### Medições locais do formatador

Duas rodadas com Node 22.22.2, comparando a função da base com a de AL. Entrada com título Markdown útil na primeira linha, seguida de 0, 1.000 ou 20.000 linhas de código sintético com CRLF. Cinco pares de aquecimento e 60 pares alternando a ordem, respectivamente 1.000, 10 e 1 execuções por amostra. Mediana e p95 em **microssegundos por chamada**. Logs locais `dist/labelAL.log` e `dist/labelAL-2.log`. Saída idêntica nas mesmas 5.488 combinações de três linhas, inclusive cercas Markdown, acentos, emoji, LF e CRLF.

| Linhas adicionais | Base p50 / p95 | AL p50 / p95 | Base p50 / p95, repetição | AL p50 / p95, repetição |
| ---: | ---: | ---: | ---: | ---: |
| 0 | 9,65 / 15,04 | 8,28 / 20,58 | 7,32 / 15,23 | 5,90 / 15,61 |
| 1.000 | 269 / 981,94 | 3,92 / 9,37 | 196,91 / 513,26 | 4,39 / 17,90 |
| 20.000 | 7.806,8 / 33.772 | 6,25 / 14,70 | 9.324,5 / 29.762,2 | 6,35 / 17,20 |

Ganho consistente com conteúdo longo após o título. O p95 de entradas curtas piorou nas duas séries, em ambiente compartilhado. O custo pode continuar linear se o texto só tiver separadores ou a primeira linha for muito longa. Não extrapolar para latência de um turno inteiro.

### Validação

- 108 testes de abertura e encerramento e 31 testes do renderer passaram em 14 suítes, incluindo as medições de projeção. Passaram ABI nativa, lint dos 12 arquivos da alteração, tamanho de arquivos, diff, TypeScript de E2E e TypeScript direcionado às mudanças e dependências. A configuração local direcionada precisou incluir os tipos de `@testing-library/jest-dom/vitest`.
- Comparação do componente isolado no Electron com Playwright, JavaScript de produção via esbuild, a mesma massa de 3.000 prompts, temas claro e escuro, en e pt-BR. As quatro capturas do minimapa foram idênticas às da base. Rótulo acessível, Enter no turno 78, ocultação em 960 px e retorno em 1.030 px passaram. O primeiro ensaio expirou sem navegação inicial no aplicativo de teste. A repetição carregou a página explicitamente. Evidências locais em `dist/visualAL2.log` e `dist/AL-visual-u6p08p`.
- **Qualificação parcial.** O build do main e preload passou. A checagem integral de tipos do aplicativo passou na base, mas foi interrompida em AL com 1.011 e 998 MiB livres. A proteção também parou o build do renderer de produção com 906 MiB livres. Não considerar a verificação prévia do bundle com o renderer de AK como validação de AL. Logs locais em `dist/rendererAL.log`, `dist/focusedAL.log`, `dist/finalUiAL.log`, `dist/testAL.log` e `dist/guards.log`.
- **Não promover.** Em ambiente com memória disponível, repetir checagem integral, build, verificações completas, empacotamento e o roteiro de AK com os dois executáveis de AL. Priorizar as quatro aberturas, fechamento com 16 shells e timeline de 5.000 eventos. Continuam sem resultado desta candidata os testes prolongados, providers reais e matriz de sistemas. Não há evidência de que AL atenda aos limites de abertura e fechamento.

## AM — Cinco frentes após AL

Windows x64, 29/12/2026. Base `6839bd2a6`, código da candidata `ce2d3adc0`, mesma máquina de AK. A compilação e os testes compartilhavam a máquina com outros trabalhos. Só usar resultados do mesmo cenário para comparações.

| Frente | Alteração e critério | Situação |
| --- | --- | --- |
| Abertura | `ce2d3adc0` valida que os cinco intervalos iniciais cobrem exatamente o tempo até app-ready. Novo perfil, reabertura, 30 projetos e uma raiz indisponível. O modo de comparação admite pacote antigo sem nenhuma parcela, nunca um conjunto parcial. | Diagnóstico. A meta continua em 1.500 ms. |
| Encerramento | `55f75b314` preserva a observação do Windows mesmo se o canal de saída ficar aberto. Separa saída JS, renderer, processo principal e retomada do observador. | Diagnóstico. Timeout de canal reprova. Exigir resposta do daemon, 16 shells, nenhum sobrevivente e até 2 s. |
| Memória | `0894f423f` congela os identificadores da lista antes de cada rodada, exige dez itens distintos e verifica a seleção do item clicado. Acrescenta capacidade V8 livre, heap do embedder e memória de apoio de buffers e strings. | Não somar os contadores à memória privada. São medições com escopos diferentes. |
| Streaming | `88ce3d79c` reaproveita o índice de prompts também em novas linhas de resposta no último turno. A projeção verifica o prefixo por identidade, colisões, limites de turno e mensagens do usuário. | Caminho padrão do renderer, sem cache forte de histórico. |
| MCP | `7a70a50e7` leva a tentativa alternativa SSE para a fila existente com limite global, controle por destino, cancelamento ao revogar e descarte do corpo da resposta. | Serviço compartilhado, sem mudança de permissões. Testes simulados com três servidores, duas solicitações simultâneas para o mesmo servidor, dois destinos, recusa e revogação. Não comprova economia de memória em providers reais. |

### Comparação de projeção e navegação

Node 22.22.2, módulos TypeScript compilados pelo esbuild em modo minificado. Fixture de 1.250 turnos com uma pergunta, ferramenta, resposta e conclusão por turno. Cinco séries de 25 novas respostas no fim do histórico. Os primeiros cinco exemplos de cada série aqueceram as duas versões. Ordem alternada a cada par, 100 pares medidos. Índices iguais nos 125 pares, contando aquecimento. Tempos em ms por atualização.

| Operação | Base p50 / p95 | AM p50 / p95 |
| --- | ---: | ---: |
| Projeção | 0,147 / 0,447 | 0,162 / 0,363 |
| Obtenção do índice | 0,404 / 1,289 | 0,003 / 0,013 |
| Intervalo completo | 0,559 / 1,783 | 0,166 / 0,378 |

Houve aumento de 0,015 ms na mediana da projeção isolada. Em conjunto, a mediana caiu cerca de 70% e o p95 caiu 79%. O índice foi reaproveitado em 100 de 100 atualizações medidas, ante 0 na base. O teste local em Vitest da candidata registrou 0,111 / 0,305 ms no mesmo intervalo. Não inclui transporte, React, layout nem pintura. A correção evita refazer trabalho no renderer e dispensa uma nova travessia para Rust.

Para repetir o cenário da candidata, definir `OXE_STREAM_PROJECTION_BENCH=1` e executar `node scripts/test-electron.mjs tests/unit/thread-stream-projection.test.ts --maxWorkers=1 --reporter=verbose`. Comparação local em `dist/AM-pairs.cjs` e `dist/AM-pairs.json`.

### Retenção na projeção

Sonda com referências fracas e GC explícito, 60 seleções sintéticas em dez conversas de 5.000 eventos, uma resposta adicional em cada seleção. A hipótese de uma única lista viva em toda coleta falhou na seleção 50. A repetição com rastreamento mostrou as listas imediatamente anterior e posterior ao acréscimo da mesma conversa e apenas um índice. Na seleção 60 restaram a última lista e seu índice em quatro verificações em repouso. Evidências locais em `dist/AM-gc.log` e `dist/AM-gc2.log`. Coleta explícita interfere no comportamento. O resultado não descarta retenção no Chromium, em outros componentes ou em sessões prolongadas.

### Qualificação Windows

O main e preload foram recompilados. A primeira compilação do renderer parou com 995 MiB livres. A segunda, iniciada com 4.143 MiB livres, terminou em 92 s. Node do Electron, limite de heap do compilador de 3.080 MiB, conjunto residente limitado a 1.360 MiB e piso observado de 1.743 MiB livres. `verify:bundle` passou. O boot do renderer continua em 1.131 kB de 1.600 kB.

Pacote local x64 de diretório, Electron 44.12.2, 353 pastas de produção verificadas, sem assinatura ou instalação. Verificação de fuses aprovada, um byte divergente no executável de inspeção. Os dois arquivos da aplicação têm SHA-256 `4D71D86136BF9C20B22F821494434FF7B5FA9FB94C0DC47304C8AE9C4704B4C2`. Usar a cópia para inspeção e o original para encerramento real.

**Abertura reprovada.** Quatro aberturas, todos os tempos em ms. Mediana até interação de 2.388 ms, p95 bruto de 2.994 ms e valor do gate de 2.309 ms para limite de 1.500 ms. As fases paralelas do workspace e PTY não podem ser somadas. O tempo de espera inicial varia mesmo com leituras rápidas do banco.

| Medida | 1 | 2 | 3 | 4 |
| --- | ---: | ---: | ---: | ---: |
| Entrada no main | 756 | 308 | 286 | 329 |
| Preparação do main | 179 | 195 | 152 | 160 |
| Espera por ready | 248 | 655 | 849 | 129 |
| Até app-ready | 1.189 | 1.163 | 1.291 | 623 |
| SQLite | 109 | 40 | 40 | 39 |
| Importações do workspace | 914 | 412 | 403 | 401 |
| PTY | 712 | 231 | 228 | 239 |
| Até interação | 2.994 | 2.309 | 2.467 | 1.750 |

A verificação da partição temporal passou nos cenários com perfil novo e reaproveitado (interação de 2.102 e 1.642 ms), assim como no workspace vazio, com 30 projetos e depois com uma raiz indisponível (2.192, 2.261 e 1.716 ms). Esses testes verificam consistência das medições. Todos os tempos de interação observados ficaram acima do objetivo.

| Fechamento real | Observado | ACK do daemon | Saída JS até saída do processo principal | Saída até observador | Sobreviventes |
| --- | ---: | ---: | ---: | ---: | ---: |
| 16 shells, primeira | 2.038 ms | 907 ms | 999 ms | 28 ms | 0/17 |
| 16 shells, repetição | 1.687 ms | 978 ms | 573 ms | 48 ms | 0/17 |

Código zero e confirmação nas duas. O primeiro resultado reprova e o segundo passa. No primeiro, o último shell saiu em 498 ms e a GPU terminou 133 ms antes do processo principal. O trecho final variou mais do que a espera de confirmação. Não há evidência suficiente para atribuir a causa ao daemon ou à GPU. As colunas usam referências de tempo distintas e não são aditivas. Não reduzir o orçamento por subtração do custo do observador.

**Memória.** O teste de 61 seleções concluiu com dez conversas distintas por passagem. Entre a 11ª seleção e o repouso de 15 segundos, heap V8 retido de 16,77 para 17,87 MiB, capacidade de 18 para 18,75 MiB e memória privada do renderer de 83,7 para 85,6 MiB. Memória de apoio estável em 2,98 MiB. Heap do embedder de 5,14 para 4,91 MiB. Nós DOM de 952 para 969 e ouvintes de 393 para 400. Sem redução do heap retido no repouso. Esta janela curta não exclui retenção prolongada.

**Timeline integrada.** Foram montadas 10 linhas entre 5.000. Primeira execução com p95 bruto de 22 ms de tecla a pintura, 61,9 ms durante streaming e 174,2 ms de acréscimo visível em seis amostras. Um de 150 frames acima de 50 ms. Reprovou no prazo de saída do Electron. Na repetição, 4 de 150 frames acima de 50 ms, máximo de 78 ms. A asserção de rolagem interrompeu o teste antes da etapa de streaming. A saída desse cenário ocorreu em 1.191 ms com código zero. As duas execuções de timeline começaram com CPU do sistema em 100%. Não inferir regressão de produto sem comparação controlada.

Logs locais em `dist/bootAM.log`, `dist/reopenAM.log`, `dist/workspaceAM.log`, `dist/closeAM.log`, `dist/closeAM2.log`, `dist/timelineAM.log`, `dist/timelineAM2.log`, `dist/memoryAM.log` e `dist/guards.log`. Playwright com configuração de ferramentas, um worker, sem retentativas automáticas e com os limites ativos. Para repetir a qualificação ampliada em máquina dedicada com recuperação, CPU e cinco minutos de alternância, executar o comando abaixo.

```powershell
pwsh -NoProfile -File scripts/qualify-chat-packaged.ps1 -Executable dist/qaAM-package/win-unpacked/OXESpace.exe -InspectorCopy dist/qaAM-inspect/OXESpace.exe -RequireStartupPhases -Minutes 5
```

### Decisão

**Não promover.** O pacote é uma candidata local de laboratório. O complemento de testes `9870cfb36` captura falhas de confirmação e encerramento em conjunto sem alterar os prazos. Inclui o ensaio com Claude, Codex e Antigravity simulados. Três sessões coexistem, duas suspendem enquanto uma mantém trabalho pendente. Após liberação, as três retomam com seus identificadores originais em outra ordem.

- 143 testes em 15 suítes e repetição dos 13 testes de suspensão com mais um caso, todos aprovados. Total de 144 casos distintos. TypeScript do aplicativo, de E2E e direcionado aos testes aprovado. Verificação nativa ABI 149, limite de arquivos e diff passaram. Lint direcionado com oito avisos de diretivas antigas não utilizadas em `mcp.service.ts`. Sem execução integral de lint, suíte de testes ou E2E. Evidências em `dist/AM2-final-tests.log`, `dist/AM-providers.log`, `dist/AM-main.log`, `dist/AM2-e2e.log`, `dist/AM-scoped3.log` e `dist/AM2-lint.log`.
- Medir em ambiente dedicado, repetir a saída com foco no trecho entre o último evento JS e o término nativo e correlacionar atividade gráfica, repetições de frames e preparação da janela. Conferir estabilidade antes de ampliar para oito horas. Permanecem sem qualificação desta candidata a carga com contas reais simultâneas, recuperação forçada, suíte completa de distribuição, instalação, atualização, Linux e macOS.
- Reversão por domínio. Reverter `88ce3d79c` para descartar a reutilização em novas linhas ou `7a70a50e7` para retornar ao tratamento anterior das tentativas SSE, considerando que isso reintroduz a falta de controle de fila e de cancelamento da tentativa alternativa. Sem alteração de banco, protocolo ou configuração dos providers.

## AN — Medições da timeline e dependências de inicialização

Windows x64, 29/12/2026. Base `3d2363e8f` na worktree de qualificação. O pacote anterior de AM não contém as mudanças desta seção.

- **Streaming.** Ao receber uma nova linha, o estimador de alturas mudava de identidade. Isso reinstalava os observadores das linhas já montadas e do contêiner e media novamente suas alturas. Os efeitos agora mantêm a assinatura durante a vida da linha com a mesma chave e índice e usam o último callback confirmado pelo React. Uma mudança real de altura continua sendo entregue por ResizeObserver. A mudança de chave, índice ou desmontagem ainda limpa a assinatura. A geometria atualiza o viewport no efeito de commit que já existia. Esta otimização local dispensa transporte nativo.
- **Abertura.** O intervalo histórico `workspace-imports` inclui a espera por `coreReady`. A nova medição `service-imports` cobre o grupo de módulos sem incluir essa espera. Os cenários de reabertura e workspace reportam o intervalo exclusivo de cada dependência e a sobreposição. Preservada a barreira de registro dos serviços. Nenhum ganho de abertura atribuído somente à instrumentação.
- **Encerramento.** O teste de streaming usa o pedido de saída da aplicação. O caminho da janela usa outra marca. A coleta da saída sintética agora preserva o primeiro pedido e separa espera pela confirmação, resposta e aceite no relógio do main, inclusive quando a saída resulta em novo pedido. Prazos e reprovações preservados.
- **Memória.** O cenário de alternância identifica as dez conversas pela linha da barra lateral. A timeline também emite `data-thread-row` em mensagens renderizadas e essas linhas não devem entrar na amostra de conversas.

### Evidência do componente

No mesmo ambiente Node 22 e jsdom, React em modo de produção via esbuild, abertura com 5.000 linhas, viewport sintético de 720 px e alturas de 132 px. Fixada a janela inicial sem avançar requestAnimationFrame, sem seguir o fim da conversa. Em 32 acréscimos, as seis linhas visíveis permaneceram montadas nas duas versões. Contagens após a abertura em `dist/probeAN.log`.

| Operação | AM | AN |
| --- | ---: | ---: |
| Leitura de altura nas linhas existentes | 192 | 0 |
| Registro de observador, incluindo o contêiner | 224 | 0 |
| Remoção de observador, incluindo o contêiner | 224 | 0 |

O primeiro teste unitário usou a geometria padrão do jsdom, que atribui altura zero a todos os elementos. A janela mudou para ocupar o espaço e o teste falhou. A fixture corrigida dá altura realista às linhas e verifica que cada elemento inicial continua montado, que houve medição inicial e que a troca de chave e a desmontagem liberam os observadores. Cenário reproduzível em `tests/unit/thread-timeline-append-observer.test.tsx`. A comparação não mede composição, rolagem real nem a latência do provider.

### Validação

Mudanças em `3bcae5e79` (timeline), `38c323942` (startup) e `50f39893b` (observação de encerramento e memória). Reversão independente por commit. Sem alterações de esquema, processo nativo, autorização, política de saída ou atualização da instalação em uso.

- A segunda rodada encontrou uma regressão de montagem em viewport alto. A separação dos observadores havia removido a sincronização inicial. O teste existente para 30 linhas em 5.000 px encontrou 6. A sincronização voltou em efeito independente, mantendo a expectativa original de 30.
- Última rodada com 96 testes aprovados em 11 suítes e um worker no Electron. Inclui a fixture nova e a regressão de viewport alto. A comparação direta em jsdom foi repetida após a correção e manteve as contagens. Evidências em `dist/AN3-final-tests.log`, `dist/probeAN3.log` e `dist/probeAN.cjs`.
- TypeScript de E2E, checagem direcionada do aplicativo e testes, limite de arquivos e verificação de diff passaram. O lint direcionado terminou sem erros e com 59 avisos envolvendo referências do React durante renderização. Não houve checagem integral de tipos do aplicativo nem suítes completas nesta rodada. Logs em `dist/AN2-e2e.log`, `dist/AN3-scoped.log`, `dist/AN2-lint.log` e `dist/AN2-size.log`.

### Verificação no Chromium e limites

No Electron 44.12.2 em janela isolada, mesmo componente com React em modo de produção compilado por esbuild, viewport de 640 × 720 px e o mesmo histórico. Após a abertura e inclusão das linhas fora da área visível, permaneceram 12 linhas montadas nos dois casos. Durante 32 acréscimos houve 384 leituras de altura, 416 registros e 416 remoções na base. Em AN os três contadores permaneceram zerados. Após as inserções, a primeira mensagem passou de 132 para 200 px. Nas duas versões a altura total cresceu mais 68 px, o histórico chegou a 5.032 linhas e o salto até a primeira resposta nova funcionou. Evidências em `dist/visualAN.cjs` e `dist/visualANagain.log`. A primeira tentativa gerou os arquivos e parou por pressão de memória antes de abrir o Electron. A segunda reutilizou esses arquivos em perfil isolado.

**Não promover.** Main e preload compilados. A compilação do renderer de produção começou com 4.265 MiB livres e nenhum outro build detectado. A proteção interrompeu o compilador após 69 s com apenas 1.016 MiB livres. Evidências em `dist/guards.log` e `dist/rendererAN.log`. O pacote AM foi preservado. Não há pacote AN validado. Repetir em máquina dedicada a compilação, verificação do bundle, empacotamento, abertura e reabertura com `-RequireStartupPhases`, encerramento com 16 shells e timeline de 5 mil eventos. Medir a distribuição de atraso com CPU livre antes de concluir sobre os ganhos de latência. Continuam abertas as qualificações de carga prolongada, providers reais e demais plataformas.
