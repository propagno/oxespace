# Registro de gaps

C/ = `electron/main/services/conversation/`, U/ = `src/components/Threads/`. Caminhos relativos à raiz. IDs T remetem à [estratégia](TEST_STRATEGY.md), UI à [apresentação](THREAD_PRESENTATION_SPECIFICATION.md), LC aos [ciclos](LIFECYCLE_SPECIFICATION.md), EV ao [schema](CANONICAL_EVENT_SCHEMA.md) e SEC à [arquitetura alvo](TARGET_ARCHITECTURE.md).

P0 indica perda de dados ou comprometimento crítico. P1 cobre inconsistência funcional importante ou risco de segurança de alto impacto. P2 trata padronização e riscos de escala. P3 é refinamento. Confiança alta significa comportamento diretamente rastreado sob a condição descrita. Média significa consequência condicional, sem reprodução. Severidade considera o impacto se ocorrer. Escopo desktop compartilhado salvo indicação. Esforço preliminar P até 3 dias de engenharia, M 4–10, G mais de 10, sem compromisso de prazo. Risco de mudança alto em gravação, autorização e máquinas compartilhadas, médio para integração ou fluxo visual e baixo para isolamento local.

As causas sistêmicas são a identidade dependente de posição ou contexto implícito (006–009,014,019), a perda de semântica antes da apresentação (001,005,010–013,026), a política distribuída (016–020,028) e a falta de uma fronteira única de minimização e recibos (002–004). O P0 afeta metadados da timeline, não implica perda de arquivos do workspace.

As [sondas em memória](TEST_STRATEGY.md) reproduziram as condições locais de 006, 007, 011 e 013. Em 006 e 007 o impacto ponta a ponta continua condicional às guardas anteriores e aos identificadores fornecidos pelo adapter.

## GAP-TL-001 · Histórico de arquivos incompleto

P0 · Segurança e integridade · Constatação, confiança alta · Todos · W0, depende de baseline isolada · esforço M · risco de implementação alto.

- **Componente e evidência** — C/thread-history.ts:440–457.
- **Hoje e causa** — slice(0,100) substitui files na gravação.
- **Impacto** — evento grande perde caminhos, sem total.
- **Recomendação** — persistir manifesto paginado antes de limitar preview (UI-13).
- **Resultado exigido** — 101 caminhos recuperáveis. Validar com T37 e repetição após reload.

## GAP-TL-002 · Exposição potencial em diagnóstico e exportação

P1 · Segurança e integridade · Risco, confiança média · Todos · W0, depende de baseline isolada · esforço G · risco de implementação alto.

- **Componente e evidência** — C/thread-history.ts:299–305,456 e C/thread-portable.ts:49–63.
- **Hoje e causa** — serialização ampla sem filtro transversal nesses pontos.
- **Impacto** — conteúdo sensível pode sair do contexto original.
- **Recomendação** — minimizar campos antes de gravar e filtrar novamente na saída (UI-10).
- **Resultado exigido** — zero sentinela no inspector e export. Validar com T31 e repetição após reload.

## GAP-TL-003 · Escopo de assinatura

P1 · Segurança e integridade · Risco, confiança média · Todos · W0, depende de baseline isolada · esforço M · risco de implementação alto.

- **Componente e evidência** — electron/main/ipc/thread.ipc.ts:250–256.
- **Hoje e causa** — fan-out de chunks às janelas.
- **Impacto** — entrega fora da janela consumidora se houver fronteiras de acesso.
- **Recomendação** — autorizar inscrição por origem e thread (SEC-01).
- **Resultado exigido** — janela sem escopo recebe zero chunks. Validar com T40 e repetição após reload.

## GAP-TL-004 · Decisão sem recibo garantido

P1 · Segurança e integridade · Risco, confiança média · Todos · W0, depende de baseline isolada · esforço M · risco de implementação alto.

