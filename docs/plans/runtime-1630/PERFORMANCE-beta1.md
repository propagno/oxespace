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

## Qualificação Q no Windows x64

Base local `52d34bdb5` sobre `91fb78853`. O alvo é o desktop 1.6.30-beta.1 em perfil descartável. A instalação e os perfis do usuário não fazem parte do teste. Manter os mesmos orçamentos. Separar medições da aplicação empacotada, testes de contrato e diagnósticos fora das condições de referência.

- A janela pode iniciar navegação enquanto o SQLite abre. O canal de diagnóstico fica registrado antes da navegação. A primeira janela empacotada espera a resposta protegida antes de montar a aplicação, inclusive em migrações acima de 1.500 ms. A janela só aparece depois do registro de serviços. O prazo de compatibilidade continua nas janelas sem essa espera inicial.
- A descoberta de comandos usa agora o ambiente da conta selecionada. Modelos e comandos de Claude e Codex compartilham exclusivamente leituras concorrentes compatíveis no mesmo escopo de descoberta. A chave distingue raiz, conta, perfil de agente, executável, provider e ambiente. O caminho da raiz identifica o diretório de trabalho. Não há compartilhamento da sessão de conversa ou da autorização. Em testes com transportes simulados, um processo por par de leituras simultâneas, encerrado uma vez. Para Claude basta uma resposta. Para Codex são duas consultas na mesma conexão.
- O encerramento de MCP usa o mesmo cliente de supervisão que registrou o filho. Em POSIX o supervisor pode identificar descendentes antes da saída do wrapper. A alternativa pelo sistema operacional revalida a raiz após a consulta assíncrona. A árvore Windows continua a ter cobertura pelo sistema quando o Job Object não inclui todos os processos. O prazo de 800 ms vale para as duas operações RPC de gestão, sem mudar o protocolo.
- O teste de recuperação verifica o caminho do executável, o perfil e o PID antes de interromper a instância de teste. Valida integridade e chaves estrangeiras, resposta única, rascunho, identidade da sessão, ferramenta e operação interrompidas como `unknown`, duas reaberturas e addon nativo. Não comprova retomada de um processo externo.
- `OXE_MAIN_MEMORY_TRACE=1` registra RSS, heap, geração jovem e memória externa imediatamente antes das coletas do teste. Compara com valores posteriores no mesmo processo. A medição pós-coleta e o limite original continuam decidindo o resultado. A coleta independente sem GC forçada sobre E foi interrompida por falta de memória física depois de 620 visitas. Os valores brutos de heap dessa coleta não são comparáveis ao orçamento pós-GC.

A primeira campanha dirigida executou 89 testes de inicialização, IPC, MCP e árvore de processos. A segunda aprovou 69 testes de providers, replay e streaming e pulou três. Após reforçar a verificação de posse da raiz, 49 testes passaram em repetição parcialmente sobreposta. Na referência E, a recuperação forçada passou em uma execução independente. Asserções de POSIX em simuladores Windows precisam de confirmação no Linux real.

### Pacote e critérios de medição

Build de produção de `2f93302e3` com main, preload e renderer em execuções sequenciais da configuração do electron-vite. Quatro tentativas anteriores foram interrompidas sob pressão de memória e concorrência de builds. A rodada concluída passou na verificação de bundle, com 1.130/1.600 kB na entrada do renderer e 7.808/12.288 kB no daemon. Os dois workers iniciaram. A distribuição Windows x64 sem assinatura foi gerada com `--dir`, sem publicação. Para o Playwright foi usada uma cópia com o fuse de inspeção habilitado. Mesmo ambiente das rodadas anteriores, com outras aplicações abertas. Cargas em série, perfis descartáveis, sem retries. Os números de memória abaixo se referem ao processo principal.

| Caso de Q | Resultado observado |
|---|---|
| Abertura, 3 séries de 4 | 0/3 aprovadas. Medianas brutas de 1.576 ms para janela pronta, 1.707 ms para FCP e 1.782 ms para interação |
| Critério por série, janela pronta / interação em ms | 1.414 / 1.683, 1.584 / 1.854 e 1.682 / 1.773. Na segunda e terceira séries a asserção da janela pronta falhou primeiro. A interação foi calculada a partir das mesmas quatro amostras e da mesma regra |
| Workspace | Passaram perfil inicial, 30 projetos e raiz indisponível |
| Recuperação | Passou o esquema futuro. Duas interrupções forçadas com duas reaberturas por caso aprovadas |
| 16 shells novos ou restaurados | 4/4 saídas com código zero. Confirmações em 544, 452, 505 e 496 ms. Saídas em 1.376, 842, 1.291 e 843 ms. Dos 17 PIDs acompanhados por execução, nenhum permaneceu |
| Primeiras dez conversas | 3/3 dentro do limite. Crescimento ajustado de 1,7 / 2,0 / 2,1 MiB |
| Outras dez no mesmo processo | Crescimento adicional ajustado de 4,6 / 4,3 / 4,6 MiB. Indicador de diagnóstico |

