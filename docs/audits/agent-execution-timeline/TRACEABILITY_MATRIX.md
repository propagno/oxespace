# Rastreabilidade

C/ = `electron/main/services/conversation/`, U/ = `src/components/Threads/`. Caminhos relativos à raiz. IDs T remetem à [estratégia](TEST_STRATEGY.md), UI à [apresentação](THREAD_PRESENTATION_SPECIFICATION.md), LC aos [ciclos](LIFECYCLE_SPECIFICATION.md), EV ao [schema](CANONICAL_EVENT_SCHEMA.md) e SEC à [arquitetura alvo](TARGET_ARCHITECTURE.md). R é o requisito de correção definido na própria linha. W7 verifica todas as linhas. Para caminhos de teste compartilhados, aplicar também a condição da linha, por exemplo 501 chamadas simultaneamente retidas em T27 e nomes iguais em T14.

| Gap | Evidência e componente | Requisito | Regra | Wave | Aceite | Teste |
|---|---|---|---|---|---|---|
| GAP-TL-001 | C/thread-history.ts:440–457 | R001 persistir manifesto paginado antes de limitar preview | UI-13 | W0 | 101 caminhos recuperáveis | T37 |
| GAP-TL-002 | C/thread-history.ts:299–305,456 e C/thread-portable.ts:49–63 | R002 minimizar campos antes de gravar e filtrar novamente na saída | UI-10 | W0 | zero sentinela no inspector e export | T31 |
| GAP-TL-003 | electron/main/ipc/thread.ipc.ts:250–256 | R003 autorizar inscrição por origem e thread | SEC-01 | W0 | janela sem escopo recebe zero chunks | T40 |
| GAP-TL-004 | C/thread-policy.ts:143–154 | R004 reservar recibo durável antes da ação crítica | SEC-02 | W0 | falha de commit bloqueia efeito crítico e gera aviso | T41 |
| GAP-TL-005 | C/codex-conversation.ts:775–810,355–363 | R005 manter fase e aguardar confirmação ou reconciliar | LC-02 | W2 | final_answer seguido de falha termina failed uma vez | T47 |
| GAP-TL-006 | C/kernel/event-reducer.ts:139–188 | R006 comparar dono e fechar por transição atômica | LC-03 | W2 | um terminal e uma finalização em cada permutação | T33 |
| GAP-TL-007 | C/kernel/event-reducer.ts:190–220 | R007 usar identidade composta e tentativa | LC-01 | W1 | mesmo ID em duas sessões preserva ambas | T44 |
| GAP-TL-008 | C/thread-orchestrator.ts:750–763 e C/thread-orchestrator-helpers.ts:382–383 | R008 aplicar geração antes de todos os efeitos | LC-01 | W1 | g1 não altera g2 | T38 |
| GAP-TL-009 | C/thread-orchestrator.ts:551–562, C/thread-queue.ts:123–132, U/threadTimelineModel.ts:89–92 e C/thread-history.ts:440 | R009 marcar steer com turnId explícito | UI-01 | W1 | 1 turno após steering aceito | T36 |
| GAP-TL-010 | C/antigravity-conversation-helpers.ts:150–156 | R010 mapear cancelled e intenção separadamente | LC-02 | W1 | cancelamento não exibe falha | T17 |
| GAP-TL-011 | C/antigravity-conversation-helpers.ts:126–131 | R011 liberar terminais e declarar overflow sem perder transições | EV-03 | W1 | 501ª chamada contabilizada ou lacuna visível | T27 |
| GAP-TL-012 | C/codex-conversation-helpers.ts:283–300, C/antigravity-conversation-helpers.ts:150–172 e C/claude-conversation.ts:398–453 | R012 reter categoria, tamanho, canal e referência segura se disponíveis | EV-03 | W1 | limite explícito, sem inventar stderr ou argumentos | T50 |
| GAP-TL-013 | C/thread-delta-stream.ts:37–58 e C/kernel/event-reducer.ts:190–198 | R013 paginar por bytes válidos e registrar perda | UI-11 | W5 | sem surrogate isolado e tamanho conhecido no teste | T46 |
| GAP-TL-014 | C/thread-history.ts:414–475 e C/thread-event-envelope.ts:40–62 | R014 journal sanitizado com cursor e snapshot transacional | LC-05 | W6 | redução integral e cauda geram hash igual | T30 |
| GAP-TL-015 | C/thread-crash-recovery.ts:56–66 | R015 reservar operação idempotente e confirmar após ACK | LC-05 | W2 | recusa devolve ação e não duplica envio | T39 |
| GAP-TL-016 | U/ThreadView.tsx:536–538,778–799 e U/ThreadLiveActivity.tsx:254–255 | R016 atalho fixo para pendências e foco restaurável | UI-08 | W3 | R acionável em quatro modos mesmo fora do viewport | T12 |
| GAP-TL-017 | U/ThreadActivityGroup.tsx:135–139,227–237,281,361 | R017 usar variante explícita de resultado desconhecido | UI-02 | W3 | zero ícone de sucesso em unknown | T48 |
| GAP-TL-018 | U/ThreadActivityGroup.tsx:188–210,345–399 e U/threadTimelineModel.ts:279–288 | R018 barreiras por agente, erro, pedido e escrita | UI-03 | W3 | falha e R visíveis na ordem original | T49 |
| GAP-TL-019 | U/threadTimelineModel.ts:38–41,59–69,86–101,253–268 | R019 suprimir só com vínculo explícito | UI-01 | W3 | dois filhos homônimos permanecem distintos | T14 |
| GAP-TL-020 | U/ThreadActivityGroup.tsx:35–89 e U/ThreadTimelineEntry.tsx:195 | R020 projetar por operação e capability | UI-05 | W3 | mesmo rótulo para leituras equivalentes | T35 |
| GAP-TL-021 | U/ThreadTimeline.tsx:52–77, U/ThreadActivityGroup.tsx:345–399 e C/thread-history.ts:55–61,179–180 | R021 paginar filhos, indexar por ID e medir cauda | UI-04 | W5 | atingir metas da carga B | T27 |
| GAP-TL-022 | U/threadLiveText.ts:24–72 | R022 LRU por bytes e limpeza de inscrições | UI-09 | W5 | heap dentro da meta após 100 trocas | T45 |
| GAP-TL-023 | U/useThreadScrollAnchor.ts:96 e U/ThreadView.tsx:800 | R023 contar IDs de mensagens inéditas ou rotular atividades | UI-07 | W5 | uma mensagem após tool e delta | T52 |
| GAP-TL-024 | U/ThreadView.css:122–132, U/ThreadFailureCard.css:9–19 e U/ThreadSubagentActivity.css:9 | R024 tokens semânticos e min-height flexível | UI-06 | W4 | sem corte e foco visível a 200% | T51 |
| GAP-TL-025 | U/ToolRowView.tsx:23 e tests/acceptance/f6/u62-u63-fold-and-composer.test.tsx:60 | R025 consolidar mediante teste da árvore real | UI-06 | W4 | teste monta linha usada por ThreadTimeline | T35 |
| GAP-TL-026 | shared/types/thread.ts:640 e C/kernel/event-reducer.ts:205–220 | R026 versionar plano e manter IDs quando oferecidos | UI-12 | W1 | não inferir sucesso de tarefa removida | T43 |
| GAP-TL-027 | shared/types/thread.ts:609–645,818 e C/thread-history.ts:443–455 | R027 vincular artefato, pedido e revisão conforme capacidade | UI-13 | W3 | negação de v2 não autoriza v1 nem v2 | T42 |
| GAP-TL-028 | U/threadTimelineModel.ts:155–199,276–298 e U/ThreadTimelineEntry.tsx:151–211 | R028 projetar matriz única e inspector autorizado | UI-14 | W3 | quatro modos preservam hash e pendências | T29 |

## Cobertura transversal

Os 35 cenários obrigatórios mantêm numeração T01–35. Casos de preservação de comportamento sem gap exclusivo também são gates. T01–04 e T34 validam UI-01/11, T05–06 UI-13, T07–11 e T21–22 UI-02/15, T12–13 e T32 UI-08/LC-04, T14–15 UI-03/12, T16–19 LC-02/05, T20 e T29 UI-14, T23–25 EV-01/02, T26–28 UI-04/09, T30 LC-05, T31 SEC-01, T33 LC-02 e T35 UI-05. O [inventário](EVENT_INVENTORY.md) e a [matriz](EVENT_VISIBILITY_MATRIX.md) compartilham as chaves para os testes parametrizados.
