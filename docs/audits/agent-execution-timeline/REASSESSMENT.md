# Reavaliação da timeline após W0–W7

12/12/2026 · OXESpace 1.6.14 · HEAD destacado em `585f88d7522266339249a00b0f0dd56cfaf09975`. A árvore local tinha 368 entradas de status antes deste relatório. O commit sozinho não reproduz o ambiente.

**Parecer para integração** — reter a promoção até tratar os sete P1. Foram identificados ainda cinco P2. Nenhum P0 foi demonstrado neste recorte. A matriz original continua sendo a referência de requisitos. Os IDs abaixo identificam achados da rodada, que podem compartilhar a mesma causa.

## Evidência

A suíte selecionada passou em 177/177 testes de 13 arquivos em 180,89 s. Na carga de 12.000 itens em SQLite em memória, a escrita com checkpoint levou 1.995 ms e o replay levou 15 ms. Amostra única sem orçamento validado de FPS, memória ou latência de interação. A checagem de whitespace passou nos caminhos de produção e testes da timeline inspecionados.

As sondas adicionais carregaram o TypeScript da árvore local em memória com Node 22.22.2. Usaram o adapter real com transporte simulado, o reducer, o agrupador, o handler de recuperação e ThreadHistory com banco em memória. A injeção de perda ou alteração de linhas ocorreu apenas nesse banco descartável. Esses cenários ainda precisam virar testes permanentes. Confiança alta para o comportamento reproduzido na camada indicada. A probabilidade de ocorrência em sessões reais não foi medida.

C = `electron/main/services/conversation/`. U = `src/components/Threads/`. As linhas correspondem à árvore avaliada. Ver [ciclos](LIFECYCLE_SPECIFICATION.md), [apresentação](THREAD_PRESENTATION_SPECIFICATION.md) e [cenários](TEST_STRATEGY.md).

## P1 — corrigir antes da promoção

|Achado e requisito|Reprodução e impacto|Evidência|Aceite|
|---|---|---|---|
|GAP-TL-029 · T23/33 · Terminal anterior encerra a próxima operação|Concluir A, reter a resposta de turn/start de B, repetir turn/completed de A, liberar o ACK de B e concluir B. O número de terminais evoluiu de 1 para 2 antes do ACK e permaneceu 2 após B. Apenas um ACK chegou ao consumidor.|C/codex-conversation.ts:300–336,704–705,798–813 e shared/threadExecution.ts:69–72|Descartar o terminal já consumido de A. B deve emitir seu próprio ACK e terminar exclusivamente pelo seu resultado. Verificar também que a fila não avança cedo.|
|GAP-TL-030 · LC-02/T33 · Stop prevalece sem confirmação|Reter resposta de turn/interrupt e publicar sucesso nativo. Antes do ACK já havia interrupted. Depois do sucesso permaneceu apenas interrupted.|C/codex-conversation.ts:353–366,522–538,798–813|Separar intenção de parada de terminal. Preservar sucesso confirmado quando ele vence e registrar o conflito. Testar também a ordem inversa.|
|GAP-TL-031 · T39/44 · Dispensa cruzada|Criar duas ferramentas interrompidas de agentes distintos com id x. Executar /dismiss-interrupted x uma vez. Ambas ficaram dismissed.|U/ThreadActivityGroup.tsx:111 e C/thread-crash-recovery.ts:24–26,45–72|Usar uma referência de ocorrência que distinga geração, turno, agente, chamada e tentativa. Uma seleção individual deve afetar uma única ocorrência.|
|GAP-TL-032 · T39 · Retomada parcial contabilizada como total|Continuar onze chamadas interrompidas com identificadores diferentes. A instrução enviada continha dez chamadas. Todas as onze ficaram continued.|C/thread-crash-recovery.ts:27–33,65–73|Registrar como tratadas somente as ocorrências efetivamente incluídas no envio aceito. A décima primeira deve continuar pendente ou ser enviada em lote confirmado.|
|GAP-TL-033 · T30 · Perda do último fato passa na validação|Gravar mensagem, ferramenta running e atualização completed na mesma posição. Remover apenas a sequência 3 do journal. O replay aceitou a sequência 2 como íntegra e retornou running. Remover também a posição 1 da projeção fez o reparo reinstalar running.|C/execution-journal.ts:69–74,118–149,165–174|Verificar sequência e integridade esperadas por marca independente da cauda na mesma transação. Perda da última atualização deve bloquear reparo regressivo.|
|GAP-TL-034 · T18/30 · Divergência de conteúdo passa na reconciliação|Com o journal íntegro, trocar somente o estado da ferramenta na projeção de completed para running. read e readWindow devolveram running. replayExecution devolveu completed.|C/execution-journal.ts:116–135 e C/thread-history.ts:60–68,137–145|Detectar divergência com cardinalidade igual. Comparar campos operacionais ou a projeção sanitizada equivalente. Evitar substituir uma autorização ativa por sua cópia de exibição.|
|GAP-TL-035 · UI-02/T20 · Compactação anuncia sucesso sem prova|Inspeção estática. Para contextCompaction em running ou failed, ambos os caminhos de renderização usam o mesmo texto de conclusão. O divisor perde o estado e a falha.|U/ThreadTimelineEntry.tsx:153–166,176 e C/codex-conversation-helpers.ts:286–293|Renderizar estado real em todos os modos, incluindo falha, cancelamento e incerteza. Testar running seguido de failed sem anúncio de êxito.|

