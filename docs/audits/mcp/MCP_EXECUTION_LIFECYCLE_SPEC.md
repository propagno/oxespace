# Ciclo de execução, jobs e operações compostas

Escopo de aplicação comum a GUI, MCP, IPC e automação. Perfil de protocolo conforme [matriz](MCP_PROTOCOL_COMPLIANCE_MATRIX.md). B = `resources/mcp-bridge/oxespace-mcp.cjs`, M = `electron/main/mcp-internal/`, S = `electron/main/services/`. A parte normativa descreve proposta para aprovação.

## Caracterização

|Percurso verificado|Semântica atual|Consequência|
|---|---|---|
|B:59–70,131–142,190–216,249–266|Prazo por tentativa de 10 s para lista, capabilities e abertura de preview, 20 s para demais leituras marcadas, 120 s para o restante. Até três tentativas em leituras elegíveis com erro -32603 e pausas de 150/400 ms. Capabilities tem tentativa única. Operação não repetível com erro de infraestrutura indica entrega desconhecida.|O teto de uma leitura de 20 s pode chegar a 60,55 s de espera programada, projeção sem overhead. A lista manual contém oxespace_ping sem descriptor no [catálogo](evidence/catalog.json). wait de agentes não está nessa lista.|
|B:222–226 e M/local-rpc-server.ts:318–330|Ignora notificações sem ID. Fechamento prematuro gera log. O dispatcher não recebe AbortSignal da chamada.|Desconexão não comprova interrupção. Não há propagação geral do cancelamento MCP. Existem sinais do dono em S/execution-registry.ts:149–158.|
|M/agent-tools.ts:324–374,514–550 e M/tool-handlers.ts:395–417|Esperas por estado e mensagem até 100 s, espera opcional após prompt. Preview desconta tempo de aprovação do orçamento de carga.|Chamada aberta pode ser útil para espera curta. Falta medição da ocupação e da frequência de polling.|
|M/tool-handlers.ts:220–302 e S/background.service.ts:207–241,256–313,342–356|Script devolve jobId. O gerenciador persiste quando há workspace persistível, transmite saída sequenciada e transições. Há listagem, parada e consulta de saída.|Padrão assíncrono útil. Persistência de registro não demonstra sobrevida do processo. Aplicar o bloqueio de segurança indicado na [auditoria](MCP_SECURITY_AUDIT.md).|
|M/thread-handoff-tools.ts:63–96,130–156,170–196|Criação deduplica por origem e chave. Envio distingue hash e mantém started, submitted ou unknown. Leitura incremental inclui cursor e indicação de corte.|Accepted-by-thread indica submissão. Reuso da chave de criação com pedido diferente não é comparado integralmente.|
|M/delegation-tools.ts:145–156,184–200,256 e S/delegation/delegation-application.service.ts:188–249,427–446,555–628|Controle autorizado de retomada, nova sessão, cancelamento e aprovação. Verificação de hash e origem. Alias work_cancel conserva o trabalho.|Reaproveitar o serviço para delegação durável e preservar separação entre retomar e iniciar outra sessão.|
|S/agent-actions/approval-broker.ts:83–84,122–150,180 e S/agent-actions/agent-actions.ts:121–138|Há hash do texto por execução, escopo e tool, permissão temporária, leitura por sessão e erro approval-pending com nova chamada.|Texto exibido e intenção completa devem estar vinculados. Aprovação não prova execução.|
|S/oxequery/agent-gateway.ts:85–98,148–164|Contabilização por ator e prazo especializado do driver.|Manter cancelamento no driver. Um timer no transporte não prova cancelamento no banco.|

## Contrato alvo

A unidade persistente é a operação de aplicação. Uma chamada de transporte pode consultar ou retomar uma operação, e uma operação pode conter várias etapas. Consultas curtas permanecem síncronas. Criar registro durável antes de efeito incerto, espera humana, trabalho em processo separado ou duração prevista acima do orçamento do cliente.

```mermaid
stateDiagram-v2
  [*] --> received
  received --> rejected
  received --> waiting_approval
  waiting_approval --> rejected
  waiting_approval --> queued
  received --> queued
  queued --> running
  queued --> cancelled
  running --> succeeded
  running --> failed
  running --> cancelling
  running --> reconciling
  cancelling --> cancelled
  cancelling --> reconciling
  reconciling --> succeeded
  reconciling --> failed
  reconciling --> cancelled
  reconciling --> manual_review
```

