# Roadmap de implementação

A Wave 0 foi iniciada após a aprovação. A avaliação de maturidade e os números de linha do diagnóstico descrevem a árvore original. A ordem de ativação mantém W0 → W1 → W2 → W3. W4 e W5 podem seguir juntas. A prova de journal começa em W1, pois identidade e replay dependem um do outro. O corte W6 aguarda orçamento de W5. W7 consolida testes iniciados em W0. Antecipar mitigação de risco de intervenção em W0 se T12 falhar. Bloquear expansão da função afetada pelo P0 até T37 passar.

C/ = `electron/main/services/conversation/`, U/ = `src/components/Threads/`. Caminhos relativos à raiz. IDs T remetem à [estratégia](TEST_STRATEGY.md), UI à [apresentação](THREAD_PRESENTATION_SPECIFICATION.md), LC aos [ciclos](LIFECYCLE_SPECIFICATION.md), EV ao [schema](CANONICAL_EVENT_SCHEMA.md) e SEC à [arquitetura alvo](TARGET_ARCHITECTURE.md).

Cada bloco herda como Definition of Done a revisão dos contratos afetados, execução dos testes referidos na [matriz](TRACEABILITY_MATRIX.md), evidência anexada de todos os critérios da wave, nenhum P0 aberto no escopo e rollback ensaiado em cópia isolada. Usar flags por sessão, canário em fixtures locais e depois ativação gradual por adapter. Nunca alternar autoridade no meio de uma operação. As listas de arquivos são superfícies prováveis de intervenção, não autorização de edição.

## Wave 0 — Baseline and Safety

**Proteger dados e decisões antes da migração.** Fixar fixtures v2, manifestos de arquivos, filtros de saída, escopo IPC e recibos críticos. Iniciar T01–35 e captura de carga.

- **Dependências** — baseline isolada. **Gaps** — 001, 002, 003, 004.
- **Arquivos** — C/thread-history.ts, C/thread-portable.ts, electron/main/ipc/thread.ipc.ts, C/thread-policy.ts.
- **Risco** — Redação excessiva e quebra de compatibilidade.
- **Entregável e aceite adicional** — baseline, inventário congelado e gates T31,37,40,41. Exigir também T37, T31, T40, T41.
- **Rollback** — recusar export e ação crítica se filtro ou recibo falhar, manter leitor anterior e manifesto.

## Wave 1 — Canonical Event Model

**Preservar semântica na ingestão.** Envelope v3, validação, capacidades, procedência, IDs, geração, steering, planos, categorias e overflow. Reservar cursor de persistência já aqui.

- **Dependências** — W0. **Gaps** — 007, 008, 009, 010, 011, 012, 026.
- **Arquivos** — C/kernel/event-reducer.ts, C/thread-orchestrator.ts, C/thread-orchestrator-helpers.ts, C/thread-queue.ts, U/threadTimelineModel.ts, C/thread-history.ts, C/antigravity-conversation-helpers.ts, C/codex-conversation-helpers.ts, C/claude-conversation.ts, shared/types/thread.ts.
- **Risco** — Divergência v2/v3.
- **Entregável e aceite adicional** — fixtures de cada CLI e conversor em sombra, 27 tipos com destino explícito. Exigir também T44, T38, T36, T17, T27, T50, T43.
- **Rollback** — voltar a ler v2, manter diagnósticos seguros e dados v3 separados.

## Wave 2 — Execution Lifecycle

**Convergir terminais e recuperação.** Ampliar kernel, garantir ownership, recibos, dedupe, reconciliação e controle de efeitos. Comparar em sombra sem emitir efeitos extras.

- **Dependências** — W1. **Gaps** — 005, 006, 015.
- **Arquivos** — C/codex-conversation.ts, C/kernel/event-reducer.ts, C/thread-crash-recovery.ts.
- **Risco** — Bloqueio à espera de sinal inexistente.
- **Entregável e aceite adicional** — máquinas e tabela de autoridade, T16–19,32–33,39,47 sem duplicação. Exigir também T47, T33, T39.
- **Rollback** — desativar reducer novo por sessão e conciliar operações abertas antes da troca.

## Wave 3 — Presentation Engine

**Unificar estado visível.** Projetor incremental, barreiras, visibilidade, affordance fixa de intervenção, modos e referências de artefato. Preservar callbacks existentes.

