# Integração com a Agent Execution Timeline

**Diagnóstico P1.** É possível observar várias operações por eventos do provider, trilhas especializadas ou atualizações do domínio. A cadeia entre solicitação MCP, decisão, execução e efeito não tem correlação uniforme demonstrável. O alinhamento considera o redutor atual e a auditoria local [Agent Execution Timeline](../agent-execution-timeline/CURRENT_ARCHITECTURE.md), disponível no diretório de trabalho e ainda fora do commit de referência. M = `electron/main/mcp-internal/`, S = `electron/main/services/`, C = `electron/main/services/conversation/`.

## Onde a observação existe hoje

|Origem e evidência|Registro atual|Limite de interpretação|
|---|---|---|
|Ponte e servidor, M/local-rpc-server.ts:149–176,177–179,216–246,312–330|requestId, nome, tempo em chamadas lentas, erro e desconexão. O contexto transporta execução, workspace e memória.|ID do log não segue uniformemente para o handler. Retorno por cache, bloqueio geral e sucesso rápido podem não gerar trilha individual nessa camada.|
|Provider, C/codex-conversation-helpers.ts:9 e C/codex-conversation.ts:784–793, C/codex-recovered-tool.ts:12–16, C/antigravity-conversation-helpers.ts:125–127|Codex reconhece mcpToolCall, fileChange e commandExecution. Antigravity combina atualizações de tool por ID.|É uma observação do cliente. Chamadas de cliente externo ou de painel não têm necessariamente um evento de conversa. Não assumir que IDs de transporte, provider e domínio sejam iguais.|
|Histórico, C/thread-event-envelope.ts:41–64 e C/thread-history.ts:461|Envelope v2 inclui eventId, threadId, generation, sequence, horários e opcionalmente operationId e turnId.|Um evento sem thread não cabe diretamente nesse envelope. A geração é necessária para evitar aplicar retornos de uma execução já substituída.|
|Modelo e redução, shared/types/thread.ts:630–642, C/kernel/event-reducer.ts:141–155,202–224 e C/kernel/tool-call-machine.ts:10–24|Tools têm running, completed, failed e unknown, saída, corte e arquivos opcionais. Subagentes ligam IDs de threads. Fim de turno sem resultado deixa o estado como unknown. Terminais não regridem.|Encerrar turno não prova conclusão de job em segundo plano. Não transformar um status de submissão em sucesso do trabalho.|
|Apresentação, src/components/Threads/threadTimelineModel.ts:36–66,141–149|Filtra eventos auxiliares, evita duplicação de tarefas e calcula resumo e pendências.|Deduplicação por apresentação não é uma garantia de entrega ou de causalidade.|
|Aprovação e auditoria, S/agent-actions/agent-actions.ts:85–143, S/agent-actions/action-audit.ts:3–20,33–55, S/audit-export.ts:6–24|Registra parte das decisões e efeitos, duração, ator e hash. Retenção padrão de 90 dias e gravação tolerante a falha. Exportação combina quatro fontes e prevê redação.|Leituras simples, certas recusas antecipadas e rate limit não passam por esse registro. Duração em AgentActions inicia após aprovação. Exportação saneada não substitui redação antes de persistir.|
|Delegação e handoff, M/thread-handoff-tools.ts:34–55,181–196, S/delegation/delegation-application.service.ts:427–453,483–503|Trilha de origem, sessão nativa, modelo, destino e passo, eventos de reconexão e progresso.|Não há identificação comum de toda a árvore no RPC observado. Um evento de agente subordinado do provider não comprova que houve delegação do OxeSpace.|

**Teste de equivalência por inspeção.** GUI via electron/main/ipc/background.ipc.ts:13–27 e MCP via M/tool-handlers.ts:220–240 convergem em S/background.service.ts:193–241,256–313,342–356. Um job produz update e linhas com sequência nas duas rotas. O adaptador MCP acrescenta política de write e preenche a confirmação. O serviço não recebe um ID de operação canônica nesses argumentos. Não há evidência de que o simples início por MCP externo acrescente uma linha em ThreadHistory. Um painel pode exibir o job sem registro correspondente na conversa. A equivalência de negócio e de apresentação requer teste integrado.