A série de abertura usa `OXE_BOOT_PAINT=1` e considera a origem do processo para todos os tempos. A comparação pareada alterna E e Q, uma abertura por pacote em cada par, usando perfis novos. As mudanças em Q incluem as de descoberta e MCP. A comparação não isola uma única modificação.

### Confirmação de encerramento

Com o monitor aberto sem shell, 1, 4, 8 e 16 shells ativos e em saída contínua, os seis casos da bateria passaram. Em seguida, 20 execuções isoladas com 16 shells confirmados, zero retentativas. Em todas o processo principal saiu com código zero, o daemon respondeu e nenhum PID observado sobrou. Não combinar essa distribuição com os casos restaurados ou de saída contínua. P95 pelo posto 19 em 20 amostras ordenadas.

| Medida em ms | Mínimo | Mediana | p95 | Máximo |
|---|---:|---:|---:|---:|
| Confirmação do daemon Rust | 416 | 499 | 606 | 610 |
| Saída do Electron | 1.017 | 1.300 | 1.626 | 1.697 |

Resultado qualificado para esse cenário de Windows x64 local. Não generalizar para Linux, macOS, instalador assinado, clientes MCP externos ou sessões de oito horas.

Na comparação pareada, Q antecipou a navegação em todos os seis pares (mediana da diferença −178 ms). O DOM terminou 130,5 ms mais tarde pela mesma regra. FCP variou de mediana 1.485,5 em E para 1.495 ms em Q e a interação de 1.539 para 1.534 ms. A mediana das diferenças por par foi +16,5 ms em FCP e −1 ms na interação, com três melhoras em seis para cada. A evidência não sustenta ativar a navegação antes do banco como ganho de performance. Isolar `2f93302e3` na integração e testar novamente com a ordem anterior antes de decidir. Manter a proteção de prontidão se houver navegação concorrente.

### Memória em trocas repetidas

| Momento em Q | Δ RSS | Δ heap | Δ jovem | Δ RSS ajustado | Δ privada |
|---|---:|---:|---:|---:|---:|
| Final estabilizado, 1.310 visitas | +18,28 | +1,08 | −15,25 | +33,53 | +13,89 |
| 5 s de repouso | +18,15 | +1,08 | −15,25 | +33,40 | +13,77 |
| 15 s | −10,90 | +1,08 | −15,25 | +4,35 | −15,51 |
| 30 s | −11,24 | +1,08 | −15,25 | +4,01 | −15,96 |

Diferenças em MiB em relação à primeira visita completa às dez conversas. A carga de cinco minutos reprovou. Na segunda espera de estabilização, no intervalo de uma chamada da coleta explícita, a geração jovem caiu de 28,75 para 1,25 MiB e o RSS passou de 185,86 para 185,95 MiB. A queda no RSS apareceu entre 5 e 15 s de repouso. O fenômeno voltou a ocorrer em relação a E. A contabilidade dos espaços do V8 e as páginas efetivamente residentes variam em momentos diferentes. Há pressão real de memória durante as trocas. Os dados não bastam para concluir vazamento permanente ou certificar sessões longas. Preservar a medição original e investigar a alocação no caminho de troca antes de qualquer proposta de mudança do critério. Não forçar coleta no produto.

Em controle exploratório separado sobre Q, o mesmo cenário foi executado em uma cópia local do harness sem as chamadas explícitas de GC. Foram 1.330 visitas em cinco minutos. O RSS cresceu 21,92 MiB, o heap 2,08 MiB, a geração jovem 7,75 MiB e a memória privada 17,71 MiB. A diferença aritmética fora da geração jovem foi 14,17 MiB. Aos 30 s de repouso ainda havia 21,38 MiB de RSS e 17,18 MiB privados adicionais. O teste retornou falha ao aplicar o teto de 22 MiB de heap pós-coleta sobre leituras sem coleta explícita. Não usar essa execução para certificar o orçamento oficial. A diferença sustentada de memória privada impede atribuir toda a pressão exclusivamente ao mecanismo de coleta do teste.

### Experiência conversacional

Em 5 mil eventos, 10 linhas montadas, nenhum dos 150 frames de rolagem acima de 50 ms, p95 da digitação até a pintura de 22,2 ms e 32,4 ms durante streaming, 39 amostras por caso. A inserção em lote teve p95 bruto de 128,5 ms em seis amostras e 92,9 ms nas cinco quentes. Essa operação inclui apresentação. Não comprova a meta interna de 50 ms para processamento local de deltas. Em um fluxo fixo de código, 8.761 ms de CPU de renderer e 2.873 ms de processo gráfico. Uma execução não demonstra redução de CPU ou uso físico da GPU. O Browser passou por cinco ciclos e revogação, com início em 1.044 ms e p95 de pausa em 16,9 ms (50 amostras).

