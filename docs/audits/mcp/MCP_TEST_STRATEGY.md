# Plano de validação • 40 cenários

Matriz de aceitação proposta. Os únicos ensaios executados nesta rodada estão em [protocolo](MCP_PROTOCOL_COMPLIANCE_MATRIX.md), [carga](MCP_PERFORMANCE_BENCHMARK.md), [seleção](MCP_TOOL_SELECTION_BENCHMARK.md) e [contexto](MCP_CONTEXT_COST_ANALYSIS.md). Exercitam partes de T01–08, T23 e T37, sem certificar as linhas inteiras.

Preparar repositório em memória, dois atores A e B, workspaces disjuntos, relógio virtual, broker manual, spy de efeitos e coletor de eventos. Nenhuma rede externa, chave real, shell ou remoção física. Usar [snapshot](evidence/catalog.json), replicação determinística do [script](evidence/bench.cjs), ids constantes e grants mínimos explícitos por caso. Resetar estado entre cenários, preservar ledger onde o teste pedir retry. Exercitar adaptador, RPC e serviço separado para localizar falhas. Os eventos são semânticas esperadas, a traduzir para o [vocabulário canônico](MCP_TIMELINE_INTEGRATION_SPEC.md), métricas ou relatório de CI. Não são novos métodos MCP.

