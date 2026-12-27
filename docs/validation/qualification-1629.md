# Qualificação de desempenho da candidata 1.6.29 no Windows

26/12/2026. Worktree `perf/admission-1629`, base `01c6fb5b652ab7f9dcdc8a23ca9dde249e6467f3`. Windows 11 x64, i7-11370H, 16 GB, Node 22.22.2, Electron 44.12.2, Rust 1.88.0. Build local de produção e daemon em release. Os resultados são da árvore com as alterações locais. O SHA identifica a base. Perfis e bancos temporários, sem atualização automática. A instalação em uso permaneceu intacta.

Complementa as entregas anteriores de [encerramento e memória](performance-pos-1628.md), [atribuição de agentes](agent-roles-1629.md), [MCP e admissão](admission-1629.md), [conexão e ciclo de vida](connection-1629.md) e [latência do compositor](prompt-latency-1629.md). Esta etapa modificou os testes de qualificação. Não alterou o comportamento do produto, o protocolo ou a política de ativação.

## A · Encerramento

Uma primeira escada passou. A repetição abriu em Chat. O banco continha 16 painéis, mas a asserção de visibilidade falhou após 30 s, antes da medição de saída. O teste agora seleciona Code e confirma a aba antes de exigir os terminais visíveis. Mantém a verificação dos dados restaurados, 16 shells com PIDs distintos e ativos e o processo proprietário. O teste cria o perfil compartilhado sob demanda e o remove ao fim da série. A correção da aba antecede os dez pares abaixo. O descarte do perfil e as novas ações de saída foram validados depois, no pacote.

Escada de 0, 1, 4, 8 e 16 shells com saídas em 549, 547, 678, 1.067 e 1.354 ms. Dez pares independentes em seguida, sem repetição automática. Teste sobre a distribuição JavaScript de produção, iniciado pelo Playwright com o daemon candidato selecionado. A última coluna mostra o maior tempo entre saída e fechamento dos canais em cada par.

| Par | Criação em ms | Restauração em ms | Canais em ms |
| ---: | ---: | ---: | ---: |
| 1 | 1478 | 904 | 44 |
| 2 | 1172 | 759 | 41 |
| 3 | 919 | 784 | 48 |
| 4 | 1218 | 861 | 44 |
| 5 | 1406 | 806 | 42 |
| 6 | 1203 | 1064 | 40 |
| 7 | 1594 | 828 | 46 |
| 8 | 1185 | 792 | 45 |
| 9 | 1638 | 1285 | 51 |
| 10 | 1093 | 728 | 50 |

Todas as saídas tiveram código zero, confirmação do daemon em até 632 ms e zero sobreviventes entre os 17 processos observados por caso. As metas são 2.000 ms para sair, 1.000 ms para liberar os canais após a saída e 800 ms para o reconhecimento do daemon. O teste mede a saída do launcher do Playwright no Windows. O evento de saída do processo principal ocorre antes e tem relógio próprio.

### Aplicativo empacotado

`electron-builder --win --x64 --dir` local sem assinatura. Passaram a verificação dos binários Rust distribuídos, das cinco configurações de segurança do Electron e da integridade do ASAR. Apenas na cópia de automação, o verificador confirmou a mudança de um byte para habilitar o inspetor exigido pelo Playwright. A primeira série com o pacote confirmou criação e restauração em 1.243 e 783 ms.

Segunda série com a coleta de repouso Codex em outro perfil, um par por ação. Os tempos começam ao solicitar a ação. Para o menu, ele já estava aberto. O teste da janela chama `BrowserWindow.close()`. O botão da barra de título do sistema operacional não foi automatizado.

| Ação | Criação em ms | Restauração em ms | Maior espera pelos canais em ms |
| --- | ---: | ---: | ---: |
| app.quit() | 1100 | 856 | 43 |
| OXESpace → Exit | 1238 | 1163 | 55 |
| Fechar janela | 1957 | 1179 | 56 |

O caso de 1.957 ms ficou a 43 ms do limite. Nesse caso, o evento de saída do principal ocorreu em cerca de 650 ms e o reconhecimento do daemon levou 500 ms. Os dados não permitem atribuir o restante ao PTY.

### Falhas e recuperação