Também passaram as trocas de modo. P95 bruto de 39,6 ms de Code para Chat, 43,9 ms de Chat para Query e 80,4 ms de Query para Code, com seis amostras por percurso. A paginação sobre 13.262 eventos ocultos com âncora de leitura foi aprovada em en-US e pt-BR no teste original. Uma segunda execução usando o SQLite embutido do Node também passou. No cenário da galeria com terminal, dez trocas levaram de 183 a 285 ms. O primeiro eco confirmado do shell levou 1.789 ms, os outros nove levaram de 147 a 191 ms. O tempo inclui espera ativa do teste pela resposta completa. Não corresponde à métrica de reapresentação visual do terminal.

A busca com registro grande passou nos conjuntos de 0, 50 e 500 arquivos. No maior, 25.924.624 bytes, a indexação levou 915 ms e a primeira consulta 67 ms. P95 de 2,7 ms para 40 buscas com resultado e de 1,7 ms para 40 sem resultado. Em um teste separado, um bloqueio exclusivo da base futura por 3.503 ms ainda levou à tela de recuperação, sem montar a interface normal. Como o DOM só concluiu em 3.702 ms, o teste não isola uma espera de 1.500 ms após o carregamento dos módulos.

| Turno sintético Codex real em ms | E | Q |
|---|---:|---:|
| Mensagem do usuário | 29 | 27 |
| Recepção no runtime até envio ao provider | 2.957 | 3.168 |
| Envio até primeiro delta | 6.764 | 8.796 |
| IPC até frame | 24 | 23 |
| Primeiro conteúdo visível desde o envio pelo usuário | 9.777 | 12.014 |

Uma resposta completa por versão, em instantes distintos. Mesmo projeto sintético com 300 arquivos fora da pasta, sem ferramentas. O tempo até o primeiro delta inclui serviço e transporte. Em Q os pré-requisitos duraram 1.388 ms e a espera restante da conexão foi de 1.767 ms. Não somar fases sobrepostas nem atribuir causalidade à alteração do catálogo. A ausência de regressão e o benefício em outros providers continuam por demonstrar.

### Decisão de entrega

Manter a candidata em qualificação. `00b930303` cobre a recuperação forçada, `0930f4d5a` a supervisão de MCP, `c2efc2baa` as leituras compartilhadas de catálogos e `a132ca5d6` a instrumentação de memória. Avaliar `2f93302e3` à parte. Para desfazer, retirar o commit da área em uma worktree de integração e reconstruir main, preload, renderer e pacote juntos. Nenhum formato persistido foi alterado. A volta ao binário anterior sozinha não reexecuta uma operação interrompida.

TypeScript de aplicação e E2E, ESLint dos arquivos tocados, ABI nativa, build de produção e verificação de bundle passaram. Depois da instrumentação foram repetidos os tipos E2E e o lint do helper. Não foi executada toda a suíte do repositório nesta rodada. Faltam fechamento dos limites de abertura e memória, avaliação independente de múltiplos agentes e MCPs em repouso e em atividade, comparação de primeiro turno com mais amostras por provider, qualificação de oito horas, CI da revisão de integração, outras plataformas e instalação, upgrade e reversão do artefato de distribuição. Não extrapolar a simulação de encerramento POSIX ou a contagem de transportes para economias de RAM em um desktop real.

Resultados de diagnóstico locais em `dist/qualificacao-1630-Q.json`. Os registros individuais ficam na worktree de laboratório e fora do artefato distribuído. Os scripts de comparação locais usam somente perfis de teste. Os comandos abaixo usam os testes do repositório.

## Rodada R sobre f952cc353

**Decisão de engenharia. Manter em qualificação.** Comparar a candidata local R com Q, ambas 1.6.30-beta.1, Windows x64, no mesmo computador com outros aplicativos e builds em execução. Produção, cópias de inspeção separadas do executável distribuível, perfis descartáveis e dados sintéticos. Não extrapolar para uma estação ociosa ou para a instalação do usuário. As rodadas Q acima continuam como histórico. A identificação R abrange mudanças posteriores àquela revisão, inclusive nos testes.

### Inicialização e primeira mensagem

O bootstrap importa em paralelo módulos independentes do núcleo e de mídia. A ordem de criação dos serviços, permissões e registro de IPC permanece explícita. O teste de workspace mede main e renderer no mesmo eixo temporal. O primeiro lançamento com banco novo registrou 281 ms para o banco, 130 ms de imports do núcleo e 6 ms de mídia, dentro dos 1.256 ms do registro. Da navegação à entrada do JS foram 1.430 ms. Internacionalização levou 26 ms e a espera pelos serviços 3 ms. FCP em 2.392 ms, interação em 2.401 ms. Com 30 projetos registrados a interação veio em 1.332 ms e com uma raiz indisponível em 1.261 ms. Não somar fases sobrepostas. Resource Timing não expôs os scripts individuais no protocolo local. Em outra abertura instrumentada, o trace do renderer até o último marco entre interação, FCP e primeiro DrawFrame após o commit registrou cinco avaliações de módulos em 176,9 ms acumulados. Foram 12 layouts em 57,4 ms e 11 pinturas em 1,5 ms. A partir do commit, o primeiro DrawFrame veio em 66,6 ms, a interação em 178,9 ms e o FCP em 183,8 ms. O primeiro DrawFrame pode não conter o conteúdo final.

