# Inventário e destinos dos eventos

A base é o diretório `electron/main/services/conversation/`. C = `claude-conversation.ts`, X = `codex-conversation.ts`, A = `antigravity-conversation.ts`, Xh e Ah = respectivos `*-conversation-helpers.ts`, R = `kernel/event-reducer.ts`, O = `thread-orchestrator.ts`. U aponta para `shared/types/thread.ts`. Na UI, M = `src/components/Threads/threadTimelineModel.ts`, E = `src/components/Threads/ThreadTimelineEntry.tsx`. Os números após cada sigla são linhas da árvore de trabalho analisada.

O primeiro quadro cobre os **27 discriminantes** de ThreadEvent U609–645 na ordem do código. O segundo desdobra semânticas e canais paralelos. Nomes pontuados do segundo quadro são índices desta auditoria e não strings do protocolo. A coluna Origem traz evidência do produtor ou da limitação. Para cada linha, a letra em Vis. é a política Standard proposta, ampliada nos quatro modos pela [matriz](EVENT_VISIBILITY_MATRIX.md). Os nomes nativos e as condições de tradução constam abaixo e na [matriz de providers](PROVIDER_COMPATIBILITY_MATRIX.md).

**Leitura das evidências**. Live = `src/components/Threads/ThreadLiveActivity.tsx:120–123`, Group = `src/components/Threads/ThreadActivityGroup.tsx:35–89,345–400`. MessageRow, ThreadPlan, ThreadReasoning, SubagentActivity, FileActivity, RequestCard e FailureCard são ramos de E169–195. M36,89–101 controla inclusão. R205–220 procura mesmo tipo e ID na lista, sem chave de turn nessa busca, mescla tool ou substitui a entrada. Um produtor identificado não prova entrega em todo cenário. Filas e comandos foram pesquisados por emissão e consumo literal em electron, shared e src. Não atribuí uso com base em U636 ou U641 isoladamente.

**Dados** indica o destino atual predominante e a política recomendada correspondente. E = entrada materializada no snapshot, manter versão segura e desfecho. M = merge em outra entrada, persistir agregado com cursor. S = estado, cache ou metadado lateral, preservar só transições úteis e confirmadas. V = volátil ou derivado, recomputar ou descartar. N = sem emissão dedicada encontrada ou dado proibido, sem persistência própria. Em linhas mistas vale o destino específico do discriminante no primeiro quadro. A classe E não comprova gravação de cada intermediário em disco. Para conteúdo restrito, a supressão prevalece sobre qualquer classe.

## Contrato de execução atual

