# Maturidade de engenharia

Rubrica definida para este parecer. Cada dimensão possui quatro controles binários listados abaixo. Atribuir 25 por controle demonstrado no recorte, zero se a implementação examinada não satisfaz o controle transversal. Para resultados que exigem medição indisponível, excluir a dimensão como NA. Pesos 3 para segurança e autorização por acesso ao sistema, 2 para arquitetura, contratos, protocolo, execução, compatibilidade e timeline, 1 para os demais. Pontuação mede evidência de práticas no código e nos ensaios, sem equivalência com probabilidade de sucesso ou certificação. A ordem de prioridade de segurança independe da média.

|Dimensão|Peso|Controles demonstrados|Controles sem atendimento integral / limite|Nota|Referência GAP-MCP|
|---|---:|---|---|---:|---|
|Arquitetura|2|serviços reutilizados, fronteira stdio|executor GUI comum, domínio sem infraestrutura no handler|50|005|
|Conformidade MCP|2|framing stdio, list e call legados|discover moderno, cancelamento propagado|50|009|
|Modularidade|1|arquivos por família, busca lazy|portas mínimas, adição sem registro cruzado|50|005|
|Organização por domínios|1|grupos funcionais, ações agrupadas|owner tipado, mapeamento gerado único|50|008|
|Qualidade dos schemas|2|objeto fechado, enums de ação|validação uniforme, outputSchema|50|007|
|Tool discovery|1|busca, perfis, sinal legado|fallback universal testado|75|010|
|Tool selection accuracy|1|—|Sem execução de modelo|NA|—|
|Eficiência de contexto|1|perfis reduzidos, limite textual, compactação|budget medido por perfil e tarefa real atual|75|019|
|Performance|1|—|Sem p95 representativo do main e serviços|NA|—|
|Escalabilidade|1|cache limitado, ponte ensaiada até mil|paginação ponta a ponta, admissão global|50|017|
|Segurança|3|bearer local, credencial por execução|prova de consentimento uniforme, redação transversal|50|001|
|Autorização|3|política na chamada, teto por ação em domainTool|ACL externa por principal, revalidação uniforme pré-cache|50|002|
|Orquestração|2|controle de delegação, ownership, limites locais|orçamento transversal|75|014|
|Operações assíncronas|2|jobId consultável, retomada de delegação|handle comum, cancelamento fim a fim|50|012|
|Observabilidade|1|requestId, auditoria de ações|métricas completas, correlação canônica integral|50|015|
|Testabilidade|1|testes de integração, extração isolada, fake de transporte|contratos negativos derivados por ação|75|020|
|Extensibilidade|1|fábrica domainTool, injeção de serviços|geração de projeções, cadastro modular automático|50|008|
|Manutenibilidade|1|tipos compartilhados, reaproveitamento de adapters|lista única, versionamento uniforme|50|008|
|Compatibilidade|2|stdio legado, planos por host|duas eras, cursor no consumidor|50|018|
|Governança|1|budget de CI, medição histórica documentada|bloqueio de drift por binding, gate de seleção por versão|50|020|
|Integração com a timeline|2|eventos do provider, sinais de domínio|origem externa canônica, ID ponta a ponta|50|015|

**Consolidado 54,2/100** = 1.625 pontos ponderados / 30 de peso avaliado. Cobertura 19/21 dimensões, 30/32 de peso. A média simples de controles não deve ser interpretada como aprovação para produção. [Gaps](MCP_GAP_ANALYSIS.md) detalham as evidências negativas, [arquitetura](MCP_CURRENT_ARCHITECTURE.md), [segurança](MCP_SECURITY_AUDIT.md), [inventário](MCP_TOOL_INVENTORY.md) e [ensaios](MCP_PERFORMANCE_BENCHMARK.md) as positivas.

Cobertura de catálogo 84/84 no array ativo e rotas de ação expandidas. Busca medida em 20 intenções positivas e quatro controles. Sem medição de taxa de conclusão por modelo ou desempenho de ponta a ponta do Electron. Não se executaram 185 operações de negócio nem todos os testes propostos. Nenhuma nota conclui que os controles pendentes falharam em produção.
