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

## Segunda rodada no Windows x64 (D e E)

Mesma base e ferramenta da comparação C3. Build de produção e pacote local sem assinatura. Perfis descartáveis independentes, um worker, zero retentativas automáticas, daemon Rust. A cópia do executável para o Playwright difere pelo fuse de inspeção verificado. A instalação do usuário continua intacta. Os resultados de E substituem a descrição do caminho de abertura de C2.

### Primeira janela

Em D o carregamento do documento passou a ocorrer depois da abertura bem-sucedida do SQLite, em paralelo com o registro de serviços. O preload da primeira janela empacotada registra listeners imediatamente e retém chamadas até a resposta do canal de inicialização protegido. A recuperação de banco usa o resultado original desse canal. Em D, seis de oito partidas ainda tiveram intervalo de mais de 1 s entre DOM e primeira pintura com conteúdo. Medir a entrada do documento separadamente ajudou a localizar essa espera na composição da janela oculta.

Em E, apenas no Windows empacotado, a janela pode aparecer quando o documento terminou de carregar ou em `ready-to-show`, o que ocorrer primeiro, aguardando em ambos os casos a conclusão do registro de serviços. O evento real de pintura continua medido. Os limites de 1.500 ms para janela pronta e interação foram preservados.

| Campanha | Partidas | Navegação p50 | FCP p50 | Interação p50 | Séries aprovadas |
|---|---:|---:|---:|---:|---:|
| C3 | 8 | 1.055 ms | 1.620 ms | 1.645 ms | 0/2 |
| D | 8 | 730 ms | 2.326 ms | 2.206 ms | 0/2 |
| E | 12 | 693 ms | 1.499 ms | 1.545 ms | 2/3 |

Medianas brutas incluindo a primeira abertura. O teste automatizado avalia cada série de quatro partidas após remover a primeira e a pior das três restantes. Uma série de E excedeu o limite de interação com 1.557 ms. Entre DOM e FCP foram 270 a 324 ms nas 12 partidas. As campanhas não foram intercaladas. Os três cenários de workspace passaram, incluindo 30 projetos e uma raiz indisponível.

### Conversas e recursos

A grade mantém uma assinatura de texto enquanto alterna os destinos ativos. Uma visualização independente continua responsável pela própria assinatura. A identificação do modelo reutiliza um catálogo de até dez segundos no mesmo provider, conta, conversa e revisão. Limite de 24 entradas, reduzido sob pressão de memória. Abrir o seletor consulta o processo principal. O indicador de branch reaproveita sucesso recente de até 1.500 ms no mesmo projeto e caminho, preservando atualização explícita.

| IPC acumulado após 80 visitas | C3 | D | E |
|---|---:|---:|---:|
| Destinos de streaming | 238 | 238 | 81 |
| Modelos | 80 | 20 | 20 |
| Branch Git | 82 | 11 | 11 |
| Comandos | 80 | 80 | 80 |

Contagem exploratória por nome de canal em uma execução instrumentada de um minuto por versão, dez conversas fixas, sem registrar os argumentos. Esses valores não medem tempo de CPU ou memória. Os testes oficiais de abertura de dez conversas passaram nas três séries com crescimento ajustado de 2,5 / 0,6 / 2,3 MiB. A segunda dezena acrescentou 4,1 / 6,0 / 3,5 MiB. O teste prolongado agora inclui memória privada quando disponível e registra variação de RSS, geração jovem e heap sem alterar as asserções.

Com 5 mil eventos, p95 bruto de tecla até pintura de 24,1 ms e de 38,0 ms durante streaming. Nenhum dos 150 intervalos de rolagem excedeu 50 ms. Com 16 shells novos e 16 restaurados em cenários separados, confirmação do daemon em 501 e 463 ms, saída em 1.459 e 908 ms, nenhum dos 17 processos observados por cenário permaneceu ativo.

A confirmação em 12 novas partidas de E teve p50 de 684 ms para navegação, 1.492 ms para FCP e 1.536 ms para interação. Uma das três séries passou. As outras mediram 1.538 e 1.524 ms de interação após os descartes previstos pelo próprio teste. Nenhuma das 24 partidas de E teve intervalo de DOM a FCP superior a 340 ms. A falha de banco incompatível também foi verificada no empacotado com esquema 999, sem montagem do fluxo normal.

