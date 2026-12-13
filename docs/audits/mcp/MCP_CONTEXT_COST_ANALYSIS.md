# Custo de contexto do MCP próprio

Auditoria de 12/12/2026 · 1.6.14 · 585f88d7 com alterações locais. [Dados](evidence/benchmark.json), [reprodução](MCP_PERFORMANCE_BENCHMARK.md), [inventário](MCP_TOOL_INVENTORY.md).

## Onde se paga

1. **Catálogo interno**. O array de 84 descritores retornado por `activeTools` mede 62.328 bytes, 62.324 caracteres, 14.520 tokens o200k e 14.111 cl100k em JSON compacto. O servidor interno mapeia todos antes da filtragem (`electron/main/mcp-internal/tool-registry.ts:485-491`, `local-rpc-server.ts:122-124`).
2. **Anúncio**. O bridge filtra por plano depois do POST, em `resources/mcp-bridge/oxespace-mcp.cjs:245-255`. Sem filtro anuncia 84. Em modo desconectado ou entrada duplicada que cedeu a sessão, zero. O tráfego HTTP interno ainda carrega o catálogo inteiro em cada listagem conectada normal. O campo id interno é um UUID e difere do id curto medido no stdio.
3. **Carga pelo cliente**. O cliente de teste leu integralmente a lista irrestrita 51 vezes para cada tamanho medido a partir de 50. Não sabemos quais descritores cada CLI guarda nesta versão.
4. **Contexto**. O cliente pode converter, prefixar nomes, cachear, resumir ou adiar schemas. Contar lista serializada não mede consumo faturado.
5. **Seleção**. O [ensaio lexical](MCP_TOOL_SELECTION_BENCHMARK.md) mede candidatos recuperados. Nenhuma decisão de LLM foi inferida daí.
6. **Execução**. Medimos os resultados dos handlers de capabilities e search em isolamento. Não há telemetria da frequência de uso em produção nesta amostra.

## Medida direta

Node 22.22.2, UTF-8, caracteres em pontos de código, JSON.stringify sem indentação, gpt-tokenizer 4.1.0 com duas codificações. Tokens exatos para a string local e estimativas de ordem de grandeza para contextos compatíveis. Não há identificação de tokenizer efetivo de provider nesta sessão. Para parcelas, concatenamos valores serializados de cada campo, sem chaves externas ou separadores. Metadados são objetos com os campos restantes. O envelope de lista usa JSON-RPC id 2, sem LF (adicionar 1 byte para framing). Tokens de parcelas não são aditivos por causa da segmentação.

Parcela | n | bytes | caracteres | o200k_base | cl100k_base
---|---:|---:|---:|---:|---:
Nomes |84|2024|2024|558|543
Descrições |84|21875|21873|4836|4819
Entrada |84|34336|34334|8349|7979
Saída declarada |0|0|0|0|0
Metadados |7|739|739|196|189
Chaves, separadores e envelope residuais | |3398|3398|—|—
Resposta completa |84|62372|62368|14536|14126
Array só de nomes |84|2109|2109|558|543
Instruções brutas do initialize |1|321|321|75|73

Há 325 propriedades de primeiro nível, 91 entradas required e profundidade JSON máxima 7 (containers incluindo arrays). Cinco conjuntos de schemas idênticos por serialização reúnem 22 tools. Por exemplo, status/result de Work e de delegação recebem taskId, e execute/explain compartilham forma. Entre 3.486 pares, 11 pares de nomes e dois de descrições têm Jaccard ≥0,50 (palavras ASCII de ≥2 letras/dígitos em minúsculas, sem oxespace). Maior semelhança em nomes entre mcp_servers e mcp_servers_change (0,667), em descrições entre work_status e work_result (0,556). Similaridade aponta revisão de verbo, efeito e objeto. Mesma forma de entrada não implica intercambialidade.

## Projeções com os planos reais

Executamos sessionToolPlan com defaults, sem papel especial, restrição adicional ou projeto personalizado. Cruzamento dos nomes com registro, nenhum ausente. Linhas são cenários anteriores a alterações específicas do adaptador. Ver `electron/main/services/conversation/tool-groups.ts:55-109`, `thread-runtime.ts:105`, `thread-mcp.ts:128-136`.

Plano | tools | bytes da resposta | o200k lista | o200k nomes sem prefixo
---|---:|---:|---:|---:
Claude com busca |60|46235|10740|398
Claude sem busca |7|4790|1078|47
Codex ou Antigravity com oferta ampla |61|47306|10972|404
Entrada do projeto .mcp.json |13|7400|1649|85

