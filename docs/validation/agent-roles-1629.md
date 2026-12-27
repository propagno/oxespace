# Diagnóstico de processos de agentes após a 1.6.29

Base `f27bf3ae65b00706357b91f1f6d4295f1553a4dd` em 25/12/2026. Windows 11 x64, i7-11370H e 16 GB. O pacote cumulativo inclui a [otimização do encerramento e o coletor de repouso](performance-pos-1628.md) da 1.6.28. A versão instalada continuou em 1.6.28. Nenhuma alteração no perfil de trabalho.

## Recuperação com a candidata anterior

`e2e/packaged-recovery.spec.ts` passou na cópia isolada da 1.6.28 com o daemon candidato. O teste verifica o PID do processo principal e o perfil temporário antes de forçar o encerramento. Um envio sintético e uma ferramenta em andamento ficaram com estado incerto após reabrir. Uma segunda reabertura preservou os registros sem reenviar a operação ou duplicar o evento. A ponte nativa de checkpoints respondeu no pacote. O ensaio não simula a retomada de uma operação remota real nem um crash em meio a uma escrita parcial.

## Decisão B1

Um grupo de agente podia incluir o processo do provedor, um interpretador, servidores e outras ferramentas. Somar o grupo e os servidores em separado inflaria o consumo. A decomposição opcional mantém os donos definidos pelo monitor, inclusive quando há um job ou um MCP já registrado dentro da árvore. Cada PID participa uma vez no total. As categorias detalham o grupo, sem criar novos alvos de encerramento.

- **Rust.** `OXESPACE_AGENT_ROLES=1` no ambiente de inicialização do daemon habilita sugestões de função em consultas com raízes explícitas. Somente grupos registrados como agentes com raiz presente e solicitada são elegíveis. A primeira classificação usa o inventário já obtido. Para até 64 processos Node por amostra, uma consulta temporária de argumentos via sysinfo procura o arquivo de entrada em posição fixa. Confere PID, processo pai, início em segundos e nome do executável antes de aceitar a indicação. A leitura fica fora do lock do coletor. Apenas o enum opcional `agentRole` cruza a fronteira nativa.
- **Electron.** O agrupador aceita uma lista fechada, agrega custos em `agentRoles` e descarta uma decomposição parcial. Mantém contadores indisponíveis ausentes. Uma versão anterior do daemon continua funcionando. Na falta de cobertura o relatório retorna `byRole: null`. Medir `covered` sobre `agentFrames` antes de comparar as séries. Um processo identificado como Node genérico continua sem identificação de servidor.
- **Alcance.** Os padrões de entrada reconhecem o bridge e relay do OXESpace, Playwright, Azure DevOps e TypeScript. Um caminho compatível indica uma possibilidade, sem autenticar o executável. Outros lançadores, wrappers, scripts renomeados, processos sem acesso e argumentos em posições diferentes podem ficar sem classificação específica. A origem do processo e a identidade em segundos têm precisão limitada. As sugestões não são usadas para autorização, suspensão, controle de concorrência ou decisão de encerrar um PID.
- **Ativação.** Requer um daemon novo no perfil isolado, com a variável explícita e a rota de recursos nativa. Para reverter, iniciar novamente sem essa variável. Não há migração de banco nem configuração persistente. Nenhum rótulo novo é exibido no painel nesta rodada.

## Reprodução

Para o teste de integração, apontar `OXESPACE_RUST_PTY_DAEMON` ao daemon em out/native. Definir `OXESPACE_REQUIRE_RUST_DAEMON=1` e `OXE_BENCH_AGENT_ROLES=1`. A fixture cria um processo Node com nome de entrada sintético em uma pasta temporária. O teste consulta o PID antes do registro e depois dele com e sem escopo, e verifica que argumentos e caminhos não são devolvidos.

```sh
node scripts/build-rust-daemon.mjs
node node_modules/vitest/vitest.mjs run tests/integration/native-attribution.test.ts --maxWorkers=1
node --test scripts/summarize-resource-load.test.mjs
```

## Custo da identificação no Windows

A identificação de um script Node requer uma consulta ao sistema. No diagnóstico experimental reutilizamos somente a categoria, com chave formada por PID, PID pai e início informado pelo sistema. A validade é de 30 segundos desde a leitura, sem prorrogação. O cache do daemon contém no máximo 64 entradas. Uma ausência na amostragem de escopo remove a entrada. Não reutilizar o segundo de criação. Nomes que continuam genéricos e classificações heurísticas não sustentam decisões de suspensão.