Em dois testes de CPU, o primeiro acesso ao workspace expirou. Ambos os perfis descartáveis registraram erro ao duplicar o handler de `thread:list`. A janela já existia quando o teste instalou o substituto e o serviço real ainda estava começando. O teste agora espera a resposta de inicialização, retém o identificador do processo antes da carga e preserva a falha original se o aplicativo sair. Com essa correção, três de três execuções chegaram ao último trecho visível e encerraram com código zero. As medianas de 150 fragmentos foram 6.676 ms de parede, 567 ms de CPU do main, 8.351 ms do renderer e 2.692 ms do processo gráfico. A diferença de CPU gráfica em relação à referência continua inconclusiva.

### Estabilização da memória

A primeira coleta de cinco minutos em E fez 1.320 visitas às dez conversas. RSS +16,73 MiB, memória privada +12,29 MiB, heap +1,07 MiB e geração jovem −14,00 MiB. A variação ajustada de +30,73 MiB reprovou. Na visita 1.270, a variação ajustada era +7,07 MiB. Entre essa amostra e a final, a geração jovem passou de 26,50 para 1,25 MiB enquanto o RSS passou de 185,91 para 184,32 MiB. Esses contadores não bastam para atribuir a diferença a objetos retidos.

A coleta exige agora que o RSS e o RSS descontado da geração jovem variem menos de 0,25 MiB entre amostras consecutivas. Preservados intervalo de 750 ms, teto de 16 esperas e limite de 8 MiB. A medição em repouso é opcional com `OXE_THREAD_SOAK_IDLE=1`. Registra pontos adicionais em 5, 15 e 30 s e mantém a asserção na amostra anterior ao repouso. Após reforçar a condição, as três aberturas de dez conversas cresceram 1,8 / 3,6 / 5,2 MiB, dentro do limite.

Na repetição de cinco minutos, 1.330 visitas. Valores em MiB relativos ao ponto logo após abrir as dez conversas. A amostragem do teste solicita GC quando disponível.

| Amostra | RSS | Privada do main | Heap | Ajustado |
|---|---:|---:|---:|---:|
| Fim da carga | +16,13 | +12,87 | +1,04 | +30,88 |
| Após 5 s | +15,72 | +12,46 | +1,04 | +30,47 |
| Após 15 s | −10,99 | −14,55 | +1,04 | +3,76 |
| Após 30 s | −11,11 | −14,73 | +1,04 | +3,64 |

Reprovado no fim da carga. A queda tardia confirma uma parcela transitória nesta sessão. Não demonstra ausência de crescimento em outras cargas ou sessões longas. Para separar liberação de páginas e retenção nativa, comparar alocações nativas e working set no mesmo relógio, com e sem GC do teste. Manter a asserção original durante essa investigação.

### Primeiro turno e decisão de entrega

Uma conversa real com Codex em perfil isolado, projeto somente leitura com 300 arquivos irmãos e uma solicitação sintética curta. Mensagem do usuário em 29 ms. Primeiro conteúdo em 9.777 ms. Preparação local de 2.956,5 ms, incluindo 1.793,3 ms de pré-requisitos e 1.149,7 ms de espera restante pela conexão. Espera de 6.764 ms da solicitação ao primeiro delta e 24 ms do IPC ao quadro. A leitura Git de 515,3 ms ocorre dentro da preparação, com etapas sobrepostas. O marcador final e o estado concluído na barra lateral foram confirmados. Uma partida fria é insuficiente para determinar uma regressão ou ganho. Os dois intervalos locais maiores são os primeiros candidatos a rastreamento cruzado com outros providers.

Na segunda rodada passaram 122 testes dirigidos em Electron, com três pulados. Passaram também o cenário de estabilidade do amostrador, typecheck, build, pacote local, ABI 149 e lint geral com 323 avisos. Após as últimas alterações de teste, nova checagem de tipos E2E e lint dos três arquivos de teste sem erros. Evidências locais em `dist/qualificacao-1630-E.json`, `dist/labE.log`, `dist/labF.log`, `dist/labG.log`, `dist/liveFirstE.log` e `dist/checksE.log`. Os logs são locais e não fazem parte do pacote.

A entrega local de E ainda não está qualificada para promoção. Interação em três das seis séries e crescimento ajustado ao fim das duas cargas de cinco minutos ficaram acima dos respectivos limites. As verificações não cobrem todas as plataformas, instaladores assinados, demais contas reais, uma sessão de oito horas ou a suíte completa. O trabalho não muda o contrato do daemon ou o esquema do banco. Reverter em conjunto a navegação antecipada, a espera do preload e o ajuste da fixture de inicialização se necessário. A assinatura da grade e os caches do renderer são independentes dessa mudança.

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