- Durante saída contínua de um processo Node dentro do terminal, o teste esperou o décimo marcador e confirmou três processos distintos antes de sair. A saída levou 436 ms no build e 535 ms no pacote. Os canais ficaram livres após 44 e 40 ms, respectivamente. Nenhum sobrevivente observado.
- Uma queda forçada do daemon de teste encerrou o filho conectado. A sessão nova em um daemon independente começou vazia, aceitou o mesmo identificador e encerrou normalmente. Outra prova encerrou à força o Electron isolado e verificou a saída do daemon descartável.
- No pacote, uma ferramenta em andamento e um envio marcado como enviado passaram ao estado de resultado desconhecido após a interrupção. A ferramenta recebeu a marca de interrupção. A segunda reabertura preservou o mesmo registro, sem reenvio. O teste não tenta retomar uma execução externa. A ponte Rust Node-API processou Unicode, rejeitou um lote excessivo e continuou funcional. Primeira chamada incluindo carga do módulo em 56,4 ms.

### Violação fora da coleta e diagnóstico

Uma repetição da saída pela janela, sem o ensaio Codex em paralelo, falhou em **2.096 ms** após criar 12 + 4 shells. A restauração dessa tentativa ficou sem execução, conforme o limite de uma falha. O processo principal registrou o fim da sequência em 747 ms, o evento de saída em 749 ms, os 16 shells encerrados, o reconhecimento do daemon em 581 ms e os canais livres 46 ms após a saída. A diferença de cerca de 1,34 s até a observação externa permanece em investigação. O teste preserva o limite de dois segundos.

Em outro par, com handles do Windows abertos antes do teste, a criação terminou em 1.670 ms. O processo principal registrou o evento interno em cerca de 681 ms, a GPU saiu em 1.481 ms, o processo Browser em 1.607 ms e o launcher em 1.658 ms pelo relógio do sistema. A restauração terminou em 1.154 ms. Isso localiza uma parte da cauda após o evento interno. Não comprova a causa do caso de 2.096 ms.

Com `OXE_QUIT_WIN_TIMES=early`, três pares adicionais de criação e restauração pela janela passaram em 1.099 e 770 ms, 982 e 794 ms, 1.247 e 862 ms. A maior espera pelos canais foi de 55 ms. As repetições não eliminam a violação anterior.

No diagnóstico fora da suíte, o executável original local com as cinco configurações de distribuição recebeu `CloseMainWindow` por meio de um handle do Windows, sem inspetor, após 8,5 s de abertura do perfil sintético. O observador conferiu os caminhos do executável e do daemon desse perfil, contou os processos filhos de shell, mediu com relógio monotônico até a saída do processo principal e aguardou o daemon e os shells. Quatro restaurações de uma grade 4×4 com 16 shells ativos encerraram em **486, 544, 531 e 530 ms**. Todos retornaram código zero e nenhum processo observado sobreviveu. Essa medida cobre restauração, sem o launcher do Playwright e sem cronometrar os canais. A grade e o período de estabilização diferem do cenário de criação imediata em dois espaços. Não substitui o caso reprovado.

No perfil anterior com dois espaços, a restauração automática só ativou 12 shells. As medidas válidas com 12 foram 507, 445, 492 e 453 ms no original e 416, 477, 549 e 480 ms no controle Playwright assíncrono. Tentativas de diagnóstico descartadas incluíram janela oculta sem handle, leitura inválida de data de saída, recusa de caminho do daemon diferente e um timeout de 12 s com observador síncrono que bloqueava o próprio cliente Playwright. Na tentativa oculta, a interrupção do cliente deixou o daemon e os shells vivos. A reabertura do mesmo perfil reconectou ao daemon e o fechamento normal eliminou os processos. Esse comportamento do perfil persistente difere da prova com perfil descartável.

## D e E · OxeChat

Replay do Electron com uma rodada de aquecimento, 100 envios, 25 lotes por resposta e 2.000 marcadores conferidos. O relógio é o do renderer. A referência de quadro é o primeiro callback de animação que observa o elemento. A fonte simulada publica IPC e snapshots, sem medir o adaptador, o daemon ou a rede. A coleta de repouso estava ativa em outro perfil. Esta série estabelece uma referência absoluta, sem comparação causal com outra versão.

| Intervalo em ms | n | Mediana | p95 | Máximo |
| --- | ---: | ---: | ---: | ---: |
| Enter até balão | 100 | 10,7 | 18,1 | 28,5 |
| Digitação durante a resposta | 100 | 12,5 | 20,5 | 24,5 |
| Primeiro IPC até quadro com texto | 100 | 16,1 | 23,4 | 28,8 |
| Enter até quadro com resposta | 100 | 57,6 | 68,6 | 80,3 |
| Marcador recebido até quadro | 2000 | 19,5 | 24,7 | 38,6 |
| Intervalo entre quadros com mudanças | 2298 | 26,9 | 48,5 | 79,9 |

