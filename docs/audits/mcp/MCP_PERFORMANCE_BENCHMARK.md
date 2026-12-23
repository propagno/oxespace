# Escalabilidade do servidor, do cliente e do contexto

**Resultado observado**. A ponte real entregou mil descritores sintéticos. Na máquina de auditoria, p95 quente subiu de 8,48 ms em 84 para 667,94 ms em mil. Cada nova listagem repetiu o POST interno. Essa latência inclui processos, I/O e o cliente de ensaio. Não representa o desempenho da aplicação completa, nem um SLA.

## Reprodução isolada

Rodar da raiz com as dependências do repositório já instaladas. Os comandos regeneram arquivos de evidência. Node v22.22.2, Windows, Intel i7-11370H 3,30 GHz, gpt-tokenizer 4.1.0. [Script](evidence/bench.cjs) e [saída](evidence/benchmark.json). O script verifica igualdade do catálogo extraído com a execução em memória.

```powershell
node docs/audits/mcp/evidence/extract.cjs
node docs/audits/mcp/evidence/bench.cjs
```

Uma rodada, tamanhos em ordem crescente, sem isolamento de CPU ou GC, sob carga compartilhada. Um processo filho novo para cada n ≥ 50, com `resources/mcp-bridge/oxespace-mcp.cjs` real, ambiente mínimo e endpoint HTTP de teste em porta efêmera loopback. Cliente Node manda initialize, initialized e apenas tools/list. O stub responde à lista com os descritores, sem banco, segredo real, Electron ou execução de mutações. Prefixos do catálogo e réplicas conforme [contexto](MCP_CONTEXT_COST_ANALYSIS.md). Sem flags de filtro. Latência desde o envio até parse e conferência da contagem, precisão indicada em ms, percentis por posto superior. Uma partida incluindo spawn, uma primeira lista, 30 sequenciais quentes e cinco lotes de quatro pedidos sobre o mesmo stdio, 51 POST por tamanho. São 306 respostas. Nenhum retry observado. Quatro pedidos concorrentes não simulam quatro sessões.

n | partida | 1ª lista | quente p50 / p95 | concorrente por pedido p50 / p95 | CPU ms em 30 | Δ RSS MiB
---|---:|---:|---:|---:|---:|---:
50|732,5|65,6|3,48 / 5,36|5,00 / 10,04|47|1,80
84|761,7|86,2|5,07 / 8,48|8,30 / 12,56|63|1,13
100|1302,7|79,2|6,54 / 16,06|13,76 / 19,77|47|13,09
250|1225,2|217,6|53,99 / 141,18|159,77 / 331,87|235|4,04
500|553,1|286,2|88,55 / 139,48|142,71 / 244,37|468|7,86
1000|1529,7|1583,6|264,80 / 667,94|558,12 / 1527,39|593|22,68

CPU = processo pai (cliente, stub e runtime do ensaio) durante as 30 chamadas sequenciais. RSS = diferença do mesmo processo entre após a primeira lista e após os dois blocos quentes. Excluem o processo filho. A variação não demonstra vazamento. Partida antecede a primeira lista e desconhece n. Sua dispersão mostra ruído ambiental considerável.

## Operações síncronas em memória

Cinco aquecimentos, 50 amostras por operação, ms p50 / p95. Última coluna mede p50 de um Map hipotético construído para nomes. A busca usa `rankToolCandidates` real, consulta git diff, oito vencedores, sem I/O ou bloqueador de política. Ver `electron/main/mcp-internal/tool-search.ts:95-208`.

n | JSON.stringify | JSON.parse | ranking | construir Map p50
---|---:|---:|---:|---:
50|0,30 / 1,44|0,31 / 0,57|0,32 / 0,59|0,007
84|0,37 / 0,60|0,55 / 1,44|0,67 / 1,49|0,007
100|0,54 / 3,14|0,68 / 6,86|0,75 / 1,87|0,008
250|1,57 / 6,56|2,21 / 13,37|1,44 / 3,31|0,016
500|3,42 / 26,46|4,09 / 8,12|3,28 / 21,53|0,031
1000|10,13 / 27,71|13,39 / 28,29|7,82 / 45,37|0,071

A consulta de último elemento com Array.find análogo ao `tool-registry.ts:489-491` teve p50 de 0,0013 ms em 84 e 0,0169 ms em mil, perto da resolução útil. Alterar apenas o lookup não resolve a lista. Inicialização única do bundle em memória (registro, busca, dependências, projeção e planos, excluindo build e compilação da função) levou 217,68 ms. Registro isolado não separável nesse ensaio por construção estática. A estimativa submilissegundo nos comentários de tool-search não se sustentou como garantia em 250. Na execução direta com contexto de teste, após a primeira invocação, 50 chamadas de capabilities custaram 0,21 / 0,42 ms e de tools_search 0,61 / 6,43 ms. Incluem validação própria. Não há medição independente de validação JSON Schema nem de outros handlers.

## Limites e decisão

- **Servidor**. `local-rpc-server.ts:122-124` recria o array. `oxespace-mcp.cjs:131-193,245-254,277-296` acumula texto HTTP, parseia, cria Set, filtra, serializa e recebe linhas por buffer. O envio na função send ignora o retorno de stdout.write. Grandes respostas concorrentes podem reter buffers. JSON e ranking ocupam o event loop de forma síncrona. A busca percorre N candidatos e ordena M matches, O(N × custo do texto + M log M). O tamanho transferido cresce quase linearmente, a latência medida cresce mais neste intervalo. Uma rodada ruidosa não determina a lei assintótica do transporte. Não se isolou custo de IPC Electron, reuso de sockets pelo agente HTTP, picos de heap ou eventual leak.
- **Cliente**. Medimos parse genérico e caminho completo do cliente mínimo. Não medimos UI, cache ou transformação de schemas por CLIs reais. Instrumentar tempo por página, acerto por revisão e latência até exposição utilizável. Se introduzir paginação, verificar consumidores que param na primeira página e ordem determinística durante alterações.
- **Modelo**. [Tokenização](MCP_CONTEXT_COST_ANALYSIS.md) e [recuperação](MCP_TOOL_SELECTION_BENCHMARK.md) têm limites próprios. Transporte bem-sucedido não demonstra que o modelo consegue usar mil operações.

**Experimento recomendado**. Comparar atual com snapshot imutável por revisão do catálogo e projeção do plano já no servidor, separando cache de metadados públicos por escopo e decisão de execução sempre renovada. Invalidar na revogação. Medir busca com campos normalizados pré-computados, limite de concorrência, filas justas por sessão, drain de stdout, limites por mensagem e encerramento de desconectados. Repetir dez lotes em ordem embaralhada, CI dedicado, 1/4/16 sessões, teste sustentado e descarte até estabilizar recursos. Registrar p50/95/99, event-loop delay, CPU/RSS por processo, sockets, erros, latência de cancelamento e revisão observada em cada sessão. Para liberar, exigir zero divergência de exposição autorizada e zero resposta perdida, com p95 e memória dentro do intervalo de referência repetido ou melhoria demonstrada.
