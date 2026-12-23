# OxeChat · Plano de performance e conversa a partir da 1.6.18

## OxeChat multiprovedor · base 1.6.22 · 15/12/2026

Base 5018ea7d2 com o patch local perf/oxechat-providers. Windows x64, i7-11370H, 16 GB, Node 22.22.2, Rust 1.88.0.
Medições locais com carga variável. O processo principal foi recompilado em produção. Renderer, preload e binários
nativos do ensaio visual vieram da mesma versão anterior ao patch. O daemon alterado teve qualificação separada.

| Onda | Entrega e critério de ativação |
| --- | --- |
| A | O canal local oxespace.chat.launch informa o provedor. oxespace.chat.provider associa o primeiro delta ao envio por adaptador com o mesmo identificador efêmero. localMs começa na preparação do turno e termina na solicitação. firstDeltaMs inclui transporte, provedor e leitura local até o primeiro delta. Turnos sem delta não geram essa amostra. |
| B | A leitura de conta que a tela já inicia e a validação no envio compartilham uma consulta por provedor, executável, conta e configuração. Invalidar impede uma resposta antiga de repopular o cache. Conexões seguem exclusivas por conversa. Abertura especulativa de sessão continua pendente pelos efeitos no MCP, histórico e permissões. |
| C | Git compartilha uma leitura do turno apenas quando o resumo é equivalente. Contagens ambíguas usam a segunda consulta. O daemon consome fragmentos Rust individualmente e move as strings para a resposta. A rota events continua experimental. |
| D | O fluxo mantém os intervalos de 16 ms para o renderer e 80 ms para persistência. O lote é descarregado ao atingir 32.768 unidades UTF-16 agregadas por conversa ou 128 mensagens. Um único fragmento pode ultrapassar o limiar e dispara descarga imediata. |
| E | O cache mantém as conversas ocupadas e o último histórico ocioso. A varredura dispensa a cópia das chaves e aceita a expiração aos 30 s exatos. |
| F | tests/integration/thread-provider-streams.test.ts exercita 1, 2, 3, 4, 8 e 16 fluxos dos três adaptadores com stdio sintético e IDs nativos repetidos. O contrato do daemon verifica ordem e offsets com até 4.096 fragmentos. |
| G | scripts/qualify-chat-runtime.ps1 aceita -Live -Provider claude, codex ou antigravity. Selecionar uma conta autorizada por rodada. O teste Playwright existente preserva o caminho e a métrica codexWaitMs para consumidores anteriores. |

O ensaio de streaming no Electron usou um aquecimento e dez repetições simuladas. O p95 de envio até a
mensagem do usuário foi 14,7 ms. De IPC até o quadro observado, 200 itens deram p50 de 19,2 ms e p95 de
27,2 ms. O quadro é uma aproximação no DOM. A aprovação MCP entre provedores passou no Electron.

Uma conversa real Codex forneceu 1.820,9 ms de preparação na primeira solicitação e 218 / 133,4 / 104,3 ms
nas seguintes. O primeiro delta demorou mais 5.577,7 ms. A reabertura limpa do perfil recuperou a conversa.
A rodada real antecedeu o refinamento da chave de configuração da conta. Claude e Antigravity foram testados
com transporte sintético. Falta medir os dois com conta real e repetir a comparação no pacote final.

### Verificação de conta pelo Electron

Com o processo principal recompilado após o ajuste da chave de conta, OXE_CHAT_PROBE=1 executa
o teste account readiness em e2e/oxechat-codex-live.spec.ts em perfil temporário. Consultas sequenciais,
uma amostra por condição, sem inferência. As três integrações retornaram connected e mantiveram o escopo.
A tela já inicia esta consulta ao abrir a conversa. Abrir uma sessão nativa também iniciaria ferramentas e
poderia criar histórico antes da confirmação do envio.

| Provedor | Primeira consulta (ms) | Consulta seguinte (ms) |
| --- | ---: | ---: |
| Claude Code | 2707,6 | 1,7 |
| Codex | 2233,8 | 17,1 |
| Antigravity | 5427,7 | 1,0 |

### Benchmark do processamento nativo de fragmentos

Cargo release com a função chat_batch::run da base e do patch no mesmo executável, operação events.
Cada lote contém texto é🚀, IDs alternados e offsets UTF-16 consecutivos por mensagem. Entradas clonadas
fora do intervalo. Quatro aquecimentos e 30 pares alternados, 8192/N chamadas por amostra. Saídas idênticas.
Medianas em microssegundos por chamada, excluindo Electron e IPC.

