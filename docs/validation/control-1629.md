# 1.6.29 · Controle de encerramento e admissão de trabalhos

26/12/2026 · perf/admission-1629 · base `01c6fb5b6` · continuação de [waves-1629](waves-1629.md).
Windows 11 x64, i7-11370H, 16 GB, Node 22.22.2 e Electron 44.12.2. Máquina compartilhada, build de produção do main, renderer e preload da candidata anterior e daemon Rust release da cópia de qualificação. Atualização desativada, perfil e projetos descartáveis, um worker, sem retries. Evidência local em `dist/control-1629-evidence.json`.

**Promoção bloqueada pelo encerramento.** Sem mudança no protocolo Rust ou no ciclo de vida do Electron em produção. Os ajustes do produto afetam a admissão de trabalhos em segundo plano. O controle de fechamento roda somente em testes.

## A · Dois espaços, 12 + 4 PowerShell

O Playwright cria o perfil. Cada medição lança o Electron diretamente sem CDP, ativa os dois espaços e aguarda dois segundos. A leitura do Windows abre os handles do Browser, Utility, GPU, Tab, daemon e 16 shells distintos antes de sinalizar o fechamento. Não há lançador cmd intermediário. O tempo externo inclui a consulta ao sinal a cada 25 ms. A saída registrada no JavaScript é uma marca observada por stdout, não a saída do processo no sistema operacional.

| Controle | RAM livre MiB | Último shell ms | Resposta daemon ms | Saída daemon ms | Saída Browser ms | Evento de saída ms | Pipes após saída ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 4 · sem inspetor | 3.625 | 262 | timeout | 1.187 | 6.771 | 6.797 | 61 |
| 5 · conexão sem confirmação de desconexão | 3.168 | 130 | 599 | 2.472 | 4.362 | 4.390 | 78 |
| 6 · inspetor, descartado por memória | 3.029 | 174 | timeout | 4.118 | 4.228 | 4.247 | 51 |
| 7 · inspetor confirmado | 3.363 | 319 | 662 | 1.881 | 2.164 | 2.201 | 52 |

A resposta mede a duração do RPC no relógio do main. Nos controles 4 a 7 houve código zero e saída de todos os processos observados. Em 7, a sequência de encerramento terminou em 738 ms, a marca JS chegou aos 750 ms e o maior intervalo do amostrador de 25 ms foi 70 ms. O inspetor confirmou Runtime.enable e solicitou desconexão. O teste falhou pelo prazo de 2.000 ms. A primeira falha interrompe a série. A comparação pareada não se completou e a carga variou. A ocorrência sem inspetor elimina a hipótese de que ele seja condição necessária. Não atribuir o atraso à GPU, à memória ou à liberação ConPTY sem rastrear as esperas nativas.

Tentativas 1 e 2 não restauraram a interface. Corrigidos janela oculta e caminho do build. Em 3, a memória livre caiu para 2.556 MiB e a interrupção forçada do teste deixou o daemon com 16 shells e 16 consoles. A árvore do teste foi identificada, encerrada e conferida. O teste passou a solicitar o fechamento normal antes de reprovar a amostra por pressão e também em falhas de preparação. O controle 6 confirmou o caminho de baixa memória. Recuperação após crash do Electron continua pendente.

Para reproduzir, usar `playwright.tools.config.ts` com `--workers=1 --retries=0 --max-failures=1`. Definir `OXESPACE_PTY_HOST=rust-daemon`, `OXESPACE_REQUIRE_RUST_DAEMON=1`, `OXESPACE_RUST_PTY_DAEMON` apontando ao executável local de qualificação e `OXESPACE_DISABLE_AUTO_UPDATE=1`. Em `e2e/quit-many-shells.spec.ts`, filtrar por `Windows inspector control`, com `OXE_QUIT_CONTROL=1`. A ordem padrão é desligado, ligado, ligado, desligado. Para inverter, usar `OXE_QUIT_INSPECT_FIRST=1`. Reservar máquina sem builds concorrentes. Não confundir este controle de restauração com a criação imediata ou o pacote final assinado.