Medições exploratórias com a mesma fixture, uma árvore sintética, um processo Node e seu console, mesma máquina e perfil release. Cinco pares de novas instâncias em ordem alternada. Aguardar 1,1 s e aquecer uma leitura para evitar o segundo de nascimento. Cronometrar 12 consultas ao daemon por instância, com o diagnóstico ligado nos dois lados. A medida inclui IPC e a coleta. Medianas por instância em ms

| Par | Consulta direta | Reutilização |
| --- | ---: | ---: |
| 1 | 35,80 | 17,31 |
| 2 | 22,48 | 21,62 |
| 3 | 21,96 | 12,61 |
| 4 | 24,12 | 20,85 |
| 5 | 24,80 | 13,14 |

A mediana das diferenças pareadas foi de 9,35 ms. 120 leituras no total. Esse resultado mede apenas o diagnóstico experimental aquecido. Não demonstra mudança no tempo de resposta do provedor nem economia no caminho padrão, com diagnóstico desligado. O ensaio precede o acréscimo das categorias de gerenciadores de pacotes e hosts de console.

- Direto, SHA-256 `034CF0344762A664602961D8663F0A7E1BEB85FF6D86AB8BB6239A2562BFCFDF`
- Cache, SHA-256 `B6576AA29325DF75A4D2B1875064F896D1EEF2655E7A522EDCF86202193F7DE2`

### Integração com a conta Codex

Repositórios sintéticos em perfis descartáveis. Cada ensaio faz uma solicitação somente leitura por conversa, com duas conversas e zero tentativas automáticas. Para reproduzir, compilar main, preload e renderer com `npm run build`, apontar a variável do daemon para a compilação avaliada, habilitar `OXESPACE_AGENT_ROLES=1`, `OXE_RUST_CHAT=resources`, `OXESPACE_PTY_HOST=rust-daemon`, `OXE_RESOURCE_LOAD=codex` e `OXE_RESOURCE_COUNT=2`. A conta requer autorização. Nunca publicar transcrições ou dados do perfil.

```sh
node node_modules/@playwright/test/cli.js test --config playwright.tools.config.ts e2e/resource-live-load.spec.ts --grep "live load codex" --workers=1 --retries=0
node scripts/summarize-resource-load.mjs caminho/da-saida.log
```

Primeiro ensaio com cache e antes de distinguir hosts de console e gerenciadores de pacotes. As duas respostas foram aceitas e concluídas. Cinco amostras úteis de seis, todas as cinco com memória privada e decomposição completa. A amostra parcial inicial foi excluída. A última amostra registrou 28 processos. Dentro das duas árvores houve quatro bridges do OXESpace com 39,9 MiB, dois processos Playwright com 116,8 MiB, dois processos Node genéricos com 97,4 MiB, dois provedores com 96,3 MiB, quatro shells com 12,6 MiB e oito processos sem identificação com 6,4 MiB. Pico privado simultâneo de 1.134,1 MiB no conjunto, incluindo o aplicativo, com 602,7 MiB nos provedores naquele momento. O pico de 36 PIDs ocorreu em outro instante.

Segundo ensaio antes da correção da suspensão, com a classificação expandida. SHA-256 do daemon `9C055162D4A47A4B6023FCBCC7D0618205EB28316F220B54A81196E318CED21B`. Duas respostas únicas corretas. Sete amostras úteis das oito, com memória privada e decomposição nas sete. Pico total de 653,6 MiB, mediana de 585,8 MiB e máximo de 35 PIDs. A última amostra simultânea teve 24 PIDs e 545,5 MiB no conjunto. Desses, 18 processos pertenciam às duas árvores de agentes.

| Categoria sugerida no último instante | PIDs | MiB privados |
| --- | ---: | ---: |
| Provedores | 2 | 110,6 |
| Gerenciadores de pacotes | 2 | 64,8 |
| Bridge MCP do OXESpace | 4 | 36,3 |
| Hosts de console | 8 | 6,4 |
| Shells | 2 | 6,1 |

