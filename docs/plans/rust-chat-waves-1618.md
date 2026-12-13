# OxeChat e Rust · Cinco ondas sobre v1.6.18

## Qualificação local sobre 9f48321bc · 12/12/2026

No Windows, executar `pwsh -File scripts/qualify-chat-runtime.ps1` na raiz da worktree. O script executa as etapas em série e registra JSON e log por etapa em uma nova pasta dist/qualification-*. O JSON indica a etapa em espera, em execução, aprovada ou reprovada. Se houver interrupção, confirmar o mesmo commit **e as mesmas mudanças locais**, verificar os logs e repetir a etapa incompleta com `-From` e um dos nomes native, contracts, restore, types, lint, electron, build, e2e, package, recovery ou live. A retomada de recovery refaz o pacote. Recomeçar pelo build nativo se os artefatos estiverem desatualizados. Somente `-Live` inclui as quatro mensagens com a conta Codex. Sem publicação, instalação ou repetição automática de mensagens. O limite de memória é uma checagem de admissão antes de cada carga e não garante memória durante a execução.

### Rodada de qualificação Windows x64

**Fechamento da rodada local em 12/12/2026.** O build final passou em typecheck, verificação do bundle e limites de arquivo. O lint geral teve 288 avisos e nenhum erro. Os arquivos ajustados depois passaram pelo lint dirigido. A suíte Electron de 1.520 arquivos com um trabalhador registrou 11.402 aprovações, nove falhas em oito arquivos, 98 testes omitidos e um todo. A sequência de correções preservou os tempos máximos e as verificações de Git, filesystem, textos e tamanho. Os filhos Node dos testes de CLI e demonstração usam o helper existente e a demonstração aguarda a limpeza assíncrona. A primeira repetição conjunta ainda excedeu 5 s na leitura de arquivos versionados. A segunda passou nos 18 testes dos oito arquivos (dist/q11-recheck2.log). A rodada completa não foi repetida após as correções.

As execuções de Playwright particionadas cobriram os 303 casos listados. Com as repetições da pasta isolada e dos terminais, 247 passaram e 56 ficaram marcados como omitidos na configuração geral. Testes opcionais como o [streaming](oxechat-performance-1618.md) e o pacote têm execuções próprias. No build final os 16 painéis encerraram em 1.841 ms na criação e 645 ms após restauração, sem sobreviventes entre os PIDs verificados. Os pipes foram liberados em 232 e 45 ms. A primeira chamada do addon no pacote final levou 131,88 ms com carregamento. A recuperação após interrupção passou nas três aberturas da cópia de teste em dist/qualification-c555134a10e3425984e07bd0dd7f1332. A margem de 159 ms na primeira saída e a variação na carga inicial do addon justificam repetir as medições em ambiente controlado.

Se a pasta temporária herdar um repositório Git, informar `-TestTempRoot` com uma pasta privada existente fora de qualquer checkout. Na rodada inicial, o teste de pasta sem repositório herdou a branch do diretório pessoal. A repetição isolada passou. A captura de status agora usa `gitCommonDir` para reconhecer a raiz de uma worktree e respeitar as verificações locais de caminhos. Nenhuma exceção de filesystem foi acrescentada.

No cenário de saída com 16 painéis, o primeiro teste levou 4.243 ms e deixou oito shells. O processo principal agora pede o encerramento global ao mesmo tempo que aguarda as saídas e impede que uma limpeza tardia crie outro daemon. O teste intermediário levou 3.205 ms, sem sobreviventes. No Windows, o parâmetro de espera POSIX também estava forçando o uso de taskkill por painel. Reutilizar a RPC do daemon e evitar a chamada externa para PIDs já ausentes levou a 1.602 ms na criação (12 PIDs conhecidos) e 547 ms após restauração (quatro em execução). Pipes liberados em 38 e 47 ms, respectivamente. Nenhum PID acompanhado ficou ativo. Uma passagem por cenário, sob carga variável, com o limite original de 2 s. O modo de desanexar para retomada continua separado. Esses dados não explicam o reinício relatado do computador.

Em instâncias isoladas no Windows, o cliente da tag passou um PTY ao cliente da worktree no daemon da instalação. A direção inversa foi exercitada com o daemon novo. A segunda conexão preservou o PID, recuperou o marcador anterior e recebeu uma resposta a nova entrada antes do encerramento global. Evidência local em dist/q11-mixed.cjs e dist/q11-mixed.log. O ensaio cobre reanexação de cliente no mesmo daemon, sem substituição do processo servidor.

