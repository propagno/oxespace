# MCP, concorrência e OxeChat na candidata 1.6.29

Worktree `perf/admission-1629`, base `01c6fb5b652ab7f9dcdc8a23ca9dde249e6467f3`, 25/12/2026. Inclui o [diagnóstico nativo e a proteção de conversas](agent-roles-1629.md). Windows 11 x64, i7-11370H, 16 GB, Node 22.22.2, Electron 44.12.2. Build de produção local, daemon Rust em release da etapa anterior, perfis e bancos temporários. Nenhuma mudança na instalação, nas políticas persistentes do usuário ou na configuração do provedor.

## B2 · Servidores de ferramentas sem estado

O relay existente podia desativar a liberação por inatividade ao receber uma segunda consulta de catálogo. Além disso, uma mudança de esquema sem notificação podia deixar o cache anterior disponível na próxima conexão. Os dois testes novos de `tests/unit/lazy-mcp.test.ts` reproduziram as falhas antes da mudança.

O relay encaminha a consulta simples ao servidor ativo, acompanha o ID até a resposta e compara o retorno integral com a descoberta original. Uma resposta igual preserva a liberação por inatividade. Uma divergência invalida a descoberta e mantém o servidor conectado. Enquanto aguarda resposta, a liberação é adiada. A chamada real após repouso continua exigindo revalidação. A implementação em Node mantém uma única máquina de estados para o protocolo. Não há invocação dupla de ferramentas ou novo processo nativo.

O alcance é o piloto existente com seleção explícita em `lazyServers` e `statelessServers`. Os testes aceleram o timer de cinco minutos apenas no processo sintético, para 300 ms. Foram exercitados reinício sob demanda, chamada lenta, respostas em ordem diferente, mudança de catálogo, cancelamento e desconexão. Remover o servidor dos perfis experimentais e reiniciar em caso de incompatibilidade. O ensaio de leitura do Codex não passa por esse relay. Não presumir que um navegador, o Playwright ou um servidor com sessão possa ser rotulado como sem estado.

## C1 e C2 · Calibração e fila

Antes, a observação de memória dependia de um consumidor do monitor e não gravava a cobertura de cada job. Agora o processo principal reutiliza a mesma consulta e o cache do monitor. Um timer compartilhado dispara após 250 ms e aguarda dois segundos depois de cada coleta. Não há leituras simultâneas desse timer. Ele para quando fecha o último processo observado ou quando o aplicativo encerra.

A admissão usa apenas jobs elegíveis com orçamento explícito. A observação começa no lançamento e termina no fechamento dos canais. A reserva deixa de descontar memória de uma leitura anterior quando chega uma amostra parcial, em aquecimento ou sem o grupo. Amostras atrasadas não renovam a validade. O piloto calibrado exige duas verificações de capacidade para o mesmo job. Os controles anteriores de confirmação, diretório, autorização, expiração, cancelamento e rodízio continuam aplicáveis. O piloto mantém uma vaga. Shell interativo e comandos internos dos providers ficam fora desse escopo.

O diário local registra o ID de tarefa já anonimizado e escalares de admissão. Usar `frames` e `privateFrames` para avaliar a cobertura. `peakPrivateMiB` mede a árvore individual. `peakBatchMiB` só soma os jobs observados quando todos têm leitura válida no mesmo instante. Para o lote usar o máximo desse campo. Um job sem medição completa pode não ter pico. As leituras periódicas podem perder picos curtos e não representam toda a memória do computador.

### Experimento com o painel fechado

Em cada perfil, os scripts npm de build e typecheck iniciam processos Node que mantêm 64 MiB alocados por 6,5 s. Trata-se de carga controlada para validar o escalonamento, sem compilar o projeto nesses scripts. Orçamento sintético de 256 MiB por árvore, na mesma área de trabalho. Três pares sequenciais na ordem observação e depois piloto. Um worker, sem repetição automática após falha, um perfil por cenário.