- **Componente e evidência** — C/thread-policy.ts:143–154.
- **Hoje e causa** — auditoria tolera erro de escrita.
- **Impacto** — decisão crítica pode ficar sem registro.
- **Recomendação** — reservar recibo durável antes da ação crítica (SEC-02).
- **Resultado exigido** — falha de commit bloqueia efeito crítico e gera aviso. Validar com T41 e repetição após reload.

## GAP-TL-005 · Final local antecipado

P1 · Ciclo · Risco, confiança média · Codex · W2, depende de W1 · esforço M · risco de implementação alto.

- **Componente e evidência** — C/codex-conversation.ts:775–810,355–363.
- **Hoje e causa** — fase final sem aprovação fecha localmente.
- **Impacto** — divergência se terminal nativo falhar depois.
- **Recomendação** — manter fase e aguardar confirmação ou reconciliar (LC-02).
- **Resultado exigido** — final_answer seguido de falha termina failed uma vez. Validar com T47 e repetição após reload.

## GAP-TL-006 · Terminal repetido

P1 · Ciclo · Risco, confiança média · Todos · W2, depende de W1 · esforço M · risco de implementação alto.

- **Componente e evidência** — C/kernel/event-reducer.ts:139–188.
- **Hoje e causa** — completed entra na lista mesmo sem turno running nessa função.
- **Impacto** — duplicar efeitos ou status se passar pelas guardas.
- **Recomendação** — comparar dono e fechar por transição atômica (LC-03).
- **Resultado exigido** — um terminal e uma finalização em cada permutação. Validar com T33 e repetição após reload.

## GAP-TL-007 · Colisão entre chamadas

P1 · Contrato · Risco, confiança média · Todos · W1, depende de W0 · esforço G · risco de implementação alto.

- **Componente e evidência** — C/kernel/event-reducer.ts:190–220.
- **Hoje e causa** — busca por tipo e id na thread.
- **Impacto** — sobrescrita entre sessões ou agentes com IDs locais.
- **Recomendação** — usar identidade composta e tentativa (LC-01).
- **Resultado exigido** — mesmo ID em duas sessões preserva ambas. Validar com T44 e repetição após reload.

## GAP-TL-008 · Metadado antes da geração

P2 · Contrato · Risco, confiança média · Todos · W1, depende de W0 · esforço P · risco de implementação baixo.

- **Componente e evidência** — C/thread-orchestrator.ts:750–763 e C/thread-orchestrator-helpers.ts:382–383.
- **Hoje e causa** — custo, uso e cwd precedem guarda interna embora adapter confira propriedade.
- **Impacto** — callback obsoleto em caminho sem guarda externa.
- **Recomendação** — aplicar geração antes de todos os efeitos (LC-01).
- **Resultado exigido** — g1 não altera g2. Validar com T38 e repetição após reload.

## GAP-TL-009 · Steering vira fronteira

P1 · Contrato · Constatação, confiança alta · Todos · W1, depende de W0 · esforço M · risco de implementação médio.

- **Componente e evidência** — C/thread-orchestrator.ts:551–562, C/thread-queue.ts:123–132, U/threadTimelineModel.ts:89–92 e C/thread-history.ts:440.
- **Hoje e causa** — role user também delimita turno visual e persistido.
- **Impacto** — atribuição divergente de atividade.
- **Recomendação** — marcar steer com turnId explícito (UI-01).
- **Resultado exigido** — 1 turno após steering aceito. Validar com T36 e repetição após reload.

## GAP-TL-010 · Cancelamento como erro

P1 · Contrato · Constatação, confiança alta · Antigravity · W1, depende de W0 · esforço P · risco de implementação baixo.

- **Componente e evidência** — C/antigravity-conversation-helpers.ts:150–156.
- **Hoje e causa** — cancelled e failed viram failed.
- **Impacto** — diagnóstico incorreto.
- **Recomendação** — mapear cancelled e intenção separadamente (LC-02).
- **Resultado exigido** — cancelamento não exibe falha. Validar com T17 e repetição após reload.