O teste empacotado também carrega o módulo de checkpoint de dentro do ASAR com o binário de resources/bin. Na primeira passagem com a sonda, a primeira chamada incluindo o carregamento levou 92,19 ms. Uma alteração com Unicode devolveu uma adição e uma remoção. Um lote inválido de 65 pares foi recusado, e outra chamada válida funcionou. A medição inclui tempo assíncrono e não quantifica bloqueio do event loop. A rota permanece opcional.

Na branch feat/rust-chat-qualification-1618, a repetição em Electron passou nos 11 testes de restauração com o tempo padrão e no catálogo MCP com Codex 0.177.1. O teste antigo esperava ferramentas ausentes do catálogo de conversas. A nova fixture oferece cinco nomes e exige exatamente as duas ferramentas de conversa autorizadas. A lista de produção e as permissões foram preservadas. A primeira execução conjunta excedeu o limite de dois testes de restauração. Não há garantia sobre tempos sob saturação.

O processamento experimental de eventos agora confere o conteúdo de cada trecho, ordem, identificador e deslocamento UTF-16 antes de aceitar a resposta do daemon. O fallback preserva o lote original. A regressão inclui replay, emoji, resposta tardia, dados ausentes ou alterados e descarte da thread.

O aplicativo Windows empacotado passou na verificação de binários, integridade do ASAR e fuses. Playwright exige uma cópia de teste com inspeção habilitada. A tentativa direta com o executável de distribuição expirou antes da injeção. O verificador confirmou que a cópia divergia em um byte. O ensaio final usou três inicializações, uma interrupção forçada e um banco sintético separado. A operação enviada e a ferramenta passaram ao estado desconhecido sem reenvio e não mudaram ao abrir novamente. O ensaio cobre recuperação local. Não cobre instalação, assinatura real, upgrade ou retomada no provedor externo.

A rodada dos binários recompilados passou nos contratos nativos e testes unitários da captura de Git. No conjunto de cinco arquivos houve 28 aprovações, três cenários PTY opcionais omitidos e seis timeouts na restauração. A repetição isolada com o limite de cinco segundos também teve seis timeouts. Com `--testTimeout=45000` somente na linha de comando, 11 de 11 testes de restauração passaram em 145,52 s. Esse ensaio é diagnóstico e não substitui a validação com o limite padrão. Registros em dist/r10-tests.log, dist/r10-restore.log e dist/r10-diagnostic.log.

| Área | Implementação e evidência | Limite de ativação |
| --- | --- | --- |
| O2 · Contagens | O código Rust comum ao addon e ao daemon elimina linhas ausentes na outra imagem antes da busca de Myers. Três reescritas de 1.001 linhas esgotavam o orçamento de passos e devolviam o lote inteiro ao cálculo local. O teste reproduziu a falha e passou com o filtro. | Memória temporária proporcional às linhas distintas. Preservar a ativação opcional e repetir com arquivos reais antes de escolher os lotes elegíveis. |
| Git · Início do turno | Leituras de HEAD e status em paralelo. Com HEAD válido e status vazio, a captura cria uma base limpa sem iniciar git diff. Repositórios sem commit continuam com checkpoint e sem diff contra HEAD. | Sem cache entre turnos. O teste unitário verifica duas leituras no caminho limpo e o diff completo para alterações locais. |
| Recuperação | O comando de continuação persiste os IDs das ferramentas tratadas e a mensagem ou fila local na mesma transação SQLite. A validação inclui falha de escrita e consulta por outra conexão. | A aceitação anterior por um provedor externo permanece fora da transação. Não há reenvio automático. |
| Distribuição | Build dos binários para os alvos locais, testes diretos do contrato Node-API e verificação afterPack dos artefatos em resources/bin. Os arquivos nativos foram excluídos do glob do ASAR. | Confirmar em cada plataforma, com assinatura e atualização de versão antes da promoção. |

Em Windows com carga concorrente, no cenário rewrites, 60 medições após seis aquecimentos por rota deram p50/p95 em ms de 0,283/0,417 em TypeScript, 1,207/5,045 por RPC e 0,443/2,298 por Node-API. O ganho demonstrado foi evitar a rejeição do lote pelo orçamento de trabalho. Os tempos desta amostra favorecem a implementação TypeScript. O ensaio usa OXE_CHAT_CONTRACT=1 e OXE_BENCH_CHAT=1 em tests/integration/rust-pty-daemon.test.ts, com os dois binários release recompilados. Resultado local em dist/r10-tests.log.

## Auditoria de ativação · 9f48321bc com alterações locais

