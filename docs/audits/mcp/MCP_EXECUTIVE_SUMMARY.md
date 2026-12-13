# Auditoria do MCP próprio do OxeSpace

**Parecer de 12/12/2026 • 54,2/100 • expansão condicionada à correção de um controle crítico.** A arquitetura atual atende a operações locais e já reduz a oferta por perfil. O risco mais urgente está em quem pode confirmar o início de um processo. A prioridade para crescer é compartilhar autorização e contratos entre os adaptadores, mantendo o catálogo amplo e a seleção ajustável no cliente.

**Decisão solicitada** — aprovar a Wave 0 para caracterizar e proteger os caminhos críticos antes de ampliar a superfície. Nenhuma correção de produção, remoção de ferramenta, alteração de configuração ou chamada de negócio destrutiva foi realizada nesta auditoria.

Produto 1.6.14, Git HEAD destacado, sem branch corrente, commit 585f88d7522266339249a00b0f0dd56cfaf09975 mais alterações locais. Havia 22 entradas no status inicial, inclusive alterações na execução de threads. As pastas de auditorias de timeline e experiência visual surgiram em paralelo fora desse commit. As referências cruzadas à timeline refletem material local em evolução. A ponte declara serverInfo 0.1.0, implementa manualmente MCP 2025-06-18 e não usa versão de SDK MCP oficial no caminho analisado.

## Decisões apoiadas nos dados

|Indicador|Constatação e consequência|
|---|---|
|Catálogo|84 nomes únicos, 27 com enum action, 185 rotas nominais, 325 propriedades de topo e 91 obrigatórias. Todos com handler localizado. Atingibilidade e equivalência total com a GUI permanecem incompletas.|
|Anúncio|84 no RPC interno e na ponte irrestrita conectada. 0 se desconectada. Defaults sem papéis especiais de 7 ou 60 na thread Claude, 61 no Codex ou Antigravity e 13 na entrada de projeto. O [índice de nomes da sessão](evidence/host-names.json) expôs 61 nomes diferidos ao orquestrador. Essa observação não revela o prompt do provedor.|
|Contexto|Lista JSON-RPC id 2 sem LF de 62.372 bytes, 62.368 caracteres, 14.536 tokens o200k_base ou 14.126 cl100k_base. Para 61, o ensaio local dá 10.972 tokens o200k de lista ou 404 só de nomes sem prefixo. A resposta simulada de capabilities sozinha consumiu 2.025 tokens nessa codificação.|
|Recuperação|Na busca lexical real, 14/20 alvos em primeiro e 19/20 nos oito primeiros. Com domínio conhecido, 16/20 em primeiro. Para remoção de worktree houve sugestão de criação antes de remoção. Nunca executar automaticamente o primeiro resultado.|
|Carga|306 listagens com ponte real e backend simulado. P95 sequencial aquecido de 8,48 ms em 84 e 667,94 ms em mil sintéticas, com forte variabilidade. O volume de mil foi 744.097 bytes e 174.814 tokens o200k. Custo de representação aproximadamente linear, latência sem lei de crescimento demonstrada.|
|Gaps|21 achados. 1 P0, 13 P1, 6 P2 e 1 P3. Os riscos condicionais estão identificados no registro. A nota pondera 19 de 21 dimensões. Performance integral e precisão de seleção de modelo ficaram sem nota.|

### Por que agir antes de crescer

Em electron/main/mcp-internal/tool-registry.ts:332–345, run_script recebe nível write. Em tool-handlers.ts:220–240, o handler redescobre um script do projeto e fornece confirmed=true. O serviço em electron/main/services/background.service.ts:193–204 exige confirmação. Há controles de execução e limites, mas a cadeia observada não demonstra a decisão humana específica exigida pelo serviço. Classificar como P0 preventivo. Não há demonstração de abuso ou execução arbitrária remota.