## GAP-TL-011 · Capacidade do mapa ACP

P1 · Contrato · Constatação, confiança alta · Antigravity · W1, depende de W0 · esforço M · risco de implementação médio.

- **Componente e evidência** — C/antigravity-conversation-helpers.ts:126–131.
- **Hoje e causa** — novo ID retorna null com 500 chamadas armazenadas.
- **Impacto** — atividade omitida no limite.
- **Recomendação** — liberar terminais e declarar overflow sem perder transições (EV-03).
- **Resultado exigido** — 501ª chamada contabilizada ou lacuna visível. Validar com T27 e repetição após reload.

## GAP-TL-012 · Detalhe de ferramenta desigual

P2 · Contrato · Constatação, confiança alta · Todos · W1, depende de W0 · esforço M · risco de implementação médio.

- **Componente e evidência** — C/codex-conversation-helpers.ts:283–300, C/antigravity-conversation-helpers.ts:150–172 e C/claude-conversation.ts:398–453.
- **Hoje e causa** — adapters projetam strings limitadas e campos distintos.
- **Impacto** — MCP pode perder estrutura e saída não indicar corte.
- **Recomendação** — reter categoria, tamanho, canal e referência segura se disponíveis (EV-03).
- **Resultado exigido** — limite explícito, sem inventar stderr ou argumentos. Validar com T50 e repetição após reload.

## GAP-TL-013 · Corte de fala incremental

P1 · Streaming e escala · Constatação, confiança alta · Todos · W5, depende de W2 e W3 · esforço M · risco de implementação médio.

- **Componente e evidência** — C/thread-delta-stream.ts:37–58 e C/kernel/event-reducer.ts:190–198.
- **Hoje e causa** — limite por unidades UTF-16 sem aviso no delta.
- **Impacto** — parcial pode terminar com caractere quebrado antes de eventual snapshot.
- **Recomendação** — paginar por bytes válidos e registrar perda (UI-11).
- **Resultado exigido** — sem surrogate isolado e tamanho conhecido no teste. Validar com T46 e repetição após reload.

## GAP-TL-014 · Histórico sem replay causal

P1 · Persistência · Constatação, confiança alta · Todos · W6, depende de W1, W2 e limites de W5 · esforço G · risco de implementação alto.

- **Componente e evidência** — C/thread-history.ts:414–475 e C/thread-event-envelope.ts:40–62.
- **Hoje e causa** — upsert por posição, remoção e reuso de eventId.
- **Impacto** — história anterior de uma entrada não é reconstituível.
- **Recomendação** — journal sanitizado com cursor e snapshot transacional (LC-05).
- **Resultado exigido** — redução integral e cauda geram hash igual. Validar com T30 e repetição após reload.

## GAP-TL-015 · Retomada consumida antes do envio

P1 · Ciclo · Risco, confiança média · Todos · W2, depende de W1 · esforço P · risco de implementação alto.

- **Componente e evidência** — C/thread-crash-recovery.ts:56–66.
- **Hoje e causa** — continued precede await send.
- **Impacto** — recusa pode esconder opção de continuar.
- **Recomendação** — reservar operação idempotente e confirmar após ACK (LC-05).
- **Resultado exigido** — recusa devolve ação e não duplica envio. Validar com T39 e repetição após reload.

## GAP-TL-016 · Aprovação fora de vista

P1 · Projeção · Risco, confiança média · Todos · W3, depende de W1 e W2 · esforço M · risco de implementação médio.

- **Componente e evidência** — U/ThreadView.tsx:536–538,778–799 e U/ThreadLiveActivity.tsx:254–255.
- **Hoje e causa** — dock recebe órfãs, card inline pode sair da janela virtual.
- **Impacto** — intervenção pode não estar imediatamente acessível.
- **Recomendação** — atalho fixo para pendências e foco restaurável (UI-08).
- **Resultado exigido** — R acionável em quatro modos mesmo fora do viewport. Validar com T12 e repetição após reload.

