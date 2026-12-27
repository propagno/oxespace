# Ciclo de vida dos agentes e tempo de conexão na candidata 1.6.29

Continuação de [admissão e MCP](admission-1629.md) na worktree `perf/admission-1629`, base `01c6fb5b652ab7f9dcdc8a23ca9dde249e6467f3`. Windows 11 x64, i7-11370H, 16 GB, Node 22.22.2, Electron 44.12.2 e Rust 1.88.0. Build local de produção e daemon em release. Perfis, projetos e bancos de teste isolados. O controle é a etapa anterior na mesma base. A instalação em uso ficou intacta.

## P0 · Objetos de processo no Windows

O registro do Electron excluía o PID ao receber a saída do agente. O mapa de grupos do daemon ainda retinha um `Arc<ProcessTreeGuard>` por grupo. Embora o relatório omitisse o grupo sem processos, o handle do Job Object ficava aberto. O coletor ainda consultava o sistema e podia começar uma busca a partir de um PID antigo.

A coleta existente em `native/oxe-pty-daemon/src/metrics.rs` agora reconhece o Job vazio. A consulta em `job.rs` valida o tamanho e as contagens em um buffer alinhado. Um erro, lista incompleta ou ausência de Job conserva o caminho de contingência. Com lista válida, somente membros atuais iniciam a busca. O daemon em `server.rs` descarta registros de agentes vazios após liberar o lock do coletor e somente se a identidade do guard continua igual. Não envia sinais para liberar um grupo vazio. O custo permanece na coleta já solicitada. Sem uma coleta posterior, o registro pode durar até o encerramento. PTYs e MCPs mantêm seus mecanismos próprios de remoção. A alteração não resolve registros Unix sem uma prova equivalente de propriedade.

Teste em processo isolado, dois agentes para aquecer e três lotes de 12 processos Node curtos, sequenciais, cadastrados no mesmo daemon por série. Uma leitura por lote depois da saída. Total de handles do processo medido com `Get-Process`. O limite do ensaio exige crescimento inferior ao tamanho de um lote.

| Daemon | Após aquecimento | +12 | +24 | +36 | Variação |
|---|---:|---:|---:|---:|---:|
| Controle | 291 | 302 | 316 | 326 | +35 |
| Candidata, primeira série | 300 | 301 | 301 | 303 | +3 |
| Candidata, repetição | 287 | 287 | 287 | 287 | 0 |

O controle reprovou o limite. O contador inclui outros handles do daemon e flutua. Não há conversão direta desses valores em MiB. O primeiro ensaio de sobrevivência falhou nos dois binários porque o Node encerrava o filho na saída do pai. Com filho independente de vida limitada, o teste verifica a sobrevivência antes e depois de cada leitura, sua presença no grupo e o desaparecimento após o fim natural. A suíte final passou nos 12 casos. Na rotatividade de processos, 40 quadros sem contadores incompletos ou descendentes com início anterior ao pai.

## P0 · MCP

O teste do relay em `tests/unit/lazy-mcp.test.ts` usou um servidor de teste sem estado e prazo de produção. Dez chamadas simples a `tools/list` espaçadas por 28 s. O backend encerrou em 300,18 s e a primeira chamada de ferramenta após a retomada respondeu em 63,8 ms, com uma única nova inicialização. Em teste separado, dez retomadas com prazo acelerado produziram exatamente dez chamadas e fecharam os servidores. A economia em clientes reais e o custo sob ativação simultânea ainda precisam de qualificação. A seleção continua explícita por servidor elegível.

## P1 · Conexão e monitor

Em `chat-timing.ts` e no caminho do orquestrador, as marcas de conexão são correlacionadas com o lançamento somente quando há um assinante de diagnóstico. A conexão e o envio compartilham o observador porque o Claude pode iniciar o transporte no envio. Os observadores de conversas concorrentes são isolados e eventos posteriores ao estado terminal não prolongam a série. O canal local registra etapas e tempos sem mensagens, credenciais ou identificadores reais. O retorno síncrono de `spawn` faz parte da fábrica e não indica prontidão. A validação de conta já compartilha verificações compatíveis em andamento. Não foram alteradas autorização, sessão, persistência ou políticas de acesso.

No primeiro lote real com instrumentação e o daemon anterior, duas conversas novas Codex em modo somente leitura tiveram 1.134–1.173 ms até a marca de verificação, fábrica de 49–56 ms, retorno de spawn em 11–15 ms, inicialização do protocolo em 363–381 ms e mais 516–593 ms até a confirmação da sessão. O tempo local até a solicitação foi de 2.175–2.238 ms. Entre a solicitação e o primeiro delta decorreram 7.205–7.796 ms, incluindo transporte, provedor e processamento local. As etapas podem se sobrepor. A janela ativa exibiu o prompt em 257 ms e o primeiro quadro da resposta 19,7 ms após a chegada do fragmento ao renderer.

