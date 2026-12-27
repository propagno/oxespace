# Desempenho do OxeChat e encerramento em 1.6.29

26/12/2026 · `perf/admission-1629` · base `01c6fb5b6` · complemento de [qualificação](qualification-1629.md) e [admissão](admission-1629.md).

**Bloqueado para promoção.** O limite de 2.000 ms falhou em dois dos três fechamentos medidos. A confirmação do daemon tem prazo próprio de 800 ms. Não aumentar nenhum dos prazos. Sem mudança na instalação, nas políticas dos providers ou no protocolo Rust.

Windows 11 x64, i7-11370H, 16 GB, Node 22.22.2, Electron 44.12.2. Máquina compartilhada com outros trabalhos, perfis temporários, um worker, sem retries. Main de produção recompilado, preload e renderer do build anterior da mesma candidata. Daemon Rust release da cópia de qualificação em `resources/bin`. Os ensaios usam Playwright com inspetor. O artefato externo `dist/waves-1629-evidence.json` conserva amostras sem caminhos, PIDs ou conversas.

## A · Encerramento

| 16 shells em dois espaços | Último shell | Resposta RPC | Saída daemon | Saída Browser | Evento do lançador | Sobreviventes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Criação, observador antecipado | n/d | timeout em 801 | n/d | 2.683 | 2.720 | 0/17 |
| Criação, observador completo | 694 | 752 | 945 | 1.562 | 1.589 | 0/17 |
| Restauração, observador completo | 422 | 699 | 967 | 2.801 | 2.927 | 0/17 |

Valores em ms. RPC a partir da solicitação do main, demais tempos a partir da ação de fechar a janela. Os dois observadores têm custos diferentes. O antecipado não capturou handles do daemon e dos shells. O completo acrescentou 271 e 193 ms antes de fechar. Memória livre na ação em MiB de 3.441, 5.010 e 4.539, respectivamente. Três amostras não permitem atribuir causalidade à carga.

Na restauração, a liberação Rust levou 696 ms e o último shell saiu 545 ms antes do daemon. Entre a saída do daemon e a do Browser passaram mais **1.834 ms**, contra 617 ms na criação instrumentada. Utility e GPU terminaram em 2.288 e 2.635 ms. As mensagens do inspetor não medem quanto ele demorou a desconectar. O evento de saída do lançador precedeu em 51, 49 e 68 ms o fechamento dos pipes. Os canais não explicam o atraso anterior à saída. O primeiro timeout não contém tempos internos do Rust.

O teste agora calcula os intervalos usando apenas timestamps de saída do Windows, com nulo quando a observação não permite o cálculo. Os intervalos da tabela foram reconstituídos dos registros originais. A nova função foi verificada com a amostra de restauração. O guard de 15 s do Playwright agora reporta a falha antes das sondagens Windows, limita as consultas em paralelo e o taskkill a 2 s por processo auxiliar, confere se o lançador ainda está vivo e mantém a falha em caso de limpeza forçada. Esse guard é separado do orçamento de 2 s do produto.

Reproduzir com `e2e/quit-many-shells.spec.ts` e `playwright.tools.config.ts`, uma falha máxima por execução, `OXE_BENCH_QUIT_16=1`, `OXE_QUIT_SOURCE=window`, `OXE_QUIT_REQUIRE_DAEMON_REPLY=1`, `OXESPACE_PTY_HOST=rust-daemon` e `OXESPACE_RUST_PTY_DAEMON` apontando ao binário da candidata. Usar `OXE_QUIT_WIN_TIMES=early` e depois `1` em diagnóstico separado. O primeiro ensaio interrompeu antes de restaurar. Próximo controle em hardware reservado com a mesma topologia 12+4, com e sem inspetor, verificando 16 PIDs ativos antes do fechamento. Medir finalização do Chromium e liberação ConPTY separadamente. A grade 4×4 da qualificação anterior tem outra carga.

## B · Processos ociosos

