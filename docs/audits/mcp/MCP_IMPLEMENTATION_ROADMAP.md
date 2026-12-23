# Roadmap para decisão

Aprovação pendente. Não há mudança de runtime nesta auditoria. Executar 0 antes de ampliar exposição. Onda 1 precede migração dos contratos. Após 2, avançar 3 em paralelo com 4 e 5. Antecipar para 0 o mínimo de segurança, correlação e governança e para 3 o cliente paginado de 7. Nenhuma nova orquestração expansiva antes de 5. Nunca reverter uma correção de autorização para recuperar compatibilidade.

Definition of Done comum: serviço revisado pelo dono, testes e critérios abaixo verdes em CI isolada, evidências sanitizadas arquivadas por revisão e cliente, paridade de capacidades preservada, documentação gerada, rollback ensaiado e sem P0 aberto no escopo. Arquivos são alvos futuros sob electron/main, shared, resources e tests conforme [evidências](MCP_GAP_ANALYSIS.md), sem prescrever renomeação. IDs abaixo abreviam GAP-MCP-XXX.

## Wave 0 • Baseline e segurança

- Dependências — —. Arquivos e módulos — bootstrap, local-rpc-server, tool-handlers, background.service, agent-actions, tool-result-cache.
- Objetivo, escopo e entregáveis — Snapshot, testes de caracterização, pareamento, consentimento, redação e revogação antes do cache. Instrumentar decisão mínima, limitar fan-out emergencial.
- Migração e rollback — Migrar primeiro scripts com aprovação explícita e tokens de escopo curto. Em falha, manter o caminho com aprovação manual e negar efeito sem prova.
- Risco — Bloquear clientes antigos sem fluxo de pareamento.

|Gap|Aceite da onda|Teste obrigatório|
|---|---|---|
|001|Zero spawn sem prova atual, um após aceite válido|T12, T13, T27, T35|
|002|A não vê B ao trocar foco ou iniciar outra sessão|T11, T26, T28, T39, T40|
|003|Após revogar, zero bytes reaproveitados do recurso|T38, T40|
|004|Canário ausente de todas as saídas e acesso cruzado negado|T23, T25, T40|

## Wave 1 • Serviços compartilhados

- Dependências — 0. Arquivos e módulos — domain-tool, app-services, workspace.ipc, background.ipc, thread-handoff-tools.
- Objetivo, escopo e entregáveis — Extrair jobs e workspace como verticais, inventariar IPC, criar interfaces de autorização e evento.
- Migração e rollback — Comparar decisões em sombra. Migrar uma entrada por vez. Reverter roteamento ao adaptador anterior protegido.
- Risco — Dupla execução durante migração.

|Gap|Aceite da onda|Teste obrigatório|
|---|---|---|
|005|Mesma decisão e um efeito em cada adaptador para mesma entrada|T35, T36|
|006|Cada ação inventariada tem binding testado ou etapa humana rastreável com justificativa|T34, T35, T39|

## Wave 2 • Registro e contratos

- Dependências — 1. Arquivos e módulos — tool-registry, domain-tool, shared/oxespace-mcp-tools, tool-result-bound, bridge.
- Objetivo, escopo e entregáveis — Manifestos tipados, validação por ação, projeções, índices e adaptador de duas eras.
- Migração e rollback — Comparar snapshot legado, ativar moderno em canário. Reverter apenas a nova revisão e seus bindings.
- Risco — Rejeitar clientes que dependiam de coerção.

|Gap|Aceite da onda|Teste obrigatório|
|---|---|---|
|007|Cada ação tem caso válido e negativo, nenhum inválido chega ao serviço|T09, T32, T33|
|008|Diff de nomes sem divergência inexplicada ou alias órfão|T33, T34|
|009|Descoberta e chamada direta modernas, erro de versão e legado passam|T01, T10, T37|
|019|JSON válido e recuperação integral autorizada ou motivo explícito, mídia limitada|T23, T24, T25|

## Wave 3 • Descoberta

- Dependências — 2 e consumidor de páginas de 7 antes de paginar. Arquivos e módulos — tool-groups, thread-mcp, tool-search, bridge.
- Objetivo, escopo e entregáveis — Perfis de host, exposição por grant e ranking com domínio, benchmark cego.
- Migração e rollback — Teste A/B sem alterar grants. Retornar ao conjunto estático autorizado se perder alcance.
- Risco — Confundir recuperação com execução.