## GAP-TL-017 · Incerteza exibida como fim normal

P1 · Projeção · Constatação, confiança alta · Todos · W3, depende de W1 e W2 · esforço P · risco de implementação baixo.

- **Componente e evidência** — U/ThreadActivityGroup.tsx:135–139,227–237,281,361.
- **Hoje e causa** — normal e verbose tratam unknown distintamente.
- **Impacto** — falsa impressão de êxito.
- **Recomendação** — usar variante explícita de resultado desconhecido (UI-02).
- **Resultado exigido** — zero ícone de sucesso em unknown. Validar com T48 e repetição após reload.

## GAP-TL-018 · Grupo encobre falha ou ordem

P1 · Projeção · Constatação, confiança alta · Todos · W3, depende de W1 e W2 · esforço M · risco de implementação médio.

- **Componente e evidência** — U/ThreadActivityGroup.tsx:188–210,345–399 e U/threadTimelineModel.ts:279–288.
- **Hoje e causa** — fold aceita falhas e verbose separa por estado.
- **Impacto** — leitura sem desfecho evidente e ordem divergente.
- **Recomendação** — barreiras por agente, erro, pedido e escrita (UI-03).
- **Resultado exigido** — falha e R visíveis na ordem original. Validar com T49 e repetição após reload.

## GAP-TL-019 · Deduplicação por descrição

P2 · Projeção · Risco, confiança média · Todos · W3, depende de W1 e W2 · esforço M · risco de implementação médio.

- **Componente e evidência** — U/threadTimelineModel.ts:38–41,59–69,86–101,253–268.
- **Hoje e causa** — ordinal e equivalência textual substituem correlação.
- **Impacto** — duas tarefas homônimas podem colapsar.
- **Recomendação** — suprimir só com vínculo explícito (UI-01).
- **Resultado exigido** — dois filhos homônimos permanecem distintos. Validar com T14 e repetição após reload.

## GAP-TL-020 · Semântica espalhada

P2 · Projeção · Constatação, confiança alta · Todos · W3, depende de W1 e W2 · esforço M · risco de implementação médio.

- **Componente e evidência** — U/ThreadActivityGroup.tsx:35–89 e U/ThreadTimelineEntry.tsx:195.
- **Hoje e causa** — listas divergentes para read_file e ramo codex.
- **Impacto** — rótulos e resumos variam.
- **Recomendação** — projetar por operação e capability (UI-05).
- **Resultado exigido** — mesmo rótulo para leituras equivalentes. Validar com T35 e repetição após reload.

## GAP-TL-021 · Grupo sem janela interna

P2 · Streaming e escala · Risco, confiança média · Todos · W5, depende de W2 e W3 · esforço G · risco de implementação alto.

- **Componente e evidência** — U/ThreadTimeline.tsx:52–77, U/ThreadActivityGroup.tsx:345–399 e C/thread-history.ts:55–61,179–180.
- **Hoje e causa** — virtualização externa com filhos ilimitados e leitura integral em caminhos internos.
- **Impacto** — latência e memória em threads longas.
- **Recomendação** — paginar filhos, indexar por ID e medir cauda (UI-04).
- **Resultado exigido** — atingir metas da carga B. Validar com T27 e repetição após reload.

## GAP-TL-022 · Cache live retido

P2 · Streaming e escala · Risco, confiança média · Todos · W5, depende de W2 e W3 · esforço M · risco de implementação médio.

- **Componente e evidência** — U/threadLiveText.ts:24–72.
- **Hoje e causa** — produced pode sobreviver à troca até último unmount.
- **Impacto** — retenção de snapshots de threads inativas.
- **Recomendação** — LRU por bytes e limpeza de inscrições (UI-09).
- **Resultado exigido** — heap dentro da meta após 100 trocas. Validar com T45 e repetição após reload.