`OXESPACE_IDLE_PRESSURE=1` permite antecipar uma suspensão por varredura após duas leituras de pouca memória espaçadas de 45 a 90 s. Limiar de 10% da RAM limitado a 1.536 MiB. A política prioriza a sessão elegível mais antiga após cinco minutos ociosos. Preserva TTL explícito, inclusive desativado, identidade de retomada e bloqueios de trabalho em andamento. Reversão removendo a variável. Não encerra servidores MCP arbitrários.

Teste curto com `OXE_PROCESS_CYCLES=smoke` em `tests/integration/thread-process-cycles.test.ts` aprovado em três ciclos, dois adaptadores simulados com processos reais e relógio de ociosidade adiantado. Verifica retomada, histórico, confirmações e saída dos filhos. O ensaio longo agora acompanha a varredura automática sem forçar uma segunda. Faltam oito horas contínuas e medição de economia com providers e MCPs reais.

## D · Admissão de comandos

| Modo | Tempo total em ms | Pico conjunto amostrado em MiB |
| --- | ---: | ---: |
| Livre com observação | 8.857 | 195 |
| Fila em série | 16.204 | 98 |
| Adaptativo | 8.440 | 195 |

Um ensaio por modo com `e2e/build-admission.spec.ts`, `OXE_BENCH_BUILD_ADMISSION=1`, `OXE_BENCH_BUILD_SPLIT=1`, dois projetos independentes e dois trabalhos npm sintéticos de 64 MiB por 6,5 s. Reservas de 256 MiB. A fila adaptativa recuperou 7.764 ms frente à série e igualou o pico livre observado. A amostragem pode perder picos. Não há evidência de economia frente à execução livre.

Piloto opcional para comandos finitos reconhecidos de `/bg`. Exige `OXESPACE_SERIAL_BUILDS=1`, `OXESPACE_BUILD_ADMISSION=adaptive` e calibração por classe em `OXESPACE_BUILD_BUDGET_MIB`, `OXESPACE_TYPECHECK_BUDGET_MIB` ou `OXESPACE_TEST_BUDGET_MIB`. Até dois trabalhos com quatro ou mais CPUs lógicas disponíveis, dois controles favoráveis e raízes canônicas independentes. Reserva até o fechamento do filho. Sem liberação paralela para a mesma raiz, alias, subpasta ou medição vencida. Não intercepta comandos internos dos providers. Para voltar à série, usar `pilot`. Restaurar as variáveis anteriores para sair do piloto.

## E · Preparação do primeiro turno

O resumo de projeto reutiliza o status Git da preparação quando os arquivos novos estão diretamente na raiz. Mantém leitura separada se a contagem puder mudar por agrupamento de diretórios, em subpastas com mudanças ou com saída grande. O checkpoint mantém os caminhos originais. Reverter o ajuste em `thread-git-status.ts` restaura a seleção anterior.

`OXE_BENCH_BRIEF_ROOT=1` em `tests/integration/project-brief.test.ts`, 301 alterações na raiz, um aquecimento e 12 pares alternados, texto idêntico. Medianas de **115,7 para 56,7 ms** (−51,0%), diferença mediana pareada de −59,2 ms. Equivalência de resumo verificada para Claude, Codex e Antigravity. O ensaio não mede rede, geração ou primeiro conteúdo visível.

## Validação e pendências

- Suíte dirigida com 90 aprovações e quatro casos ignorados. Reexecução focada de 16 testes com sobreposição. Mais 23 testes de marcas e prazos de encerramento na revisão final, incluindo os dois casos de limpeza Windows.
- ESLint e TypeScript estrito direcionados, tamanho de arquivos, build do main e verificação do bundle aprovados. Três modos de admissão E2E aprovados. O teste de encerramento permanece reprovado.
- Para repetir os testes de serviço usar `npm run test:electron -- --maxWorkers=1 --retry=0` seguido dos arquivos indicados. Manter perfis temporários, atualização desabilitada e um único ensaio pesado por vez.
- Pendentes validação integral do repositório sobre a base de integração, pacote final, matriz de plataformas, recuperação forçada, ensaio prolongado e providers reais. Manter as políticas opcionais até validar sob carga calibrada. Sem nova migração de domínio para Rust nesta rodada.