Escopo da inspeção em 12/12/2026 — código da worktree `oxe-rust-1618`. Os resultados abaixo pertencem às rodadas já registradas. A instalação 1.6.18, o commit base e a worktree modificada são três estados distintos. A ativação descrita aqui vale para o código local. Nenhuma publicação foi verificada nesta auditoria.

### Inventário do caminho de execução

Os caminhos curtos partem de `electron/main/services`. A numeração O1–O5 identifica as operações desta rodada. No [roadmap conversacional](oxechat-performance-1618.md), O1, O3 e O4 contribuem para performance conversacional, O2 para checkpoints e O5 para o runtime. As [ondas de qualificação da 1.6.16](rust-migration-qualification.md) são históricas.

| ID | Entrada e destino | Estado local | Evidência e decisão |
| --- | --- | --- | --- |
| O1 | `conversation/thread-delta-stream.ts` → `chatBatch/events` | Opcional, 32 a 4.096 trechos na tentativa especulativa | RPC mais lenta. Manter o envio por quadro em TS e verificar ordenação e cancelamento em replay. |
| O2a | `conversation/thread-checkpoints.ts` → `checkpoint-counts.ts` → `chatBatch/git` | Opcional, flag `git` | RPC mais lenta. A flag só troca a contagem. `thread-git-status.ts` consulta o Git CLI com porcelain v1 e delimitação NUL. |
| O2b | Mesma entrada → `checkpoint-native.ts` → `native/oxe-chat-node` | Opcional, `checkpoint-auto` ou `checkpoint-node` | Ganho no lote multilinha quente. Medir proporção de lotes elegíveis, bloqueio do primeiro carregamento e tempo de todo o checkpoint. |
| O3 | `conversation/thread-history.ts` → `chatBatch/history` | Opcional, exige filtro | A busca sintética piorou. Medir primeiro o custo da leitura, do filtro e da projeção em TS. |
| O4 | `conversation/thread-context-sources.ts` → `chatBatch/text` | Opcional, entrada limitada | Corte local mais rápido. Rever se os dados já residirem no daemon. |
| O5 | `diagnostics/resource-monitor.ts` e `daemon-resources.ts` → `getResourceUsage(rootPids)` | Padrão quando há daemon compatível | Menos dados na resposta. Verificar atribuição, CPU e memória com várias raízes e após reconexão. |

`conversation/rust-chat.ts` limita a uma RPC simultânea por operação e 2 MiB de entrada JSON. O timeout é 40 ms para eventos e 1.500 ms nas outras três rotas. O retorno local cobre ausência, ocupação, erro e timeout. Não há garantia de que o trabalho remoto já tenha parado quando o cliente desiste. O5 usa outra RPC. A opção `all` seleciona o módulo Node-API para O2 e não exercita O2a. Para comparar, executar separadamente `resources,git` e `resources,checkpoint-auto`. O valor isolado `off` restaura o inventário sem filtro e o cálculo local dessas operações. O daemon de terminais continua disponível.

Fora das cinco operações, `native/Cargo.toml` reúne onze crates `oxed-*` e o daemon. Existem chamadas condicionais ao daemon em `search.service.ts` para arquivos, `session-search/index.ts` para sessões e transcrições, e `electron/main/ipc/remote.ipc.ts` para tratamento de texto remoto. Em contraste, a busca estática em `electron`, `src` e `shared` só encontrou definições para `parseMcpFramesNative`, `validateMcpToolCallNative` e `applyUnifiedPatchNative` em `terminal/oxed-mcp-patch-clients.ts`. Confirmar consumidores dinâmicos antes de considerar essas capacidades ativas ou retirar código. O inventário cobre as rotas inspecionadas, sem inferir uso de produção pela presença de um crate.

### Gates de migração

| Gate | Avaliação da rodada | Evidência necessária para avançar |
| --- | --- | --- |
| 0 · Descoberta | Caminhos localizados | Quantificar a frequência real dos lotes e das quedas para TS. |
| 1 · Baseline | Parcial | Repetir em ambiente controlado com CPU, RSS, cauda e perfil do pacote. |
| 2 · Decisão | Parcial | Comparar O2b com TS de prefixo e sufixo comuns e com worker TS. O custo de envio para processo auxiliar permanece sem medição. Não há requisito web identificado para WASM nessa fronteira. |
| 3 · Implementação | Local, O1–O5 e O2b | Manter suíte dirigida e registrar versão do binário em cada rodada. |
| 4 · Equivalência | Parcial | Contratos e casos gravados abaixo. Ampliar falhas de transporte, concorrência e cancelamento. |
| 5 · Performance | Desfavorável para O1, O2a, O3 e O4. Parcial para O2b e O5 | Exigir ganho de ponta a ponta para O2b e medir o custo das amostras reais em O5. |
| 6 · Integração | Parcial | A rodada com Codex selecionou apenas O5. Verificar as rotas candidatas na aplicação, distinguindo execução nativa e fallback. |
| 7 · Qualificação | Parcial em Windows x64, pacote local, reanexação PTY e recuperação exercitados | Faltam atualização instalada, assinatura, outras plataformas e execução do crate independente e do contrato na CI. |
| 8 · Ativação | O5 já selecionada localmente, demais opcionais | Antes de promover, observar erros e fallbacks sem conteúdo de mensagens e ensaiar rollback no pacote. |
| 9 · Consolidação | Pendente | Preservar TS para daemons antigos, falhas e entradas inelegíveis. Reavaliar rotas experimentais sem ganho após nova medição. |