| Fragmentos | Mensagens | Base | Patch |
| ---: | ---: | ---: | ---: |
| 32 | 1 | 11,26 | 10,18 |
| 32 | 16 | 24,55 | 21,23 |
| 512 | 1 | 141,40 | 125,73 |
| 512 | 16 | 416,65 | 304,18 |
| 4096 | 1 | 2135,75 | 1651,48 |
| 4096 | 16 | 4550,40 | 2913,53 |

Na primeira comparação final, o p95 dos lotes com 512 fragmentos da mesma mensagem subiu de 220 para
258 µs. Repetição após as compilações, com 5,2 GiB disponíveis, mesmo procedimento e p95 pelo posto 29 de 30.
Os percentis são das médias por lote de chamadas. O p95 depende de poucas observações nesta amostra.

| Fragmentos | Mensagens | Base p50 | Patch p50 | Base p95 | Patch p95 |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 32 | 1 | 9,29 | 9,49 | 13 | 13 |
| 32 | 16 | 19,81 | 16,9 | 28 | 26 |
| 512 | 1 | 92,71 | 107,82 | 171 | 164 |
| 512 | 16 | 292,22 | 259,31 | 449 | 405 |
| 4096 | 1 | 1626,25 | 1372,88 | 2774 | 2479 |
| 4096 | 16 | 3487,9 | 2193,2 | 4988 | 3351 |

Em Node, com 32.768 deltas e 1 a 16 conversas, a variação de tempo foi inconclusiva. A rota local fica
como padrão até demonstrar ganho integrado. Reverter a rota experimental removendo events ou all de
OXE_RUST_CHAT. As demais alterações são de código, sem migração de dados. Reversão pela versão anterior.
Amostras e programas de comparação locais em .oxe/benchmarks/provider-waves.


## Verificação do build local de produção · 12/12/2026

Base 9f48321bc com o patch de qualificação, Windows x64, i7-11370H, 8 processadores lógicos, 16 GB, Electron 44.12.2, Node 22.22.2, rustc 1.88.0. Playwright com um trabalhador, relógio real, uma rodada de aquecimento e 30 turnos com resposta simulada. O ensaio passa pelo IPC e pelo renderer. A apresentação é estimada pelo primeiro quadro observado no DOM. Log em dist/q11-streamfinal.log.

| Intervalo em ms | Amostras | p50 | p95 | Máximo |
| --- | ---: | ---: | ---: | ---: |
| Enter até a mensagem do usuário | 30 | 9,3 | 25,4 | 28,3 |
| Enter até o primeiro IPC de resposta | 30 | 40,8 | 53,1 | 57,3 |
| Primeiro IPC até quadro com resposta | 30 | 16,0 | 26,8 | 27,8 |
| Enter até quadro com resposta | 30 | 58,2 | 67,4 | 75,2 |
| Trecho recebido até quadro | 600 | 20,3 | 24,2 | 32,0 |
| Intervalo entre quadros de conteúdo | 690 | 27,0 | 46,5 | 67,6 |

As metas locais de feedback em 100 ms e processamento de trecho em 50 ms no p95 foram atendidas neste cenário. O intervalo entre quadros de conteúdo também inclui a cadência do emissor. Não mede a taxa física de atualização. Não há base para atribuir os resultados ao Rust nem para estimar tempo de rede com esta simulação.

## Comparação com o Codex real após instrumentação

Dois roteiros sequenciais com quatro turnos no Codex gpt-6.3-astra, perfil isolado e subpasta de um repositório sintético sem commit e com 300 arquivos vizinhos. Origem em dist/q11-live.log e dist/q11-git-live.log. O segundo build consulta o prefixo Git só quando existem caminhos a converter e dispensa o diff se a ausência de HEAD for confirmada. Cada par na tabela contém os tempos em ms antes e depois. O teste exige que as novas mensagens estejam visíveis na janela. O campo até o quadro usa requestAnimationFrame.

| Turno | Leitura Git | Preparação até turn/start | IPC até quadro | Enter até quadro |
| --- | ---: | ---: | ---: | ---: |
| Curto | 1583 → 1622 | 3370 → 3512 | 32 → 24 | 10782 → 9269 |
| Tabela | 734 → 498 | 1051 → 1121 | 22 → 21 | 4514 → 4006 |
| Código | 2254 → 364 | 2781 → 370 | 163 → 26 | 9776 → 5746 |
| Retomada | 630 → 1341 | 1514 → 2587 | 24 → 23 | 4930 → 7062 |