- **Admissão** deve validar ação tipada, escopo, prazo, cota e permissão. Vincular `operationId`, chave de intenção, principal, workspace, versão, hash canônico dos argumentos efetivos e alvo resolvido. Repetição idêntica recupera o registro após nova autorização. Mesma chave com digest diferente retorna conflito sem efeito. Nova tentativa tem requestId próprio.
- **Aprovação** reserva a intenção com validade. Expiração, cancelamento antes do início ou recusa encerram sem efeito e com motivo distinto. Revalidar geração, autorização, digest e versão do alvo ao sair da espera. Cliente antigo pode repetir a chamada original sob a mesma chave. Cliente avançado pode acompanhar o registro. A decisão continua sob controle do aplicativo.
- **Execução** adquire lease com geração, usa prazo absoluto propagado e sinal cooperativo. Resultado de início devolve `operationId, state, revision, pollAfterMs, expiresAt, allowedActions`. Progresso utiliza sequência crescente, unidade e total quando disponível. Não estimar porcentagem sem denominador. Consultas incrementais usam cursor opaco restrito a operação, principal e revisão.
- **Consulta, resultado e parada** exigem autorização própria em cada chamada. Reutilizar operações de domínio quando representam a mesma intenção. Para clientes básicos oferecer operações tipadas de status, resultado e cancelamento por ID. Entregar resumo limitado, flags de truncamento, referências autorizadas e próximo cursor. Nunca responder com estado de outro usuário a partir do ID isolado.
- **Falha** deve distinguir rejeição, erro da execução, prazo esgotado, resultado desconhecido e falta de disponibilidade. Devolver código estável, descrição segura, `retryable`, indicação de entrega e correlação. Erro de protocolo segue a revisão negociada. Falha de negócio retorna isError com conteúdo utilizável pelo cliente básico. Apenas consultas idempotentes ou comandos protegidos por chave podem ter retry automático, com teto de tentativas, espera progressiva com jitter e prazo residual.
- **Cancelamento** interrompe admissão, pede parada ao executor, aguarda confirmação limitada e libera recursos após reconciliação. Vitória do commit antes da parada preserva sucesso. Efeito desconhecido entra em reconciliação. Prazo vencido é causa, sem inferir reversão. Desconectar libera apenas o observador de um job durável. Após reinício recuperar intentos, consultar executor por recibo, impedir dois proprietários e apresentar revisão humana quando o efeito não puder ser determinado.

## Perfil no fio

Na ponte atual usar chamadas de domínio ordinárias. Para stdio implementar cancelamento cooperativo por ID da chamada em andamento e progresso quando houver token. Um ID JSON-RPC só tem significado dentro da conexão e direção correspondentes. Respeitar diferenças por transporte conforme [cancelamento MCP 2026-07-28](https://modelcontextprotocol.io/specification/2026-07-28/basic/patterns/cancellation).

[Tasks de 2025-11-25](https://modelcontextprotocol.io/specification/2025-11-25/basic/utilities/tasks) eram experimentais com capacidades e cancelamento próprios. [Mudanças de 2026-07-28](https://modelcontextprotocol.io/specification/2026-07-28/changelog) movem Tasks para a extensão oficial `io.modelcontextprotocol/tasks`, com consulta via tasks/get e entrada via tasks/update. Não transportar automaticamente tasks/result ou tasks/list para esse perfil. Ativar mapeamento apenas sob revisão e suporte compatíveis. Progresso de transporte e polling de domínio não substituem o registro persistente.

## Orquestração e aceite

Um fluxo real de handoff exige criação, envio e uma ou mais leituras. Revisão de diff adiciona consulta Git quando autorizada. A delegação combina planejamento, worktree e executor, com controle e resultado próprios. Não tratar isso como prova de cobertura integral da criação de workspace ou abertura de projeto. Recomenda-se compor no serviço apenas quando há responsabilidade durável por transições, compensações e resultado do conjunto.

|Etapa|Fronteira e recuperação|
|---|---|
|Preparar contexto e validar provider|Consultas em paralelo sob cotas, registrar versões. Não reservar execução durante espera humana.|
|Provisionar worktree e criar thread|Transações locais curtas para intenção e recibo. Se a thread falhar, marcar worktree para revisão. Nunca apagar trabalho por compensação automática.|
|Enviar, acompanhar e validar|Usar chave distinta por etapa, controlar dependências como DAG, reter recibo e reconciliar envio incerto. Interromper dependentes após falha.|
|Revisar e publicar|Resultado parcial identifica etapas aplicadas, bloqueadas e reversíveis. Publicação, merge e exclusão exigem autorização separada.|

Aceite em dublês com relógio virtual exige uma invocação por intenção repetida, zero após conflito ou revogação, reconexão com cursor sem perda, parada de dependentes, ausência de regressão terminal e recuperação sem nova submissão de efeito incerto. Medir tempo de fila, espera humana, execução, reconciliação, polling e consumo por raiz separadamente. [Reentrância](MCP_AGENT_REENTRANCY_ANALYSIS.md) e [timeline](MCP_TIMELINE_INTEGRATION_SPEC.md) detalham os contratos comuns.