O replay de dois lotes confirma a ordem e os offsets, um único cartão, a interpretação Markdown e a ausência de exibição do prefixo bruto de título. Na primeira rodada, os tempos até conteúdo legível foram 18,7 ms para `Oi!`, 272,7 ms para espaços e 271,6 ms para `###`. Na confirmação, 30,6, 272,6 e 263,9 ms. Nos dois últimos casos da confirmação, o segundo lote chegou em 252,0 e 240,6 ms e o texto ficou visível 20,6 e 23,3 ms depois. O tempo total inclui a espera pelo conteúdo. O teste não identifica o conteúdo dos fragmentos de uma conversa anterior. A evidência justifica preservar o agrupamento atual até medir benefício de uma mudança no caminho completo.

Na bancada de componente com `ThreadDeltaStream`, cinco conversas por 180 s produziram 27.000 fragmentos, com p95 de 31,56 ms e 1.390 ms de CPU no processo de teste. Dez conversas por 300 s produziram 90.000 fragmentos, com p95 de 31,55 ms e 2.359 ms de CPU. A saída ao vivo e a persistida foram iguais ao texto esperado, incluindo Unicode e IDs repetidos entre conversas. O intervalo termina no listener do componente. A soma desse p95 com o do renderer não representa o p95 da aplicação.

## B · Duas conversas Codex reais

Em duas conversas de leitura em projeto temporário, quatro mensagens sintéticas no total, sem ferramentas ou arquivos solicitados. Um envio e uma retomada por conversa. Ambas completaram os dois turnos. O pedido de retomada omitiu o marcador original e pediu para repetir a resposta anterior com um sufixo. As duas devolveram o marcador correto e a verificação exigiu exatamente duas respostas e dois eventos terminais de sucesso por histórico. O tempo até a confirmação por leitura periódica foi 10.246 e 10.247 ms. A espera local até o despacho na retomada foi 1.247 e 1.709 ms. A duração total também inclui o serviço, a rede e a resolução da consulta a cada 500 ms.

Repouso com prazo padrão de 15 minutos e duas varreduras adicionais. Foram registradas 200 amostras válidas com medição privada em 17 minutos, 12 no primeiro minuto e 12 no último. Outros testes isolados ocorreram na mesma máquina durante parte da janela. As duas conversas foram marcadas como suspensas e deixaram de ter processos atribuídos. Os números abaixo são medianas nas bordas da janela.

| Métrica | Primeiro minuto | Último minuto |
| --- | ---: | ---: |
| Memória privada residente total em MiB | 545,5 | 224,9 |
| Parcela das árvores dos agentes em MiB | 292,3 | 0 |
| Processos das árvores dos agentes | 22 | 0 |
| Soma de RSS em MiB | 1406,7 | 580,1 |

Queda de 320,6 MiB privados, ou 58,8% no perfil. A soma de RSS pode contar páginas compartilhadas várias vezes. A primeira janela apresentou dois processos de provedor, dois de Playwright, quatro de MCP OxeSpace, dois do gerenciador de pacotes, quatro shells e oito auxiliares de console. A diferença entre as janelas não estima melhoria entre versões. A suspensão já existia. Para confirmar uma economia incremental é necessário um controle na mesma revisão, com composição e cobertura equivalentes.

Durante o primeiro envio, seis de sete amostras estavam prontas, com pico observado de 830,9 MiB privados e até 36 processos. O envio programático confirmou o prompt canônico em 212,5 ms na conversa visível, acima de 100 ms. Essa via ignora a prévia do teclado. O primeiro IPC de texto chegou em 10.207,6 ms e o quadro apareceu 17,5 ms depois. A verificação prévia terminou em 1.390,9 e 1.430,2 ms e a conexão em 2.032,0 e 2.366,4 ms a partir do início local. O processo principal usou 937 ms de CPU no lote e o maior atraso observado no loop foi 66 ms. Esta amostra não demonstra ganho relativo de 15% no despacho nem de 20% em CPU. As verificações de conta continuam obrigatórias.

## PTY e Git