Os dois roteiros preservaram os quatro marcadores, o contexto do primeiro turno e a fila vazia. Houve reutilização do adaptador nos três últimos turnos. A preparação diminuiu em apenas um dos quatro casos. A carga concorrente, a variabilidade do provedor e o tamanho da amostra impedem atribuir uma melhora global ou calcular p95 representativo. Os testes unitários verificam diretamente as chamadas Git eliminadas. Manter o processamento local do streaming como padrão.

## Diagnóstico do envio real em 12/12/2026

Worktree 9f48321bc com alterações locais, Windows, processo principal em modo de produção, daemon release, OXE_RUST_CHAT=resources e Codex gpt-6.3-astra. O cenário abaixo usou um projeto de leitura em perfil descartável, sem aquecimento, com quatro turnos sequenciais. Houve concorrência com outros processos e a memória livre chegou perto de 1 GB. Esses dados servem para localizar atrasos. Não sustentam uma conclusão sobre regressão ou p95.

| Turno | Enter até mensagem do usuário | Recepção no main até turn/start | Pedido até 1º delta | Delta até envio ao renderer | Recepção no renderer até quadro | Enter até quadro |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Curto | 146 | 6733 | 10565,6 | 29,3 | 50 | 17449 |
| Tabela | 39 | 4862,7 | 9298,6 | 27,6 | 23 | 14225 |
| Código | 24 | 1922,2 | 9761 | 19,2 | 251 | 11965 |
| Retomada | 25 | 3454,2 | 11539,9 | 25,5 | 34 | 15056 |

Valores em ms. O pedido começa antes da montagem dos parâmetros de turn/start e inclui a espera pelo app-server, rede, modelo e recepção local até a notificação Codex. O quadro é a primeira mudança de texto do novo elemento em requestAnimationFrame. A entrega física e o trânsito entre processos não foram medidos. A sonda usa relógios monotônicos separados e nunca subtrai timestamps de processos diferentes. O teste confirmou os quatro marcadores, a referência ao primeiro turno e a fila vazia.

A sonda de main usa diagnostics_channel e emite apenas nomes fixos de etapas. O observador de teste guarda a primeira ocorrência por etapa em um processo dedicado a uma conversa. Usar somente com um envio ativo. No teste de fila, os tempos de início descrevem o primeiro turno. Os tempos de inicialização podem se sobrepor aos pré-requisitos e ficam ausentes se o adaptador for reutilizado. A confirmação da chamada de envio pode ocorrer depois da persistência. Não somar essas métricas ao total.

O [registro das cinco ondas em Rust](rust-chat-waves-1618.md) detalha as operações implementadas, o fallback e os ensaios com o daemon.

Base de comparação local v1.6.18, commit 9f48321bc. A prioridade da migração é manter a pessoa escrevendo, lendo e interrompendo respostas sem perder o fio da conversa, inclusive com agentes e terminais ativos. A qualificação do PTY segue em paralelo com entrega independente.

### Fila e preparação do primeiro pedido

Na segunda execução, o primeiro turno levou 5.831,5 ms da entrada no main até o pedido ao Codex. O preparo consumiu 5 ms, o registro e a gravação 68,6 ms, a espera conjunta de pré-verificação, contexto e início do turno 3.891,8 ms, o restante da conexão 1.290,7 ms e o adaptador até turn/start 575,3 ms. Em paralelo, o handshake levou 3.459,5 ms e a abertura de sessão 1.643,7 ms. A espera pelo primeiro delta foi 8.656,5 ms. A mensagem do usuário apareceu em 42 ms e o primeiro quadro com texto em 14.581 ms. O segundo pedido apareceu na fila, ambos terminaram e a fila ficou vazia.

Prioridade P1 para medir em máquina ociosa a criação e a reutilização do adaptador, separando os três pré-requisitos concorrentes. A espera conjunta indica o caminho a investigar. Ainda falta atribuir tempo a cada operação antes de escolher uma migração. Os arquivos de saída locais são dist/w9-real.log e dist/w9-queue.log.

### Instrumentação adicional e dependências do turno