Em 12 aberturas de R, mediana de 2.145 ms para interação e 2.084 ms para FCP. As três medianas aquecidas de interação foram 1.990, 2.455 e 2.068 ms. Nenhuma cumpriu 1.500 ms. Em experimento separado de seis pares intercalados Q/R, a mediana de interação passou de 2.904 para 2.524 ms, com mediana da diferença pareada de −162,5 ms e vantagem em três pares. FCP de 2.721 para 2.424 ms, vantagem em quatro pares. Ganho inconsistente.

O diagnóstico de conexão separa a verificação de conta, a sessão e o catálogo de modelos. Com modelo configurado, o Codex pode consultar o catálogo na conexão autenticada em paralelo ao pedido de sessão. A decisão sobre o modelo continua depois de uma sessão válida. Com modelo implícito continua aguardando o servidor.

| Codex real, ms | Q | R |
|---|---:|---:|
| Pré-requisitos | 1.388 | 1.140 |
| Conexão ainda pendente | 1.767 | 1.005 |
| Preparação local | 3.168 | 2.158 |
| Envio ao provider até primeiro delta | 8.796 | 10.124 |
| Primeiro conteúdo visível | 12.014 | 12.343 |

Uma conversa por revisão, sem ferramentas, com 300 arquivos irmãos e modelo implícito. Em R o resumo terminou em 620 ms, as verificações em 1.145 ms, a inicialização do adaptador em 1.662 ms, a sessão em 2.149 ms e o catálogo em 2.156 ms. A espera de sessão foi de cerca de 487 ms. O custo de catálogo foi de 7 ms. A melhora local observada não comprova ganho por paralelismo do catálogo nem melhora na latência final.

### Streaming

A última linha pode crescer durante o acompanhamento automático sem disparar uma nova medição React a cada modificação. O controle de rolagem conserva a âncora de leitura. O catálogo de comandos reutiliza respostas válidas durante dez segundos por contexto, com até 24 entradas e redução sob pressão. Atualização explícita ignora a reutilização.

| Fluxo fixo, uma execução por versão | Q | R |
|---|---:|---:|
| Commits React | 647 | 542 |
| Layouts | 699 | 649 |
| Layout acumulado, ms | 1.501 | 1.677 |
| Pintura acumulada, ms | 705 | 716 |
| Rasterização acumulada, ms | 439 | 494 |
| DrawFrame, eventos | 608 | 678 |
| CPU do renderer sem trace, ms | 8.761 | 8.559 |
| CPU do processo gráfico sem trace, ms | 2.873 | 2.823 |

Os eventos Chromium podem se sobrepor. DrawFrame informa contagem. CPU do processo gráfico não mede ocupação do hardware. O hook de produção mede commits, sem duração por componente. A queda de 16,2% nos commits não garante queda de CPU. Com 5 mil eventos, p95 de digitação de 22,2 para 20,3 ms e de digitação durante streaming de 32,4 para 39,8 ms. Repetir em máquina controlada antes de promover a mudança da última linha.

### Alternância de conversas e alocadores

A medição de liberação após as trocas usa dez conversas, cinco minutos de carga e mais 30 s de repouso. A amostra de encerramento da carga continua valendo para aprovação. O diagnóstico optativo coleta apenas tamanhos de alocadores do processo principal via CDP e contadores do V8. Não há GC forçado no produto.

| Série e ponto, diferenças em MiB | Visitas | RSS | Privada | Heap usado | Geração jovem | RSS ajustado | V8 no trace | malloc |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| R com coleta, fim | 1.280 | −5,17 | −7,62 | +1,00 | −14,75 | +9,58 | −14,95 | −1,11 |
| R com coleta, repouso | 1.280 | −20,74 | −23,14 | +1,03 | −14,75 | −5,99 | −14,95 | −2,51 |
| Q natural, fim | 1.300 | +13,70 | +10,09 | −3,81 | +12,00 | +1,70 | +16,38 | −1,78 |
| Q natural, repouso | 1.300 | +13,75 | +10,19 | −3,02 | +12,00 | +1,75 | +16,38 | −1,70 |
| R natural, fim | 1.350 | +10,17 | +7,49 | −6,47 | +9,50 | +0,67 | +14,03 | −1,57 |
| R natural, repouso | 1.350 | +10,32 | +7,67 | −5,71 | +9,50 | +0,82 | +14,03 | −2,32 |

R com coleta reprovou em 9,58 MiB ajustados, acima de 8 MiB. Duas tentativas anteriores pararam por menos de 1 GiB livre. Nas duas séries naturais houve leituras acima do teto de 22 MiB para heap pós-coleta, mantido para não transformar um controle em aprovação. O dump é uma intervenção adicional e os contadores de memória são coletados em sequência. A taxa de visitas e a ocupação inicial diferem. Um único par permite investigar, sem afirmar uma economia recorrente.