Até quatro processos em trânsito permaneceram desconhecidos em outras amostras. O segundo ensaio não confirmou o mesmo conjunto de servidores do primeiro. A diferença entre picos não prova economia de RAM. O custo medido de dois gerenciadores no último instante foi maior que o de oito consoles. Investigar a duração dos lançadores e a descoberta dos servidores por conta e configuração, sem assumir que dois clientes podem compartilhar uma sessão.

O preparo local medido pelo main foi de 2.299 e 2.193 ms. As medidas `firstDeltaMs` do despacho até o primeiro delta no main foram de 8.112 e 9.933 ms. Em uma conversa o observador `onStream` do renderer não capturou um primeiro fragmento, apesar da resposta final persistida. Não calcular latência até o primeiro quadro a partir dessas séries. A primeira chamada ao monitor levou 1.315 ms no main, as seguintes ficaram entre 27 e 104 ms. Máximo de atraso do loop de 105 ms. Investigar o custo frio com e sem monitor e sem a classificação antes de atribuir o atraso a um componente.

## B2 · Suspensão de conversas e reutilização de PID

Na base, `thread-runtime.ts` marcava o processo como ocioso com base no estado do turno. O bootstrap liga o temporizador de `AgentIdleReaper` e o orquestrador também dispara `suspendIdle`. Só o orquestrador conhece as proteções de fila, tarefas, aprovações, concessões de sessão e o prazo escolhido para a conversa. O caminho genérico podia chamar diretamente `stop` no transporte. Um segundo erro ocorria após aguardar a suspensão de um agente. O registro de um processo recém-criado com o mesmo PID podia ser removido e os callbacks antigos dos próximos candidatos ainda podiam ser chamados.

Dois testes falharam antes da correção. O primeiro registrou uma chamada indevida a `stop`. O segundo perdeu dois registros substitutos. A implementação usa o registro já existente no Electron. Os transportes criados pelo adaptador principal de conversas declaram `idleOwner: 'thread'`. A varredura geral os trata como protegidos. Ela verifica a identidade do registro antes e depois de aguardar e preserva substitutos. A proteção é explícita porque uma conversa lateral também pode portar o identificador da thread. O restante dos processos mantém a política anterior. Ações manuais de hibernação e encerramento não foram alteradas.

O prazo padrão da conversa permanece em 15 minutos. O usuário que desativa a suspensão ou escolhe um prazo maior pode observar memória retida por mais tempo, conforme configurado. A correção não reduz o pico de processos em trabalho. Não há mudança persistente ou de protocolo nesta parte. Para rollback, reverter em conjunto as mudanças de transporte, registro, runtime e varredura geral. Essa reversão reabre a disputa.

### Prova com políticas em conflito

Repetir o comando de carga Codex acima com `OXE_RESOURCE_IDLE_WINDOW=owner-control`. O teste verifica os diretórios temporários antes de configurar a suspensão do chat em zero e o limite geral de inatividade em um minuto pelo IPC. A janela dura dois minutos, com consultas a cada cinco segundos. Ao final exige processos das duas conversas, nenhuma suspensão e uma varredura explícita sem remoções. O registro também deve indicar ociosidade acima do limite geral para cada conversa.

O ensaio da candidata integrada com duas conversas Codex passou. As duas respostas chegaram uma vez. Durante a carga houve seis amostras úteis com memória privada e decomposição de agentes em todas. Pico privado de 822,8 MiB, mediana de 557,7 MiB e até 30 PIDs no conjunto. Na preparação local, 2.351 e 2.454 ms. Do despacho ao primeiro delta observado no main, 7.323 e 7.991 ms. Novamente uma conversa não produziu uma marca de primeiro fragmento no observador do renderer. A primeira chamada ao monitor levou 765 ms no main. A amostra pequena não estabelece percentis representativos de latência.

As 23 amostras de repouso válidas mantiveram 28 processos, de 517,9 a 649,3 MiB privados no conjunto. Nenhuma conversa suspensa. A última amostra teve 531,0 MiB. Dentro dos grupos dos dois agentes, os 22 processos se distribuíram assim

| Identificação sugerida | PIDs | MiB privados |
| --- | ---: | ---: |
| Provedores | 2 | 89,8 |
| MCP Playwright | 2 | 85,3 |
| Gerenciadores de pacotes | 2 | 63,5 |
| MCP OXESpace | 4 | 36,0 |
| Shells | 4 | 12,3 |
| Hosts de console | 8 | 6,4 |