O cenário e2e/oxechat-codex-live.spec.ts também registra checkDoneMs e briefDoneMs desde o recebimento do pedido até a conclusão da pré-verificação e do contexto. A ausência de um briefing retorna null. baselineMs mede desde a persistência até o fim da captura da base e gitReadMs cobre as leituras iniciais do Git. Esses intervalos se sobrepõem. O campo reused indica o uso de um adaptador já conectado. A instrumentação só é consumida pelo ensaio de conversa isolada.

### Recuperação de ferramentas interrompidas

Uma recusa no envio de continuação preserva as ferramentas pendentes. Enquanto o envio está em andamento, cliques repetidos sobre as mesmas ferramentas não iniciam outro pedido. Cada continuação inclui até dez ferramentas e mantém as excedentes disponíveis. O ThreadManager grava a opção de continuação na transação SQLite da mensagem ou fila local. Uma falha de gravação mantém a opção pendente. Caso o provedor aceite um pedido antes da persistência local, ainda pode ser necessário reconciliar o estado. A retomada depende da pessoa e do suporte do provedor. Os testes thread-crash-recovery, thread-send-origin.native e thread-crash-resume cobrem a lógica e a persistência SQLite.

## Critérios de produto

Metas iniciais propostas para p95 no Windows de 16 GB, a calibrar com o aplicativo empacotado a 60 Hz. Medir separadamente a espera do provedor. Nenhuma meta abaixo representa desempenho já atingido.

| Ação | Meta local | Verificação funcional |
| --- | --- | --- |
| Digitar durante uma resposta | Tecla até pintura em até 50 ms | Preservar seleção, acentos, IME, colagem e rascunho por conversa |
| Enviar | Enter até mensagem visível em até 100 ms | Uma mensagem por envio, estado de fila e erro recuperável |
| Começar a ler | Primeiro texto recebido pelo processo principal até pintura em até 75 ms | Registrar também envio até primeiro texto do provedor e tempo total |
| Acompanhar streaming contínuo | Intervalo entre pinturas com texto pendente até 50 ms | Sem regressão, duplicação ou perda de Unicode, Markdown ou código |
| Ler acima da resposta | Deslocamento involuntário até 2 px com âncora estável | Pausar acompanhamento ao subir, indicar novidades e voltar ao fim sob demanda |
| Trocar de conversa | Cache quente até 150 ms, fria até 750 ms até histórico útil e campo editável | Restaurar posição, rascunho e foco. Não misturar duas conversas |
| Interromper e retomar | Clique até confirmação local em até 100 ms | Distinguir solicitação de parada de confirmação do provedor. Repetir sem duplicar ações |

## Ondas e retorno esperado

1. **P0 · Instrumentar e cortar trabalho por quadro.** Correlacionar envio, confirmação, primeiro delta, IPC, atualização da store, commit React e pintura por turno. Usar relógio monotônico local por processo e correlacionar com trace do Chromium. Registrar só tempos, contagens e IDs efêmeros. O teste PERF-cold-chat cobre abertura. Acrescentar roteiro determinístico de conversa com provedor simulado. Retorno alto e custo baixo porque cada resposta exercita esse caminho.
2. **P0 · Escrita e streaming.** Validar thread-delta-stream.ts (16 ms para texto e 80 ms para persistência), threadLiveText.ts e threadLiveStream.ts. Priorizar o primeiro texto, limitar invalidação ao item ativo e verificar ThreadTimeline, streamingMarkdownBlocks e virtualização. Manter a digitação independente da frequência de tokens. Medir renderizações de itens antigos, tarefas acima de 50 ms, frames perdidos e bytes IPC. Não reduzir a janela de persistência sem medir gravações.
3. **P0 · Continuidade da conversa.** Testar enviar enquanto o agente trabalha, editar a fila, cancelar, repetir após falha, reconectar e recuperar após fechamento forçado. Manter respostas parciais identificadas e oferecer retomada explícita quando o efeito externo for incerto. Mostrar resumo curto de ferramentas com detalhes expansíveis, aprovações visíveis e progresso em segundo plano. Validar teclado, leitor de tela e ausência de saltos com blocos de código, anexos e diffs. Alto retorno por evitar retrabalho e perda de contexto.
4. **P1 · Histórico e concorrência.** Medir paginação, consultas SQLite, restauração, busca, dois painéis e oito sessões de terminal. Comparar heap retido após 50 trocas e estabilização após coleta, RSS e CPU em repouso. Verificar se o cache libera conversas removidas. Separar pressão de memória de travamentos de renderização.
5. **P1 · Rust seletivo.** Priorizar apenas gargalos medidos em decodificação de eventos, indexação, busca e construção de snapshots. Comparar TypeScript otimizado e Rust em lotes incluindo serialização, filas e IPC. Manter interação, foco e renderização no renderer. Exigir paridade de sequência, cancelamento e recuperação, redução de pelo menos 20% no p95 da etapa e benefício perceptível no fluxo antes de promover. Reverter por componente se falhar.
6. **P2 · Qualificação contínua.** Repetir em Windows e Linux, com perfis descartáveis, atualização automática desligada no perfil de teste e cargas seriadas. Publicar resultados por cenário no CI com versão, hardware, amostras e trace sanitizado. Separar a decisão de liberar o terminal da decisão de liberar o chat.