O custo local da lista compacta de sete cai 92,6% contra a integral. A hipótese de economia para o modelo exige que ele recebesse as duas listas integralmente. Um cliente que só injeta nomes de 61 já usaria menos tokens nessa parcela que sete schemas completos. As instruções de inicialização fixas mencionam ferramentas que podem faltar no plano (`oxespace-mcp.cjs:49,229-235`).

## Escala simulada

Prefixo em ordem de registro até 84, depois repetição cíclica com sufixo numérico único. Reproduz a distribuição empírica a cada ciclo, com viés de ordem nos prefixos. Uma realização por tamanho, sem extrapolar variedade semântica. Última coluna é fração de 128.000 posições se a resposta inteira entrasse uma vez sem transformação.

n | bytes | caracteres | o200k | cl100k | o200k só nomes | % hipotética
---|---:|---:|---:|---:|---:|---:
10|6268|6266|1429|1379|74|1,1
25|14852|14850|3486|3348|178|2,7
50|35133|35131|8274|8009|334|6,5
84|62372|62368|14536|14126|558|11,4
100|72773|72767|16959|16462|707|13,2
250|185599|185587|43537|42314|1990|34,0
500|372131|372107|87401|84955|4146|68,3
1000|744097|744049|174814|169926|8459|136,6

Crescimento aproximadamente linear do payload neste ensaio. Em 500, restariam 40.599 posições hipotéticas para instruções, histórico, código, documentos e resposta. Em mil excederia a janela mesmo sem histórico. Nomes também crescem linearmente. O conjunto de pares para revisão cresce quadraticamente. Ciclos de busca e nova listagem podem multiplicar custo, sem evidência de uma curva universal de erro ou latência de inferência.

**Inicialização** paga processo, negociação e instruções. **Sessão** paga listagens e repetições por atualização ou reconexão. **Requisição** paga o prefixo realmente injetado mais resultados e conversa. Para T tokens incrementais por requisição em R requisições, fração f em cache e preços por milhão P e Pc, custo incremental hipotético = R × T × ((1−f)P + fPc) / 10⁶, acrescido de eventuais escritas. Com dez repetições integrais seriam 145.360 tokens de entrada antes de descontos. Prefixo estável pode ajudar o cache, mudança de ordem ou autorização pode invalidá-lo. Cache não libera posições da janela. Sem preços, usage e breakdown de cache do provider, não há custo monetário ou latência de inferência medidos.

**Evidência histórica, não reproduzida**. [T8 de 30/10/2026](../../validation/tool-groups-cost-1.4.md#real-session-t6-method-2026-10-30), linhas 30–69, reporta Claude Code 2.1.314 com incremento de 19.875 tokens sem busca e 1.686 com busca e 72 nomes, em baselines diferentes. Codex CLI 0.155.1 registrou 19.958 sem ferramentas e 19.880 com core e enable, e não recarregou a lista nessa sessão. Isso impede converter diretamente o proxy de caracteres de `electron/main/mcp-internal/tool-cost.ts:7-15` em cobrança. O número histórico de tools difere do snapshot atual.

## Poluição por respostas

JSON de CallToolResult sem envelope. Autenticação simulada de thread, workspace demo, nenhum conector externo. UUID de capabilities introduz pequena variação na tokenização.

Resultado | bytes | caracteres | o200k | cl100k
---|---:|---:|---:|---:
capabilities |8831|8831|2025|2006
tools_search git diff |3761|3757|844|839
Log sintético 2.500 linhas |88927|88927|21511|21510
Mesmo log limitado |33043|33039|7867|7865

O inventário de capabilities sozinho ultrapassa os sete schemas do plano compacto. `tool-registry.ts:164-182` percorre o catálogo, não a lista efetivamente exibida pelo bridge. `tool-result-bound.ts:8-10,32-100` em electron/main/mcp-internal agrega texto, compacta e corta 60/40. A amostra preservou 32.064 unidades UTF-16 com marcador sobre limite de 32.000, sem persistir. O marcador em KB deriva de caracteres. O corte pode quebrar JSON textual e os blocos de imagem passam à parte. Salvamento opcional por sete dias não garante recuperação em todos os perfis. Nenhum recurso MCP foi transferido no ensaio. Tamanho de imagens, logs, histórico, diffs e consultas reais não amostrado.

Recomenda-se projetar antes de serializar e redigir antes de salvar. Para listagens, cursor opaco vinculado a principal, snapshot, ordenação e escopo. Para diff, arquivo e hunk. Para histórico, cursor desde o último evento. Para terminal, offset e relógio. Para dados, colunas e linhas autorizadas. Sempre expor tamanho total quando conhecido, unidades, truncated, nextCursor ou artifactRef com TTL, razão de indisponibilidade e nova autorização no acesso. Manter JSON válido e limites independentes para mídia, bytes e texto. Separar resumos derivados dos registros originais e sinalizar conteúdo não confiável.