- **Dependências** — W1 e W2. **Gaps** — 016, 017, 018, 019, 020, 027, 028.
- **Arquivos** — U/ThreadView.tsx, U/ThreadLiveActivity.tsx, U/ThreadActivityGroup.tsx, U/threadTimelineModel.ts, U/ThreadTimelineEntry.tsx, shared/types/thread.ts, C/thread-history.ts.
- **Risco** — Ocultar itens obrigatórios.
- **Entregável e aceite adicional** — view model, matriz executável e paridade T12–15,29,35,48–49. Exigir também T12, T48, T49, T14, T35, T42, T29.
- **Rollback** — restaurar modelo anterior preservando faixa de decisões e alertas.

## Wave 4 — Thread Design System

**Padronizar leitura e interação.** Tokens, foco, densidade, estados e remoção de primitiva só após paridade. Medir contraste por tema.

- **Dependências** — W3. **Gaps** — 024, 025.
- **Arquivos** — U/ThreadView.css, U/ThreadFailureCard.css, U/ThreadSubagentActivity.css, U/ToolRowView.tsx, tests/acceptance/f6/u62-u63-fold-and-composer.test.tsx.
- **Risco** — Regressão de teclado e quebra de layout.
- **Entregável e aceite adicional** — catálogo visual e testes de zoom, teclado e temas T51. Exigir também T51, T35.
- **Rollback** — voltar tokens e componentes por variante sem mudar modelo.

## Wave 5 — Streaming and Performance

**Limitar custo de caudas e grupos.** Batch, paginação interna, cache limitado, âncora e backpressure. Medir antes e depois.

- **Dependências** — W2 e W3. **Gaps** — 013, 021, 022, 023.
- **Arquivos** — C/thread-delta-stream.ts, C/kernel/event-reducer.ts, U/ThreadTimeline.tsx, U/ThreadActivityGroup.tsx, C/thread-history.ts, U/threadLiveText.ts, U/useThreadScrollAnchor.ts, U/ThreadView.tsx.
- **Risco** — Latência ou perda de último lote.
- **Entregável e aceite adicional** — relatório da carga B, T26–28,45–46,52 dentro dos orçamentos. Exigir também T46, T27, T45, T52.
- **Rollback** — reduzir lote, voltar janela anterior e manter limites com aviso.

## Wave 6 — Persistence and Recovery

**Tornar replay autoritativo.** Começar prova do journal após W1. Fazer corte só após W2 e W5. Snapshot, cursor, migração, retenção e falhas de escrita. Verificar restart e isolamento.

- **Dependências** — W1, W2 e limites de W5. **Gaps** — 014.
- **Arquivos** — C/thread-history.ts, C/thread-event-envelope.ts.
- **Risco** — Duplicação de efeitos ou migração irreversível.
- **Entregável e aceite adicional** — base v2 importada uma vez, hash equivalente T18–19,23–25,30,32. Exigir também T30.
- **Rollback** — parar escritor v3, drenar outbox, validar projeção compatível antes de reabrir em v2, preservar journal.

## Wave 7 — Validation and Governance

**Impedir regressões.** Consolidar gates iniciados em W0, CI por adapter e revisão de mudanças de schema, tokens e retenção.

- **Dependências** — W0–6. **Gaps** — todos em regressão.
- **Arquivos** — tests/integration/thread-kernel-golden.test.ts, tests/thread-timeline-model.test.ts, e2e/thread-events.spec.ts e configuração de CI.
- **Risco** — Testes instáveis mascararem falhas.
- **Entregável e aceite adicional** — T01–52 aplicáveis verdes, N/A motivados, evidência por versão.
- **Rollback** — suspender rollout e manter versão anterior validada.

## Entrega da Wave 0

Incremento de 12/12/2026 sobre 1.6.14. Sem mudança de schema, migração de dados ou troca de protocolo nativo. Os resultados desta seção são posteriores ao diagnóstico original.