## Matriz de validação

Cruzar 100, 1.000 e 10.000 eventos com resposta curta, texto longo, código incompleto, ferramentas intercaladas e reconexão. Exercitar tela única, dividida e agentes em segundo plano. Usar 50.000 eventos como estresse isolado. Repetir A/B alternado, três execuções independentes, pelo menos 100 ações por cenário quente e 20 aberturas frias. Informar p50, p95, máximo e falhas por execução. Preservar a mesma cadência do provedor simulado. Validar provedor real em relatório separado.

Bloquear entrega por perda de dados, confusão entre threads, ações duplicadas ou regressão de p95 superior a 10% reproduzida em duas execuções. Comparar com as quatro suítes oxechat-perf existentes e testes de streaming. Medir percepção em tarefas completas de leitura, edição, interrupção e retomada, sem inferir paridade com concorrentes a partir de microbenchmarks.

## Primeira intervenção local

O indicador ttftMs de turnWaterfall.ts aceita raciocínio ou início de ferramenta como primeiro sinal. Manter essa informação separada da primeira resposta legível. O teste oxechat-perf-frontend-proof.test.tsx agora verifica 1.000 fragmentos em um único quadro programado sobre 10.000 eventos e uma troca de conversa com IDs coincidentes e texto pendente. O quadro é simulado e a asserção verifica a store.

Interromper a busca reversa após encontrar a mensagem mais recente de cada ID e liberar referências a snapshots fora dos dois painéis. A cópia imutável da lista ainda tem custo linear. Para reproduzir a medição isolada no Node 22.22.2, executar na raiz com dist existente.

```powershell
git show v1.6.18:src/store/threadLiveStream.ts | Set-Content -Encoding utf8 dist/baseline.ts
node --experimental-strip-types scripts/bench-oxechat-live.mjs dist/baseline.ts
```

Primeiro ensaio com uma resposta no fim, 50 aquecimentos e 300 amostras alternadas por variante. O p95 com 10.000 eventos foi de 0,254 para 0,030 ms e com 50.000 de 1,945 para 0,233 ms. Havia preparação do ambiente em paralelo. Repetir com máquina ociosa. O ensaio exclui provedor, IPC, React e pintura.

## Controle do terminal

O cliente candidato foi executado contra o daemon instalado da 1.6.18 e contra o binário local debug. Os dois passaram em 14 casos cada com dois cenários opcionais omitidos por execução. Com OXE_BENCH_PARALLEL_PTY=1, o teste de integração envia simultaneamente uma tecla a cada uma das oito sessões por rodada, descarta duas rodadas e mede 400 ecos por binário. O p95 ficou em 15,93 ms no instalado e 15,92 ms no candidato. Os 117 testes do daemon e 30 do protocolo passaram na base reconciliada. Ainda falta medir o aplicativo empacotado com renderização, comparar builds release e validar o cliente antigo com o daemon novo antes de promover o leitor.

## OxeChat no Electron · 12 de dezembro de 2026

Build local de produção da worktree, perfil e banco temporários. O teste mede quadros via requestAnimationFrame e texto no DOM. A apresentação na GPU pode ocorrer depois. A conta real consome cota e fica desabilitada nos testes padrão.

### Controle com fluxo sintético

