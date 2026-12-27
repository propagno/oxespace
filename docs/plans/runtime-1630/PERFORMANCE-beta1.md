# OXESpace 1.6.30-beta.1 · Desempenho e estabilidade

27/12/2026 · Referência `91fb788537b9cb10dd408346034e590e09c4eb63` · Windows x64, i7-11370H, 8 CPUs lógicas, 15,79 GiB visíveis, Electron 44.12.2, Node 22.22.2, Rust 1.88.0. Medições locais com outras aplicações abertas. Séries pequenas servem para identificar riscos. Sem promoção de versão.

## Escopo e decisão

Manter em qualificação. O orçamento de 1.500 ms para abertura, o de 8 MiB para crescimento de RSS ajustado e a saída em até 2.000 ms são critérios independentes. Uma série rápida não elimina as falhas de outra. Nenhum limite foi relaxado.

A referência é uma cópia da beta instalada. C1 contém carga tardia dos módulos de terminal, criação antecipada da janela oculta, encerramento concorrente no Windows, tratamento do Browser em carregamento, verificação de conta e renderização incremental. C2 acrescenta resolução de módulos em paralelo com o núcleo e tratamento da revogação durante status. C1 e C2 foram montadas com uma junção para as dependências. Faltaram pacotes transitivos, inclusive do atualizador, que estava desabilitado no laboratório. Não distribuir esses artefatos. C3 usa o mesmo código de aplicação de C2 com dependências físicas de produção. Os testes Playwright usam cópias com a única alteração de um byte verificada por `check-fuses.mjs` para permitir inspeção. Diretórios e bases de dados temporários, um worker, sem retentativas.

## Resultados

| Área e unidade | Beta instalada | C1 | C2 |
|---|---:|---:|---:|
| Séries aprovadas na abertura | 0/3 | 0/3 | 0/3 |
| Janela visível em ms, mediana de 6 partidas instrumentadas à parte | 1.917 | 2.259 | 1.462 |
| Interativa em ms, mesmas partidas | 2.141 | 2.318 | 1.710 |
| Registro de IPC em ms, mesmas partidas | 582 | 596 | 550 |
| Heap do main em MiB após 10 conversas, mediana de 3 | 21,7 | 19,0 | 19,0 |
| Crescimento de RSS fora da geração jovem em MiB, 3 rodadas | 2,2 / 13,1 / 10,9 | 23,5 / 2,8 / 2,5 | 2,8 / 20,7 / 2,6 |
| Confirmações do daemon em saídas medidas com 16 shells | 5/6 | 4/5 | 5/5 |
| Pior saída com 16 shells em ms | 1.903 | 2.260 | 2.053 |
| PIDs observados restantes nessas saídas | 0 | 0 | 0 |

### Janela e memória

A janela começa oculta. A navegação continua dependendo do registro dos handlers, incluindo a tela de falha de banco. Em C2 a resolução dos módulos espera o núcleo antes de registrar serviços. Os intervalos `core-services` e `workspace-services` se sobrepõem. O subintervalo `workspace-imports` inclui eventual espera pelo núcleo. Somar os intervalos superestima o custo. Abertura em perfil novo, 30 projetos e uma raiz indisponível foi verificada separadamente. O teste de fase verifica que o daemon Rust dispensa a carga inicial de `node-pty` e `@xterm/headless`. Ambos continuam disponíveis para os caminhos JS.

Em C2, as séries oficiais foram reprovadas já na janela pronta, em 1.548, 2.576 e 1.669 ms. Não inferir a primeira pintura a partir da visibilidade da janela. Medir a partir da origem do processo porque o instante de criação da janela mudou.

Em C2 o RSS bruto cresceu 4,0 / 6,7 / 4,1 MiB. Na segunda série a geração jovem encolheu 14,0 MiB. A fórmula vigente subtrai essa variação e resulta em 20,7 MiB. A queda no heap absoluto aparece já antes da primeira conversa. O resultado não demonstra retenção linear, nem exclui pressão nativa. Investigar memória privada, páginas residentes, alocações externas e evolução após estabilização sem alterar o orçamento.

### Encerramento

