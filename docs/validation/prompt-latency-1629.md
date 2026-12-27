# OxeChat · envio pelo teclado e mensagens grandes

26/12/2026, Windows 11 x64, i7-11370H, 16 GB. Worktree `perf/admission-1629`, base `01c6fb5b652ab7f9dcdc8a23ca9dde249e6467f3` (1.6.29), com as [mudanças de conexão e supervisão de agentes](connection-1629.md). A instalação do usuário foi preservada.

## Pergunta e critério

O ensaio anterior de recursos usava `window.oxe.thread.send` e aguardava o prompt canônico. Isso exclui a prévia de `ThreadView` e `useOutgoingPrompt`. O indicador de interação desta rodada começa na captura de Enter e termina no primeiro callback de animação em que o cartão do usuário tem dimensões, está no campo visível e passa no teste de visibilidade. Não mede a latência física do teclado nem o instante em que o monitor acende os pixels. Referência inicial de 100 ms. A medição do primeiro conteúdo do agente continua independente.

Preservar a saída exibida, as ações de expandir e recolher, a ordem de anexos, a deduplicação de diretivas, a contagem de unidades UTF-16 e o limite de um milhão de caracteres. Nenhuma mudança de estilo, identidade, payload, autorização, fila, persistência ou protocolo de provider.

## Decisão

- `src/components/Threads/ThreadMessageRow.tsx` normalizava todos os espaços em textos longos para depois exibir até 240 caracteres. O novo `promptPreview.ts` lê palavras só até distinguir o encaixe exato do corte. Conserva o tratamento distinto de espaços iniciais e reticências para prompts e blocos colados. Em entradas quase inteiramente compostas de espaços a leitura ainda pode percorrer o texto inteiro. O bloco expandido não calcula prévia.
- `shared/types/composer-context.ts` reutiliza uma única função de formação das seções. Na digitação soma comprimentos e separadores. No envio junta o texto como antes. A verificação de diretivas no rascunho continua necessária.
- A regra de apresentação permanece local ao renderer. Deslocar strings completas para um worker, addon ou daemon criaria cópia ou conversão e uma nova fronteira para obter poucas centenas de caracteres. O resultado da solução local não justifica esse custo. Nenhuma mudança em Rust nesta etapa.

## Experimento reproduzível

Node 22.22.2, Vitest, um worker, quatro aquecimentos e 32 medições por variante com ordem alternada. Mediana pelos dois valores centrais, p95 por posto mais próximo. Conferência do resultado a cada execução. O benchmark de contagem compara a montagem integral das seções com sua soma. O benchmark de prévia compara a expressão anterior com a função atual. Entradas sintéticas com texto, acentos, tabulações e quebras. Resultados em ms.

| Operação | p50 anterior | p50 atual | p95 anterior | p95 atual |
|---|---:|---:|---:|---:|
| Prévia, 4.096 caracteres | 0,04885 | 0,00775 | 0,0649 | 0,0109 |
| Prévia, 65.536 | 0,922 | 0,0105 | 3,0165 | 0,0255 |
| Prévia, 999.000 | 45,7411 | 0,0098 | 66,8228 | 0,0259 |
| Contagem com dois blocos de 490.000 | 0,2246 | 0,00325 | 1,3747 | 0,0088 |

Valores muito pequenos são sensíveis à resolução do relógio. Estes tempos excluem parsing dos delimitadores, montagem do React, layout, persistência e provedor. Não representam o ganho percentual do aplicativo.

Para reproduzir, definir `OXE_BENCH_PROMPT_PREVIEW=1` e executar `node node_modules/vitest/vitest.mjs run tests/unit/thread-prompt-preview.test.ts --maxWorkers=1 --reporter=verbose --silent=false`. Os testes funcionais incluem Unicode, CRLF, conteúdo só com espaços, palavra longa, 239–242 caracteres, duplicações, ordem e o limite de envio com variação de um caractere.

## Entrada real e streaming

Em `e2e/oxechat-codex-live.spec.ts`, a automação usa um projeto Git descartável, diretório de perfil e SQLite conferidos, acesso somente leitura, uma conversa e quatro envios sintéticos. O primeiro inicializa a sessão e os seguintes reutilizam o adaptador. O teste solicita uma resposta curta, uma tabela, blocos de código e a recuperação do contexto. Executar com `OXE_CHAT_LIVE=codex` apenas com autorização, usando `playwright.tools.config.ts`, um worker, zero retries e filtro `OxeChat live codex`. Para a série local usou-se o daemon da candidata com `OXESPACE_PTY_HOST=rust-daemon`, `OXESPACE_REQUIRE_RUST_DAEMON=1`, `OXESPACE_AGENT_ROLES=1` e `OXE_RUST_CHAT=resources`.