| Par | Simultâneo em ms | Serial em ms | Pico simultâneo em MiB | Pico serial em MiB | Espera serial do segundo job em ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1 | 8.136 | 16.234 | 194 | 98 | 8.234 |
| 2 | 8.192 | 15.228 | 195 | 98 | 8.210 |
| 3 | 7.768 | 15.175 | 195 | 98 | 8.153 |

Medianas de 195 e 98 MiB, redução de 49,7% nos picos privados observados. O tempo mediano passou de 8.136 para 15.228 ms, aumento de 87,2%. Cobertura de 18/24 observações por job no modo simultâneo e 21/24 no piloto, incluindo o aquecimento no denominador. Cada um dos 12 jobs executou uma única vez. O orçamento de tempo de até 10% de piora foi excedido. A carga é de espera com memória residente, não representa o perfil de CPU de uma compilação.

**Decisão de ativação.** Manter os modos experimentais e o padrão anterior. Adiar a segunda vaga adaptativa até medir tarefas reais com cobertura suficiente por sistema e classe, pressão de memória e latência de chat simultânea. Para reverter, escoar os jobs e remover `OXESPACE_BUILD_ADMISSION`, `OXESPACE_SERIAL_BUILDS` e os orçamentos experimentais do ambiente de teste.

### Reprodução

Executar após o build, com `OXESPACE_PTY_HOST=rust-daemon`, `OXESPACE_RUST_PTY_DAEMON` apontando ao executável, `OXESPACE_REQUIRE_RUST_DAEMON=1`, `OXE_RUST_CHAT=resources` e `OXE_BENCH_BUILD_ADMISSION=1`. A fixture configura os modos e os orçamentos.

```sh
node node_modules/@playwright/test/cli.js test --config playwright.tools.config.ts --workers=1 --retries=0 --repeat-each=3 e2e/build-admission.spec.ts
```

## D1 e E1 · OxeChat

A sonda de carga agora guarda os marcos existentes de cada envio pelo ID numérico do ensaio e mede tempo de CPU do processo principal. No renderer observa a mensagem sintética do usuário, o primeiro IPC de texto e o próximo quadro contendo a resposta sintética completa. O marcador do quadro usa `requestAnimationFrame` com o documento visível, uma aproximação de apresentação. A sonda não altera destinos de streaming, não abre outras conversas para obter marcas e não envia conteúdo ou dados de conta para os artefatos.

### Replay local

`e2e/oxechat-stream-perf.spec.ts`, com `OXE_CHAT_BENCH=1`, `OXE_CHAT_RUNS=12` e `OXE_CHAT_REPORT=1`. Um aquecimento, 12 envios medidos, 25 fragmentos por resposta e 20 marcadores verificados. O provider é sintético. O renderer, o IPC e a digitação são reais. Com apenas 12 observações por envio o p95 coincide com o máximo.

| Trecho | p50 em ms | p95 em ms |
| --- | ---: | ---: |
| Enter até o balão | 12,1 | 26,2 |
| Primeiro IPC até quadro da resposta | 16,8 | 33,0 |
| Enter até quadro da resposta | 58,5 | 85,0 |
| Digitação durante o streaming | 12,2 | 22,6 |
| IPC até quadro de cada marcador, 240 observações | 19,8 | 24,7 |
| Intervalo entre quadros, 276 observações | 26,9 | 50,4 |

Os três limites locais iniciais do replay foram cumpridos. Houve intervalos de até 67,2 ms entre quadros. Esses intervalos dependem também do ritmo de chegada e do agendamento dos frames.

### Integração real

Mesmo comando e ambiente de [carga Codex](agent-roles-1629.md), com duas conversas novas, uma solicitação sintética somente leitura por conversa. Duas respostas exatas e uma conclusão por conversa. Tempos em ms desde o início de cada lançamento no main, exceto a última linha.

