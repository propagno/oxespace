# Contrato canônico proposto v3

O envelope v2 em shared/types/thread.ts:49–61 e electron/main/services/conversation/thread-event-envelope.ts:40–62 é útil como metadado da projeção. No v3 cada fato aceito recebe identidade independente da linha visual. Exemplo de tipos da fronteira persistível, sem mudança de código nesta etapa.

```ts
type Id = string
type Status = 'pending' | 'queued' | 'running' | 'streaming' | 'waiting'
  | 'awaitingApproval' | 'blocked' | 'retrying' | 'completed' | 'failed'
  | 'cancelled' | 'interrupted' | 'timedOut' | 'unknown' | 'expired'
  | 'granted' | 'denied' | 'answered' | 'submitting' | 'ready' | 'verifying'
  | 'skipped' | 'cancelRequested'
type Base = {
  schemaVersion: 3
  eventId: Id
  provider: string
  workspaceId: Id
  threadId: Id
  sessionId: Id
  generation: number
  operationId: Id
  agentId: Id
  parentAgentId?: Id
  correlationId: Id
  causationId?: Id
  sequence: number
  timestamp: number
  metadata: {
    source: 'native' | 'local' | 'recovery' | 'legacy'
    nativeEventId?: Id
    nativeSequence?: number
    nativeTimestamp?: number
    attempt: number
    capabilityVersion: string
    incomplete?: boolean
  }
  providerExtensions?: Record<string, { version: number, ref: Id }>
}
type Span = { turnId: Id, itemId: Id }
type Chunk = { offsetBytes: number, text: string, truncated: boolean, totalBytes?: number }
type Call = Span & { toolCallId: Id }
type Fact<K extends string, P> = { type: K, status: Status, payload: P }
type Body =
  | Fact<'session', { state: 'start'|'resume'|'disconnect'|'reconnect'|'close' }>
  | Fact<'context'|'configuration'|'usage'|'notification', {
      name: string, safeRef?: Id, tokens?: number, usd?: number }>
  | ({ turnId: Id } & Fact<'turn', { cause?: string, retryOf?: Id, errorRef?: Id }>)
  | (Span & { messageId: Id } & (
      Fact<'message', { role: 'user'|'assistant', phase: 'input'|'steer'|'intermediate'|'final'|'unknown',
        text: string, attachments: Id[] }> | Fact<'message.delta', Chunk>))
  | (Span & Fact<'summary', { authorized: true, text: string }>)
  | (Call & Fact<'tool', { kind: string, inputRef?: Id, outputRef?: Id, exitCode?: number }>)
  | (Call & Fact<'tool.delta', Chunk & { channel: 'input'|'stdout'|'stderr'|'combined'|'result' }>)
  | (Span & Fact<'file', { changeId: Id, kind: 'create'|'update'|'delete'|'rename'|'unknown',
       path: string, from?: string, artifactId?: Id, verified: boolean }>)
  | (Span & Fact<'agent', { childId: Id, taskId?: Id }>)
  | (Span & Fact<'request', { requestId: Id, subjectId: Id, scope: string,
       actor?: 'user'|'policy'|'system', expiresAt?: number, receiptRef?: Id }>)
  | (Span & Fact<'plan', { revision: number, steps: { id: Id, label: string, status: Status }[] }>)
  | (Span & Fact<'artifact', { artifactId: Id, revision: number, mime: string, contentRef?: Id }>)
  | (Span & Fact<'activity'|'queue'|'failure', { code: string, safeRef?: Id }>)
type ExecutionEvent = Base & Body
```

## Fronteira normativa

**EV-01.** O main MUST validar a entrada nativa limitada em tamanho e profundidade, normalizar, remover dados proibidos e validar novamente uma união estrita por type, com schemas executáveis versionados. Exigir IDs não vazios limitados, números finitos, sequência inteira positiva por thread, timestamp UTC em ms atribuído na ingestão, geração positiva, referências no mesmo escopo, status permitido pela [máquina](LIFECYCLE_SPECIFICATION.md) e origem autorizada para summary. A marca authorized sozinha não confere autorização. Sem ID nativo, alocar ID local estável na operação, indicar source e resolver alias quando chegar o ID real. Sessão local existe antes do handshake. Nunca inventar ACK, custo, canal ou filiação. Pedido de background mantém turno de origem. Extensões têm namespace por provider, versão e referência sanitizada só para diagnóstico.

**EV-02.** O escritor único MUST atribuir sequence no commit, impor unicidade por thread e eventId e proteger cursor com transação. Dedupe nativo por sessão, geração, escopo e ID de evento estável, nunca apenas pelo ID do item reutilizado no ciclo. Sem ID, usar revisão ou offset comprovado por stream e tentativa. Texto igual em offsets distintos é legítimo. Sem sinal confiável, gerar ID de ingresso e explicitar que a repetição remota não é detectável com certeza. Replay local usa os mesmos IDs. Conflito de payload no mesmo ID gera diagnóstico e reconciliação. Ordem nativa faltante aguarda até 2 s ou 128 entradas por fluxo, limites iniciais propostos. Ao exceder, solicitar snapshot, marcar lacuna e impedir decisão insegura. Não bloquear ingestão de pedidos independentes. Não ordenar por relógio do provider.

**EV-03.** Ausência de campo opcional permanece ausência. Tipo desconhecido, versão maior ou órfão irrecuperável MUST gerar apenas diagnóstico mínimo com código, origem, tamanho e cursor, sem corpo bruto. Solicitação inválida falha fechada. Limites de volume MUST informar incompletude e tamanho conhecido, preservar manifesto e resultado terminal. Chunks de texto sanitizado usam offsets UTF-8 contíguos por canal. Snapshot completo mais novo substitui prefixo, nunca concatena de novo. Storage MAY agregar deltas contíguos com faixa de offsets e cursor final. A unidade de replay é o lote aceito, não a temporização física de tokens.

## Migração e correspondência

- session, connection-closed, turn-accepted, completed e continuation-started viram session, turn ou activity conforme autoridade. native-signal só atualiza saúde volátil. context-usage, turn-cost, location, configuration e place-drift usam context, usage, configuration ou notification. model-picker é estado da UI. cli-command é intenção ou atividade segura.
- message, delta, reasoning, activity, queue e failure-details alimentam message, message.delta, summary autorizado, activity, queue e failure. tool usa tool, tool.delta e file conforme capacidade. turn-diff gera file com proveniência e artifact quando houver conteúdo. subagent e plan alimentam agent e plan. request e approval convergem no mesmo request correlacionado, inclusive resoluções. Não fundir só pelo título. Demais casos seguem o [inventário](EVENT_INVENTORY.md).
- Ler v2 como snapshot base imutável com origem legacy, chave derivada de thread, revisão de importação e posição original, sem reconstruir ACK, timing ou deltas ausentes. Importar uma vez por revisão em transação. Comparar hash da projeção, registrar watermark e preservar leitor antigo enquanto houver rollback. Mudanças aditivas opcionais passam por adaptador explícito antes da validação estrita. Incompatíveis exigem nova versão e fixture de migração. Rewind cria ramo ou tombstone auditável e respeita expurgo de conteúdo.
