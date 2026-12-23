# Registro consolidado de gaps

21 achados • P0 1 • P1 13 • P2 6 • P3 1. P0 controle crítico de efeito, P1 falha significativa ou risco de impacto alto, P2 manutenção, custo ou consistência, P3 refinamento. A severidade é uma recomendação de prioridade. A confiança distingue comportamento constatado de consequência possível. Nenhum incidente foi presumido. P, M e G estimam esforço relativo de alteração local, múltiplos componentes e migração transversal. Risco de implantação considera mudança de autorização, protocolo ou efeitos.

M = electron/main/mcp-internal, S = electron/main/services, B = resources/mcp-bridge/oxespace-mcp.cjs. Funções e fixtures complementares em [arquitetura](MCP_CURRENT_ARCHITECTURE.md), [inventário](MCP_TOOL_INVENTORY.md) e [segurança](MCP_SECURITY_AUDIT.md). T remete ao [roteiro](MCP_TEST_STRATEGY.md).

Causas comuns são a separação incompleta entre aplicação e adaptadores (001–006), a manutenção paralela de metadados e schemas (007–008,019–021), a vinculação do catálogo a suposições de cliente (009–011,017–018) e a falta de identidade de execução compartilhada por todas as rotas (012–016).

## GAP-MCP-001 • Consentimento de script

**P0 • fato observado, confiança alta no recorte • Segurança / jobs / run_script**

write fornece confirmed=true para serviço que exige confirmação. Adaptador substitui a prova de consentimento. Código do projeto pode iniciar sem aprovação específica nesse caminho. Evidência em M/tool-registry.ts:332–345, M/tool-handlers.ts:220–240, S/background.service.ts:193–204,230–234.

- Esperado e recomendação — Vincular decisão ao script, raiz, principal e digest. Revalidar no serviço.
- Clientes — Code e ponte com execução gravável. Dependência — Approval broker, onda 0 (—).
- Aceite — Zero spawn sem prova atual, um após aceite válido.
- Verificação — T12, T13, T27, T35. Regra N07. Esforço M, risco alto.

## GAP-MCP-002 • Principal externo e workspace

**P1 • fato observado, confiança alta no recorte • Autorização / workspace / list_workspaces e leituras**

Leituras Code sem execução podem usar contexto de workspace ou foco. Bearer compartilhado e fallback não distinguem titular. Risco de escopo indevido. Evidência em M/domain-tool.ts:81–107, M/tool-handlers.ts:73–87,127–141.

- Esperado e recomendação — Parear principal e raízes, recusar credencial inválida, não herdar foco.
- Clientes — Code e clientes locais sem execução vinculada. Dependência — Identidade e ACL, onda 0 (—).
- Aceite — A não vê B ao trocar foco ou iniciar outra sessão.
- Verificação — T11, T26, T28, T39, T40. Regra N06. Esforço G, risco alto.

## GAP-MCP-003 • Revogação com cache aquecido

**P1 • risco condicionado, confiança média • Autorização / OxeQuery / db_connections, db_describe**

Política geral precede cache, hit precede handler. Validação específica está depois da leitura. Risco condicionado a revogação e TTL. Evidência em M/local-rpc-server.ts:177–223, M/tool-result-cache.ts:108–115, S/oxequery/agent-gateway.ts:93–125.

- Esperado e recomendação — Revalidar alvo antes do hit, versionar grant e máscara.
- Clientes — clientes de dados com cache. Dependência — Cache e gateway, onda 0 (—).
- Aceite — Após revogar, zero bytes reaproveitados do recurso.
- Verificação — T38, T40. Regra N06. Esforço M, risco médio.

## GAP-MCP-004 • Redação desigual

**P1 • risco condicionado, confiança média • Segurança / todos os resultados e artefatos**

Limite e marcação no caminho normal, erro e arquivo com caminhos distintos. Não há sanitização única comprovada. Risco de registro de conteúdo sensível. Evidência em M/local-rpc-server.ts:223–246, M/tool-result-bound.ts:80–122, S/agent-actions/action-audit.ts:33–39.

- Esperado e recomendação — Redigir antes de cache, persistência, trace e entrega, proteger referências.
- Clientes — clientes autorizados da superfície indicada. Dependência — Redator, onda 0 (—).
- Aceite — Canário ausente de todas as saídas e acesso cruzado negado.
- Verificação — T23, T25, T40. Regra N13. Esforço G, risco alto.

## GAP-MCP-005 • Política e efeitos no adaptador