## B e E · Duas conversas Codex reais

`e2e/resource-live-load.spec.ts`, filtro `resource live load codex`, `OXE_RESOURCE_LOAD=codex`, `OXE_RESOURCE_COUNT=2`, `OXESPACE_AGENT_ROLES=1`. Dois prompts sintéticos em modo somente leitura, respostas marcadas corretamente nas duas sessões, uma visível. Seis de sete amostras completas com memória privada. No pico observado, 28 processos e 557,9 MiB privados aproximadamente, incluindo quatro do app e 22 dos agentes. A leitura agrega a árvore do teste. Não caracteriza consumo em repouso ou a instalação do usuário.

Primeiro quadro com o prompt em 161 ms, acima da meta inicial de 100 ms. O envio é programático e o instante é observado por MutationObserver e requestAnimationFrame. Preparação local de 2.239 e 2.282 ms. Da solicitação ao primeiro delta decorreram 7.290 e 8.069 ms, incluindo transporte. Na conversa visível, primeiro texto no renderer aos 10.384 ms e quadro com resposta aos 10.408 ms. O trânsito IPC estimado foi de 2 ms. CPU do main de 968 ms no lote de 11.778 ms e atraso máximo do event loop de 103 ms. Uma execução não estabelece p95. Sem teste real de Claude ou Antigravity nesta rodada.

## D · Bloqueio de concorrência sem medição e após estouro

A fila aceitava a segunda vaga antes da primeira amostra privada válida e após observar consumo maior que o orçamento. Dois testes reproduziram a decisão incorreta. Agora é necessária uma medição válida e recente. Um pico observado acima do orçamento impede outra admissão até o fechamento do trabalho, inclusive após o consumo recuar. A proteção não interrompe um comando em andamento. Ela não prevê picos futuros nem limita comandos internos de providers. Reversão operacional para `OXESPACE_BUILD_ADMISSION=pilot` com `OXESPACE_SERIAL_BUILDS=1`.

Teste integrado com `e2e/build-admission.spec.ts` e `OXE_BENCH_BUILD_ADMISSION=1`. Em projetos temporários independentes, `OXE_BENCH_BUILD_SPLIT=1` usa alocações de 64 MiB. Alternativamente `OXE_BENCH_BUILD_TSC=1` executa o compilador TypeScript do checkout, quatro arquivos de 6 mil funções por projeto em sequência. Confere emissão de JS no build e ausência de JS na checagem de tipos. Um primeiro teste com apenas um arquivo terminou sem amostra privada válida e foi reprovado. Reservas de 256 MiB no ensaio de alocação e 512 MiB no compilador. O cenário de estouro usa intencionalmente 1 MiB no primeiro comando.

| Compilador | Tempo total ms | Pico privado conjunto amostrado MiB |
| --- | ---: | ---: |
| Livre | 8.388 | 292 |
| Em série | 13.557 | 194 |
| Adaptativo | 10.336 | 362 |
| Adaptativo com reserva excedida | 14.300 | 194 |

Um lote por modo, sem aquecimento descartado. O adaptativo foi 23,8% mais rápido que a série, porém o pico amostrado excedeu o livre. O monitor obteve de duas a três amostras privadas por trabalho. Não usar para dimensionar builds do repositório inteiro ou ativar o piloto por padrão.

## Validação

41 testes em cinco arquivos aprovados, incluindo perda do daemon Rust, admissão, fila, marcas e guard de encerramento. Build do main, verificação do bundle, checagem de tamanho, ESLint e TypeScript dirigidos aprovados. Os quatro casos do compilador e os quatro de alocação passaram. Na última rodada de alocação, o modo livre levou 8.485 ms com 196 MiB, a série 15.294 ms com 98 MiB, o adaptativo 10.173 ms com 195 MiB e o estouro 15.298 ms com 98 MiB. Pendentes testes integrais, qualificação da recuperação do Electron, rastreamento nativo do encerramento, oito horas, Linux e macOS e pacote final. Nenhum gate ou baseline foi alterado.