## Contrato de integração proposto

A camada de aplicação é responsável pelos fatos de autorização e efeito. A ponte registra transporte e o runtime registra observações do agente. Todas as fontes alimentam o mesmo modelo de execução, com projeções para histórico, atividade de workspace, auditoria e telemetria. Preservar o envelope v2 e o redutor atual para threads durante migração.

```mermaid
flowchart LR
  A[GUI, MCP ou automação] --> U[Caso de uso]
  U --> P[Política e aprovações]
  P --> D[Serviço de domínio]
  P --> E[Eventos da aplicação]
  D --> E
  R[Provider e runtime] --> J[Correlação e deduplicação]
  E --> J
  J --> H[Histórico de thread se associado]
  J --> W[Atividade do workspace ou da instalação]
  J --> T[Auditoria e métricas]
  H --> V[Redutor e timeline]
```

|Campo proposto|Autoridade e invariante|
|---|---|
|eventId, schemaVersion, sequence, recordedAt|A aplicação atribui ID único e ordem por execução. Persistir transição e evento juntos quando locais. Consumidor idempotente por ID e revisão.|
|operationId, correlationId, causationId|Intenção lógica, cadeia de trabalho e evento causal imediato. Repetição conserva a intenção e recebe nova tentativa. Raiz não exige causa artificial.|
|rootExecutionId, parentExecutionId, executionId, generation|Runtime, incluindo retomadas e filhos. Só a raiz omite pai. Não confiar em ancestralidade fornecida pelo modelo.|
|sessionId, clientId, principalRef, agentId, workspaceId|Sessão lógica da aplicação, principal delegado e alvo autorizados. Omitir o que não existe. Nenhuma dependência de sessão persistente do protocolo.|
|threadId, turnId, toolCallId, requestId, attempt|Ligações opcionais com runtime, chamada nativa e transporte. Restringir requestId à conexão, direção e tentativa. Nunca unir por nome, prompt ou proximidade temporal apenas.|
|capabilityId, version, action, decisionId, approvalId, resultCode|Efeito semântico, política e resultado. Aprovação humana permanece na aplicação conforme shared/types/thread.ts:845.|
|jobId, artifactRefs, changes, emittedBytes, truncated|Usar metadados e referências com ACL. Para arquivo, operação e caminho relativo autorizado. Para terminal, ID do job e intervalo de sequência. Nunca inserir output confidencial em métricas.|

### Compatibilidade com a proposta v3 da timeline

Aplicar [EV-01 a EV-03](../agent-execution-timeline/CANONICAL_EVENT_SCHEMA.md) e [LC-01 a LC-05](../agent-execution-timeline/LIFECYCLE_SPECIFICATION.md). Os campos acima descrevem o contexto de aplicação. Na thread, usar o único escritor v3 para ordenar por thread e preencher timestamp, metadata.source, metadata.attempt e metadata.capabilityVersion. Associar linhagem adicional por operationId no registro existente, sem injetar campos desconhecidos no schema estrito. Projetar tool e tool.delta com itemId, toolCallId e turnId, inputRef e outputRef seguros, offsets em bytes e canal comprovado. Usar request para aprovação, agent para filho, file para efeito comprovado, artifact para referência e summary apenas quando autorizado.

O [ciclo de aplicação](MCP_EXECUTION_LIFECYCLE_SPEC.md) projeta waiting_approval em awaitingApproval, cancelling em cancelRequested e succeeded em completed. Reconciliação sem prova conserva unknown, com atividade de verificação vinculada. Recusa de autorização gera request denied, sem inventar execução da tool. Cada retry recebe tentativa filha vinculada à intenção original. O v3 proposto exige threadId e provider. Para a atividade externa propor uma união discriminada por escopo no mesmo escritor, compartilhando corpo, regras e campos aplicáveis, com ordenação por workspace ou instalação fora da conversa. Até essa evolução, conservar a atividade externa no registro de aplicação, sem fabricar IDs ou emitir envelope v3 inválido.