Em Q natural após repouso, o heap físico do V8 cresceu 16 MiB, incluindo 12 MiB na geração jovem. Em R natural passou de 43,7 a 57,5 MiB, com +9,5 MiB na geração jovem e cerca de +3,5 MiB na antiga. O heap usado diminuiu nas duas execuções e o malloc agregado também. Os dados são compatíveis com capacidade mantida pelo V8. Não somar reservas do V8, contadores filhos do malloc, RSS e bytes privados. O contador SQLite do Chromium não cobre necessariamente o banco nativo da aplicação. Sem um dump da execução histórica, não há como atribuir seus 17,18 MiB exatos a uma pilha de alocação.

### Providers e MCP

Dois chats simultâneos por provider, com contas reais, um provider por execução e perfis temporários. A primeira tentativa de cada um retornou as mensagens esperadas e parou por memória disponível insuficiente no repouso. Foram repetidos quatro braços completos, com 83 amostras válidas por braço, uma janela de sete minutos e 416 s até a última amostra. Cada braço usa um par de conversas diferente. Suspensão aos cinco minutos configurada nos perfis de teste. O controle tem suspensão desativada. A política de produção continua inalterada.

| Provider | Ativo no repouso a 240 s, antes da suspensão | Primeira amostra com zero | Com suspensão no fim | Controle no fim | Retomada até a resposta |
|---|---:|---:|---:|---:|---:|
| Codex | 22 PID, 291,5 MiB | 346 s | 0 PID | 22 PID, 300,3 MiB | 10.760 e 11.280 ms |
| Claude | 8 PID, 132,7 MiB | 356 s | 0 PID | 8 PID, 124,8 MiB | 2.652 e 2.652 ms |

Os MiB da tabela representam memória privada residente atribuída às árvores das conversas. O aplicativo e o sistema continuam em execução. Todas as quatro retomadas completaram dois turnos por conversa, repetindo a marca correta sem fornecê-la de novo. Não utilizar os totais dos dois providers como uma medição simultânea.

| MCP no controle, por conversa | PID | RSS no pico ativo, MiB | Privada no mesmo instante, MiB | Privada a 416 s, MiB |
|---|---:|---:|---:|---:|
| Codex, OxeSpace | 2 | 82,5 / 82,5 | 20,0 / 20,0 | 18,0 / 18,2 |
| Codex, Playwright | 1 | 90,9 / 91,1 | 58,1 / 58,2 | 42,7 / 43,1 |
| Claude, OxeSpace | 1 | 41,6 / 41,6 | 10,3 / 10,3 | 9,2 / 9,1 |

Cada célula separa as conversas 0 e 1. O controle teve cinco amostras completas na fase ativa para Codex e uma para Claude. Reportar por papel e árvore. Não dividir totais de dois PID nem somar picos assíncronos. As consultas não exercitaram ferramentas ou navegadores. Não foi observado MCP Azure DevOps. O teste valida a liberação e a retomada na configuração medida. Não certifica uso simultâneo dos dois providers ou cargas de oito agentes.

### Encerramento e recuperação

Duas saídas de R com 16 shells ficaram em 4.537 e 11.028 ms. A primeira excedeu o prazo da resposta do daemon. Na segunda houve resposta em 716 ms. Na comparação sequencial seguinte Q levou 3.431 ms e R 3.502 ms. As duas reprovaram no limite de 2.000 ms. Q confirmou o daemon em 590 ms, R excedeu o prazo. Os 16 shells saíram e nenhum PID observado permaneceu vivo. A falha nos shells criados impediu a etapa de restaurados na mesma bateria.

No par Q/R o último shell observado saiu em aproximadamente 100 ms. O processo gráfico saiu em 3.053/2.640 ms e o principal em 3.249/3.333 ms na linha de tempo dos processos. Em R a sequência de encerramento já havia terminado em menos de um segundo. O intervalo posterior à sequência excede o custo do encerramento do PTY. A simultaneidade com a saída gráfica ainda não demonstra causalidade. Não estender o prazo do daemon como substituto para diagnóstico. Recuperação empacotada e abertura de base futura passaram separadamente.

### Estabilidade do gerenciador

O teste de ciclos usa SQLite em memória e dois filhos Node de teste, simulando os protocolos de Codex e Claude. Não executa o Electron empacotado com sessões reais por oito horas. O teste rápido de três ciclos passou após uma tentativa sem os 4 GiB livres exigidos para o envio. A qualificação de oito horas com suspensão padrão de 15 minutos exige 28 ciclos, com ao menos 4 GiB livres no início de cada ciclo e 3 GiB durante a observação.

| Tentativa em 27/12/2026, Brasília | Carga observada | Envios e confirmações | Ciclos encerrados | Memória disponível na interrupção |
|---|---:|---:|---:|---:|
| 21h13 | 58 min 06 s | 8 de 8 | 3 | 2,69 GiB |
| 22h32 | 11 min 03 s | 2 de 2 | 0 | 2,84 GiB |

As duas execuções pararam por memória disponível insuficiente na máquina. O RSS do processo de teste era de 55,5 e 90,6 MiB, respectivamente, na última amostra. Isso não atribui a pressão global a um aplicativo. Não somar durações, não reutilizar um ciclo parcial e não reduzir limites. Reexecutar em host dedicado. Os resultados das duas tentativas e os controles de MCP estão no agregado local `dist/qualificacao-1630-R.json`, gerado por `python dist/sumR.py` a partir dos logs locais. Esses artefatos não são distribuídos com a aplicação.