Em cinco daemons novos por série, com um cliente Node já conectado, uma consulta inicial e seis seguintes espaçadas por 250 ms, o teste verifica que o PID do cliente e do daemon aparecem em todas as respostas. Prontidão inclui o intervalo de tentativas de conexão do cliente. Tempos em ms.

| Série | Prontidão p50 | Primeira consulta p50 (faixa) | Seguintes p50 (n=30) |
|---|---:|---:|---:|
| Controle | 97,2 | 21,0 (14,1–56,8) | 14,9 |
| Candidata | 92,3 | 24,1 (13,2–61,4) | 21,1 |
| Candidata, repetição | 97,2 | 31,6 (16,5–73,8) | 24,5 |

As medianas de consulta subiram nas séries posteriores. A carga externa variou e o ensaio sem grupos de agentes não executa o descarte de Jobs. Resultado inconclusivo para regressão ou ganho do monitor. Não explica isoladamente os 778 ms do primeiro RPC sob carga integrada. Repetir com ordem alternada e hardware reservado antes de promover qualquer alteração de frequência.

A rodada seguinte alternou controle, candidata, candidata e controle, cinco daemons por bloco. Sem grupos de agentes, por binário houve dez amostras iniciais e 60 seguintes. A prontidão mediana foi 95,5 e 98,4 ms, respectivamente. A primeira consulta teve mediana de 38,6 e 29,0 ms. As seguintes tiveram mediana de 27,5 e 22,5 ms e p95 de 69,1 e 31,3 ms, pelo método do posto mais próximo. A ordem de desempenho se inverteu em relação às primeiras séries, sem sustentar uma conclusão causal.

### Electron com o daemon candidato

Três execuções independentes com 16 shells criados e 16 PIDs confirmados. A saída do processo ocorreu em 1.186, 954 e 1.119 ms. Encerramento dos canais após a saída em 39, 51 e 45 ms. O daemon confirmou cada pedido. Código de saída zero e nenhum sobrevivente entre o dono do PTY e os 16 shells em cada rodada. O limite de 2 s foi preservado. Restam outras modalidades de saída e repetição prolongada.

O ensaio de conversas executou primeiro a carga normal e depois uma leitura explícita do monitor antes dos envios. Cada lote teve duas conversas simultâneas novas com Codex e uma única janela ativa. As quatro mensagens tiveram exatamente uma resposta e uma conclusão bem-sucedida cada. As marcas de fábrica, processo e protocolo apareceram na ordem esperada em cada conversa.

| Medição em ms | Normal | Com leitura prévia |
|---|---:|---:|
| Leitura anterior ao lote | — | 180 |
| Primeira consulta nativa registrada durante o lote | 2.754 | 593 |
| Verificação desde o início local | 220–267 | 96–143 |
| Git e checkpoint desde o início local | 1.111–1.173 | 516–526 |
| Inicialização do protocolo | 852–908 | 438–474 |
| Confirmação de sessão após inicialização | 1.351–1.417 | 592–696 |
| Início local até requisição | 2.590–2.632 | 1.254–1.336 |
| Requisição até primeiro delta | 8.502–8.633 | 7.079–8.176 |
| CPU do processo principal por lote | 1.187 | 719 |
| Maior intervalo do loop observado, resolução de 20 ms | 110 | 90 |
| Primeiro quadro do prompt visível | 197 | 171 |
| Primeiro fragmento no renderer até quadro da resposta | 28,5 | 24,9 |

A consulta prévia pode atingir o cache compartilhado de 1.500 ms. O envio é programático e somente uma conversa é exibida. A primeira consulta durante o lote pode ocorrer em instantes distintos. O tempo de espera do RPC não mede bloqueio síncrono. Git, protocolo e tempo até o delta também variaram. Um lote por condição em ordem fixa não comprova que a leitura antecipada reduz a latência. Não ativar pré-aquecimento permanente. O prompt continuou acima de 100 ms nos dois lotes. A próxima comparação deve controlar a ordem, medir o tempo na fila do daemon e instrumentar a confirmação visual no fluxo do teclado.

### Verificações