|Gap|Aceite da onda|Teste obrigatório|
|---|---|---|
|010|Mesmo conjunto atingível sem refresh e sem mutação por conexão moderna|T07, T08, T37|
|011|Caso remoção prioriza remoção, nenhuma execução automática, recall@8 não inferior ao controle pareado|T05, T06, T11|

## Wave 4 • Lifecycle e workflows

- Dependências — 1,2 e reserva de orçamento antes de novos fan-outs. Arquivos e módulos — thread-handoff-tools, background.service, delegation-application.service, execution-registry.
- Objetivo, escopo e entregáveis — Ledger, IDs, status, cancelamento e checkpoints por etapa.
- Migração e rollback — Traduzir IDs antigos, drenar jobs, desligar admissão nova e manter leitura dos pendentes.
- Risco — Repetir efeito de estado desconhecido.

|Gap|Aceite da onda|Teste obrigatório|
|---|---|---|
|012|Cada execução tem um estado final observável ou incerteza explícita reconciliável|T14, T15, T16, T21, T22|
|013|Repetição idêntica não duplica, divergente conflita, incerta não reenvia|T18, T19, T20|

## Wave 5 • Governança de agentes

- Dependências — 0,1 e contrato de IDs de 4. Arquivos e módulos — execution-registry, agent-tools, delegation-application.service, thread-handoff-tools.
- Objetivo, escopo e entregáveis — Orçamento global por raiz, quotas transacionais, circuit breaker e revogação em cadeia.
- Migração e rollback — Aplicar limites conservadores desde 0. Comparar contadores antes de migrar. Em falha manter limites locais e impedir expansão sem reserva.
- Risco — Falsos positivos em DAG legítimo.

|Gap|Aceite da onda|Teste obrigatório|
|---|---|---|
|014|Ramo no limite recusa expansão, irmão autorizado continua e saldo é liberado|T17, T29, T30, T31|

## Wave 6 • Timeline e operação

- Dependências — 1,4,5. Arquivos e módulos — local-rpc-server, action-audit, conversation, shared/types/thread.
- Objetivo, escopo e entregáveis — Projeção canônica, reconciliação de eventos, traces e painéis com redação.
- Migração e rollback — Publicar envelope mínimo desde 0. Ler em paralelo e deduplicar por ID. Reverter projeção mantendo audit durável.
- Risco — Eventos duplicados e cardinalidade alta.

|Gap|Aceite da onda|Teste obrigatório|
|---|---|---|
|015|Uma execução lógica por efeito, sem perder ações sem thread|T35, T36, T39|
|016|Contagens batem com fixture e campo indisponível fica nulo|T01, T05, T17, T25|

## Wave 7 • Escala e compatibilidade

- Dependências — 2,3,6 para promoção completa. Arquivos e módulos — mcp.service, local-rpc-server, bridge, tool-registry.
- Objetivo, escopo e entregáveis — Suporte a cursores no cliente antecipado para 3, cache de catálogo, limites, soak, homologação externa.
- Migração e rollback — Consumidor primeiro, servidor depois. Voltar a página única autorizada quando couber ou perfil explícito compatível.
- Risco — Cache obsoleto ou perda de página.

|Gap|Aceite da onda|Teste obrigatório|
|---|---|---|
|017|Hash lógico igual, p95 dentro do controle aprovado e fila limitada sob saturação|T02, T03, T04, T31|
|018|União exata das páginas sem loop e sem reutilização por outro ator|T08, T24, T37|

## Wave 8 • Governança permanente

- Dependências — 0–7. Arquivos e módulos — tests/integration/thread-mcp-budget.test.ts, tests/mcp-tools-contract.test.ts, docs, CI.
- Objetivo, escopo e entregáveis — Gates, ADR, inventário gerado, contratos de aliases, paridade e métricas por release.
- Migração e rollback — Iniciar relatórios em 0. Tornar bloqueantes após estabilização. Reverter regra ruidosa para alerta com prazo, preservar bloqueios críticos.
- Risco — Testes instáveis ou custo excessivo de CI.

|Gap|Aceite da onda|Teste obrigatório|
|---|---|---|
|020|CI detecta mudança incompatível, registra versão e impede promoção sem evidência|T05, T32, T33, T34, T37|
|021|Cada referência é acessível ou explica pré-condição, aliases passam contrato|T07, T33, T34|

A primeira decisão solicitada é autorizar a Wave 0 isolada. A escolha de SDK, publicação remota, federação, política de descontinuação e busca semântica ficam condicionadas a provas separadas. Nenhum prazo derivado apenas da quantidade de ferramentas.