### Evidência e repetição de R

Os commits locais `7bfd5048a`, `cc519ebac`, `d81788b47` e `8f35654d5` separam inicialização, conexão, comandos e virtualização. Os testes estão em `231be3618`, `66f21a47b` e `093d24fb8`. Para reverter, retirar apenas a alteração da área em uma worktree de integração, reconciliar seus testes e reconstruir o pacote. Não há mudança de esquema ou protocolo.

A compilação de produção foi feita em etapas com Electron Vite. Renderer de entrada de 1.131 kB e daemon de 7.808 kB. Verificação de bundle e dos workers aprovada. Aplicativo Windows x64 gerado em diretório, dependências de produção preparadas a partir do lockfile. A cópia de inspeção difere em um byte do executável no pacote para permitir o Playwright. A validação não inclui instalador assinado nem atualização. Os testes Vitest do recorte passaram em 197 de 198 na primeira tentativa. O caso de `/resume` passou sem alterar código ao repetir a suíte de 53 casos. TypeScript da aplicação e dos testes E2E passou. ESLint direcionado sem erros, com 64 avisos. Verificação de tamanho dos arquivos aprovada. Suíte global e matriz Linux/macOS da candidata não executadas.

A partir das configurações de pacote e de `$settings` da seção seguinte, executar as variantes em série. A coleta de composição requer um perfil novo. O arquivo do Chromium é temporário. Apenas as durações, contagens e deslocamentos relativos ficam no relatório. Os ensaios reais exigem conta autorizada por provider e consomem cota.

```powershell
$env:OXE_BOOT_PAINT='1'
$env:OXE_BOOT_TRACE='1'
npx playwright test @settings e2e/perf/workspace-startup.spec.ts e2e/perf/startup-trace.spec.ts
$env:OXE_STREAM_TRACE='1'
npx playwright test @settings e2e/perf-benchmark.spec.ts -g 'thread: fixed code stream CPU'
$env:OXE_STREAM_TRACE='0'
$env:OXE_MAIN_MEMORY_TRACE='1'
$env:OXE_THREAD_SOAK_IDLE='1'
$env:OXE_THREAD_SOAK_MINUTES='5'
$env:OXE_ALLOCATOR_PROFILE='1'
npx playwright test @settings e2e/perf-benchmark.spec.ts -g 'memory: sustained conversation switching'
$env:OXE_MAIN_MEMORY_TRACE='0'
$env:OXE_ALLOCATOR_PROFILE='natural'
npx playwright test @settings e2e/perf-benchmark.spec.ts -g 'memory: sustained conversation switching'
$env:OXE_ALLOCATOR_PROFILE='0'
$env:OXESPACE_AGENT_ROLES='1'
$env:OXE_RUST_CHAT='resources'
$env:OXE_RESOURCE_COUNT='2'
# Selecionar codex ou claude. Para controle, usar short-control e OXE_RESOURCE_RESUME=0.
$env:OXE_RESOURCE_LOAD='codex'
$env:OXE_RESOURCE_IDLE_WINDOW='short'
$env:OXE_RESOURCE_RESUME='1'
npx playwright test @settings e2e/resource-live-load.spec.ts -g "resource live load $env:OXE_RESOURCE_LOAD"
```

Para a estabilidade do gerenciador, usar uma sessão separada sem variáveis de provider ou do pacote.

```powershell
$env:OXE_PROCESS_CYCLES='8h'
node scripts/test-electron.mjs tests/integration/thread-process-cycles.test.ts --maxWorkers=1 --reporter=verbose
```

## Rodada S sobre c7e824996

Candidata local `05673d65b`, 1.6.30-beta.1, Windows x64, i7-11370H, 16 GiB, Electron 44.12.2. Máquina compartilhada, build de produção em diretório, um worker, zero retries, perfis descartáveis e atualizações desativadas. Cópia com inspeção habilitada para Playwright, exceto quando indicado. O teste compara com R do mesmo equipamento. Os níveis de contenção variaram. Resultados locais consolidados em `dist/qualificacao-1630-S.json`. O bundle inicial do renderer mediu 1.131 kB para limite de 1.600 kB. A instalação de uso diário ficou intacta.

### Saída e confirmação

Em `e9b02d6e6`, após liberar os terminais, o daemon desliga assinaturas e aguarda a escrita FIFO da resposta e a desconexão do cliente dentro de 250 ms conjuntos. Isso remove a espera fixa de 25 ms. Continuam valendo 800 ms para a confirmação no cliente e 2 s para a saída. Em `ee69faf70` o observador acompanha a saída real no Windows e o teste de fechamento pela janela valida o executável sem depurador.