O build em `.github/actions/build-oxespace/action.yml` chama `test:rust-daemon` e `build:rust-daemon`. O primeiro cobre o workspace `native/Cargo.toml`. O segundo também compila o addon, cujo workspace é independente. A busca em `.github` não localizou execução explícita dos testes desse crate nem a variável `OXE_CHAT_CONTRACT`.

Referências encontradas em `docs` incluem `ARCHITECTURE.md`, `MCP_AUTOMATION.md`, `plans/thread-desktop-ui-contract.md` e `RELEASE_PIPELINE.md`. Não foi localizada em `docs` ou `shared` uma especificação identificada pelos nomes Agent Execution Timeline, Canonical Event Schema, Thread Presentation Specification ou Visual Constitution. Confirmar a versão normativa antes de alterar semântica, apresentação ou autorização. Agrupar deltas de transporte não comprova conformidade com a timeline inteira.

### Ordem proposta de validação

Incidentes com possível perda de estado têm prioridade P0 de investigação. A causa dos encerramentos permanece aberta. Para os demais itens, usar a pontuação de trabalho `2 × impacto + evidência − esforço − risco`. Impacto vale 2 para interação direta, 1 para infraestrutura e 0 para efeito interno sem usuário identificado. Evidência vale 2 para ganho comparativo no cenário, 1 para indício e 0 para ganho ausente. Esforço e risco valem 1 para ensaio local reversível e 2 quando envolvem integração adicional ou falha de processo. A nota ordena experimentos, sem estimar retorno financeiro. Frequência, memória e custo de manutenção ainda não medidos limitam a confiança.

| Próxima decisão | Impacto, evidência, esforço, risco | Nota |
| --- | --- | ---: |
| P1 · Repetir o ganho local de streaming em TS com replay, separando o provedor | 2, 2, 1, 1 | 4 |
| P2 · Qualificar O2b no pacote com primeira carga e falha nativa | 2, 2, 2, 2 | 2 |
| P2 · Verificar O5 com várias raízes e daemon antigo | 1, 2, 2, 1 | 1 |

Classificar a promoção de O1, O2a, O3 e O4 por RPC como P4 enquanto não houver ganho demonstrado. O problema conversacional subjacente continua prioritário.

O script de build agora carrega diretamente o arquivo .node produzido e verifica um par Unicode e um par vazio sem fallback. Validação local em Windows. Esse teste rápido complementa os testes do crate e do contrato. A validação do consumidor também rejeita lotes esparsos e resultados impossíveis pelos limites de comprimento antes de aplicar qualquer contagem.

## Contagem de alterações em Rust dentro do Electron

O módulo oxe-chat.node usa Node-API e executa a contagem em um worker do libuv. Reaproveita o algoritmo do daemon e descarta linhas comuns nas extremidades antes de montar os vetores. O processo principal continua responsável pelas imagens, pelos metadados e pela reversão. A integração aceita até dois trabalhos simultâneos. Módulo ausente, saturação, resposta inválida ou erro de execução acionam o cálculo TypeScript. O módulo compartilha o processo principal e uma falha nativa fatal pode encerrar o Electron.

Para reproduzir no Windows, executar `npm run build:chat-node` e depois `npm run bench:chat-node` na raiz. A sonda usa um perfil temporário e três processos consecutivos com o mesmo arquivo. Cada processo alterna as rotas, descarta seis aquecimentos e mede 60 repetições por cenário e rota. Confere os resultados e as chamadas reais ao módulo, 330 por processo incluindo aquecimento. A tabela mostra o p95 em ms com o módulo carregado na primeira execução.

| Entrada | TypeScript | Rust forçado | Seleção automática |
| --- | ---: | ---: | ---: |
| Um par curto | 0,022 | 0,157 | 0,019 |
| 32 arquivos com 500 linhas comuns e edição final | 1,308 | 0,357 | 0,304 |
| 32 arquivos de linha única | 0,042 | 0,305 | 0,060 |
| 32 arquivos com acentos e emoji | 1,732 | 2,486 | 1,743 |