| Marco | Tentativa 1 | Tentativa 2 |
| --- | ---: | ---: |
| Persistência | 9,1 | 4,1 |
| Verificação | 284,0 | 243,0 |
| Resumo e base prontos | 545,3 | 627,7 |
| Adaptador conectado | 1.691,6 | 1.674,3 |
| Despacho | 1.693,5 | 1.689,1 |
| Do despacho ao primeiro delta | 6.890,5 | 6.244,4 |

A conexão já começa em paralelo com a preparação. Depois do marco de prontidão ainda decorreram 1.146,3 e 1.046,6 ms até a conexão. Medir criação do transporte, negociação e restauração de sessão separadamente antes de alterar o ciclo do provedor. Não somar intervalos sobrepostos. O tempo após o despacho inclui rede, serviço e transporte.

Na conversa exibida, o balão apareceu em 158,6 ms a partir do envio programático, acima da referência de 100 ms. O primeiro fragmento chegou ao renderer em 8.619,9 ms, com trânsito de IPC estimado em 1,46 ms. O quadro da resposta foi observado em 8.638,6 ms, 18,7 ms depois. A conversa em segundo plano não estava entre os destinos de streaming da janela. A validação nesse caso usa a resposta persistida. Não há amostra de tela para essa conversa.

O processo principal consumiu 844 ms de CPU no lote. Maior atraso do loop registrado de 63,9 ms. A primeira consulta nativa do monitor demorou 1.336 ms, as seguintes ficaram entre 39 e 97 ms. O tempo do RPC não equivale a bloqueio síncrono do Electron. Faltam controles com o coletor frio e quente e diferentes assinaturas de janela. A amostra não estabelece regressão nem melhoria de latência entre versões.

## Decisões e limites

- A contagem por função e os contadores de memória permanecem no daemon Rust já existente. Encaminhamento de MCP e agendamento são estados do processo que controla as chamadas. As medições não justificam mover esses estados para outro processo. A análise comparativa de novos candidatos Rust continua pendente.
- A próxima medição de latência deve separar a fábrica do adaptador, o lançamento do processo, a inicialização do protocolo e a criação de sessão. Repetir com o monitor aberto e fechado, em primeiro uso, aquecimento e retomada. Comparar uma mudança por vez com autorização e persistência preservadas. Um único lote com Codex não permite decidir por pré-aquecimento permanente, compartilhamento de sessão ou ativação de limites globais.
- Passaram 89 testes em dez suítes de admissão, diagnósticos, contratos e MCP. Mais 60 em nove suítes de streams, ordem de eventos, recuperação de sessão, destinos de IPC e lifecycle. Os adaptadores de Claude, Codex e Antigravity receberam streams sintéticos intercalados em grupos de até 16. Somente Codex teve validação externa. Sete testes do sumarizador passaram.
- Passaram build de produção com validação do bundle, checagem de tipos, ESLint dirigido e verificação de sintaxe dos dois arquivos CommonJS. O lint detectou uma atribuição redundante no teste de bancada. A correção removeu apenas a inicialização não utilizada e foi revalidada. A suíte completa e o lint do repositório inteiro não foram executados. Não houve mudança nos arquivos Rust da etapa anterior.
- Os agregados locais ficam em `dist/perf/01c6fb5b6/win32-x64/`. Para reproduzir a carga de conversas, usar `e2e/resource-live-load.spec.ts` com a autorização e o isolamento descritos na entrega anterior. Para o replay sintético, usar `playwright.tools.config.ts` e um worker. Evitar builds concorrentes durante cada série.
- Pendentes carga real de compilação por classe e tamanho de projeto, ciclo completo de repouso e retomada com prazo padrão, validação do Ubuntu com Claude e MCPs, macOS, teste prolongado e aplicativo empacotado. A rodada atual não repetiu a série de encerramento. Nenhum resultado representa autorização de publicação.