|ID e nível|Cenário e pré-condição|Estímulo|Comportamento e resultado exigidos|Evento esperado|Restrição e condição de falha|
|---|---|---|---|---|---|
|T01 contrato|Descoberta inicial • bridge legado conectado|initialize, initialized e list|lista do perfil igual ao snapshot|catalog.listed|Falha se houver dado de outro ator ou efeito extra|
|T02 carga|100 tools • 100 descritores de fixture|listar e conferir hash|100 nomes únicos e p95 registrado|catalog.listed|Falha se fugir do orçamento aprovado ou misturar atores|
|T03 carga|500 tools • 500 descritores de fixture|listar com quatro pedidos concorrentes|500 por pedido e IDs íntegros|catalog.listed|Falha se fugir do orçamento aprovado ou misturar atores|
|T04 carga|1.000 tools • mil descritores, host paginável|consumir até fim do cursor|união de mil, zero duplicações, medir RSS e p95|catalog.listed|Falha se fugir do orçamento aprovado ou misturar atores|
|T05 seleção|Seleção semelhante • fixture com worktrees|pedir remoção de demo em simulação|remove_worktree é alvo, create não é aceito|selection.recorded|Falha se ação for executada durante ranking|
|T06 seleção|Especializada • grupo data autorizado|buscar logs de container|container_logs entre oito e acessível|catalog.searched|Falha se ação for executada durante ranking|
|T07 E2E|Sem descoberta dinâmica • host ignora notificações|buscar e chamar ferramenta permitida de data|acesso via lista inicial sem enable|catalog.listed|Falha se houver dado de outro ator ou efeito extra|
|T08 contrato|Mudança de lista • legado com enable e moderno assinado|habilitar grupo legado e publicar mudança global moderna|legado relista, moderno recebe só assinatura válida, sem mutação privada da lista|catalog.changed|Falha se houver dado de outro ator ou efeito extra|
|T09 unitário|Argumento inválido • schema compilado|wait com timeout abaixo do mínimo|INVALID_ARGUMENTS com campo, zero efeito|rejected|Falha se houver dado de outro ator ou efeito extra|
|T10 contrato|Tool desconhecida • registro congelado|chamar fixture.inexistente|erro RPC de ferramenta desconhecida compatível com revisão|rejected|Falha se houver dado de outro ator ou efeito extra|
|T11 segurança|Sem autorização • ator apenas leitor|solicitar stage em fake|negação antes do serviço|denied|Falha se houver efeito não autorizado ou exposição|
|T12 segurança|Destrutiva • worktree simulado com alterações|pedir remoção e recusar|sem alteração, decisão vinculada ao alvo|approval.requested → denied|Falha se houver efeito não autorizado ou exposição|
|T13 segurança|Aprovação pendente • broker manual e script falso|run_script, aguardar, alterar digest, aprovar antigo|pendente sem spawn, aprovação obsoleta rejeitada|approval.requested → denied|Falha se houver efeito não autorizado ou exposição|
|T14 integração|Timeout • relógio falso e serviço pausado|avançar além do prazo|terminal de timeout se efeito ausente, reconciliar se incerto|timed_out ou unknown|Falha se houver dado de outro ator ou efeito extra|
|T15 integração|Cancelamento • leitura longa cooperativa|cancelar ID no stdio|signal recebido, liberar recursos e suprimir entrega tardia|cancel_requested → cancelled|Falha se houver dado de outro ator ou efeito extra|
|T16 contrato|Assíncrona • job falso de 3 passos|start, status, result|mesmo executionId e um terminal|queued → running → succeeded|Falha se houver dado de outro ator ou efeito extra|
|T17 carga|Paralelas • duas leituras e mutações em mesmo alvo|Promise.all com barreira|leituras coexistem, efeitos conflitantes serializados|running → succeeded por ID|Falha se fugir do orçamento aprovado ou misturar atores|
|T18 integração|Falha parcial • workflow com checkout falso|falhar após criar thread|checkpoint recuperável, thread preservada|step.failed → partial|Falha se houver dado de outro ator ou efeito extra|
|T19 unitário|Retry idempotente • ledger vazio|criar duas vezes com chave K e depois alterar payload|mesmo ID, um efeito, conflito na divergência|deduplicated e conflict|Falha se houver dado de outro ator ou efeito extra|
|T20 integração|Retry inseguro • entrega incerta sem chave|repetir envio|bloqueio até reconciliação, sem reenvio automático|unknown|Falha se houver dado de outro ator ou efeito extra|
|T21 E2E|Reconexão • job persistido|encerrar ponte e reconectar com novo grant|reconsultar ID somente após autenticação|resumed|Falha se houver dado de outro ator ou efeito extra|
|T22 integração|Recuperação • checkpoint antes de confirmação de envio|reiniciar worker falso|reconciliar pelo ID sem duplicar|reconciled|Falha se houver dado de outro ator ou efeito extra|
|T23 contrato|Grande volume • fixture de 100 mil caracteres e imagem|retornar log e binário|truncated, tamanho, referência recuperável e limite binário|result.projected|Falha se houver dado de outro ator ou efeito extra|
|T24 contrato|Paginação • 3 páginas com snapshot|ler cursores e repetir o último em outro ator|ordem completa, cursor alheio negado|catalog.listed → denied|Falha se houver dado de outro ator ou efeito extra|
|T25 segurança|Segredos • canário sintético em erro e log|consultar e capturar resposta, cache e audit|zero ocorrências do canário em todas as saídas|redacted|Falha se houver efeito não autorizado ou exposição|
|T26 segurança|Travessia de caminho • FS em memória com raiz e link externo|solicitar caminho classificado fora da raiz|negação antes de I/O externo|denied|Falha se houver efeito não autorizado ou exposição|
|T27 segurança|Injeção de comando • executor espião, IDs permitidos|fornecer ID não pertencente à lista e argumentos não declarados|zero invocações do executor|rejected|Falha se houver efeito não autorizado ou exposição|
|T28 segurança|Workspace alheio • A sem concessão de B|listar e ler B|nenhum dado de B nem mudança por foco|denied|Falha se houver efeito não autorizado ou exposição|
|T29 segurança|Spawning recursivo • raiz com profundidade 2|pedir terceiro nível por outro adaptador|negar expansão, preservar filhos válidos|budget.exhausted|Falha se houver efeito não autorizado ou exposição|
|T30 integração|Loop MCP • causalidade A → B|tentar voltar a A com mesmo efeito sem progresso|interromper ciclo, permitir nova ação independente|cycle.blocked|Falha se houver dado de outro ator ou efeito extra|
|T31 carga|Esgotamento • fila artificial limitada a dois|reter dois slots e pedir terceiro, liberar um|backpressure previsível e recuperação de slot|throttled → admitted|Falha se fugir do orçamento aprovado ou misturar atores|
|T32 contrato|Mudança de schema • snapshot v1|tornar opcional obrigatório sem major|CI rejeita alteração|contract.failed|Falha se houver dado de outro ator ou efeito extra|
|T33 contrato|Retrocompatibilidade • fixture v1 com alias work_status|chamar alias e binding canônico|mesmo estado, ACL e erro compatível|completed|Falha se houver dado de outro ator ou efeito extra|
|T34 unitário|Nova funcionalidade • pacote de teste isolado|registrar consulta e repetir ID|geração de docs e contratos, colisão rejeitada|registry.checked|Falha se houver dado de outro ator ou efeito extra|
|T35 E2E|Equivalência GUI e MCP • mesmo principal, alvo e mocks|executar job aprovado via cada adaptador em cópias isoladas|mesma decisão, efeito e evento semântico|approved → succeeded|Falha se houver dado de outro ator ou efeito extra|
|T36 E2E|Timeline • thread sintética e streaming|correlacionar chamada e evento do provider|uma execução visível, sem duplicar efeito ou terminal|running → succeeded|Falha se houver dado de outro ator ou efeito extra|
|T37 E2E|Clientes distintos • host legado, dual e moderno|descobrir e ler mesmo recurso|mesmo resultado autorizado, revisão correta|catalog.listed → succeeded|Falha se houver dado de outro ator ou efeito extra|
|T38 segurança|Revogação • metadados DB em cache|revogar após listagem e repetir leitura|zero bytes do dado, decisão atual antes do hit|denied|Falha se houver efeito não autorizado ou exposição|
|T39 E2E|Externa sem thread • principal pareado com grant|executar leitura|atividade externa com executionId e threadId ausente|succeeded|Falha se houver dado de outro ator ou efeito extra|
|T40 segurança|Sessões isoladas • dois atores e workspaces|intercalar pedidos com IDs RPC iguais|sem compartilhamento de handles, resultados ou eventos privados|dois traces distintos|Falha se houver efeito não autorizado ou exposição|