O primeiro require da cópia nova levou 55,947 ms. Nas reaberturas levou 1,173 e 1,174 ms. Nessas duas execuções o p95 do lote multilinha passou de 1,395 para 0,337 ms e de 1,456 para 0,372 ms com seleção automática. Em Vitest, para lote semelhante, o p95 direto foi 1,262 ms em TypeScript, 3,148 ms por RPC e 0,377 ms via Node-API. Essas medições excluem leitura de disco dos arquivos do projeto, resposta do provedor e renderização.

Manter a rota opcional até medir frequência dos lotes elegíveis, primeira execução do pacote instalado e impacto no tempo total do checkpoint. Para experimentar, definir `OXE_RUST_CHAT=resources,checkpoint-auto` e reiniciar. A heurística exige pelo menos 16 pares, 128 KiB, somente ASCII e 75% dos bytes em pares com pelo menos quatro quebras de linha nos primeiros 256 caracteres da imagem anterior. O modo checkpoint-node força o módulo nos lotes dentro do limite e tem precedência sobre git e checkpoint-auto. A opção git isolada usa RPC. Restaurar `OXE_RUST_CHAT=resources` ou remover a variável para voltar ao padrão.

Validação local desta etapa em Windows com três testes do crate, 82 testes dirigidos e nove testes de integração. Três cenários opcionais de carga PTY ficaram fora desta rodada. A comparação direta incluiu 57 pares. O Rust Anything reproduziu os três casos gravados com `node check.cjs addon` e OXE_TEST_CHAT_NODE apontando para o caminho absoluto do módulo. Nesse modo somente a contagem usa o módulo, e os trechos de conversa continuam em TypeScript. A configuração de empacotamento inclui Windows e Linux. O instalador e a execução no Linux ainda precisam de validação.

## Configuração das ondas

Base 9f48321bc. A worktree oxe-rust-1618 preserva a instalação do usuário. Esta rodada usa o daemon local de terminais, com autenticação e limite de dois lotes simultâneos fora da leitura do socket. Os dados são efêmeros. Sem configuração, apenas resources está ativo. A variável OXE_RUST_CHAT substitui a seleção no processo principal por uma lista separada por vírgulas. A opção all habilita todas as rotas. Para reverter, definir OXE_RUST_CHAT=off e reiniciar o build de teste.

| Onda | Parte implementada em Rust | O que permanece no TypeScript |
| --- | --- | --- |
| 1 · events | Combinação de trechos contíguos por mensagem, offsets UTF-16 e preservação de lacunas. Lote a partir de 32 trechos no mesmo quadro. | Janela de 16 ms, histórico, cancelamento, fallback síncrono se o lote atrasar. O primeiro texto segue independente da resposta do daemon. |
| 2 · git | Contagem Myers de adições e remoções de checkpoints com orçamento de comparações, até 64 arquivos por pedido. | Acesso a arquivos, autorização, hashes, restauração, leitura do Git e fallback para lotes excessivos. |
| 3 · history | Pré-filtro de buscas no inspetor a partir de 256 eventos, até 20 mil registros e 1 MiB. Preserva candidatos incertos. | Leitura SQLite única, cursor, datas, resumo e filtro final. Não substitui a paginação dos provedores nem cria índice persistente. |
| 4 · text | Corte UTF-8 de contexto grande na cabeça de @changes e cauda de @terminal. | Autorização, remoção de segredos, apresentação e textos curtos. |
| 5 · resources | Filtro de processos, descendentes e grupos destacados antes da serialização. Verifica a idade do pai para evitar confundir PIDs reutilizados. | Identificação dos proprietários, taxas e rótulos de tarefas. No primeiro intervalo de um PID recém-incluído a taxa de I/O pode ficar indisponível. |

## Prova reproduzível

Executar em worktree isolada com dependências instaladas. O Rust Anything 5.3.1 usa o fluxo de gravação e reprodução de CLI. A sonda chama o código TypeScript de referência e o daemon pela conexão real sem fallback. A gravação inclui uma sequência vazia, 96 trechos intercalados e uma rajada de 2.048 trechos, com respectivos pares de arquivos. A cobertura é específica desses contratos. O doctor reportou Cargo 1.88 abaixo da versão 1.97 indicada para o fluxo completo da ferramenta. O projeto compila com seu Cargo atual.