Após um aquecimento, 30 envios com 25 trechos cada. No p95, Enter até a mensagem do usuário levou 17,2 ms, digitação durante a resposta 16,9 ms e Enter até o primeiro quadro da resposta 88,5 ms. Do primeiro IPC ao primeiro quadro foram 25,1 ms. Nos 600 itens rastreados, o p95 foi 26,0 ms do IPC ao quadro. O p95 entre quadros com alteração foi 51,0 ms e inclui a espera por novos trechos. A simulação substitui a orquestração e o provedor. Não mede o custo real de abrir uma resposta no histórico.

### Codex real · gpt-6.3-astra

Quatro turnos consecutivos pelo compositor, em modo de leitura, dentro de uma subpasta de um repositório temporário com 300 arquivos irmãos. Cada linha é uma observação. A duração do turno vem do histórico, com início diferente do Enter. O IPC é a primeira notificação de texto do renderer, após a preparação, o provedor e o processamento no main.

| Tarefa | Preparação até connecting | Enter até IPC | IPC até quadro | Turno | Trechos |
| --- | ---: | ---: | ---: | ---: | ---: |
| Resposta curta | 1.457 ms | 7.121 ms | 152 ms | 7.164 ms | 1 |
| Tabela | 408 ms | 3.454 ms | 140 ms | 32.421 ms | 152 |
| Código | 810 ms | 9.029 ms | 337 ms | 16.571 ms | 41 |
| Retomada | 266 ms | 3.338 ms | 136 ms | 3.651 ms | 2 |

O histórico continha as 60 linhas, blocos TypeScript, SQL e Rust e a referência correta à primeira cidade e ao marcador inicial. Nenhum arquivo vizinho entrou no checkpoint. Em prova separada de fila, a segunda mensagem apareceu enquanto a primeira estava em andamento, os dois turnos terminaram e a fila esvaziou.

### Diagnóstico e próximos critérios

- Na primeira tentativa a sonda encerrou durante a conexão. Em outra, o turno de 6.987 caracteres terminou em 114,949 s, além do limite de 110 s da sonda. O histórico confirmou 60 linhas distintas em ordem e marcador final. O roteiro agora aguarda até 240 s por etapa e evita consultar o histórico completo enquanto a lista indica execução, pois readForRenderer força flush.
- As primeiras pastas temporárias herdaram o repositório do diretório pessoal. Os quatro turnos observados gastaram 20,08 a 21,52 s até connecting. Com Git isolado e antes da correção, a prova de fila marcou 2,75 s e 0,54 s. O código agora limita status e diff à pasta da conversa e converte caminhos para a raiz do projeto. Diferentes repositórios, cargas e respostas impedem atribuir toda a diferença à alteração. A conexão pode ocorrer em paralelo à preparação.
- **P0** Medir quando a primeira mensagem do assistente entra na store. O texto recebido por threadLiveText depende de uma mensagem já posicionada. Verificar a espera pela atualização incremental de threadChangeSync, o custo do Markdown e o commit React. Testar antecipação da primeira leitura por mensagem, preservando a ordem e evitando nova leitura por token. Nos quatro casos reais o primeiro quadro ultrapassou 75 ms após IPC.
- **P0** Separar visualmente preparação do projeto, espera do provedor e recebimento de texto. Mostrar a fila e permitir editar ou cancelar a próxima mensagem sem perder o rascunho. Não anunciar o primeiro texto quando chegou apenas um evento de raciocínio.
- **P1** Investigar o encerramento do harness Electron. Em algumas execuções houve espera adicional por processos filhos e o helper de testes acionou o encerramento da árvore isolada. Não há evidência de que isso explique os fechamentos da aplicação instalada.

### Reprodução

Executar com um worker após npm run build. Cada linha de PowerShell habilita um cenário. Os dois últimos usam a conta Codex autenticada e enviam somente prompts sintéticos.

```powershell
$env:OXE_CHAT_BENCH='1'
$env:OXE_CHAT_RUNS='30'
node_modules/.bin/playwright.cmd test e2e/oxechat-stream-perf.spec.ts --workers=1
$env:OXE_CHAT_LIVE='codex'
$env:OXE_CHAT_QUEUE='0'
node_modules/.bin/playwright.cmd test e2e/oxechat-codex-live.spec.ts --workers=1
$env:OXE_CHAT_QUEUE='1'
node_modules/.bin/playwright.cmd test e2e/oxechat-codex-live.spec.ts --workers=1
Remove-Item Env:OXE_CHAT_LIVE, Env:OXE_CHAT_QUEUE, Env:OXE_CHAT_BENCH, Env:OXE_CHAT_RUNS
```
