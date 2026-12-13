# Matriz de visibilidade de execução

## Política proposta

Cada chave remete ao [inventário](EVENT_INVENTORY.md), que fornece o contrato, origem, ciclo, evidência e classe de persistência. A lista de discriminantes precede os casos específicos. No runtime atual existem filtros em `src/components/Threads/threadTimelineModel.ts:36,89–101,155–199,276–298`, agrupamento em `ThreadActivityGroup.tsx:345–400`, renderização em `ThreadTimelineEntry.tsx:151–211` e superfície transitória em `ThreadLiveActivity.tsx:120–123` no mesmo diretório. Por exemplo, activity some do modelo de linhas e participa do indicador ao vivo. A matriz a seguir é normativa e os quatro modos são propostos.

|Código|Classe|Criação, atualização, expansão e fim|
|---|---|---|
|P|PRIMARY|Mostrar a informação principal na thread ou superfície fixa equivalente. Criar uma vez por entidade. Atualizar sem remontagem. Manter resumo ao fim, exceto indicador de estado que foi substituído por desfecho.|
|C|COLLAPSIBLE|Mostrar resumo expansível. Abrir por intervenção ou erro novo. Recolher no sucesso se o usuário não escolheu expansão. Preservar acesso após o fim.|
|G|GROUPED|Criar cabeçalho para operações contíguas compatíveis. Atualizar contagem de entidades distintas, manter filhos em ordem. Fechar na barreira causal. Recolher no sucesso.|
|T|TRANSIENT|Um status ou seletor enquanto aplicável. Atualizar no lugar, remover ao resolver ou substituir por erro. Nunca criar histórico de pulsos.|
|H|HIDDEN|Sem superfície individual nesse modo. A informação pode alimentar resumos, estado e contadores.|
|I|INSPECTOR_ONLY|Expor apenas diagnóstico autorizado e limitado em inspector. Não abrir sozinho nem criar linha.|
|S|SUPPRESSED|Remover conteúdo sensível antes de log, armazenamento, exportação e apresentação. Nenhum modo dá acesso ao original.|

## Precedência determinística

1. S aplica-se primeiro a campos sensíveis em qualquer payload. Para resumo de processamento sem autorização explícita, suprimir o conteúdo, mantendo apenas a fase genérica. Não expor entradas internas, respostas secretas ou argumentos brutos por meio do inspector. A ação segura continua visível.
2. Enquanto houver decisão humana válida, **P nos quatro modos**, fixa e acionável. Ação automática registrada é decisão, sem botão pendente. Durante reconexão, manter a pendência em reconciliação, oferecer ação de verificar e impedir envio a geração inválida. Se não houver dados seguros suficientes para decidir, bloquear aprovação e permitir negar ou cancelar.
3. Falha definitiva, dúvida de entrega, interrupção com efeitos incertos, bloqueio, alteração de ambiente, mudança de permissões, custo que requer decisão e resultado final têm resumo **P nos quatro modos**. Atualizações suplementares como failure-details enriquecem o mesmo item. Desconexão ativa é P até recuperação. Fechamento ocioso do recurso não precisa de alerta. Uma falha recuperada de tentativa sem efeito pendente vira C em Standard, Detailed e Debug e H em Minimal, com vínculo para a tentativa bem-sucedida.
4. Aplicar a linha semântica mais específica antes da linha de tipo genérico. A mensagem com finalidade desconhecida permanece P. Delta herda a visibilidade do alvo. O primeiro cria um placeholder vinculado se faltar início, os demais somente atualizam. O snapshot final substitui o parcial. Estado terminal confirmado não reabre por delta tardio. Sem suporte ou evento, nenhuma linha é fabricada. Em Debug, diagnósticos permitidos também podem acompanhar uma linha visível no inspector.
5. Para G, usar mesma thread, sessão, turn, agente, pai, operação e escopo de leitura. Separar no primeiro evento incompatível, escrita, mensagem, espera, aprovação, mudança de tentativa ou terminal definitivo. Coalescer updates por chamada antes de contar. Não unir operações intercaladas nem colapsar erro em grupo de sucesso. Execuções paralelas preservam posição de início, com estados independentes. Em Detailed e Debug, mostrar filhos individuais, com detalhes extensos recolhíveis.
6. A matriz considera intervenção e impacto antes de frequência. Sinais técnicos frequentes alimentam estado, fluxos extensos usam buffers limitados e detalhes sob demanda. Metadados recuperáveis de baixo impacto vão ao inspector ou ao estado. Operações irreversíveis e decisões mantêm evidência segura e vínculo causal mesmo após fechar o cartão. Trocar modo recalcula apenas a projeção e não muda coleta, autorização, retenção ou execução.