Seis larguras de 24 a 120 colunas, 10.000 registros únicos por largura. Nos oito PTYs paralelos o p95 do eco foi 15,94 ms em 400 medições. O primeiro repositório de teste gravado com PowerShell tinha CRLF no disco e LF no Git. O daemon recusou a conversão, conforme a implementação nativa. Não houve medição válida nesse caso. Com um novo repositório e finais LF consistentes, o eco durante o resumo de 40 alterações ficou em 15,31 ms de mediana e 16,25 ms de p95 em 90 observações após dois aquecimentos. A amostra tem menos de 100 observações e serve como diagnóstico exploratório. Não foi alterada a política de fallback do Git.

## C e F · Decisões de ativação

- O piloto de admissão reduziu em 49,7% o pico privado observado na carga sintética anterior, mas o tempo mediano subiu 87,2%. A tolerância era 10%. Continua opcional.
- A classificação detalhada de processos no Rust foi ligada para diagnóstico no ensaio com Codex. Não se propõe habilitá-la para todos os usuários sem medir o custo na matriz. A liberação de grupos vazios do Windows está integrada. Os servidores MCP sem estado continuam em seleção explícita. O ensaio real dos dois chats não valida o encerramento individual de servidores com estado.
- A contagem adaptativa de checkpoints nativa teve ganho em componente e carregou no pacote. A ativação padrão continua pendente de benefício no caminho completo. Não se justifica introduzir outro processo para a apresentação do chat.

## Reprodução

Executar na worktree isolada com o build e os módulos nativos da mesma revisão. Para Windows, manter um worker e configurar `OXESPACE_PTY_HOST=rust-daemon`, `OXESPACE_RUST_PTY_DAEMON` apontando para o binário candidato e `OXESPACE_REQUIRE_RUST_DAEMON=1`. Os casos Playwright abaixo usam `playwright.tools.config.ts`, `--workers=1 --retries=0 --max-failures=1` e diretórios de saída distintos.

1. Em `e2e/quit-many-shells.spec.ts`, usar `OXE_BENCH_QUIT_16=1` e `OXE_QUIT_REQUIRE_DAEMON_REPLY=1`. A primeira invocação inclui `OXE_QUIT_LADDER=1`. Nas nove seguintes usar zero. O par compartilha um perfil dentro de cada invocação. Interromper ao primeiro erro e preservar a tentativa. Para o escritor usar `OXE_QUIT_OUTPUT=1`. As fontes de encerramento são `OXE_QUIT_SOURCE=app`, `menu` e `window`. No macOS fechar a última janela mantém o aplicativo ativo, então usar a saída do aplicativo.
2. Para o pacote seguir as etapas de empacotamento e cópia de teste de `scripts/qualify-chat-runtime.ps1`. Verificar binários, configurações e integridade antes da cópia. Usar `OXESPACE_PACKAGED_EXECUTABLE` somente na cópia de automação e retirar o caminho externo do daemon. Executar `e2e/packaged-recovery.spec.ts` e os cenários de saída. Para o encerramento forçado do cliente, usar o build com `playwright.acceptance.config.ts`, `resource-memory.spec.ts`, filtro `forced Electron exit` e `OXE_VERIFY_PRIVATE_MEMORY=1`.
3. Executar `e2e/oxechat-stream-perf.spec.ts` com `OXE_CHAT_BENCH=1`, `OXE_CHAT_RUNS=100`, `OXE_CHAT_REPORT=1` e uma pasta `reports` reservada para a saída. Executar `e2e/oxechat-prefix-replay.spec.ts` com o mesmo opt-in. Para o replay do componente usar `OXE_STREAM_REPLAY=1` em `tests/unit/thread-concurrent-replay.test.ts`.
4. Para o teste com conta real, usar autorização explícita, `OXE_RESOURCE_LOAD=codex`, `OXE_RESOURCE_COUNT=2`, `OXESPACE_AGENT_ROLES=1`, `OXE_RUST_CHAT=resources`, `OXE_RESOURCE_IDLE_WINDOW=default` e `OXE_RESOURCE_RESUME=1` em `e2e/resource-live-load.spec.ts`. O último parâmetro permite uma segunda mensagem sintética por conversa, sem retries. Sem ele permanece um envio. O relatório de repouso é gerado por `node scripts/summarize-resource-load.mjs --idle <idle-window.jsonl>`.
5. Para a pressão de terminais na integração Rust, usar `OXE_VERIFY_PRIVATE_MEMORY=1`, `OXE_PTY_CYCLES=10`, `OXE_BENCH_QUIT_16=1` em `tests/integration/disposable-pty.test.ts`. Em `tests/integration/rust-pty-daemon.test.ts` habilitar `OXE_CHAT_CONTRACT=1`, `OXE_BENCH_PTY_WIDTH=1`, `OXE_BENCH_PARALLEL_PTY=1` e `OXE_BENCH_PTY_ROOT` apontando para um repositório temporário com 40 arquivos versionados, uma linha por arquivo e uma nova linha em cada. Usar LF em disco e no índice e `core.autocrlf=false` somente nesse repositório.