- Com GPU padrão e 16 shells vivos, 30/33 passaram, 32/33 receberam confirmação. Todos terminaram com código zero e sem sobreviventes entre os 17 PIDs observados. As três saídas lentas do processo Browser levaram 3.814, 8.121 e 4.757 ms. A primeira excedeu também o prazo do daemon.
- No caso de 8.121 ms houve confirmação. O último shell saiu em 216 ms, JS em 873 ms, o dono dos PTYs em 910 ms, Utility em 7.840 ms e GPU em 8.006 ms. Dos 8.121 ms, 7.248 ms transcorreram depois da saída interna de JS. A ordem não determina qual componente esperava pelo outro. Desativar GPU apenas no diagnóstico também falhou duas vezes. A aceleração continua habilitada.
- Na série final de 20 aberturas com 16 shells confirmados, 20/20 passaram. Medianas de 498,5 ms até a saída de JS e 415,5 ms adicionais até Browser. Browser p50/p95/máximo de 939/1.066/1.197 ms e launcher de 969/1.096/1.226 ms, por handles do Windows. P95 pela posição 19 em 20.
- Controle separado com fechamento da janela pelo Windows, um workspace restaurado com 16 shells no executável original, sem inspeção. Duas saídas em 654 e 609 ms, 17 PIDs vivos antes, nenhum restante, duas confirmações e código zero. As tentativas iniciais com erro no observador e com apenas parte dos shells restaurados foram descartadas por configuração inválida.

### Conversa, inicialização e memória

`8b50240d2` reduz leituras redundantes de SQLite e de diretórios de agentes. `e41b60812` adia o aquecimento opcional do editor, barra lateral, painel MCP e aviso de voz até a janela ter oportunidade de pintar. A abertura direta continua disponível. `e39dfc783` evita leituras duplicadas de geometria ao seguir a resposta crescente.

| Medianas, ms | R | S | Observação |
|---|---:|---:|---|
| Interação sob carga | 3.268,5 | 2.491,5 | S à frente em 4/6 pares |
| Primeira pintura de conteúdo sob carga | 3.057 | 2.296,5 | 4/6 |
| Interação com menor disputa | 1.228,5 | 1.229,5 | 3/6 |
| Primeira pintura de conteúdo com menor disputa | 1.214 | 1.208,5 | 4/6 |
| Layout acumulado no fluxo fixo | 903,56 | 905,54 | Três pares |
| Pintura acumulada no fluxo fixo | 459,53 | 459,74 | Três pares |

Inicializações alternadas R/S e S/R em cada lote. Separadamente, as três medianas aquecidas de S sob carga falharam em 2.806,7, 2.503,2 e 2.411,4 ms. Em menor disputa as duas passaram em 1.279,6 e 1.301,3 ms. Meta de 1.500 ms inconsistente. Nos três pares de streaming R/S, S/R e R/S, as medianas foram de 612 para 602 commits React, 689 para 689 layouts, CPU da aba de 8.025 para 7.969 ms e GPU de 2.308 para 2.325 ms. Sem redução consistente de layout ou CPU. No teste de 5 mil eventos houve falha no encerramento e depois 2/150 quadros acima de 50 ms contra o máximo de um. Última repetição aprovada com p95 de 27,8 ms ao digitar durante streaming. Recuperação empacotada passou após uma falha no encerramento em 15 s.

A métrica ajustada subtrai do crescimento do RSS a variação de capacidade da geração jovem do V8. Não mede diretamente alocações nativas. Na série curta, os três ensaios passaram. Na série de cinco minutos, a primeira tentativa de S parou por menos de 1 GiB livre. A referência R anterior teve +9,58 MiB ajustados em 1.280 visitas, acima dos 8 MiB. Em S, diferenças desde a abertura em MiB com coleta explícita.

| Visitas | Geração jovem ao final | RSS ajustado ao final | Privada ao final | Privada após 30 s |
|---:|---:|---:|---:|---:|
| 1.220 | −15,50 | +6,58 | −13,75 | −18,82 |
| 1.430 | −15,25 | +32,04 | +12,32 | −17,86 |

Uma execução passou e outra reprovou. Na segunda, a geração jovem física caiu de 29,50 para 0,25 MiB entre a última amostra em atividade e a final. O RSS caiu apenas 3,11 MiB no intervalo. Cinco segundos depois o RSS ainda marcava 185,29 MiB antes da coleta e 156,14 MiB após coleta. O crescimento ajustado então ficou em 2,08 MiB. O heap usado pós-coleta permaneceu +1,05 MiB. A diferença temporal entre os contadores importa. Não há evidência para classificar os 32,04 MiB como vazamento persistente nem para substituir a amostra final pela de repouso. O controle sem coleta forçada teve 1.260 visitas e −18,96 MiB privados após repouso. Houve leituras acima de 22 MiB de heap nesse controle. Preservamos a reprovação. A ocupação inicial e a cadência variam, portanto não se pode atribuir a variação exclusivamente à mudança no código.

### Providers e qualificação