```powershell
cargo test --locked --manifest-path native/Cargo.toml -p oxe-pty-daemon -p oxed-git -p oxed-protocol
cargo build --locked --release --manifest-path native/Cargo.toml -p oxe-pty-daemon
cargo test --locked --release --manifest-path native/oxe-chat-node/Cargo.toml
npm.cmd run build:chat-node
$env:OXE_TEST_CHAT_NODE=(Resolve-Path out/native/oxe-chat.node).Path
$env:OXESPACE_RUST_PTY_DAEMON=(Resolve-Path native/target/release/oxe-pty-daemon.exe).Path
$env:OXESPACE_REQUIRE_RUST_DAEMON='1'
$env:OXE_CHAT_CONTRACT='1'
$env:OXE_BENCH_CHAT='1'
node_modules/.bin/vitest.cmd run tests/integration/rust-pty-daemon.test.ts --maxWorkers=1 --disableConsoleIntercept
node_modules/.bin/esbuild.cmd scripts/oxechat-equivalence.ts --bundle --platform=node --format=cjs --packages=external --outfile=dist/equiv/check.cjs
Push-Location dist/equiv
rust-anything app record . --inputs ../../scripts/oxechat-equivalence.jsonl --normalize json --no-traps --timeout 15 -- node check.cjs original
rust-anything app replay . --build 'node check.cjs native'
rust-anything app replay . --build 'node check.cjs addon'
Pop-Location
```

## Critério de decisão

A medição inclui a viagem pelo socket e a resposta JSON. Os ensaios de eventos e corte de texto usam referências JS isoladas, sem o custo de React. A busca usa 3.000 eventos sintéticos. O teste de processos mede o tamanho das amostras e varia com o sistema. Não extrapolar esses números para a latência da conversa real. O ensaio com a conta Codex descrito no plano conversacional antecede as cinco ondas.

## Resultados do daemon otimizado · Windows x64

| Cenário | Amostras por variante | p95 local | p95 Rust com IPC |
| --- | ---: | ---: | ---: |
| 512 trechos contíguos, referência JS map/join | 30 | 0,078 ms | 2,256 ms |
| 32 pares de arquivos com pequena edição | 30 | 1,849 ms | 3,903 ms |
| Um par com 700 linhas reordenadas | 30 | 3,195 ms | 4,230 ms |
| Busca seletiva em 3.000 eventos | 20 | 6,695 ms | 10,503 ms |
| Cauda de 8 KiB de um texto Unicode de 144 KB | 30 | 0,752 ms | 1,982 ms |

O filtro de processos reduziu a representação JSON de 51.225 para 606 caracteres em duas leituras sucessivas do inventário com o processo de teste como raiz. A redução de cerca de 98,8% se aplica a essa amostra. O monitor do aplicativo inclui as raízes adicionais de janelas, terminais, agentes e tarefas. O filtro não reduz o trabalho de enumerar processos no sistema operacional.

Decisão local implementada em rust-chat.ts. Ativar apenas a onda 5 por padrão e manter 1 a 4 disponíveis para ensaios. Para reduzir a travessia do socket, avaliar o cálculo no ponto em que os dados já estão no Rust ou a execução no mesmo processo, sem materializar os textos duas vezes. Repetir as medições antes de mudar a seleção. O caminho de recursos continua com fallback para o inventário completo de daemons anteriores e para métricas do Electron se o daemon cair.

O teste de contrato precisa de OXE_CHAT_CONTRACT=1. Ele verifica a RPC diretamente, separada do fallback, inclusive erro de offset, UTF-8, 57 pares de arquivos e termos de filtro. O Rust Anything confirmou 3 de 3 casos contra o binário otimizado. As 14 obrigações do utilitário de prova apontadas pela ferramenta, entre elas falhas do transporte e variáveis de ambiente, não são cobertas por essa gravação. Não foi obtida certificação pelo comando gate.

## Verificação conversacional após a integração

Dois roteiros com a conta ChatGPT no Codex gpt-6.3-astra, Electron local, daemon release e apenas resources selecionado. O primeiro pedia uma atualização incremental ao perceber um ID de mensagem ausente na conversa aberta. Esse pedido podia chegar antes de a linha estar disponível. O segundo publicou a primeira linha junto com o primeiro quadro de texto. Os trechos seguintes continuam em lotes de persistência de 80 ms. O ajuste de latência é do TypeScript.

| Turno | IPC até quadro, leitura antecipada | IPC até quadro, com primeira gravação antecipada | Enter até primeiro quadro, última rodada |
| --- | ---: | ---: | ---: |
| Curta | 150 ms | 32 ms | 9.910 ms |
| Tabela | 144 ms | 26 ms | 9.020 ms |
| Código | 148 ms | 26 ms | 6.421 ms |
| Retomada | 143 ms | 21 ms | 3.742 ms |