6. Para o ciclo de integração, executar `npm run test:electron -- tests/integration/thread-process-cycles.test.ts --maxWorkers=1` com `OXE_PROCESS_CYCLES=smoke` em um host com folga. Para 28 ciclos com relógio real, usar `OXE_PROCESS_CYCLES=8h` em máquina dedicada. O teste grava `cycles.jsonl` no diretório temporário informado na saída. Exige 4 GiB livres antes dos envios, interrompe abaixo de 3 GiB durante a observação e não repete automaticamente. A CPU, o RSS e o heap são do processo de teste. O contador de filhos vivos verifica os PIDs próprios. Este ensaio de componente não substitui a aplicação empacotada com MCP.

## Ciclos de processos e regressão

O teste de ciclos usa o gerenciador de conversas, SQLite em memória, registro de agentes e transporte de produção. Cada adaptador sintético inicia seu próprio processo Node sem solicitar conta, rede ou ferramentas. A primeira tentativa consultou o estado ocioso antes de confirmar a elegibilidade para suspensão. A segunda chegou a uma suspensão e parou no limite de memória livre para o próximo envio. Com a verificação explícita de elegibilidade e folga disponível, três ciclos com duas conversas, prazo simulado e seis processos no total terminaram com seis envios, seis confirmações e seis descartes. Cada retomada recebeu a identidade de sessão esperada. A cada suspensão, o registro e a consulta ao sistema operacional confirmaram zero filhos do ensaio. O modo longo permanece sem qualificação.

O ensaio de oito horas do componente começou às 03h48 de Brasília. A proteção de memória interrompeu o teste aos 300.875 ms. A memória disponível caiu de 4,29 para 2,64 GiB entre as amostras de quatro e cinco minutos, abaixo dos 3 GiB necessários para continuar. O RSS do processo de teste era 86,6 MiB na última amostra. Foram dois envios e duas confirmações, sem chegar ao primeiro prazo de suspensão. Após o encerramento, a verificação do sistema encontrou zero processos com o comando da fixture. A queda da memória disponível do host não permite inferir vazamento no aplicativo. O arquivo `process-8h.jsonl` contém a janela parcial, sem ciclo completo. Repetir do início em host com folga sustentada, sem somar minutos de execuções diferentes.

O teste de troca de conta esperava o estado de execução por sondagem antes de liberar o provedor simulado. A preparação ainda estava em andamento quando a espera venceu. O encerramento do banco gerou duas rejeições após a falha, uma por tentativa. O teste agora aguarda a entrada do envio no adaptador, confere o estado e as duas recusas, e libera e aguarda o envio mesmo se uma asserção falhar. A primeira verificação dirigida sob carga registrou três timeouts de 5 s. Com folga, os 20 testes de troca de conta e suspensão passaram duas vezes, sem retries. O typecheck isolado detectou também que a saída gravável do simulador estava tipada como somente leitura. A correção preserva o tipo real de `PassThrough`. Typecheck e lint dos dois arquivos passaram.

Playwright em série, uma execução por cenário sem retries e três cenários repetidos para investigação. A primeira rodada parou por pressão de memória com 240 aprovações e 68 ignorados. O observador `electron-close` registrou quatro esperas de 35.265, 31.357, 34.244 e 26.883 ms sem evento de saída nem trace interno. O helper tem contingência de encerramento, portanto o sucesso das asserções de interface não aprova o encerramento. A RAM livre chegou a cerca de 1,4 GiB. Nenhum Electron de teste foi encontrado após a interrupção. A relação causal com a memória continua incerta.