O daemon Windows usa até 16 participantes, contando a thread chamadora. Primeiro encerra as sessões. Mantém os masters até concluir as solicitações de parada, deduplica grupos e aguarda a liberação antes da resposta. O caminho Unix continua serial. Não há confirmação antecipada. O prazo do protocolo segue em 800 ms.

C1 teve um timeout. Em C2 as confirmações levaram 490, 415, 623, 468 e 637 ms. As saídas levaram 1.412, 791, 1.362, 959 e 2.053 ms. Na última, o último shell terminou em 329 ms, o dono dos terminais em 842 ms e o processo principal em 2.010 ms. O rastreamento inclui espera do depurador, sem demonstrar quanto dela é exclusivo do teste. A segunda saída da série interrompida não executou. Comparar com um lançamento sem depurador antes de atribuir esse atraso ao daemon.

O cenário de streaming também registrou 4.606 ms na referência e 4.626 ms em C2. A última fase foi `guard-hold`. A simulação mantinha um turno ativo e o teste podia atingir o encerramento forçado. O teste agora responde apenas ao diálogo de turnos do perfil descartável e exige código zero. Não altera o comportamento da janela real.

### OxeChat e Browser

Os pares a seguir comparam a referência com C1, exceto onde outra candidata está indicada.

- A confirmação válida de assinatura pode liberar o adaptador enquanto termina uma única consulta compartilhada de conta. Encerrar o app aguarda a mesma finalização. Recusas, login e sondagens concorrentes preservam a espera. Em uma observação isolada de conta Codex a espera entre resposta e entrega caiu de 641 para 9 ms. A limpeza continuou por cerca de meio segundo.
- Codex real, quatro turnos sintéticos com 300 arquivos irmãos por versão, uma conversa por execução. Preparação local do primeiro turno de 2.392 para 2.667 ms, espera do provider de 6.829 para 8.335 ms, primeiro quadro de 9.268 para 11.049 ms. Nos três turnos seguintes a mediana de preparação foi de 186 para 150 ms. A entrega inicial não melhorou nesta amostra. Separar conexão, Git e pré-requisitos em mais partidas frias. Demais providers com cobertura automatizada, sem medição de rede real.
- Blocos de código abertos simples usam o mesmo conversor e a mesma sanitização. Fechamento possível, metadados e formatos complexos seguem pelo parser completo. Páginas iguais evitam reconciliação. A linha de atividade pausa animações ao sair de vista e reutiliza o índice de mídia durante extensões textuais. No microteste de 88 incrementos de TypeScript, 3 aquecimentos e 12 pares, mediana de 94,28 para 27,90 ms de parsing. Em C2, 5 mil eventos, p95 de digitação durante streaming de 30,8 ms, nenhum dos 150 intervalos de rolagem acima de 50 ms.
- Em 3 pares de 150 trechos enviados com espera de 36 ms por fragmento, medianas de CPU acumulada do renderer de 8.862 para 8.423 ms, do processo gráfico de 2.617 para 2.474 ms e do main de 571 para 561 ms. Tempo de parede de 6.951 para 6.673 ms. Amostra exploratória com sobreposição entre versões. CPU do processo gráfico não mede utilização do hardware da GPU.
- Browser com alvo autorizado sem URL ou em `about:blank` informa `loading`. Uma revogação no meio de `status` retorna `access_required` sem dados da página. As demais operações continuam sujeitas às permissões existentes. C1 falhou em uma de três repetições de revogação. C2 passou em cinco ciclos com quatro abas e nas três repetições adicionais do cenário por papel. P95 de pausa de 16,4 a 16,9 ms em 50 amostras por repetição.

## Pacote conferido (C3)

O empacotamento isolado usou 353 pastas físicas de dependências de produção, conferidas com o lockfile. Os 1.308 caminhos sob `node_modules` no ASAR correspondem aos da referência. Os 1.016 arquivos têm os mesmos hashes no cabeçalho de integridade. Nenhuma credencial, sessão do usuário ou instalador de produção faz parte da entrega.

