# OxeChat · tabelas durante o streaming

Candidata A1b e instrumentação parcial I0. Substitui integralmente o patch A1. Base 1.6.25, 6a16b0a1a. O ponto de intervenção comum a todos os providers é a apresentação de Markdown. A operação de parse custou cerca de 101 ms de mediana na fixture L0 de 500 linhas. A paginação do DOM só ocorre depois desse trabalho. O limite anterior de frequência de 50 ms também permitia uma única chamada muito longa.

## Decisão e limites

- Reutilizar o Web Worker e o parser GFM existentes. Uma implementação nativa acrescentaria a travessia entre processos e exigiria validar outra gramática. A primeira intervenção mede se o próprio trabalho da interface pode ser reduzido com o parser atual.
- Detectar um possível delimitador de tabela. A partir de 512 caracteres, encaminhar ao worker se houver mais de 120 linhas, mais de 512 barras verticais ou pelo menos 8.192 caracteres. São parâmetros experimentais. Um delimitador em um bloco de código pode encaminhar mais trabalho ao worker sem alterar a gramática.
- Manter até dois pedidos enviados ao worker, um deles no máximo para tabela pesada. Desanexar ouvintes obsoletos e remover revisões pendentes sem consumidores. Um pedido já enviado termina. Uma resposta sem consumidores de tabela pesada não alimenta o cache. Uma tabela única mantém sua página ao concluir o streaming e pode preservar o prefixo formatado enquanto chegam linhas adicionais.
- Para tabelas simples de pelo menos 4.096 caracteres, mais de 64 linhas de dados e linhas delimitadas de até 512 caracteres, repetir o cabeçalho e combinar os corpos em blocos de 64 linhas no worker. Ceder o controle entre blocos. Referências, barras invertidas, cifrões, CRLF, blocos mistos ou linhas abertas usam o parse integral. O sanitizador continua no renderer. Não há garantia de interrupção imediata durante uma chamada integral.
- Para linhas literais retangulares com barras externas, deixar o remark validar o cabeçalho e o alinhamento, preencher as células de texto em mdast e continuar pelo mesmo conversor, enriquecimento e sanitizador. O atalho só aceita letras, marcas combinantes, números, espaços ASCII e uma lista restrita de sinais. Referências, URLs, escapes, marcação, larguras divergentes ou células ambíguas seguem o parser geral. A mesma função atende tabelas curtas e fatias do worker. Nenhum runtime adicional.
- O aquecimento ocioso do parser principal é dispensado se o parser já foi utilizado. O ensaio mede também os tamanhos das entradas síncronas sintéticas, sem capturar texto. Nenhuma entrada síncrona é aceita nas amostras sequenciais de 250 e 500 linhas.
- Sem worker disponível, exibir o texto escapado de tabelas pesadas e impedir a gravação desse resultado no cache rico. Uma nova montagem pode tentar o worker novamente. O texto persistido, contratos dos providers, MCP e eventos continuam intactos.
- O diário local aceita cinco nomes fixos adicionais. `stream:split` mede a divisão, `stream:parse` o parser síncrono, `stream:queue` a espera antes de postar um pedido instrumentado, `stream:worker` o percurso de ida e volta e `stream:tree` a preparação de JSX. A ida e volta inclui fila interna e cópias. São distribuições de amostras distintas, sem identificadores ou conteúdo. Não somar seus percentis. O commit de texto pode anteceder a tabela rica.

## Como repetir

Usar duas worktrees com as mesmas dependências. Conferir que a base está limpa em src e electron. Na candidata, usar o Chromium do Playwright ou indicar o caminho de um executável compatível em OXE_CHROMIUM. Executar em série, em máquina sem outra compilação ativa para qualificação.

```sh
node scripts/run-native-verification.mjs
node scripts/test-electron.mjs --maxWorkers=1 tests/unit/thread-markdown-table-worker.test.tsx tests/unit/thread-worker-slices.test.ts tests/unit/thread-render-budget.test.tsx tests/unit/thread-markdown-streaming-shift.test.tsx tests/unit/thread-markdown-first-open.test.tsx tests/unit/perf-journal.test.ts
node scripts/bench-thread-tables.mjs ../base-1625 24
npm run build
```

Após o build executar com OXE_CHAT_BENCH=1 e OXE_CHAT_RUNS=6 no ambiente, usando uma tela de teste. Os perfis são temporários e os providers, simulados. Para os cenários de tabela usar o IPC real, abrir 50 linhas, avançar a 250 durante a digitação e concluir 500. Expandir as páginas por teclado e conferir o rascunho e a ordem completa. O ensaio separado de texto curto mede 120 marcadores nas seis repetições.

```sh
node node_modules/@playwright/test/cli.js test e2e/oxechat-stream-tables.spec.ts e2e/oxechat-stream-perf.spec.ts --workers=1
```

O script de benchmark compila o componente real em modo produção com esbuild e abre um Chromium headless com perfil temporário. O servidor efêmero de loopback serve os arquivos gerados em memória. O caminho do worker é ajustado para esse servidor. A inicialização via Vite do pacote deve ser verificada separadamente. Uma passagem de aquecimento é descartada. A cada par a ordem das versões alterna. Cada página nova testa 50, 100, 250 e 500 linhas nessa ordem, para que a primeira amostra inclua a partida a frio. Um único par de 4.000 linhas substitui a rajada naquele ciclo. Apenas result.json em dist/thread-tables-* indica uma execução completa.

- sync mede montagem e primeiro commit síncrono por flushSync. raf mede a próxima oportunidade de quadro. rich aguarda a primeira página formatada pelo DOM. O quadro não mede apresentação física.
- bursts mede dez entregas de 50 linhas espaçadas por temporizadores de 24 ms, seguidas de conclusão. Os intervalos incluem o trabalho local e o temporizador. Depois da medição, abrir as quatro páginas restantes e verificar conteúdo e ordem.
- probes mede também uma tabela de 250 linhas em uma página nova (cold) e após a resposta do worker para uma mensagem curta (warm). A espera pelo worker é confirmada mesmo se o fallback no primeiro quadro tiver entregue a resposta curta. O aquecimento ocorre fora da medição. Os campos outbound, work e inbound usam relógios com timeOrigin em cada contexto. Incluem, respectivamente, envio com possível partida e espera por pedidos anteriores, processamento com pausas e entrega que pode incluir a espera pela interface. Valores submilissegundo têm resolução limitada. O caso sequencial aguarda a árvore da consulta anterior, que pode ser provisória durante a partida. As sondas separam esse efeito. O script injeta as sondas apenas nos builds em memória. Os digests identificam esses bundles e não são hashes de binários publicados.
- Para promoção, medir também envio até o primeiro feedback e evento até commit no Electron empacotado, com dois painéis, seleção, temas, idiomas, links, tabelas mistas e falhas. Metas iniciais de feedback abaixo de 100 ms, p95 local abaixo de 50 ms e nenhum parse síncrono da tabela de 500 linhas. Investigar regressões de latência rica, memória ou cancelamento antes da promoção.
- Para reverter, reverter a unidade A1/I0 e recompilar. Não há mudança de banco, contrato externo ou binário nativo. Repetir os testes de primeiro acesso, cache e streaming e verificar o caminho Vite no pacote restaurado.