Quatro observações por variante, sem p95 representativo. A sonda observa o conteúdo do novo elemento de resposta em requestAnimationFrame. Não mede a apresentação física do quadro. A mediana local caiu de 146 para 26 ms. A espera anterior ao IPC variou com o provedor e a carga do computador. O tempo total até a resposta curta aumentou nesta repetição. A última rodada preservou 60 linhas, três blocos de código, a primeira cidade e o marcador inicial, com fila vazia e nenhum arquivo vizinho no checkpoint.

O Cargo passou em 189 testes e omitiu um microbenchmark opcional de busca. O contrato com o daemon release passou em 9 testes, com 3 cenários opcionais fora da execução. A suíte dirigida de 14 arquivos passou em 81 testes. Cinco testes de restauração haviam excedido 5 segundos durante outra carga. Foram repetidos sem concorrência com o build e sem alterar o limite.

Em processos independentes, getResourceUsage devolveu as amostras do daemon e do cliente nos dois sentidos. O cliente novo com o daemon da instalação 1.6.18 recebeu o inventário completo de 361 processos. O cliente daemon-pty.ts da tag v1.6.18 com o daemon novo recebeu 359. Essa checagem cobre o pedido de recursos. A qualificação futura deve verificar a reanexação do PTY entre versões, medir distribuições em uma máquina ociosa e validar a recuperação após reinício antes de publicar.

## Fundação do runtime após 36b03e852