**P1 • fato observado, confiança alta no recorte • Arquitetura / threads, agents_change, project_context**

SQL, controle de processo e Git dentro da fronteira MCP. Contexto amplo mistura despacho e efeito, divergência entre IPC e MCP. Evidência em M/thread-handoff-tools.ts:130–195, M/agent-tools.ts:642–655, M/tool-registry.ts:206–239.

- Esperado e recomendação — Extrair casos de uso compartilhados e portas mínimas.
- Clientes — clientes autorizados da superfície indicada. Dependência — Executor, onda 1 (0).
- Aceite — Mesma decisão e um efeito em cada adaptador para mesma entrada.
- Verificação — T35, T36. Regra N08. Esforço G, risco alto.

## GAP-MCP-006 • Paridade funcional incompleta

**P1 • fato observado, confiança alta no recorte • Produto / workspace_change, mcp_servers_change**

notify e start/stop não cobrem criação e ativação de workspace nem cadastro de servidor. Bindings não derivam das ações GUI. Fluxos dependem de intervenção fora do MCP. Evidência em electron/main/ipc/workspace.ipc.ts:77–145, M/app-manage-tools.ts:40–78.

- Esperado e recomendação — Mapear IPC, expor casos aprovados e pedidos de consentimento humano para confiança.
- Clientes — clientes autorizados da superfície indicada. Dependência — Mapa de paridade, onda 1 (0).
- Aceite — Cada ação inventariada tem binding testado ou etapa humana rastreável com justificativa.
- Verificação — T34, T35, T39. Regra N04. Esforço G, risco alto.

## GAP-MCP-007 • Schema e runtime divergem

**P1 • fato observado, confiança alta no recorte • Contratos / agents, project_context e demais ações**

União sobrescreve limites, query aceita sem uso, sem validador único. Campos de ações compartilham objeto, obrigatórios ficam na prosa. Chamadas inválidas ou rejeição de válidas. Evidência em M/domain-tool.ts:119–145, M/agent-tools.ts:325,364, M/tool-registry.ts:209–238.

- Esperado e recomendação — Compilar contrato por ação e preservar versão antiga.
- Clientes — clientes autorizados da superfície indicada. Dependência — Validador, onda 2 (1).
- Aceite — Cada ação tem caso válido e negativo, nenhum inválido chega ao serviço.
- Verificação — T09, T32, T33. Regra N03. Esforço M, risco médio.

## GAP-MCP-008 • Deriva de listas manuais

**P2 • fato observado, confiança alta no recorte • Manutenção / Android, busca, containers, retries**

Mapa de apresentação contém três nomes fora do registro e omite cinco, retry cita oxespace_ping. Fontes independentes geram drift, fallback pode mascarar omissão. Evidência em shared/oxespace-mcp-tools.ts:15–116, B:60–71, M/tool-registry.ts:242–490.

- Esperado e recomendação — Gerar mapas por binding e declarar referências externas separadas.
- Clientes — clientes autorizados da superfície indicada. Dependência — Gerador, onda 2 (1).
- Aceite — Diff de nomes sem divergência inexplicada ou alias órfão.
- Verificação — T33, T34. Regra N04. Esforço M, risco médio.

## GAP-MCP-009 • Revisão moderna ausente

**P1 • fato observado, confiança alta no recorte • Protocolo / todas**

initialize fixo e discover retorna -32601. Máquina de protocolo manual legada. Cliente moderno exclusivo não negocia. Evidência em B:222–275, evidence/probe.json.

- Esperado e recomendação — Adicionar caminho moderno por metadados e suporte simultâneo legado.
- Clientes — modernos exclusivos e duais. Dependência — Protocolo, onda 2 (1).
- Aceite — Descoberta e chamada direta modernas, erro de versão e legado passam.
- Verificação — T01, T10, T37. Regra N18. Esforço G, risco alto.

## GAP-MCP-010 • Dependência de recarga da lista

**P1 • fato observado, confiança alta no recorte • Descoberta / tools_enable e grupos**

enable altera lista do processo, Codex histórico não recarregou, plano atual evita esse caso em Codex. Assumir recarga perde alcance, comportamento não portável para MCP moderno. Evidência em B:96–111,245–266, S/conversation/tool-groups.ts:55–110, docs/validation/tool-groups-cost-1.4.md:55–69.

- Esperado e recomendação — Lista autorizada estável, enable legado somente homologado, ranking no host.
- Clientes — legados sem refresh e modernos. Dependência — Exposição, onda 3 (2 e consumidor de páginas de 7 antes de paginar).
- Aceite — Mesmo conjunto atingível sem refresh e sem mutação por conexão moderna.
- Verificação — T07, T08, T37. Regra N05. Esforço M, risco médio.