| Experimento | Referência | C3 | Interpretação |
|---|---:|---:|---|
| Início da navegação desde o processo, ms | 1.199 | 1.052 | Medianas de 6 pares alternados |
| DOMContentLoaded concluído, ms | 1.486 | 1.310 | Mesmo relógio |
| Primeiro conteúdo pintado, ms | 2.534 | 2.530 | Diferença inconclusiva |
| Marco de interação do renderer, ms | 2.408 | 2.402 | Diferença inconclusiva |
| Heap do main após 10 conversas, MiB | 21,7 | 20,6 | Medianas de 3 e 2 séries. Antes das conversas, 20,9 e 19,8 |
| Saída com 16 shells, ms | 920 a 1.903 | 855 a 1.396 | 4/4 confirmações em C3 entre 407 e 560 ms, sem órfãos observados |
| Digitação durante streaming em 5 mil eventos, p95 em ms | 27,3 e 30,9 | 30,9 | 39 medições em C3. Saída com código zero após confirmar o diálogo |
| CPU do renderer e processo gráfico, ms | 8.862 e 2.617 | 8.648 e 2.754 | 1 execução de confirmação em C3. Não sustenta redução consistente do processo gráfico |

Pares de primeira pintura em ms, na ordem da referência e da candidata, alternando qual executou primeiro. (2329, 3034), (2594, 2559), (2474, 2907), (2385, 1504), (2780, 1480), (2825, 2502). A candidata ficou mais rápida em quatro pares e mais lenta em dois. Ambas têm grande variabilidade.

Em oito outras partidas de C3, as duas séries oficiais reprovaram em interação, 1.639 e 1.680 ms. Seis partidas levaram de 263 a 296 ms entre o fim do carregamento do DOM e a primeira pintura com conteúdo. Duas levaram 1.201 e 1.207 ms. Nessas duas, o evento de janela pronta também atrasou. O intervalo entre janela pronta e conteúdo ficou entre 254 e 295 ms nas oito. Instrumentar o caminho até a primeira composição do Chromium com rastreamento de frames, carregamento dos módulos, i18n e resposta de startupFailure. Não mostrar uma janela vazia para antecipar a métrica.

Passaram os três cenários de workspace e o Browser com cinco ciclos e revogação. O p95 de pausa do Browser foi 13,5 ms em 50 amostras. Em C3 os dois testes de streaming encerraram com código zero, incluindo o de CPU que espera o último fragmento visível.

Em C3 o crescimento bruto do RSS em dez conversas foi 2,3 e 7,7 MiB. O crescimento ajustado foi 2,3 e 22,4 MiB, com uma reprovação. Os valores de C1 e C2 subestimaram o heap absoluto em relação ao pacote com dependências completas. Usar C3 para o dimensionamento.

### Trocas repetidas

| Pacote | Duração configurada | Visitas | Δ RSS | Δ heap | Δ geração jovem | Crescimento ajustado |
|---|---:|---:|---:|---:|---:|---:|
| C1 | 2 min | 530 | +4,1 | +0,8 | −13,0 | +17,1 |
| C2 | 5 min | 1.300 | +23,4 | +1,05 | −12,75 | +36,1 |
| C3 | 5 min | 1.310 | +17,99 | +1,05 | −14,75 | +32,74 |

Todas as variações em MiB entre a abertura das dez conversas e a amostra final estabilizada. A queda da geração jovem entre dois instantes pode ampliar o crescimento ajustado. Não substituir esse indicador pelo heap. Registrar também memória privada por processo e alocações nativas em uma execução mais longa e em repouso. Os originais completos e os diagnósticos locais agregados ficam na worktree, em `dist/comparativo-1630.json`, fora do pacote.

## Verificações e limites

- Suíte dirigida em Electron com um worker. 377 testes aprovados, 3 pulados. Também passou a tela de recuperação para banco com esquema futuro. Compilação de produção, integridade ASAR, verificação de distribuição nativa, ABI, limites do bundle e inicialização dos workers passaram. O primeiro build com 2.800 MiB de heap esgotou a memória do Node. A repetição com teto de 5.120 MiB terminou.
- A checagem TypeScript da aplicação passou. A configuração E2E detectou três erros de tipo nos novos contadores. Após correção passou com `tsc --noEmit -p tsconfig.e2e.json`. Lint completo inicial sem erros e com 324 avisos. ESLint final nos arquivos alterados sem erros nem avisos.
- Daemon compilado em release. Verificação isolada de parada e liberação em 11 tamanhos, de 0 a 32 sessões. Formatação dos arquivos Rust tocados verificada separadamente. A verificação geral de formatação ainda falha em arquivos preexistentes de RPC fora da alteração. Sem suíte Cargo completa, sem suíte geral Electron ou E2E integral, sem assinatura, instalador, publicação, qualificação Linux ou macOS e sem teste de oito horas.
- Separar a decisão sobre o Browser e os testes da promoção das otimizações. Repetir o encerramento sem depurador e sob carga controlada, conferir memória após repouso e validar a latência do primeiro turno em mais de um provider. Os resultados da abertura e dos consumos de CPU não justificam promoção automática.