A retomada a partir de `thread-panel-column.spec.ts` registrou 29 aprovações e quatro ignorados, incluindo a repetição de três aprovados sem novo alerta de saída ausente. Os 16 casos restantes de formulários e detector de login passaram com `OXE_BROWSER_REFERENCE=msedge` em perfil separado. A correspondência exata dos nomes e localizações contra `playwright test --list` resultou em 282 aprovados e 72 ignorados entre 354 casos distintos. Os testes opcionais executados separadamente acima não foram somados a essa contagem.

## Verificação e decisão

Passaram o typecheck da aplicação e E2E, o typecheck isolado do teste de perda do daemon e a checagem final de E2E após os ajustes. O lint global e os contratos MCP passaram com 326 avisos de lint e nenhum erro. O lint dirigido aos quatro arquivos de teste passou. Nenhum limite ou baseline foi alterado.

A rodada dirigida registrou 147 testes aprovados e sete opcionais desabilitados. Os sete foram exercitados separadamente. Os dois testes de streaming passaram em duração integral. A rodada opcional do daemon e do compositor teve uma falha de fixture descrita acima, depois 19 aprovações, incluindo casos repetidos. Não somar as rodadas como casos únicos. A suíte dirigida incluiu dez ciclos com 16 shells descartáveis, verificação de memória privada por processo, perda de cliente, queda de daemon, retomada, cancelamento, replay e admissão.

Na primeira tentativa da suíte Electron, a variável de feed local usada para isolar atualizações desviou o mock do atualizador. Os 17 casos do arquivo passaram com o ambiente padrão. A tentativa seguinte parou no teste de troca de conta descrito acima. Na rodada seguinte, com um worker e sem o Playwright concorrente, a regra de lançamento de Node detectou `process.execPath` no script de um neto do processo de teste. O teste agora entrega o mesmo `NODE_EXECUTABLE` do helper ao filho e ao neto. A regra permaneceu intacta. A rodada foi interrompida após 12.249 aprovações quando a memória livre caiu para 811 MiB.

Após a recuperação, o conjunto restante incluiu 81 arquivos sem registros, o último iniciado e três de revalidação. Passaram 189 casos e nove ficaram ignorados. A união dos logs por arquivo, substituindo os quatro repetidos pelo resultado da última execução de cada arquivo, cobre os 1.651 arquivos da árvore. Foram observadas 12.430 aprovações, 118 casos ignorados e um TODO já existente em `tests/unit/token-bridge.test.ts`. Esta é uma consolidação local por arquivo. A execução interrompida ficou sem o resumo final de erros assíncronos do Vitest. Ainda é necessária uma execução integral contínua na revisão final.

Na verificação adicional com o daemon do pacote e `OXE_BENCH_JOB_HANDLES=1`, nove casos passaram, inclusive a regra de Node e a retenção do grupo enquanto um descendente vive. Seis opções de outros cenários ficaram desabilitadas. A sequência de handles foi 330, 330, 331 e 330 após aquecimento e três lotes de 12 processos. O teste de três ciclos passou novamente com o helper de Node. Passaram também o lint e o typecheck isolado dos três testes ajustados na revisão final.

A aprovação de produção continua bloqueada. Preservar a evidência da saída acima de dois segundos. Qualificar o fechamento imediatamente após a criação em 12 + 4 também sem depurador, com o mesmo instante de solicitação e rastreamento de saída por papel. Repetir a série por plataforma. Não forçar a saída, desligar a GPU ou mudar o prazo com base em uma associação temporal.

Faltam a matriz Linux x64 e ARM64, macOS Intel e Apple Silicon, a carga de oito horas da aplicação empacotada alternando atividade e repouso, o cenário Ubuntu de três terminais e cinco chats Claude com MCPs reais, a execução contínua da suíte do Electron, a validação assinada, a atualização e a reversão por instalador. O teste de armazenamento `e2e/storage-survives-quit.spec.ts` se exclui no Windows. A matriz remota exige uma revisão contendo as mudanças. A referência remota consultada foi `25afbe85d549db62d925d3fa9759e39c95797307`, sem o patch local. Não houve push, merge, promoção ou publicação.

A evidência numérica local fica em `dist/perf/01c6fb5b6/win32-x64/`. O patch incremental desta etapa depende de `performance-prompt-1629.patch` e acrescenta apenas testes e documentação. O patch cumulativo contém as etapas anteriores. Reverter somente a qualificação não altera o produto. Para desfazer as mudanças funcionais, seguir os controles de reversão nos documentos correspondentes ou reverter o cumulativo sobre a árvore exata, verificar os contratos e recompilar os binários.