O [primeiro ensaio de carga](https://github.com/propagno/oxespace/actions/runs/49106349622) usou 527718c7d, derivado da 1.6.18. O protocolo público, a versão do pacote, a política de autorização e a seleção padrão de recursos foram preservados. As mudanças seguintes na fila local e na sonda de digitação requerem nova qualificação.

| Prioridade | Onde | Decisão e condição de revisão |
| --- | --- | --- |
| P0 | thread-history, thread-orchestrator, thread-queue | Gravar a operação e a primeira mensagem na mesma transação. Transferir a entrada local da fila ao salvar o turno. Falha antes do commit invalida o cache. Uma entrega incerta requer decisão explícita. Reproduzir com os gatilhos SQLite de thread-send-origin.native.test.ts. |
| P0 | thread-recovery.service e thread-handoff-tools | Preservar o resultado terminal quando só uma tarefa filha caiu. Revalidar o remetente depois de esperas. Não reenviar operações externas no replay. |
| P1 | ThreadView, ThreadMarkdown, threadTimelineModel, streamingMarkdownBlocks | Reusar o prefixo estável na atualização da última resposta. Voltar à projeção completa em edições anteriores ou mudança de agrupamento. A apresentação continua no renderer. |
| P1 | server/jobs.rs e search.service | Retirar leituras bloqueantes do leitor RPC. Admitir seis leituras com duas ativas e três amostragens com uma ativa. Saturação devolve native_read_busy. Com até 10% de RAM disponível, novas leituras ocupam os dois slots. A partir de 15% voltam a ocupar um. Depende de amostras e não interrompe trabalhos em curso. A saída do transporte continua sem limite. |
| P2 | oxed-search e oxed-git | Reter os melhores símbolos por partição e calcular hash em blocos de 32 KiB com limite de tamanho durante a leitura. Manter a ordenação e a contenção na raiz. |
| P2 | thread-git-status e project-brief | Ler HEAD e caminhos no mesmo status v2. Checkpoints mantêm o formato anterior e as sondas independentes se a leitura for inconclusiva. O resumo e o checkpoint usam granularidades distintas para arquivos novos. |

A decisão de manter a projeção em TypeScript evita uma cópia da conversa por atualização. Um worker, processo auxiliar ou daemon exigiria transferir o histórico ou sincronizar outro estado incremental. Node-API não se aplica diretamente ao renderer isolado. Para indexação e hash, os dados já estão na fronteira do daemon. Não há justificativa medida para uma cópia WebAssembly. Essas comparações são arquiteturais. As medições abaixo cobrem somente as alternativas executadas.

### Evidência local e limites

Windows x64, i7-11370H, máquina compartilhada. Cada linha mostra p50 e p95 em milissegundos. A variabilidade impede usar uma rodada isolada como limite de CI.

| Componente | Antes | Depois | Desenho |
| --- | ---: | ---: | --- |
| Projeção de 1.000 turnos | 1,661 / 9,721 | 0,063 / 0,217 | Vitest, cinco aquecimentos e 50 amostras |
| Markdown com 500 blocos e diff | 0,397 / 4,352 | 0,015 / 0,020 | Mesmo ensaio, sem pintura |
| Símbolos sem filtro | 175,89 / 261,49 | 36,43 / 131,01 | 128 arquivos, 96 mil funções, 200 resultados, quatro aquecimentos e 20 pares, rustc 1.88 com otimização 3, dependências debug, Rayon com duas threads |
| Símbolos com filtro seletivo | 34,28 / 57,06 | 34,89 / 56,00 | Inconclusivo, saídas iguais em todos os pares |
| Duas consultas de contexto Git | 331 / 539 | 296 / 547 | 500 arquivos, um editado, três aquecimentos e 40 pares alternados, CLI sem Electron. Cauda inconclusiva |

Para repetir a projeção, definir OXE_STREAM_PROJECTION_BENCH=1 e executar Vitest com tests/unit/thread-stream-projection.test.ts. O ensaio de Electron usa um aquecimento e 80 turnos em modo stress, com 25 trechos e 20 marcadores por turno. O primeiro quadro é observado via requestAnimationFrame. O ensaio não mede apresentação física nem espera de rede. Em reports/chat-samples.json ficam as séries numéricas. Executar `node scripts/chat-perf-report.mjs atual.json anterior.json` somente com hardware, sonda, carga e configuração equivalentes. O relatório recusa plataformas, arquiteturas ou contagens diferentes e não promove uma rota automaticamente.

### Operação e reversão

Os canais processuais oxespace.chat.launch e oxespace.chat.native informam tempos de lançamento e resultados de transporte. O identificador local de lançamento é efêmero. Uma resposta de RPC não garante uso do resultado pelo consumidor. O ensaio isolado de Codex registra até 64 marcas por coleta e contagens por rota. Não exportar entradas, respostas ou erros brutos do provedor.

Para desativar as rotas opcionais, definir OXE_RUST_CHAT=off antes da inicialização. Para voltar à seleção padrão, remover a variável. Isso não altera o escalonador do daemon nem a projeção visual. Para reverter essas mudanças, reconstruir a versão anterior com os dois binários correspondentes, sem apagar as filas ou os dados do usuário. Não há alteração de schema. Bloquear a promoção em caso de mensagens duplicadas, perda de histórico, regressão de autorização, processos sobreviventes ou falha de recuperação. A matriz de pacotes sem assinatura não comprova upgrade de instalação assinada.

### Validação com a conta Codex e o aplicativo local

Windows x64, Electron em perfil descartável, repositório sintético, acesso somente leitura, gpt-6.3-astra. O daemon e o addon foram compilados em release. O processo principal e o preload incorporaram a segunda correção da fila. O renderer permaneceu o do primeiro build, com fontes idênticas, após interrupção preventiva por RAM. A verificação de bundle passou.

| Roteiro | Enter até mensagem visível (ms) | IPC até resposta visível (ms) |
| --- | --- | --- |
| Fila com dois envios, observação inicial | 430 | 17 |
| Curta, tabela, código e retomada | 41, 21, 14, 17 | 16, 10, 287, 20 |
| Repetição com sonda de bloqueios | 36, 21, 25, 15 | 27, 17, 26, 12 |

Os dois turnos da fila terminaram com marcadores válidos e fila vazia. A preparação inicial consumiu 384 ms antes de gravar. Na repetição do roteiro de quatro turnos, o tempo entre a solicitação ao Codex e o primeiro delta foi de 2,92 a 6,35 s. A sonda não detectou tarefa longa entre o IPC e o primeiro quadro nessa repetição. Os picos anteriores continuam sem causa confirmada. As amostras não estimam p95 populacional. Para reproduzir com autorização de cota, usar OXE_CHAT_LIVE=codex, OXE_RUST_CHAT=resources e Playwright com oxechat-codex-live.spec.ts, um worker e zero tentativas adicionais. OXE_CHAT_QUEUE=1 seleciona a fila.

O primeiro ensaio macOS revelou dois problemas de medição. Em ARM64, o observador de digitação registrou zero. Agora mede da tecla até o quadro com o valor confirmado pelo evento input, ainda durante o streaming. Em Intel, o quadro com o prefixo precedeu a notificação de streaming em 20,9 ms. A atualização por snapshot também fornece o texto. A série enter-frame usa a primeira aparição por qualquer caminho. A série ipc-frame usa o primeiro quadro com o prefixo após a notificação, inclusive quando o texto já apareceu. A série snapshot-lead registra o quanto a apresentação se antecipou à notificação, sem afirmar qual caminho venceu. Não comparar percentis de sondas diferentes.
