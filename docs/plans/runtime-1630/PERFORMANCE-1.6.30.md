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