## GAP-MCP-011 • Busca não garante intenção ou alcance

**P2 • fato observado, confiança alta no recorte • Seleção / tools_search, create/remove_worktree**

14/20 top 1, criação antes de remoção em consulta inglesa. Ranking lexical e universo distinto do bridge podem induzir escolha errada. Evidência em M/tool-search.ts:137–221,339–360, evidence/benchmark.json.

- Esperado e recomendação — Ranquear por intenção, exibir origem e disponibilidade, testar recusas.
- Clientes — consumidores de tools_search. Dependência — Busca, onda 3 (2 e consumidor de páginas de 7 antes de paginar).
- Aceite — Caso remoção prioriza remoção, nenhuma execução automática, recall@8 não inferior ao controle pareado.
- Verificação — T05, T06, T11. Regra N02. Esforço M, risco médio.

## GAP-MCP-012 • Cancelamento e duração fragmentados

**P1 • fato observado, confiança alta no recorte • Execução / jobs, waits, delegações**

Deadline de transporte, notificações ignoradas, IDs específicos. Desconexão e fim do trabalho são eventos independentes. Risco de efeito tardio. Evidência em B:199–228,277–fim, M/tool-handlers.ts:220–302.

- Esperado e recomendação — Handle estável, signal, reconciliação e prazos ponta a ponta.
- Clientes — clientes autorizados da superfície indicada. Dependência — Lifecycle, onda 4 (1,2 e reserva de orçamento antes de novos fan-outs).
- Aceite — Cada execução tem um estado final observável ou incerteza explícita reconciliável.
- Verificação — T14, T15, T16, T21, T22. Regra N10. Esforço G, risco alto.

## GAP-MCP-013 • Idempotência assimétrica

**P2 • fato observado, confiança alta no recorte • Orquestração / thread_create, thread_send**

Criação reusa chave sem conferir payload completo, envio usa hash. Ledger específico pode devolver destino anterior para pedido divergente. Evidência em M/thread-handoff-tools.ts:130–140,170–182.

- Esperado e recomendação — Vincular chave a hash normalizado do efeito e origem.
- Clientes — clientes autorizados da superfície indicada. Dependência — Ledger, onda 4 (1,2 e reserva de orçamento antes de novos fan-outs).
- Aceite — Repetição idêntica não duplica, divergente conflita, incerta não reenvia.
- Verificação — T18, T19, T20. Regra N11. Esforço M, risco médio.

## GAP-MCP-014 • Limites não compartilhados por raiz

**P1 • risco condicionado, confiança média • Governança / delegate_task, agents_change, thread_create**

Delegação direta protegida, outras rotas têm contadores próprios. Risco de expansão transversal e consumo acumulado sem orçamento único. Evidência em S/delegation/delegation-application.service.ts:204,227–249, M/thread-handoff-tools.ts:130–195.

- Esperado e recomendação — Propagar linhagem e reservar cotas atômicas entre adaptadores.
- Clientes — clientes autorizados da superfície indicada. Dependência — Orçamento, onda 5 (0,1 e contrato de IDs de 4).
- Aceite — Ramo no limite recusa expansão, irmão autorizado continua e saldo é liberado.
- Verificação — T17, T29, T30, T31. Regra N09. Esforço G, risco alto.

## GAP-MCP-015 • Correlação incompleta

**P1 • fato observado, confiança alta no recorte • Timeline / todas, inclusive externas**

requestId local não atravessa uniformemente ações e efeitos. Logs, eventos do provider e auditoria parcial não reconstroem a cadeia. Evidência em M/local-rpc-server.ts:149–176,216–246,312–330, S/agent-actions/action-audit.ts:29–39.

- Esperado e recomendação — Publicar eventos canônicos, correlacionar recusa, efeito e terminal.
- Clientes — clientes autorizados da superfície indicada. Dependência — Publicador, onda 6 (1,4,5).
- Aceite — Uma execução lógica por efeito, sem perder ações sem thread.
- Verificação — T35, T36, T39. Regra N15. Esforço G, risco alto.

## GAP-MCP-016 • Uso e custo sem denominador

**P2 • fato observado, confiança alta no recorte • Observabilidade / list, search, call**

Avisos lentos e proxy de caracteres não medem inclusão no modelo. Fronteiras de medição separadas. Não se sabe se uma tool anunciada foi usada. Evidência em M/local-rpc-server.ts:122–125,312–330, M/tool-cost.ts:7–15.