Passaram 153 testes Rust em release com uma thread, Clippy com avisos como erros, rustfmt dirigido, 68 testes de transporte e providers, 90 de MCP, diagnósticos e admissão, mais o ciclo real de repouso separado, 12 integrações com daemon, contratos MCP, verificação de módulos Electron ABI 149, tamanho de arquivos, ESLint dirigido, typecheck principal e E2E e build de produção com validação de bundle. O build inicial usou o daemon da etapa anterior. A etapa nativa posterior usou o binário release recompilado por Cargo, selecionado explicitamente nas integrações e nos ensaios finais. O teste manual isolado de ConPTY ficou fora desta rodada.

## P2 · Candidatos Rust

- `npm run build:chat-node` e `npm run bench:chat-node` passaram. Três aberturas do Electron, seis aquecimentos e 60 medições por combinação de carga e modo em ordem rotativa. Todos os resultados e as 330 chamadas Node-API por abertura foram conferidos. Nos 32 pares de texto ASCII de 500 linhas, p50 de 1,132–1,289 ms em TypeScript e 0,245–0,260 ms no seletor automático. P95 de 1,563–2,032 e 0,451–0,679 ms. A primeira carga do addon custou 67,684 ms na cópia nova e 1,286 e 1,426 ms nas duas reaberturas. Em texto esparso na última série, 0,034 ms local e 0,302 ms forçando Rust. Unicode ficou em 1,535 e 2,040 ms. Manter `checkpoint-auto` opcional até medir o custo do turno completo. Não forçar a fronteira Node-API para todos os arquivos.
- `cargo test --manifest-path native/Cargo.toml -p oxe-pty-daemon --release --locked history_bench -- --ignored --nocapture` passou. Vinte iterações de cinco mil linhas sem correspondência em 239,6 ms totais. O teste inclui cópia da entrada, sem custo de RPC ou controle TypeScript. Não decide a migração de históricos. Adiar mudança do streaming até separar custos de parsing e apresentação.

## Reprodução e decisão operacional

- Testes de 25–26/12/2026 em série, um worker para Vitest e Playwright, no máximo dois jobs no Cargo. Arquivos locais sanitizados em `dist/perf/01c6fb5b6/win32-x64`. Os logs de validação ficam em `dist` e os executáveis de bancada ficam fora dos patches.
- Para medir o ciclo real, executar `tests/unit/lazy-mcp.test.ts` com Vitest, `OXE_MCP_REAL_IDLE=1` e filtro `real idle interval`. Usar o relay só nos perfis habilitados para descoberta e servidores explicitamente sem estado.
- Compilar o pacote `oxe-pty-daemon` com Cargo em release e lockfile. Definir `OXESPACE_RUST_PTY_DAEMON` com o caminho absoluto do binário e `OXESPACE_REQUIRE_RUST_DAEMON=1`. Para reproduzir a suíte nativa no Windows, executar Vitest com `tests/integration/native-attribution.test.ts`, `--maxWorkers=1 --reporter=verbose --silent=false` e definir `OXE_BENCH_JOB_HANDLES`, `OXE_BENCH_RESOURCE_COLD`, `OXE_BENCH_RESOURCE_CHURN`, `OXE_BENCH_AGENT_ROLES` e `OXESPACE_AGENT_ROLES` como `1`. Usar o filtro `isolates daemon readiness` para a comparação de consultas.
- Com o build local do Electron, `OXESPACE_PTY_HOST=rust-daemon`, `playwright.tools.config.ts`, um worker e zero retries, executar `e2e/quit-many-shells.spec.ts` com filtro `sair com 16 shells criados`, `OXE_BENCH_QUIT_16=1` e `OXE_QUIT_REQUIRE_DAEMON_REPLY=1`. Para o teste de conta autorizada em perfil isolado, executar `e2e/resource-live-load.spec.ts` com `OXE_RESOURCE_LOAD=codex`, `OXE_RESOURCE_COUNT=2`, `OXE_RUST_CHAT=resources` e `OXESPACE_AGENT_ROLES=1`. No segundo lote incluir `OXE_RESOURCE_PRIME=1`. A leitura prévia existe somente na automação.
- A correção de retenção é integrada à coleta do daemon candidato no Windows. Não altera o protocolo nem o banco. Se houver perda de atribuição de grupos ativos, regressão de encerramento ou falha na coleta, retirar a mudança conjunta em `job.rs`, `metrics.rs` e `server.rs` e recompilar. Os diagnósticos de lançamento são locais e não exigem monitor permanente. A serialização de builds segue opcional conforme a etapa anterior.
- Permanecem em aberto a qualificação em hardware reservado, 8 horas de carga, Linux, macOS, clientes MCP externos, contas reais dos demais providers, pacote assinado, atualização e recuperação forçada desta combinação. Não foram executados o lint global nem toda a suíte Electron. Sem merge, publicação ou mudança da instalação.