## Reprodução e reversão

1. Usar o commit de referência e a candidata em worktrees diferentes. Aplicar o mesmo harness de teste a ambas. Compilar o app em modo de produção, executar `npm run verify:native` e montar o pacote com as dependências de produção do lockfile. Para o daemon, executar `cargo build --release --locked --offline -j1 -p oxe-pty-daemon` na pasta `native`. No Windows manter o addon de chat e o par ConPTY de mesma versão. Verificar a integridade e usar o procedimento de cópia de teste do CI.
2. Usar um único worker, diretórios temporários e atualização desativada. Registrar versões, memória livre e carga concorrente. Selecionar somente o executável de teste em `OXESPACE_PACKAGED_EXECUTABLE`. Não executar os testes com o perfil do usuário. Parar se houver pressão de memória. Não disparar fluxos de conta ao reproduzir a carga sintética.
3. No PowerShell da worktree, após definir o caminho da cópia de teste, executar os cenários conforme a necessidade. Não executar um build durante a coleta.

```powershell
$env:OXESPACE_PACKAGED_VERSION='1.6.30-beta.1'
$env:OXESPACE_PTY_HOST='rust-daemon'
$env:OXESPACE_DISABLE_AUTO_UPDATE='1'
$env:OXESPACE_UPDATE_FEED_URL='http://127.0.0.1:1/'
$env:OXESPACE_PERF_GATE='1'
$env:OXESPACE_QUIT_TRACE='1'
$env:OXE_BENCH_QUIT_16='1'
$env:OXE_QUIT_REQUIRE_DAEMON_REPLY='1'
$env:OXE_QUIT_ROLES='1'
$env:OXE_QUIT_WIN_TIMES='1'
$env:OXE_BOOT_PAINT='1'
$env:OXE_BROWSER_CYCLES='5'
$env:OXE_BROWSER_DIAGNOSTICS='1'
$env:OXE_CODE_STREAM_CPU='1'
$env:OXE_THREAD_SOAK_MINUTES='5'
$settings = @('--config','playwright.tools.config.ts','--workers=1','--retries=0')
npx playwright test @settings e2e/perf-benchmark.spec.ts -g 'boot: window interactive|memory: main process' --repeat-each=3
npx playwright test @settings e2e/perf/workspace-startup.spec.ts
npx playwright test @settings e2e/quit-many-shells.spec.ts -g '16 shells' --repeat-each=3
npx playwright test @settings e2e/browser-preview-performance.spec.ts
npx playwright test @settings e2e/perf-benchmark.spec.ts -g 'mode switch: Code|thread: 5,000 events|thread: fixed code stream CPU|memory: sustained conversation switching'
```

O teste de trocas aceita de 1 a 480 minutos. Usa dez conversas fixas, visitas em grupos de dez, um segundo entre grupos e amostras a cada 15 s, com coleta explícita de lixo quando disponível. Suspende a carga com menos de 1 GiB de memória física livre. Registra working set por processo sem somar páginas compartilhadas como memória privada. Os testes não certificam uma sessão de oito horas.

Não há migração de banco, política de aprovação nova nem alteração de protocolo do daemon. Para reverter, retirar as alterações por área antes da integração e reconstruir o pacote completo. Para o Browser, manter os testes de ausência de dados após revogação. Para os terminais, reconstruir o binário a partir da mesma revisão do main. Reexecutar os limites com os mesmos perfis sintéticos. Não promover sem validação independente em CI, nas plataformas de destino e nos providers reais.
