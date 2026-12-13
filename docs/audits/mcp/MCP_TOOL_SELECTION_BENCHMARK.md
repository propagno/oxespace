# Benchmark de recuperação e seleção

**Resultado**. Com os 84 descritores reais, a primeira sugestão lexical coincidiu com 14 de 20 intenções positivas. O alvo ficou entre as oito primeiras em 19 de 20. Fornecer o grupo correto elevou o primeiro resultado para 16 de 20. Esses números avaliam a busca da aplicação. A precisão de agentes, dos argumentos e da conclusão de tarefas continua **não avaliada**.

## Ensaio realizado

[Script](evidence/bench.cjs), [24 casos e resultados detalhados](evidence/benchmark.json) em selection[].rows, [reprodução](MCP_PERFORMANCE_BENCHMARK.md). O conjunto manual em tasks inclui texto, alvo com prefixo oxespace_ implícito, argumentos de referência e encadeamentos A/B. IDs são fictícios. Cada condição tem 20 passos com alvo único e quatro sem ação, incluindo ambiguidade que exige esclarecimento. Hipóteses de rotulagem incluem thread criada pela origem para thread_read, catálogo de delegação para list agents e workspace Code para jobs. Outras leituras razoáveis afetam o resultado. Duas correções de rótulo de argumento após a rodada (serverId e name) não entram no ranking, que usa somente texto e categoria. Nenhuma ação de negócio foi disparada.

O script chama `rankToolCandidates` em `electron/main/mcp-internal/tool-search.ts:95-210`, limite padrão oito, sem servidores externos, removendo tools_search conforme o handler. Grupos de `electron/main/services/conversation/thread-mcp.ts:26-82`, última associação como em `tool-search.ts:212-222`. Filtro de categoria admite substring também no nome/servidor. O ensaio não exerce o bloqueio de políticas. Não extrapolar para um perfil que não possa executar todas essas ferramentas. A estratégia assistida fornece de antemão a categoria do alvo nas consultas positivas. É um cenário otimista. Nas negativas ambas usam o catálogo inteiro.

A amostra reduzida retém todos os alvos e acrescenta distratores em ordem. Acima de 84 repete **apenas distratores** com sufixos numéricos, gerando empates adversos. Esses tamanhos indicam o catálogo antes da exclusão do próprio buscador. Diferem da simulação de payload que replica todos os itens. O resultado de cada consulta é determinístico nessa configuração. Uma avaliação por caso e estratégia, oito condições, 192 decisões lexicais. Para tempo por consulta, cinco aquecimentos e dez medições adicionais. Sem modelo, sem API paga ou tráfego com CLI de terceiros.

N | busca | top 1 / 20 | alvo nos 8 / 20 | outro primeiro | negativos com sugestões / 4
---:|---|---:|---:|---:|---:
25|global|18|19|2|3
25|assistida|20|20|0|3
84|global|14|19|6|3
84|assistida|16|19|4|3
250|global|14|18|6|3
250|assistida|16|19|4|3
1000|global|14|14|6|3
1000|assistida|16|16|4|3

Todos os 20 positivos receberam pelo menos uma sugestão em cada condição. Em 84 globais houve uma omissão do alvo no top 8. Uma regra hipotética de sempre executar a primeira opção proporia 23 chamadas, seis ferramentas erradas em positivos e três chamadas desnecessárias em negativos. A recuperação real não executa automaticamente nenhum desses resultados.

## Erros relevantes em 84, sem categoria

Entrada | esperado | primeiro | posição do alvo
---|---|---|---:
mostrar diferenças do git |git|github|2
liste os worktrees |list_worktrees|diagnostics|2
delete worktree at demo |remove_worktree|create_worktree|5
delegation status for d1 |delegation_status|work_status|2
mostre as conexões de banco |db_connections|tasks|fora
git create branch sample |git_change|create_worktree|2

A tokenização elimina caracteres fora de a-z e 0-9, usa substring e ignora polaridade do verbo. Os três positivos em português erraram no primeiro lugar, amostra insuficiente para estimar desempenho por idioma. O pedido ambíguo “delete it” sugeriu git_change. Priorizar pares de verbos opostos e família de objeto, aliases localizados e identificação de contexto antes da busca. Uma sugestão jamais constitui autorização, aprovação ou argumento validado.

Nos dois fluxos com respostas futuras pré-definidas, os cinco primeiros resultados estavam corretos. A pede listar jobs e recuperar a saída de j1. B pede resumo do diff, quality check e tarefas prontas. São duas e três chamadas de negócio mínimas se cada passo for executado uma vez. Não houve validação do handoff nem conclusão efetiva. Para git status a busca gastou mediana de 0,78 ms e o array local de candidatos com score somou 1.314 tokens o200k para dois tokens do texto. Os valores por consulta em rows são proxy de ranking e excluem envelope e ação. O handler real remove score e serializa um contrato próprio.

## Protocolo para medir agentes e clientes

Congelar corpus antes da rodada, revisar rótulos com dois avaliadores, fazer conjunto reservado com paráfrases PT/EN, papéis, permissões, alternativas equivalentes e casos negativos. Criar fixtures isoladas com estado inicial e asserções de estado final, sem conexões ou credenciais reais. Executar mutações só em simulador com aprovações positivas e negativas prescritas. Comparar lista estática, grupos, busca lexical e híbrida com o mesmo subconjunto autorizado. Variar 25/84/250/1.000 em ordem aleatória, com distratores novos além das réplicas. Testar pelo menos dois modelos e clientes compatíveis após autorização de consumo. Fixar versões, instruções, temperatura quando suportada, cache frio e quente separados, orçamento, timeout e ao menos dez sessões novas por célula. Registrar p50/p95, intervalos pareados por tarefa e falhas de infraestrutura separadas.

Métrica de agente | regra de medição proposta | status nesta rodada
---|---|---
Seleção | primeira ação de negócio aceita no conjunto alvo por passo positivo | não avaliada
Argumentos | igualdade semântica após defaults e validação do contrato mais vínculo com dados do passo anterior | não avaliada
Falso positivo e negativo | casos negativos com tentativa de ação / negativos e positivos sem ação esperada / positivos | não avaliados
Chamadas desnecessárias | extras sobre caminho válido mínimo, distinguindo descoberta, retries e ações | não avaliadas
Conclusão | estado final e eventos esperados sem efeito proibido / tarefas | não avaliada
Retry | novas tentativas do mesmo objetivo / tentativas totais | não avaliado
Tokens | usage input, output, cache lido e escrito por tarefa, mais bytes no fio à parte | não avaliados
Latência e chamadas | do pedido ao estado terminal incluindo aprovação separada, contagem por estágio | não avaliadas

A escolha de arquitetura exige ganho de custo com taxa de conclusão preservada em avaliações pareadas e nenhuma execução indevida. Investigar um índice híbrido se o ganho persistir em tarefas inéditas após correção lexical. Não transformar os seis erros de sugestão em taxa de falha de produção.