- Esperado e recomendação — Instrumentar oferta, seleção opcional, chamadas, bytes e taxas sem payload.
- Clientes — clientes autorizados da superfície indicada. Dependência — Métricas, onda 6 (1,4,5).
- Aceite — Contagens batem com fixture e campo indisponível fica nulo.
- Verificação — T01, T05, T17, T25. Regra N15. Esforço M, risco médio.

## GAP-MCP-017 • Custo da listagem integral

**P1 • fato observado, confiança alta no recorte • Escala / tools/list**

Cada listagem refaz RPC integral antes de filtrar. p95 de 667,94 ms no ensaio sintético de mil. Serialização e parse repetidos, sem snapshot compartilhado no caminho. Evidência em B:245–251, M/local-rpc-server.ts:122–125, evidence/benchmark.json.

- Esperado e recomendação — Projetar antes do envio, cache por revisão e grant, limites de fila.
- Clientes — clientes autorizados da superfície indicada. Dependência — Transporte e catálogo, onda 7 (2,3,6 para promoção completa).
- Aceite — Hash lógico igual, p95 dentro do controle aprovado e fila limitada sob saturação.
- Verificação — T02, T03, T04, T31. Regra N19. Esforço M, risco médio.

## GAP-MCP-018 • Consumidor de uma página

**P2 • fato observado, confiança alta no recorte • Compatibilidade / manager cliente de MCP**

Inicialização lê só a primeira resposta tools/list. Paginação futura pode omitir ferramentas no próprio cliente. Evidência em S/mcp.service.ts:545–559,654–674.

- Esperado e recomendação — Percorrer páginas com limites, detectar cursor repetido e relistar quando aplicável.
- Clientes — McpManager. Dependência — McpManager, onda 7 (2,3,6 para promoção completa).
- Aceite — União exata das páginas sem loop e sem reutilização por outro ator.
- Verificação — T08, T24, T37. Regra N18. Esforço M, risco médio.

## GAP-MCP-019 • Retorno textual sem contrato recuperável uniforme

**P1 • fato observado, confiança alta no recorte • Contratos / project_context, logs, diffs, consultas**

Zero outputSchema, corte de texto genérico e topLevel limitado sem cursor. Serialização antes de projeção pode quebrar JSON ou perder detalhes. Evidência em M/tool-result-bound.ts:32–100, M/tool-registry.ts:231–238,494–503, evidence/catalog.json.

- Esperado e recomendação — Projetar por tipo, validar saída, fornecer cursor ou referência com ACL.
- Clientes — clientes autorizados da superfície indicada. Dependência — Projeção, onda 2 (1).
- Aceite — JSON válido e recuperação integral autorizada ou motivo explícito, mídia limitada.
- Verificação — T23, T24, T25. Regra N12. Esforço G, risco alto.

## GAP-MCP-020 • Governança não cobre seleção ponta a ponta

**P2 • fato observado, confiança alta no recorte • Qualidade / catálogo inteiro**

Budget histórico em caracteres e referências de testes não certificam seleção ou execução. Métrica substituta pode esconder regressão por cliente. Evidência em tests/integration/thread-mcp-budget.test.ts, docs/validation/tool-groups-cost-1.4.md:1–29, evidence/inventory-tests.json.

- Esperado e recomendação — Gate por perfil, contrato, segurança e custo por sucesso.
- Clientes — clientes autorizados da superfície indicada. Dependência — CI, onda 8 (0–7).
- Aceite — CI detecta mudança incompatível, registra versão e impede promoção sem evidência.
- Verificação — T05, T32, T33, T34, T37. Regra N17. Esforço M, risco médio.

## GAP-MCP-021 • Ciclo de aliases e instruções

**P3 • fato observado, confiança alta no recorte • Documentação / work_*, tools_enable, tools_search**

Cinco nomes de compatibilidade e instrução estática com referências condicionais. Documentação desvinculada do plano aumenta ambiguidade. Evidência em M/delegation-tools.ts:201–256, B:47–49, S/conversation/thread-mcp.ts:26–82.

- Esperado e recomendação — Gerar instrução aderente à oferta e publicar migração sem exclusão automática.
- Clientes — perfis com oferta reduzida. Dependência — Documentação, onda 8 (0–7).
- Aceite — Cada referência é acessível ou explica pré-condição, aliases passam contrato.
- Verificação — T07, T33, T34. Regra N16. Esforço P, risco baixo.