`05673d65b` exige amostra completa com ambos os providers simultaneamente. Primeira coleta interrompida por menos de 3 GiB livres. Na segunda, 84 amostras, janela de sete minutos e suspensão configurada para cinco, com contas reais. Aos 230,4 s o Codex tinha 11 PIDs e 149,3 MiB privados e o Claude 4 PIDs e 59,5 MiB. Incluídos nesses números estavam Playwright (42,9 MiB) e MCP OXESpace (18,0 e 9,2 MiB). Primeira amostra sem PIDs atribuídos às conversas aos 350,6 s. Ambas retomaram com seus marcadores corretos em 8.231 e 2.694 ms respectivamente, incluindo a resposta externa. O padrão de produção permanece em 15 minutos.

- Rust do daemon com 155 testes aprovados e dois ignorados. Electron com 121 testes dirigidos aprovados, resumo de recursos com oito, digitação com três. Typecheck do app e E2E, tamanho de arquivos, verificação de bundle e lint dirigido sem erros, com 14 avisos de lint. Um teste adicional passou com três ciclos acelerados de duas sessões sintéticas, verificando seis respostas, liberação dos PIDs e retomada.
- Sem suíte global completa, instalador assinado ou promoção. Requalificação Linux/macOS depende de referência remota autorizada para a candidata e de fluxo elegível. Em `ci.yml`, o Linux empacotado exige `packaged_smoke_only` e `qualify_desktop`. Em `nightly.yml`, a matriz Rust incluindo macOS aceita a revisão de `main` ou a ponta de `integration/stable-1619` sob o ator autorizado. Nenhuma corresponde à candidata local. Não havia runner dedicado registrado. O host compartilhado acionou proteções de memória. A sessão de oito horas continua pendente em ambiente dedicado. Executar separadamente o ciclo de processos acima e o teste empacotado de alternância abaixo com `OXE_THREAD_SOAK_MINUTES=480` e `OXE_THREAD_SOAK_IDLE=1`, preservando os checkpoints.
- Antes de promover, repetir sob carga controlada com rastreamento de espera nativa no Windows, mantendo as verificações de confirmação e sobreviventes. Reverter por commit da área e reconstruir pacote e daemon juntos.

Complemento à reprodução abaixo, com `$settings` e cópia inspecionável já configurados. A última chamada usa contas reais autorizadas. Para o controle separado sem GPU, usar apenas no teste de diagnóstico `OXE_QUIT_GPU_DIAG=1` com o filtro `diagnostic quit without GPU`. Executar em série.

```powershell
$env:OXE_QUIT_NATIVE_EXECUTABLE=(Resolve-Path 'dist/qaS-package/win-unpacked/OXESpace.exe').Path
npx playwright test @settings e2e/quit-many-shells.spec.ts -g 'Windows window close' --repeat-each=2
$env:OXE_STREAM_TRACE='1'
npx playwright test @settings e2e/perf-benchmark.spec.ts -g 'thread: fixed code stream CPU'
$env:OXESPACE_AGENT_ROLES='1'
$env:OXE_RUST_CHAT='resources'
$env:OXE_RESOURCE_COUNT='2'
$env:OXE_RESOURCE_LOAD='codex-claude'
$env:OXE_RESOURCE_IDLE_WINDOW='short'
$env:OXE_RESOURCE_RESUME='1'
npx playwright test @settings e2e/resource-live-load.spec.ts -g 'resource live load codex-claude'
```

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

# Para a bateria adicional de Q, a cópia para inspeção deve estar dentro de dist.
npx playwright test @settings e2e/packaged-recovery.spec.ts --repeat-each=2
$env:OXE_GALLERY_TERMINAL='1'
$env:OXE_SEARCH_LARGE='1'
$env:OXE_SEARCH_OBSERVE='1'
npx playwright test @settings e2e/perf/thread-earlier.spec.ts e2e/thread-gallery-switch.spec.ts e2e/perf/search-history.spec.ts
$env:OXE_QUIT_LADDER='1'
$env:OXE_QUIT_OUTPUT='1'
npx playwright test @settings e2e/quit-many-shells.spec.ts -g 'quit baseline|quit ladder|quit during continuous'
if ($LASTEXITCODE -eq 0) {
  npx playwright test @settings e2e/quit-many-shells.spec.ts -g '16 confirmed' --repeat-each=20
}
$env:OXE_MAIN_MEMORY_TRACE='1'
$env:OXE_THREAD_SOAK_IDLE='1'
npx playwright test @settings e2e/perf-benchmark.spec.ts -g 'memory: sustained conversation switching'
```

O teste de trocas aceita de 1 a 480 minutos. Usa dez conversas fixas, visitas em grupos de dez, um segundo entre grupos e amostras a cada 15 s, com coleta explícita de lixo quando disponível. Suspende a carga com menos de 1 GiB de memória física livre. Registra working set por processo sem somar páginas compartilhadas como memória privada. Os testes não certificam uma sessão de oito horas.

Não há migração de banco, política de aprovação nova nem alteração de protocolo do daemon. Para reverter, retirar as alterações por área antes da integração e reconstruir o pacote completo. Para o Browser, manter os testes de ausência de dados após revogação. Para os terminais, reconstruir o binário a partir da mesma revisão do main. Reexecutar os limites com os mesmos perfis sintéticos. Não promover sem validação independente em CI, nas plataformas de destino e nos providers reais.