|Evento|Origem e linhas|Payload essencial|Ciclo|Destino atual|Dados|Lacuna ou ressalva|Esperado|Vis.|
|---|---|---|---|---|---|---|---|---|
|continuation-started|C349–358 X537 A418|id,at|reabre → activity|R81–89 Live|S|sem vínculo causal|ancorar continuação|T|
|session|C396 X193 A131|nativeSessionId,mcpServers?,model?|início ou retomada|R133–138 Thread|S|não informa qual|marcar origem|T|
|native-signal|C159 X704–708 A654|at|pulso|O772–778 supervisor|V|não prova progresso|atualizar último sinal|H|
|context-usage|X710–715 A623–625|report|amostra|O752 storeContext|S|não é custo|indicar fonte e idade|H|
|location|C397,509 X786|cwd|mudança de lugar|O754 placeObserver|S|cwd não comprova autoria|destacar mudança relevante|P|
|turn-cost|C549 X812–816 A402|usd?,inputTokens?,outputTokens?,cacheReadTokens?,cacheCreationTokens?|fechamento ou falha|O753 storeCost|S|cobertura variável|somar só valores presentes|C|
|connection-closed|C173 X639 A608|at|fechamento|O767–771 supervisor|V|pode ser intencional|distinguir perda|T|
|turn-accepted|X336,761 A246|nativeTurnId,at|aceite ou despacho|R95–102 Turn|S|origem ambígua|idempotência por origem|H|
|activity|Host O432 C300 X737 A665|id,phase,at,summary?|preparing/connecting/reasoning/responding|Live120–123|E|retry como texto|um indicador de fase|T|
|message|Host O562 C442 X779 A698|id,role,text,attachments?,context?,author?,origin?,historicalQuestions?,brief?|entrada, parcial ou final|R190–220 E174 MessageRow|E|phase e steer ausentes|identificar finalidade|P|
|delta|C422 X764 A669|id,text|incremento|O713–751 R190–199 MessageRow|M|limite no reducer sem flag|aplicar uma vez por offset|P|
|reasoning|C404–440 X721–740 A663–670|id,text,startedAt,completedAt?|snapshot incremental|E170 ThreadReasoning|E|autorização não explicitada no discriminante|exigir resumo liberado|C|
|tool|C453,487 X787 A680|id,name,state,detail,output?,exitCode?,files?,tempos?,turnId?,outputTruncated?,interrupted?,interruptedHandled?|running → completed/failed/unknown|R145–151,216 E173–177 Group|E|sem estado cancelado|especializar por operação|G|
|subagent|C332,477 X783 A682|id,action,state,senderThreadId?,receiverThreadIds,agents,prompt?,model?,reasoningEffort?,tempos?,turnId?|running → completed/failed/interrupted/unknown|M91 E171 SubagentActivity|E|Background command filtrado|separar chamada e filhos|G|
|approval|C385 X849 A774|id,title,detail|legado pendente|R203–204 E183–187|E|pode espelhar request|unificar cartão|P|
|approval-resolved|C639 X793 A577|id|fim legado|R182–183,222 E185|E|sem decisão|atualizar mesmo cartão|C|
|request|C379 X848 A730|id,request U198–245|pending → resolved/cancelled/expired|R201–202 E178–181 RequestCard|E|automação e pergunta têm semânticas distintas|fixar ação manual|P|
|request-resolved|C346 X792 A495|id,state,resolution?,resolvedAt?|baixa|R106–115,176–180,222 RequestCard|E|motivo opcional|registrar desfecho e geração|C|
|queue|Host U636|id,item|tipo declarado|M36 sem linha|N|sem emissor localizado|usar estado da fila|H|
|model-picker|C110 X505 A365|id,models,selectedModel?,selectedEffort?|solicitação de escolha|R205–220 M36|E|sem linha da timeline|abrir seletor se acionado|T|
|configuration|C598 X561 A140|model?,reasoningEffort?,access?,networkAccess?,approvalPolicy?,hooksEnabled?,mode?,confirmed?|ajuste parcial|R124–132,228 Thread|S|nem toda mudança é confirmada|distinguir pedido e confirmação|T|
|turn-diff|X718–721 Host O780|id,turnId,files|conjunto por turno|R153–158 M89–101 E195|E|sem linha própria|resumo de efeitos com origem|P|
|plan|C512 X756 A687|id,turnId?,explanation?,steps[label,status]|pending/inProgress/completed|R205–220 E169 ThreadPlan|E|passos sem id|preservar versão e chave|C|
|cli-command|Host U641|id,command|tipo declarado|M36 sem linha|N|sem emissor localizado|registrar somente ação segura|H|
|completed|C276 X810 A403|status,error?,errorCode?,failure?|completed/interrupted/failed|R139–189 E188 FailureCard|E|sem id próprio|fechar pelo turn confirmado|P|
|failure-details|X679–681|id,usage?,usageUnavailable?|enriquecimento tardio|R118–123 E188|M|ignorado sem failure correspondente|reconciliar por failure.id|C|
|place-drift|Host thread-place-observer.ts:262|placeId,from,to,by,certain=false,seenAt|divergência observada|E151–211 sem ramo, PlaceDriftCard.tsx:51–64 por lugar|E|atribuição incerta|alerta com ressalva|P|

## Operações, lacunas e canais adicionais