|Gap|Mudança em produção|Prova e limite|
|---|---|---|
|001|ThreadHistory.write conserva a lista de arquivos, inclusive depois do limite de bytes dos patches. Codex e Antigravity repassam os caminhos além do centésimo para histórico e decisão. ThreadFileActivity e ThreadTurnChanges mostram a contagem e revelam até 50 entradas adicionais por vez.|T37 em tests/unit/thread-file-manifest.test.ts, tests/integration/thread-history.test.ts e tests/thread-changes.test.tsx. 101 caminhos incluindo o último na política. O teste valida metadados, sem prometer recuperar caminhos omitidos antes da atualização. O limite cumulativo de memória para listas excepcionalmente grandes ainda requer a carga da W5.|
|002|thread-evidence.ts usa shared/secrets.ts. Saída e detalhe de tool são filtrados ao gravar. O inspector sanitiza antes de buscar e resumir, inclusive ao ler registros anteriores. A exportação portable gera hashes novos para patches alterados, atualiza referências e marca conteúdo parcial. Markdown e auditoria também filtram credenciais reconhecidas.|T31 parcial com sentinelas em tests/thread-portable.test.ts e tests/integration/thread-history.test.ts. Não há varredura retroativa do banco. Preservam-se o patch local de undo e as entradas originais de execução. Não equivale a uma garantia de DLP para mensagens, argumentos arbitrários ou credenciais fragmentadas entre frames.|
|003|O main restringe thread:stream aos alvos indicados pelo renderer autorizado, com verificação de workspace na assinatura e na entrega. A troca de seleção, o descarte e a navegação revogam o vínculo. A consulta de roteamento não força o flush do stream. O renderer elimina referências de snapshots inativos.|T40 em tests/unit/thread-stream-targets.test.ts e tests/oxechat-perf-frontend-proof.test.tsx, com remetentes simulados e painel dividido. O escopo segue a confiança atual das janelas do aplicativo. Não cria um sistema de contas segregadas nem altera a autorização dos demais canais de leitura.|
|004|ThreadRequestRegistry.resolve reserva a resposta antes do callback de auditoria. ThreadPolicy.reserveGrant registra ator, escopo de conversa, geração, referência e hash da ação antes da entrega. Após retorno do adapter, confirma o mesmo registro. Negar segue possível sem armazenamento. Confirmação indisponível mantém intenção sem confirmação, sem repetir a ação.|T41 em tests/integration/thread-pending-response.test.ts e tests/integration/thread-permissions.test.ts. Falha de INSERT injetada no SQLite para usuário e política. O recibo comprova envio ao adapter, não sucesso da operação externa.|

O teste em tests/live/thread-live.test.ts foi limitado ao cenário Codex e usou projeto temporário. O primeiro ensaio encontrou relatório de contexto ausente na leitura imediata. O teste passou a esperar por até 15 s pelo sinal nativo, ainda exigindo origem, janela e tokens válidos. O novo ensaio passou com entrega, cursor incremental, interrupção, pausa e retomada da fila. Nenhum ensaio autenticado com Claude ou Antigravity.

**Rollback** — a estrutura SQLite permanece compatível. Reverter os dois lados do contrato de inscrição juntos e interromper streams antes de voltar a uma versão anterior. Não regravar históricos com mais de 100 entradas pelo gravador antigo sem preservar uma cópia. Evitar reativar concessão automática ou exportação se os controles correspondentes forem removidos. O ensaio de downgrade completo e o E2E com duas janelas Electron reais continuam pendentes.
## Implementação integrada das Waves 1 a 7

Estado da árvore de trabalho em 12/12/2026. O diagnóstico e a nota de maturidade anteriores permanecem como baseline. A implementação incremental conserva os três adapters e o SQLite local. Os termos de aceite acima continuam valendo para a liberação.