Vincular [GAP-TL-012](../agent-execution-timeline/GAP_ANALYSIS.md) ao [teste T50](../agent-execution-timeline/TEST_STRATEGY.md). Comparar os três adapters após reload com saída grande e metadados ausentes. Preservar corte, origem e tamanho quando conhecidos. Não deduzir argumentos ou separar stderr se o provider entregou apenas texto combinado.

### Projeção e recuperação

1. Registrar recepção e decisão, inclusive recusa sem execução. Aprovação gera pendência e resolução vinculadas. Tentativa após autorização reutiliza a intenção. Mudança de política exige outra decisão.
2. Projetar início e progresso na mesma linha. Se a observação do provider chegar primeiro, manter a origem e anexar o recibo apenas quando houver vínculo verificado. Se faltar vínculo, preservar observações separadas e sinalizar correlação incompleta. Não inventar autoria de uma alteração observada em disco.
3. Projetar chamada curta em tool. Para assíncrona, concluir a chamada de submissão com referência e manter job filho com seu próprio estado. Preservar incerteza após interrupção. Cancelamento confirmado e rejeição devem aparecer com razão própria. Em v2, apresentar detalhe compatível e manter estado completo no registro da aplicação.
4. Uma execução externa sem thread entra na atividade do workspace autorizado ou da instalação para operações globais. Não anexar à thread em foco. Somente associação posterior autorizada pode criar referência cruzada. Filtrar também por ACL na leitura e exportação.
5. Ao recuperar, reproduzir do último cursor contíguo e reconciliar lacunas com a fonte persistida. Repetições não duplicam efeitos ou itens de UI. Resumo distingue concluído, em curso, cancelado, pendente e incerto. Falha de telemetria não deve reexecutar o comando.

### Observabilidade e validação

- **Métricas** por capacidade, ação, revisão, classe de cliente e status de baixa cardinalidade. Contar catálogos anunciados, definições por perfil, pesquisas e retornos vazios, cache, chamadas aceitas, rejeições por motivo, cancelamentos, retries, timeouts e resultados desconhecidos. Histogramas de espera por aprovação, fila, execução, serialização, bytes e p50/p95/p99. Medir sessões lógicas, processos e jobs ativos. Custo de tokens somente com fonte identificada.
- **Correlação** por spans OpenTelemetry opcionais de transporte, autorização, execução e projeção com links para retomadas e subagentes. IDs de alta cardinalidade ficam nos traces protegidos. Sem texto de usuário, argumentos, tokens de sessão, caminhos absolutos ou conteúdo de arquivos. Não inferir inserção no prompt, escolha pelo modelo ou falsa negativa a partir do servidor.
- **Painéis e alertas** por versão e perfil. Alertar imediatamente para efeito sem decisão autorizada e lacuna de auditoria obrigatória. Comparar tendência de latência, retry, payload e falha contra baseline local por domínio. Baixa frequência sozinha não autoriza retirar uma capacidade.
- **Aceite** executar o mesmo caso com GUI, cliente conectado a thread e cliente externo em dublês. Comparar ação, alvo, decisão e efeito após normalizar relógios e IDs. Injetar resposta tardia, evento repetido, cancelamento concorrente e queda entre efeito e entrega. Exigir um efeito por intenção, terminal sem regressão, nenhuma associação à thread errada e nenhuma exposição de segredo sintético. Validar também quando o provider não reporta a ferramenta.

Ver [ciclo de execução](MCP_EXECUTION_LIFECYCLE_SPEC.md), [segurança](MCP_SECURITY_AUDIT.md) e [testes](MCP_TEST_STRATEGY.md).