|Evento|Origem e linhas|Payload essencial|Ciclo|Destino atual|Dados|Lacuna ou ressalva|Esperado|Vis.|
|---|---|---|---|---|---|---|---|---|
|input.user, input.attachment|Host U137–145 O551–562|message.text,attachments|envio|MessageRow|E|anexo projetado sem caminho|chips no pedido|P|
|input.steer|Host O551–562 thread-queue.ts:123–132|message.role=user|durante turn|M92 MessageRow|E|inicia turno visual mesmo ao orientar o existente|fixar no turno pai|P|
|assistant.intermediate|X778–781 U626|message.text|comentário|MessageRow|E|fase descartada|reter fase se presente|C|
|assistant.final|C539 X779 A698|message.text|fim de mensagem|MessageRow|E|não confirma fim do turno|separar resposta e resultado|P|
|system.notice, delegation|Host U12–14,626 O562|message.author|aviso ou delegação|MessageRow|E|role não basta|atribuir autoria|C|
|turn.start, processing.start, context.loading, provider.wait|Host thread-orchestrator-helpers.ts:201 O432|turn + activity.phase|preparação e conexão|Live|S|sem distinção fina de loading|usar fase comprovada|T|
|turn.end, processing.end, user.interrupt|C588 X363 A515 R139–189|completed.status|terminal|Turn + FailureCard|E|interrupção não comprova reversão|preservar efeitos|P|
|model.switch|C598 X331 A378|configuration.model|troca|Thread|S|sem histórico completo|atribuir a novo segmento|C|
|retry, rate.limit.transient|C297–300 claude-api-retry.ts:27–32 X688–692|activity.summary ou cache|tentativa ou aviso|Live ou cache|S|atualização de limite não prova retry|mostrar espera confirmada|T|
|rate.limit.final, provider.error|U134 X666–681|failure.code|falha definitiva|FailureCard|E|detalhe pode chegar depois|orientar recuperação|P|
|context.compaction|X311–312 Xh9 E176|tool.state|início e fim|divisor|E|texto independe de state nesse ramo|indicar estado real|C|
|tool.request, terminal.request|Xh11–14 C382 A773|request.command?,paths?|aguarda decisão se requerida|RequestCard|E|não há pedido universal|aprovação antes da ação|P|
|tool.start, tool.finish, tool.output.delta|C453,487 X741–755 A680|tool.state,output?|execução e snapshots|Group|E|snapshot pode ser parcial|atualizar por id|G|
|tool.input.delta|U630 C398–453|sem payload dedicado|antes do início|—|N|argumentos já serializados|se disponível montar em buffer restrito|H|
|tool.fail, terminal.fail|Xh283–290 C487|tool.state=failed|erro|Group E177|E|sem vínculo de retry|falha definitiva destacada|P|
|tool.cancel, tool.timeout, terminal.cancel|Ah156 R145–151 U630|failed ou unknown|interrupção|Group|E|sem distinção robusta|registrar causa confirmada|P|
|file.read, file.search, content.search, directory.list|Ah166 Group49–53 C128|tool.name,detail|consulta|Group|E|heurística por nome|agrupar por intenção|G|
|file.create, file.edit, file.delete, file.rename, patch.apply, diff.generated|Xh289–300 Ah155–174 U639|files.kind,path,previousPath?,patch?,source|intenção → efeito|E173 FileActivity|E|entrada difere de efeito verificado|sumário por arquivo|P|
|terminal.start, terminal.finish, terminal.exit|Xh283–290 C455 A680|tool.output?,exitCode?|execução|Group|E|exitCode opcional|mostrar apenas se recebido|C|
|terminal.stdout, terminal.stderr|X741–755 U630|output misturado|stream parcial|Group|E|sem canais preservados|atualizar área de saída rotulada se disponível|H|
|terminal.interactive|U630,634|sem stdin tipado|bloqueio potencial|—|N|question não significa stdin|acionável somente se suportado|P|
|terminal.background|C455–477 M91|subagent ou tool|tarefa assíncrona|Group|E|Background command filtrado|manter acesso ao processo|C|
|agent.start, agent.spawn, agent.delegate, agent.progress, agent.wait, agent.finish|Xh265–281 C303–344 A682|subagent.action,agents,status|chamada e estados filhos|SubagentActivity|E|waiting depende da ação nativa|usar trilhas causais|G|
|agent.fail, agent.interrupt|C655–680 A407 U631|state,agents|erro ou parada|SubagentActivity|E|erro do filho difere do pai|destacar desfecho|P|
|plan.create, plan.update, task.start, task.finish|U640 Ah180–186 C512|plan.steps|substituição|ThreadPlan|E|sem identidade de passo|atualizar checklist|C|
|task.skip|U640|sem estado específico|fim|—|N|sem skipped|exibir se comprovado|C|
|task.fail, task.block|U640|sem estado específico|bloqueio ou falha|—|N|não mapear para pending|destacar impacto|P|
|mcp.discovery|U246 C396 X234|session.mcpServers ou lista RPC|inicialização|Thread|S|status não enumera tools descobertas|metadados mínimos|H|
|mcp.call, mcp.resource, mcp.response|Xh9,283–290 Group60|tool.name,detail,output?|invocação|Group|E|sem resource distinto|identificar recurso se confirmado|G|
|mcp.connection.failure, mcp.auth.required|U246 C396 X582,694–699|failed/needs-auth, mcpOAuth|conexão ou autorização|Thread ou Group|S|login concluído não é solicitação|destacar bloqueio ativo|P|
|approval.pending, input.required|U634 C379 Xh303–330 A730|request.kind|intervenção|RequestCard|E|tipos variam|ação fixa e geração válida|P|
|approval.granted, input.answered|U168 C638 A576|resolution|decisão|RequestCard|E|sem decisão detalhada em todos os caminhos|manter registro sem resposta secreta|C|
|approval.denied, approval.expired, approval.cancelled|U168 O783 C346|state,resolution?|recusa ou invalidação|RequestCard|E|expired não implica recusa|exibir motivo|P|
|session.start, session.resume, session.reconnect|U21–25 A172–184 X170 C132|session,connection.state|estabelecimento|Thread|S|sem evento específico de reconexão|reconciliar antes de indicar conectado|T|
|session.disconnect, heartbeat|U613,623 O767–778|at|perda ou sinal|supervisor|V|silêncio não confirma falha|pulso sem linha, perda ativa prevalece|H|
|token.usage, cost.metadata|U615,622 X710 A625 C549|report,tokens?,usd?|amostra e fechamento|storeCost/storeContext|S|custo parcial|informar cobertura|C|
|artifact.create, artifact.update, artifact.complete, artifact.preview|U609–645|sem discriminante|ciclo proposto|—|N|arquivo não comprova artefato|card versionado se houver evidência|C|
|artifact.review|U609–645|sem discriminante|intervenção|—|N|sem pedido próprio|ação persistente se suportado|P|
|queue.state, delivery.state|U19–20,388,581 thread-queue.ts:189–214|sending,unknown,failed etc.|envio|Thread|S|unknown não comprova entrega|expor incerteza|T|
|stream.chunk, sync.delta, sync.reset|U714–716,811–812 O713–751|chunks ou epoch,revision,seq|transporte|cache|V|não são ações|atualizar projeção|H|
|activity-group, turn-fold|M10–20,101,215–227|events ou work|projeção|E151–169|V|sem fato próprio|derivar do histórico|G|
|unknown.event|A633–642 X784–787|tipo permitido e tamanho|desconhecido|sem rota comum|N|descarte possível|apenas cabeçalho seguro|H|
|private.content, secret|U158–168 Xh303–330|valor restrito|qualquer|sem garantia transversal por tipo|N|conteúdo sensível|suprimir antes da projeção e log|S|