## GAP-TL-023 · Contador ambíguo

P2 · Streaming e escala · Constatação, confiança alta · Todos · W5, depende de W2 e W3 · esforço P · risco de implementação baixo.

- **Componente e evidência** — U/useThreadScrollAnchor.ts:96 e U/ThreadView.tsx:800.
- **Hoje e causa** — crescimento de events usado para novidade.
- **Impacto** — atividade pode contar como mensagem.
- **Recomendação** — contar IDs de mensagens inéditas ou rotular atividades (UI-07).
- **Resultado exigido** — uma mensagem após tool e delta. Validar com T52 e repetição após reload.

## GAP-TL-024 · Densidade e foco divergentes

P2 · Design · Risco, confiança média · Todos · W4, depende de W3 · esforço M · risco de implementação médio.

- **Componente e evidência** — U/ThreadView.css:122–132, U/ThreadFailureCard.css:9–19 e U/ThreadSubagentActivity.css:9.
- **Hoje e causa** — altura fixa, 10px e foco com tokens distintos.
- **Impacto** — corte com zoom e foco desigual.
- **Recomendação** — tokens semânticos e min-height flexível (UI-06).
- **Resultado exigido** — sem corte e foco visível a 200%. Validar com T51 e repetição após reload.

## GAP-TL-025 · Primitiva paralela

P3 · Design · Constatação, confiança alta · Todos · W4, depende de W3 · esforço P · risco de implementação baixo.

- **Componente e evidência** — U/ToolRowView.tsx:23 e tests/acceptance/f6/u62-u63-fold-and-composer.test.tsx:60.
- **Hoje e causa** — componente exercitado fora da árvore produtiva identificada.
- **Impacto** — manutenção e teste podem divergir da UI.
- **Recomendação** — consolidar mediante teste da árvore real (UI-06).
- **Resultado exigido** — teste monta linha usada por ThreadTimeline. Validar com T35 e repetição após reload.

## GAP-TL-026 · Passos sem identidade durável

P2 · Contrato · Constatação, confiança alta · Todos · W1, depende de W0 · esforço M · risco de implementação médio.

- **Componente e evidência** — shared/types/thread.ts:640 e C/kernel/event-reducer.ts:205–220.
- **Hoje e causa** — plano substituído com label e três estados.
- **Impacto** — não distingue remoção, bloqueio e falha estruturados.
- **Recomendação** — versionar plano e manter IDs quando oferecidos (UI-12).
- **Resultado exigido** — não inferir sucesso de tarefa removida. Validar com T43 e repetição após reload.

## GAP-TL-027 · Revisão de artefato incompleta

P2 · Projeção · Constatação, confiança alta · Todos · W3, depende de W1 e W2 · esforço M · risco de implementação médio.

- **Componente e evidência** — shared/types/thread.ts:609–645,818 e C/thread-history.ts:443–455.
- **Hoje e causa** — patch referenciado sem ciclo autônomo de revisão na união.
- **Impacto** — preview não representa aceite de versão.
- **Recomendação** — vincular artefato, pedido e revisão conforme capacidade (UI-13).
- **Resultado exigido** — negação de v2 não autoriza v1 nem v2. Validar com T42 e repetição após reload.

## GAP-TL-028 · Modos sem política única

P2 · Projeção · Risco, confiança média · Todos · W3, depende de W1 e W2 · esforço M · risco de implementação médio.

- **Componente e evidência** — U/threadTimelineModel.ts:155–199,276–298 e U/ThreadTimelineEntry.tsx:151–211.
- **Hoje e causa** — decisão distribuída entre modelo e apresentação.
- **Impacto** — conteúdo diverge ao alternar nível.
- **Recomendação** — projetar matriz única e inspector autorizado (UI-14).
- **Resultado exigido** — quatro modos preservam hash e pendências. Validar com T29 e repetição após reload.