|Wave|Comportamento entregue|Limite ou condição para liberar|
|---|---|---|
|1|shared/threadExecution.ts mapeia os 27 discriminantes para destinos e distingue confirmação nativa, implícita e local. ThreadOrchestrator.event valida a estrutura, sinaliza rejeição sem payload e verifica a geração. O contrato inclui steering, identidade de chamada, revisão de plano, cancelamento e corte. Codex e Antigravity preservam melhor a evidência de ferramentas.|O validador protege os campos usados na projeção. Ainda dependemos da validação específica dos dados nativos nos adapters. Eventos que não têm representação no protocolo continuam indisponíveis.|
|2|O reducer preserva terminais, separa tentativas e agentes, fecha ferramentas órfãs como incertas e impede que uma conclusão repetida dispare finalização. O Codex distingue texto final de confirmação do turno. Uma interrupção explícita pode ocorrer nesse intervalo. A recuperação de crash reserva a retomada concorrente.|Sem ID nativo ou offset, a ordem de chegada continua relevante. Uma confirmação do adapter não comprova o efeito externo.|
|3|threadPresentation.ts e threadTimelineModel.ts separam atividade, decisões e metadados. Agrupamento contíguo por operação, agente, turno e tentativa, até 50 itens, intervalo de até 5 s quando há horários. Falhas, resultados incertos e alterações de arquivo ficam fora do resumo de sucesso. A faixa de decisões leva o foco ao cartão virtualizado. Quatro modos usam os mesmos dados, com preferência local.|A janela só apresenta o trecho carregado. Solicitações pendentes fora dele continuam no dock. Os painéis de atividade de segundo plano mantêm a responsabilidade existente.|
|4|ThreadHeader expõe os modos, ThreadMessageRow sinaliza steering e corte, ThreadPlan discrimina bloqueio, falha e omissão, ToolRowView integra o modo Debug. ThreadAnnouncer cancela avisos obsoletos. A janela usa chave separada dos recibos MCP.|Validação de leitores de tela reais, contraste em todos os temas e regressão visual em múltiplas larguras continuam necessárias.|
|5|ThreadDeltaStream antecipa flush com 32.768 unidades UTF-16 por mensagem ou 128 chaves. O caminho indexado ordena até 64 fragmentos futuros e até 262.144 unidades por proprietário em memória. A janela preserva a virtualização. Mensagens cortadas registram tamanho original. A contagem de novidades ignora atualizações de ferramenta.|O offset interno segue o contrato de string do renderer. Um adapter com cursor em bytes deve converter antes da ingestão. Lacunas acima do limite dependem de uma mensagem integral posterior. A carga de 12 mil itens mede persistência e replay, sem caracterizar FPS, heap ou latência de IPC.|
|6|Migração 121, ExecutionJournal e ThreadHistory. Gravação conjunta de mudanças de posição e truncamentos, cursor por thread, SHA-256, compressão a partir de 2 KiB, checkpoint ao cruzar 512 revisões numa gravação. Mantém duas bases e a cauda necessária. Rewind remove as bases antigas. O inspector apresenta o identificador v3 quando retido.|O journal reconstrói a projeção de eventos sanitizada. A sessão nativa, turnos, recibos de autorização e conteúdo local de patches continuam nas estruturas próprias. Não há reconstrução integral de banco destruído.|
|7|Os novos testes Vitest entram nos shards de CI existentes. A prova em disco reabre uma cópia independente. A suite de contratos cobre corrida, ordem, isolamento, corte e modos. A prova autenticada usa somente Codex.|Os cenários T01–52 constituem a matriz de homologação. Uma execução parcial não fecha automaticamente os gates de release.|

### Persistência e retorno seguro

- A primeira leitura completa de uma base v2 inicializa o journal. Uma abertura paginada preserva a janela. Cada fato registra a posição da projeção e a sequência monotônica de gravação, que são grandezas distintas. O journal recebe as mudanças consolidadas do reducer. Heartbeats e fragmentos transitórios não são gravados individualmente.
- Em caso de falta de linhas, a leitura verifica o checkpoint, tenta a base anterior e aplica uma cauda contígua. Só repõe posições ausentes. Uma decisão recuperada apenas da evidência expira. Nenhuma chamada de adapter é disparada pelo replay. Uma lacuna sem base válida interrompe a recuperação. A verificação de contagem não detecta toda divergência de conteúdo com igual cardinalidade.
- Para suspender o reparo automático, iniciar o main com `OXE_THREAD_REPLAY=off`. A gravação conjunta continua. Para testar retorno, usar uma cópia isolada da base anterior à migração. O binário antigo recusa schemas mais novos. Nunca reduzir manualmente user_version. Preservar a base atual e conciliar operações abertas e alterações posteriores antes de qualquer restauração.
- O uso de espaço depende do tamanho das projeções e da taxa de alterações. O filtro de evidência reconhece formatos conhecidos. Manter a restrição de acesso aos arquivos locais e às cópias de segurança. O hash detecta corrupção acidental e não autentica o banco contra um autor com acesso de escrita.

### Revisão de artefatos e decisões

Quando o pedido nativo de alteração contém o conjunto completo de diffs, o adapter Codex associa à solicitação uma versão SHA-256 calculada sobre caminho, tipo de mudança e hash de cada conteúdo. O cartão mostra uma prévia textual filtrada de até 16.384 unidades UTF-16 com indicação de corte. O ID local é exclusivo por solicitação e o mapa do adapter preserva o ID RPC para a resposta. A política preserva proibições, exige intervenção para esse tipo de revisão e recusa aprovação de sessão ou edição da entrada. O recibo da autorização incorpora a versão. Uma resposta anterior não serve para um novo pedido que reutilize o ID RPC.

Um pedido contendo só caminhos continua sendo uma aprovação de ação. Não representa revisão de conteúdo. As referências são identificadores por conteúdo e podem não ter corpo recuperável se o provider não publicar o patch executado, se ele divergir do pedido ou se exceder o orçamento local. A decisão comprova a versão solicitada, sem atestar que a execução produziu o mesmo conteúdo.