## Mensagens de entrada que antecedem a projeção

O destino depois da seta herda os campos, política e armazenamento do quadro. Um ramo ignorado não comprova que o CLI o tenha enviado. A lista descreve os casos identificados nos handlers locais. Não é um catálogo universal de versões externas.

|Origem|Frame ou método de entrada|Destino e exceções|Linhas|
|---|---|---|---|
|Claude|control_response.initialize, get_context_usage, stop_task|Inicialização ou promessa por request_id, sem linha própria. Erro rejeita ou resulta em ausência de relatório|C182–227,281–290|
|Claude|system.api_retry, system.task_started, task_progress, task_notification, task_updated|activity ou subagent, correlacionados por tentativa ou tarefa. Frames assistant/user/stream_event/result com parent_tool_use_id ficam fora da conversa principal|C297–344|
|Claude|control_cancel_request, control_request.can_use_tool|request-resolved ou request, com approval legado se aplicável. Subtipo não suportado devolve erro|C345–387|
|Claude|system.init, stream_event.message_start, content_block_start, content_block_delta, content_block_stop|session/location, montagem de id, activity, reasoning ou delta. Apenas texto e bloco de processamento têm branches incrementais nessa seção|C388–427|
|Claude|assistant.text, thinking, tool_use, user.tool_result, result|message, reasoning sujeito a política, tool, subagent, location, plan, session, turn-cost, completed. Autenticação tratada separadamente|C428–551|
|Codex|account/rateLimits/updated, mcpServer/oauthLogin/completed, thread/tokenUsage/updated, error|cache, tool OAuth se pendente, context-usage e acumulador, erro retido. Filtros por thread, turn recuperado ou em parada|X688–718|
|Codex|turn/diff/updated, turn/plan/updated, turn/started, turn/completed|turn-diff, plan, turn-accepted, completed e turn-cost, com possível fechamento local prévio|X718–722,755–763,778–781,795–816|
|Codex|item/reasoning/summaryTextDelta, item/commandExecution/outputDelta, item/agentMessage/delta|reasoning e activity, tool acumulada, delta de mensagem|X721–764|
|Codex|item/started, item/completed|reasoning, agentMessage, collabAgentToolCall, commandExecution, fileChange, mcpToolCall, dynamicToolCall, contextCompaction. Outros tipos sem conversão nesse dispatch|X765–788 Xh9|
|Codex|currentTime/read, item/tool/call, serverRequest/resolved|Relógio RPC apenas, ferramenta dinâmica não registrada recusada com tool failed, baixa de decisão se ainda pendente|X789–794,819–844|
|Codex|item/commandExecution/requestApproval, item/fileChange/requestApproval, item/permissions/requestApproval, item/tool/requestUserInput, mcpServer/elicitation/request, applyPatchApproval, execCommandApproval|request e, para approval, espelho legado. Fora da lista ou do escopo admitido, rejeição RPC|Xh11–14 X841–850|
|ACP|session/update com usage_update, current_mode_update, available_commands_update, config_option_update|context-usage, modo interno, dois últimos ignorados. Ignora sessão divergente, descarte ou replay|A618–633 Ah19|
|ACP|turn_completed, turn_end, agent_turn_end, turn_finished ou stopReason|fechamento normal ou reativo, também existe retorno de session/prompt|A232–246,386–427,634–638 Ah18|
|ACP|agent_message_chunk, agent_thought_chunk, tool_call, tool_call_update, plan|delta/message, reasoning, tool e possível subagent, plan. Demais updates sem ramo são ignorados|A639–698|
|ACP|session/request_permission, session/request_user_input, session/ask_question|request, eventual approval ou decisão de política direta|A706–774|

**Limites da análise**. Falhas classificáveis incluem authentication, usage, rate-limit, context, budget, server, network, sandbox, configuration, session-busy e unknown (U134). Resoluções incluem answered, approved, declined, cancelled-by-user, turn-completed, turn-failed, interrupted, connection-lost e unknown (U168). Aplicar a regra de desfecho efetivo, preservando o motivo. Chamadas de administração, catálogos e painéis retornando ThreadCommandResult (U135, X565–614) não constituem mensagens de execução sem emissão correspondente. Não foi realizada captura de sessões privadas.