Também exigem prioridade o vínculo de principal ao workspace, a revalidação antes de hits de cache e a redação uniforme. A duplicidade de regras, os mapas de nomes manuais, a união de schemas por atribuição e a correlação parcial de eventos explicam grande parte da manutenção. O [protocolo vigente](https://modelcontextprotocol.io/specification/2026-07-28/changelog) requer descoberta moderna e metadados por chamada. A sonda real obteve -32601 para server/discover. Não transportar para a nova revisão a variação da lista por efeito de enable na conexão.

## Dez respostas para aprovação

1. **É sustentável?** Parcialmente no porte atual. Expandir o padrão de handlers heterogêneos e mapas paralelos sem consolidar políticas aumenta custo e risco.
2. **Centenas ou milhares?** A ponte conseguiu serializar e entregar mil definições sintéticas. O experimento não certifica Electron, clientes externos, sessões concorrentes ou qualidade cognitiva nessa escala.
3. **Impacto real no contexto?** A representação integral equivale a 11,4% de uma janela hipotética de 128 mil tokens o200k. O consumo faturado atual é desconhecido. Busca diferida e histórico podem alterar radicalmente o custo.
4. **Quantidade, exposição ou qualidade?** As três interagem. Controlar exposição simultânea e ambiguidade primeiro. O total afeta tráfego, índices e manutenção mesmo sem inclusão no modelo.
5. **Regras duplicadas?** Sim. Há decisões de confirmação e resolução de escopo em mais de uma entrada, apesar de serviços compartilhados. Consolidar o efeito e sua autorização no caso de uso.
6. **Recursão?** Há risco entre rotas. A delegação direta já bloqueia recursão e impõe cotas. Orçamento compartilhado por raiz é necessário para combinar panes, threads e delegações.
7. **Melhor descoberta?** Pilotar lista estável autorizada, domínios e busca lexical com carga diferida quando comprovada. Entre as nove alternativas avaliadas, essa combinação preserva fallback e aproveita o ganho observado com domínio conhecido. Ainda falta demonstrar ganho em conclusão de tarefas.
8. **Compatibilidade externa?** Preservar nomes e stdio legado, adicionar suporte moderno por requisição, pareamento por escopo, lista completa autorizada e testes por versão. Não exigir suporte a refresh, prompts ou Tasks.
9. **Como adicionar funções?** Uma declaração tipada por caso de uso, da qual derivam schemas, políticas declarativas, bindings, busca, documentação, testes e catálogo de GUI. Validar política efetiva no serviço.
10. **Controle integral?** Rastrear toda ação relevante de GUI até capacidade compartilhada e tool, inclusive pedidos de aprovação. Hoje faltam equivalentes diretos, por exemplo para criar e ativar workspace. Controle programático deve permitir solicitar, acompanhar e receber decisão sem poder autoaprovar.

## Ordem e verificação

Wave 0 segurança e caracterização → 1 serviços de aplicação → 2 contratos e protocolo → 3 descoberta em paralelo com 4 ciclo e 5 governança de agentes → 6 timeline → 7 escala → 8 gates contínuos. Instrumentação e guardas essenciais começam em 0. Rollback por binding e perfil, sem relaxar autorização.

No Vitest 5.0.5 passaram 20 testes em dois arquivos com `node node_modules/vitest/vitest.mjs run tests/integration/thread-mcp-budget.test.ts tests/mcp-tools-contract.test.ts --no-cache`. Houve extração estática e em memória, sonda stdio, benchmark local e revisão de código. Não houve campanha autenticada com múltiplos modelos, medição de faturamento, execução dos 40 cenários integrais, teste de intrusão ou carga do produto completo. Os nomes de teste no inventário são referências textuais. O conjunto de 23 documentos inclui este sumário.

## Índice de leitura

2. [Arquitetura atual](MCP_CURRENT_ARCHITECTURE.md)
3. [Inventário e contratos por tool](MCP_TOOL_INVENTORY.md)
4. [Conformidade MCP](MCP_PROTOCOL_COMPLIANCE_MATRIX.md)
5. [Custo de contexto](MCP_CONTEXT_COST_ANALYSIS.md)
6. [Benchmark de seleção](MCP_TOOL_SELECTION_BENCHMARK.md)
7. [Granularidade](MCP_TOOL_GRANULARITY_ANALYSIS.md)
8. [Estratégias de descoberta](MCP_DISCOVERY_STRATEGY_ANALYSIS.md)
9. [Compatibilidade e referências](MCP_CLIENT_COMPATIBILITY_MATRIX.md)
10. [Segurança](MCP_SECURITY_AUDIT.md)
11. [Reentrância](MCP_AGENT_REENTRANCY_ANALYSIS.md)
12. [Benchmark de desempenho](MCP_PERFORMANCE_BENCHMARK.md)
13. [Registro de gaps](MCP_GAP_ANALYSIS.md)
14. [Arquitetura proposta](MCP_TARGET_ARCHITECTURE.md)
15. [Registro de capacidades](MCP_CAPABILITY_REGISTRY_SPEC.md)
16. [Especificação normativa](MCP_TOOL_DESIGN_SPECIFICATION.md)
17. [Ciclo de execução](MCP_EXECUTION_LIFECYCLE_SPEC.md)
18. [Integração com a timeline](MCP_TIMELINE_INTEGRATION_SPEC.md)
19. [Governança](MCP_GOVERNANCE_SPECIFICATION.md)
20. [40 cenários de teste](MCP_TEST_STRATEGY.md)
21. [Roadmap](MCP_IMPLEMENTATION_ROADMAP.md)
22. [Maturidade](MCP_MATURITY_SCORECARD.md)
23. [Matriz de rastreabilidade](MCP_TRACEABILITY_MATRIX.md)