## P2 — consistência e rastreabilidade

|Achado e requisito|Resultado|Evidência e aceite|
|---|---|---|
|GAP-TL-036 · T30 · Proveniência após reparo|Após apagar a posição e reconstruí-la, o inspector passou de createdAt positivo a zero. A restauração reinsere o evento sem recompor seu envelope.|C/execution-journal.ts:135–149, C/thread-history.ts:289–313 e electron/main/db/migrations/055_thread_operations.sql:15. Preservar ou indicar explicitamente a ausência de timestamp, eventId e operationId.|
|GAP-TL-037 · UI-03/T49 · Agrupamento sem tempo|Duas leituras sem startedAt, turnId ou agente geraram um grupo em Standard.|U/threadPresentation.ts:50–66 e U/threadTimelineModel.ts:330–380. Sem tempo comparável, separar chamadas nas duas camadas de agrupamento.|
|GAP-TL-038 · T46 · Mensagem integral ultrapassa o orçamento|Um delta de 270.000 unidades UTF-16 ficou em 262.144 com indicador de corte. Uma mensagem final integral do mesmo ID voltou a 270.000 sem indicador. O limite do caminho incremental não limita o custo final.|C/kernel/event-reducer.ts:203–218,239–254 e C/codex-conversation.ts:780–783. Definir orçamento da projeção final e armazenar conteúdo integral separadamente quando necessário.|
|GAP-TL-039 · T44 · Evento tardio na fronteira do reducer|Com B ativo e nativeId B, uma tool marcada turnId A entrou na cauda de B em chamada direta ao reducer. O adapter Codex tem filtro adicional quando conhece o turno. A chegada real por esse adapter não foi comprovada.|C/kernel/event-reducer.ts:129,226–254 e C/codex-conversation.ts:704–705. Encaminhar pelo proprietário ou isolar evento órfão sem quebrar agentes de fundo.|
|GAP-TL-040 · UI-06/T12 · Anúncio de pendências desatualizado|Inspeção estática. A transição approval com uma pendência para approval com duas retorna antes de atualizar o anúncio. Os botões visuais são atualizados.|U/ThreadAnnouncer.tsx:8–10,30–40 e U/ThreadView.tsx:821–826. Reagendar pela contagem e verificar com relógio controlado e leitor de tela.|

## Ordem de integração

1. Proteger a propriedade dos turnos e a autoridade dos terminais, incluindo a fila e os efeitos de cancelamento.
2. Resolver identidade e confirmação da retomada. Impedir reparação com journal incompleto ou projeção divergente. Preservar a proveniência.
3. Corrigir o estado de compactação e completar as regressões de agrupamento, tamanho e anúncio.
4. Repetir as sondas como testes permanentes, reexecutar o conjunto ampliado e validar as janelas reais antes de promover.

## Comando de regressão

```powershell
$env:CI='true'
node_modules/.bin/vitest.cmd run --maxWorkers=2 --silent=false --testTimeout=60000 tests/integration/thread-execution-v3.test.ts tests/thread-event-reducer.test.ts tests/unit/codex-real-end.test.ts tests/integration/thread-kernel-golden.test.ts tests/integration/thread-queue-pause.test.ts tests/integration/thread-pending-response.test.ts tests/thread-timeline-model.test.ts tests/thread-activity.test.tsx tests/unit/antigravity-conversation.test.ts tests/claude-conversation.test.ts tests/unit/thread-live-stream.test.ts tests/integration/thread-history.test.ts tests/integration/migrations.test.ts
```

Esta reavaliação não repetiu o build, typecheck, ESLint, E2E Electron, uso autenticado de providers, ensaios visuais, toda a matriz T01–T52 ou a pontuação das 18 dimensões. A nota 67,9/100 permanece histórica. A bateria anterior de 479 testes pertence à rodada anterior. Não houve alteração de código, fixtures ou snapshots nesta avaliação.