A sonda agora conserva o intervalo IPC até o primeiro quadro visível e acrescenta a quantidade de lotes, o intervalo até um fragmento não branco e o intervalo desde o último lote recebido antes do quadro. Um fragmento com sintaxe Markdown pode ainda não conter texto visível. Essas métricas não provam a causa de uma espera e não subtraem tempo do indicador original. Não armazenam conteúdo.

| Cenário | Enter até prompt, base | Enter até prompt, candidata | Primeiro IPC até resposta, base | Primeiro IPC até resposta, candidata | Último lote antes do quadro até resposta, candidata |
|---|---:|---:|---:|---:|---:|
| Mensagem curta | 42 | 32 | 30 | 24 | 24 |
| Tabela | 27 | 26 | 22 | 24 | 24 |
| Blocos de código | 30 | 22 | 238 | 272 | 39 |
| Retomada | 26 | 35 | 27 | 18 | 18 |

Tempos em milissegundos. Os oito envios passaram pelas verificações de resposta, streaming, conclusão e estado da sidebar. Em ambas as séries, o prompt apareceu abaixo da referência inicial. Não se pode atribuir a diferença entre séries ao novo algoritmo com somente quatro envios por versão e mensagens curtas.

Na resposta com código, o primeiro lote da candidata trouxe três caracteres, incluindo conteúdo não branco, sem corresponder ao detector de abertura de cerca Markdown isolada. O segundo lote chegou aproximadamente 233 ms depois. O primeiro quadro de resposta apareceu 39 ms após o segundo lote. Não houve tarefa longa registrada no período e o maior intervalo observado de quadros foi de 28 ms. O total continua em 272 ms desde o primeiro lote. A medição não permite determinar se o primeiro fragmento seria visível sozinho, nem qual parcela do intervalo entre lotes ocorreu no provedor ou no processamento local. Próximo ensaio recomendado com replay determinístico, usando primeiro fragmento curto visível, espaços, marcação incompleta e intervalos fixos entre dois lotes, sem exibir sintaxe parcial ou alterar o fluxo de eventos.

O ambiente teve concorrência de outros trabalhos. A primeira tentativa de build parou no controle de memória antes de compilar. A repetição iniciou com folga acima de 5 GiB livres e passou na validação do bundle. No encerramento desse ensaio do Codex, o processo saiu em 1.654 ms e o observador de fechamento levou 1.714 ms. Essa observação não substitui a série com 16 shells.

## Entrega e limites

Passaram 65 testes dirigidos em 12 suítes na primeira rodada e 15 testes em quatro suítes na rodada de confirmação, com sobreposição. Os dois benchmarks opcionais passaram em execução própria. O lint dirigido e o limite de tamanho dos arquivos passaram. Passaram também 18 testes de Markdown e projeção. O benchmark opcional de projeção foi executado separadamente com `OXE_STREAM_PROJECTION_BENCH=1`. Em mil turnos sintéticos, a projeção incremental já existente teve p95 de 0,116 ms e a reconstrução de referência, 1,460 ms. É um controle de componente, sem desenho de tela. A projeção não foi modificada.

No replay sintético do componente, `Oi!` foi legível na primeira renderização, enquanto três espaços e o prefixo `###` ficaram sem texto até a próxima parte. A segunda renderização produziu a resposta completa nos três casos. Isso caracteriza a diferença entre fragmento recebido e texto legível. Não identifica os três caracteres da execução real.

A verificação TypeScript passou no aplicativo, nos testes E2E e separadamente no arquivo de equivalência. Dados sem prompts ou respostas em `dist/perf/01c6fb5b6/win32-x64/{keys-base,keys-preview,prompt-bench}.json`. Nenhuma alteração aplicada automaticamente à instalação ou à main.

O pacote incremental depende da entrega de conexão. O cumulativo inclui as entregas anteriores. Para reverter só esta etapa, aplicar a reversão do incremental sobre a mesma árvore validada e recompilar. Não há migração de dados, flag ou mudança de protocolo. A instalação e o pacote assinado, as outras plataformas, o lint global, a suíte completa, a matriz visual de idiomas e temas e contas externas além de Codex não foram requalificados. A repetição com um milhão de caracteres foi feita na lógica de apresentação e contagem. O teste externo usa mensagens curtas, sem enviar uma carga de um milhão de caracteres ao provedor.