A varredura final confirmou os dois registros ociosos além de um minuto, sem encerrá-los. Esse resultado qualifica a proteção da sessão para o cenário de conflito. Não comprova economia com a suspensão ativada nem reproduz o perfil de trabalho do Ubuntu.

## Encerramento no build local da 1.6.29 com as alterações

Mesmos limites da [série anterior](performance-pos-1628.md). Usar o build local, sem selecionar o executável instalado. Executar `e2e/quit-many-shells.spec.ts` com o daemon recompilado, `OXE_QUIT_LADDER=1`, `OXE_QUIT_REQUIRE_DAEMON_REPLY=1`, `OXE_BENCH_QUIT_16=1`, um trabalhador e nenhuma repetição automática. Tempos em ms.

| Cenário | Saída | Resposta do daemon | Desconexão | Canais após saída |
| --- | ---: | ---: | ---: | ---: |
| Sem shells, monitor aberto | 455 | 5 | 7 | 36 |
| 1 shell | 572 | 167 | 169 | 41 |
| 4 shells | 765 | 206 | 214 | 50 |
| 8 shells | 852 | 442 | 462 | 37 |
| 16 shells na progressão | 1.362 | 525 | 530 | 44 |
| 16 criados na sessão | 913 | 450 | 468 | 41 |
| 16 restaurados | 738 | 412 | 422 | 35 |

Sete aprovações, todas com confirmação do daemon, código de saída zero e nenhum sobrevivente observado. A criação e a restauração exigiram 16 PIDs vivos antes de fechar. Essa série da candidata 1.6.29 tem um único par de criação e restauração. O caso imediato, a repetição dos dez pares e o instalador final ainda exigem qualificação própria.

## Validação e limites

- Clippy com `--locked --all-targets --no-deps` terminou com três avisos em `oxed-protocol/src/codec.rs` e `oxed-protocol/src/rle_lz.rs`, ambos inalterados. O limite de tamanho passou em 3.739 arquivos sem atualizar a referência.
- Windows 11 x64, Node 22.22.2, Rust 1.88, Electron 44.12.2, ABI 149. Testes Rust com dois jobs de compilação, um thread de teste, sem informação de depuração. Daemon em release nos testes com o aplicativo. `cargo test --locked --manifest-path native/Cargo.toml -p oxe-pty-daemon -p oxed-protocol -- --test-threads=1` teve 153 testes do daemon e 30 de protocolo aprovados. Os dois benchmarks manuais de histórico e ConPTY ficaram de fora.
- Cinco testes de integração do daemon, incluindo os controles ligado e desligado e a criação rápida de processos com `OXE_BENCH_RESOURCE_CHURN=1`. Foram 41 amostras, zero contadores incompletos e zero descendentes anteriores ao pai. Sete testes do sumarizador Node aprovados.
- Após as correções de suspensão, `npm run test:electron -- --maxWorkers=1` com a seleção registrada em `dist/reaper-green.log` teve 121 testes aprovados em 23 suítes. Inclui OXE-450, proteção da sessão, transporte, MCP, recuperação, filas e monitor. As verificações de tipos, build de produção, orçamentos de bundle e ABI passaram. ESLint nos arquivos modificados e os cinco testes da janela de observação passaram após incluir o cenário de conflito. O lint e as suítes de testes do repositório inteiro não foram executados.
- Formatação Rust aprovada nos arquivos alterados com `rustfmt --edition 2021 --config skip_children=true --check`. A formatação do crate completo continua falhando em quatro arquivos sem alterações desta frente, `rpc_remote.rs`, `rpc_wave2.rs`, `rpc_wave3.rs` e `rpc_wave4.rs`. Nenhuma mudança de baseline.
- Artefatos de bancada locais em `dist/perf/f27bf3ae6/win32-x64/`. Os agregados não incluem prompts, respostas nem linhas de comando. Os patches não incluem logs ou executáveis.
- A série de encerramento da base 1.6.28, incluindo os 16 shells, e a recuperação no pacote anterior precisam de requalificação na candidata final. Pendentes o ensaio com prazo padrão e retomada real, carga prolongada, Ubuntu com três terminais e cinco chats Claude, demais providers, macOS, suíte completa, build assinado e atualização. A classificação permanece desligada por padrão. Não usar os dados para habilitar compartilhamento de MCP ou para fixar limites de concorrência.