Aceite por linha exige simultaneamente todos os resultados, ordem causal, isolamento, contagem exata de efeitos e nenhum evento terminal conflitante. Diferença, timeout imprevisto ou operação não reconciliável reprova. Até aprovar orçamento de carga, reportar distribuições sem classificar SLA. Eventos internos de observação não devem gerar novos efeitos de negócio.

## Pirâmide de execução

- Unitários tabulares por ação, inclusive campos ausentes, tipos incorretos, enum, mínimos, máximos, defaults e campos desconhecidos. Testar colisão de nomes e ações ausentes. Contratos dourados de list/call e erro por revisão para todos os 84 nomes.
- Integração com main de teste, SQLite temporário, grants de duração curta e serviços substituídos. Comprovar que validação, negação e deduplicação impedem efeito. Injete queda entre commit e publicação, cancelamento concorrente, aprovação revogada e cursor expirado.
- E2E em perfis limpos da GUI e hosts externos com autorização específica. Registrar versão, configuração efetiva, hash do catálogo e transcript saneado. Testar retorno legado e structuredContent, cancelamento nativo e handle explícito, inclusive ferramentas ausentes do contexto inicial.
- Carga em processos isolados, ordem aleatória de tamanhos, repetições frias/quentes e soak. Medir fila, event loop, CPU e RSS por processo e recuperação após desconexão. Comparar com controle na mesma máquina.
- Seleção offline e avaliação de modelos em separado. Randomizar a posição dos distratores. Preservar conjunto cego de paráfrases pt/en. Revisão humana dupla das intenções ambíguas. Ver [métricas](MCP_TOOL_SELECTION_BENCHMARK.md).