## Discriminantes e operações

|Evento ou chave semântica|Minimal|Standard|Detailed|Debug|Composição e motivo|
|---|---|---|---|---|---|
|continuation-started|T|T|T|C|ancorar continuação. sem vínculo causal.|
|session|H|T|C|I|marcar origem. não informa qual.|
|native-signal|H|H|H|I|atualizar último sinal. não prova progresso.|
|context-usage|H|H|C|I|indicar fonte e idade. não é custo.|
|location|P|P|P|P|destacar mudança relevante. cwd não comprova autoria.|
|turn-cost|H|C|C|I|somar só valores presentes. cobertura variável.|
|connection-closed|T|T|T|C|distinguir perda. pode ser intencional.|
|turn-accepted|H|H|C|I|idempotência por origem. origem ambígua.|
|activity|T|T|T|C|um indicador de fase. retry como texto.|
|message|P|P|P|P|identificar finalidade. phase e steer ausentes.|
|delta|P|P|P|P|aplicar uma vez por offset. limite no reducer sem flag.|
|reasoning|H|C|C|C|exigir resumo liberado. autorização não explicitada no discriminante.|
|tool|H|G|C|C|especializar por operação. sem estado cancelado.|
|subagent|H|G|C|C|separar chamada e filhos. Background command filtrado.|
|approval|P|P|P|P|unificar cartão. pode espelhar request.|
|approval-resolved|H|C|C|C|atualizar mesmo cartão. sem decisão.|
|request|P|P|P|P|fixar ação manual. automação e pergunta têm semânticas distintas.|
|request-resolved|H|C|C|C|registrar desfecho e geração. motivo opcional.|
|queue|H|H|H|I|usar estado da fila. sem emissor localizado.|
|model-picker|T|T|T|C|abrir seletor se acionado. sem linha da timeline.|
|configuration|H|T|C|C|distinguir pedido e confirmação. nem toda mudança é confirmada.|
|turn-diff|P|P|P|P|resumo de efeitos com origem. sem linha própria.|
|plan|H|C|C|C|preservar versão e chave. passos sem id.|
|cli-command|H|H|H|I|registrar somente ação segura. sem emissor localizado.|
|completed|P|P|P|P|fechar pelo turn confirmado. sem id próprio.|
|failure-details|H|C|C|C|reconciliar por failure.id. ignorado sem failure correspondente.|
|place-drift|P|P|P|P|alerta com ressalva. atribuição incerta.|
|input.user, input.attachment|P|P|P|P|chips no pedido. anexo projetado sem caminho.|
|input.steer|P|P|P|P|fixar no turno pai. inicia turno visual mesmo ao orientar o existente.|
|assistant.intermediate|H|C|C|C|reter fase se presente. fase descartada.|
|assistant.final|P|P|P|P|separar resposta e resultado. não confirma fim do turno.|
|system.notice, delegation|H|C|C|C|atribuir autoria. role não basta.|
|turn.start, processing.start, context.loading, provider.wait|T|T|T|C|usar fase comprovada. sem distinção fina de loading.|
|turn.end, processing.end, user.interrupt|P|P|P|P|preservar efeitos. interrupção não comprova reversão.|
|model.switch|P|C|C|C|atribuir a novo segmento. sem histórico completo.|
|retry, rate.limit.transient|T|T|T|C|mostrar espera confirmada. atualização de limite não prova retry.|
|rate.limit.final, provider.error|P|P|P|P|orientar recuperação. detalhe pode chegar depois.|
|context.compaction|T|C|C|C|indicar estado real. texto independe de state nesse ramo.|
|tool.request, terminal.request|P|P|P|P|aprovação antes da ação. não há pedido universal.|
|tool.start, tool.finish, tool.output.delta|H|G|C|C|atualizar por id. snapshot pode ser parcial.|
|tool.input.delta|H|H|C|I|se disponível montar em buffer restrito. argumentos já serializados.|
|tool.fail, terminal.fail|P|P|P|P|falha definitiva destacada. sem vínculo de retry.|
|tool.cancel, tool.timeout, terminal.cancel|P|P|P|P|registrar causa confirmada. sem distinção robusta.|
|file.read, file.search, content.search, directory.list|H|G|C|C|agrupar por intenção. heurística por nome.|
|file.create, file.edit, file.delete, file.rename, patch.apply, diff.generated|P|P|P|P|sumário por arquivo. entrada difere de efeito verificado.|
|terminal.start, terminal.finish, terminal.exit|H|C|C|C|mostrar apenas se recebido. exitCode opcional.|
|terminal.stdout, terminal.stderr|H|H|C|C|atualizar área de saída rotulada se disponível. sem canais preservados.|
|terminal.interactive|P|P|P|P|acionável somente se suportado. question não significa stdin.|
|terminal.background|P|C|C|C|manter acesso ao processo. Background command filtrado.|
|agent.start, agent.spawn, agent.delegate, agent.progress, agent.wait, agent.finish|H|G|C|C|usar trilhas causais. waiting depende da ação nativa.|
|agent.fail, agent.interrupt|P|P|P|P|destacar desfecho. erro do filho difere do pai.|
|plan.create, plan.update, task.start, task.finish|H|C|C|C|atualizar checklist. sem identidade de passo.|
|task.skip|H|C|C|C|exibir se comprovado. sem skipped.|
|task.fail, task.block|P|P|P|P|destacar impacto. não mapear para pending.|
|mcp.discovery|H|H|C|I|metadados mínimos. status não enumera tools descobertas.|
|mcp.call, mcp.resource, mcp.response|H|G|C|C|identificar recurso se confirmado. sem resource distinto.|
|mcp.connection.failure, mcp.auth.required|P|P|P|P|destacar bloqueio ativo. login concluído não é solicitação.|
|approval.pending, input.required|P|P|P|P|ação fixa e geração válida. tipos variam.|
|approval.granted, input.answered|H|C|C|C|manter registro sem resposta secreta. sem decisão detalhada em todos os caminhos.|
|approval.denied, approval.expired, approval.cancelled|P|P|P|P|exibir motivo. expired não implica recusa.|
|session.start, session.resume, session.reconnect|H|T|C|I|reconciliar antes de indicar conectado. sem evento específico de reconexão.|
|session.disconnect, heartbeat|H|H|H|I|pulso sem linha, perda ativa prevalece. silêncio não confirma falha.|
|token.usage, cost.metadata|H|C|C|I|informar cobertura. custo parcial.|
|artifact.create, artifact.update, artifact.complete, artifact.preview|P|C|C|C|card versionado se houver evidência. arquivo não comprova artefato.|
|artifact.review|P|P|P|P|ação persistente se suportado. sem pedido próprio.|
|queue.state, delivery.state|T|T|T|C|expor incerteza. unknown não comprova entrega.|
|stream.chunk, sync.delta, sync.reset|H|H|H|I|atualizar projeção. não são ações.|
|activity-group, turn-fold|H|G|H|H|derivar do histórico. sem fato próprio.|
|unknown.event|H|H|H|I|apenas cabeçalho seguro. descarte possível.|
|private.content, secret|S|S|S|S|suprimir antes da projeção e log. conteúdo sensível.|

## Aplicação de casos limítrofes

- A linha de completed indica o resultado do turno. Se a mensagem final já o expressa, anexar o estado à mesma superfície. Não criar uma segunda resposta. Context compaction em andamento tem status transitório no Minimal e no fim desaparece nesse modo se não houver impacto que exija ação.
- A aprovação legada e request correlacionados compartilham um único cartão. A resolução se aplica a ele, sem criar nova linha de decisão. Uma recusa não implica falha do turno. A fila pendente permanece acessível junto ao compositor, mesmo quando seu evento tipado é H.
- O status de background mantém acesso à tarefa ativa. A saída longa e o histórico detalhado são secundários. Progresso de filho não substitui o resultado do pai. Um arquivo gerado só adquire cartão de artefato quando a origem fornecer essa semântica.
- Em replay, T é reconstruído apenas para atividades ainda válidas. Expansão manual por usuário e entidade prevalece sobre o recolhimento automático, conservando sempre visíveis as ações obrigatórias. A troca de modo não descarta conteúdo autorizado persistido.
