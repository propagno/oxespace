import type { ConversationThread, ThreadModelCatalog } from '../../../../shared/types/thread'
import { AgentProcessTransport, conversationExecutableIdentity, type AccountConfigEnv } from './process-transport'
import { StringDecoder } from 'node:string_decoder'
import { AgentRpcPeer } from './rpc-peer'
import { ANTIGRAVITY_FALLBACK_MODELS, parseAntigravityModels } from './antigravity-conversation'
import { CLAUDE_DEFAULT_EFFORTS, CLAUDE_THREAD_ARGS, claudeRuntimeCatalog, claudeSupportsDefaultEffort } from './claude-command-catalog'
import type { ConversationTransport } from './codex-conversation'
import { detectModelOverride, type ModelOverrideEvidence } from './thread-model-override'

/**
 * Applies settings/env override resolution to a discovered catalog:
 * - When `overrideModel` is resolved, keeps it as `defaultModel` with `defaultKnown: true`.
 * - When `mayOverride` is true with no known model id, clears the catalog default so the picker never guesses.
 */
export function withDefaultKnown(catalog: ThreadModelCatalog, mayOverride: boolean, overrideModel?: string): ThreadModelCatalog {
  const trimmed = overrideModel?.trim()
  if (trimmed) {
    const matched = catalog.models.find(model => model.id.toLowerCase() === trimmed.toLowerCase())
    const resolvedId = matched?.id ?? trimmed
    return {
      ...catalog,
      models: catalog.models.map(model => ({ ...model, isDefault: model.id === resolvedId })),
      defaultModel: resolvedId,
      ...(matched?.defaultEffort ? { defaultEffort: matched.defaultEffort } : {}),
      defaultKnown: true
    }
  }
  if (!mayOverride) return { ...catalog, defaultKnown: true }
  return { models: catalog.models.map(model => ({ ...model, isDefault: false })), defaultKnown: false }
}

function claudeCatalog(rawModels: ThreadModelCatalog['models']): ThreadModelCatalog {
  const models = rawModels.map(model => model.efforts.length > 0 || !claudeSupportsDefaultEffort(model)
    ? model
    : { ...model, efforts: [...CLAUDE_DEFAULT_EFFORTS] })
  const defaultEntry = models.find(model => model.isDefault)
  return {
    models,
    ...(defaultEntry ? { defaultModel: defaultEntry.id, ...(defaultEntry.defaultEffort ? { defaultEffort: defaultEntry.defaultEffort } : {}) } : {})
  }
}

function antigravityCatalog(rawModels: ThreadModelCatalog['models']): ThreadModelCatalog {
  const resolved = rawModels.length ? rawModels : ANTIGRAVITY_FALLBACK_MODELS
  const defaultEntry = resolved.find(model => model.isDefault)
    ?? resolved.find(model => model.id === 'gemini-4-carbon')
    ?? resolved[0]
  return {
    models: resolved.map(model => defaultEntry && model.id === defaultEntry.id ? { ...model, isDefault: true } : model),
    ...(defaultEntry ? { defaultModel: defaultEntry.id, ...(defaultEntry.defaultEffort ? { defaultEffort: defaultEntry.defaultEffort } : {}) } : {})
  }
}

const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' ? value as Record<string, unknown> : {}
export class ThreadModelService {
  private readonly cache = new Map<string, { expires: number; read: boolean; promise: Promise<ThreadModelCatalog> }>()
  private readonly transports = new Set<ConversationTransport>()
  private stopped = false
  constructor(private readonly executable: (thread: ConversationThread) => string,
    private readonly spawn = (command: string, args: string[], cwd: string, accountEnv?: AccountConfigEnv): ConversationTransport => new AgentProcessTransport(command, args, cwd, {}, {}, accountEnv),
    private readonly detectOverride: typeof detectModelOverride = detectModelOverride,
    private readonly accountEnvironment?: (thread: ConversationThread) => AccountConfigEnv) {}
  list(thread: ConversationThread, refresh = false): Promise<ThreadModelCatalog> {
    if (this.stopped) return Promise.reject(Error('Application is shutting down'))
    const command = this.executable(thread)
    const accountEnv = this.accountEnvironment?.(thread)
    const executable = thread.provider === 'codex' ? conversationExecutableIdentity(command) : command
    const key = JSON.stringify([thread.provider, executable, thread.rootPath, accountEnv, process.env.CODEX_HOME, process.env.CLAUDE_CONFIG_DIR])
    const existing = this.cache.get(key)
    if (existing && (existing.expires === Infinity || !refresh && existing.expires > Date.now())) return existing.promise
    // OXE-517: an expired catalog that was read answers at once; one new read runs in the background and replaces it.
    if (existing?.read && !refresh) {
      existing.expires = Infinity
      const next = this.read(thread, command, accountEnv)
      next.promise.then(() => { if (!this.stopped && this.cache.get(key) === existing) this.cache.set(key, next) }, () => { existing.expires = Date.now() + 5000 })
      return existing.promise
    }
    this.cache.delete(key)
    if (this.cache.size >= 32) {
      const settled = [...this.cache].find(([, value]) => value.expires !== Infinity)
      if (!settled) return Promise.reject(Error('Model discovery is busy. Try again shortly.'))
      this.cache.delete(settled[0])
    }
    const entry = this.read(thread, command, accountEnv)
    this.cache.set(key, entry)
    return entry.promise
  }
  /** One discovery; `read` is set once it answered, which lets an expired copy answer while the next one runs. */
  private read(thread: ConversationThread, command: string, accountEnv?: AccountConfigEnv): { expires: number; read: boolean; promise: Promise<ThreadModelCatalog> } {
    const entry = { expires: Infinity, read: false, promise: Promise.resolve<ThreadModelCatalog>({ models: [] }) }
    entry.promise = this.discover(thread, command, accountEnv).then(async result => {
      const evidence = await this.detectOverride(thread.provider, thread.rootPath, { ...process.env, ...accountEnv }).catch((): ModelOverrideEvidence => ({ mayOverride: false }))
      entry.expires = Date.now() + 60000
      entry.read = true
      return withDefaultKnown(result, evidence.mayOverride, evidence.overrideModel)
    }, error => { entry.expires = Date.now() + 5000; throw error })
    return entry
  }
  /** `agy models` prints the catalog and exits. When it cannot run, the names known at verification are offered. */
  private async antigravity(command: string, cwd: string): Promise<ThreadModelCatalog> {
    let transport: ConversationTransport
    try { transport = this.spawn(command, ['models'], cwd) } catch { return antigravityCatalog(ANTIGRAVITY_FALLBACK_MODELS) }
    this.transports.add(transport)
    try {
      const output = await new Promise<string>((resolve, reject) => {
        let text = ''
        const decoder = new StringDecoder('utf8')
        const timer = setTimeout(() => reject(Error('timeout')), 15000)
        transport.onData(chunk => { text += decoder.write(Buffer.from(chunk)); if (text.length > 65536) { clearTimeout(timer); reject(Error('limit')) } })
        transport.onClose(() => { clearTimeout(timer); resolve(text + decoder.end()) })
      })
      const models = parseAntigravityModels(output)
      return antigravityCatalog(models)
    } catch { return antigravityCatalog(ANTIGRAVITY_FALLBACK_MODELS) }
    finally { this.transports.delete(transport); await transport.close() }
  }
  private async discover(thread: ConversationThread, command: string, accountEnv?: AccountConfigEnv): Promise<ThreadModelCatalog> {
    if (thread.provider === 'antigravity') return this.antigravity(command, thread.rootPath)
    const transport = this.spawn(command, thread.provider === 'claude' ? [...CLAUDE_THREAD_ARGS, '--no-session-persistence'] : ['app-server', '--listen', 'stdio://'], thread.rootPath, accountEnv)
    this.transports.add(transport)
    let peer: AgentRpcPeer | undefined
    try {
      if (thread.provider === 'claude') {
        const { models } = await claudeRuntimeCatalog(transport)
        return claudeCatalog(models)
      }
      peer = new AgentRpcPeer(line => transport.write(line), () => {}, request => { if (request.id !== undefined) peer!.rejectRequest(request.id) }, 8000)
      transport.onData(chunk => { try { peer!.push(chunk) } catch { peer!.close() } }); transport.onClose(() => peer!.close())
      await peer.request('initialize', { clientInfo: { name: 'oxespace', version: '0.13.0' } }); peer.notify('initialized')
      const models: ThreadModelCatalog['models'] = []
      let cursor: string | undefined
      const cursors = new Set<string>()
      do {
        const response = object(await peer.request('model/list', { limit: 100, includeHidden: false, ...(cursor ? { cursor } : {}) }))
        for (const item of Array.isArray(response.data) ? response.data : []) {
          const value = object(item), id = String(value.model || value.id || '')
          if (!/^[a-z0-9][a-z0-9._:/-]*$/i.test(id) || value.hidden || models.some(model => model.id === id)) continue
          models.push({ id, label: String(value.displayName || id).slice(0, 120), description: String(value.description || '').slice(0, 500),
            efforts: (Array.isArray(value.supportedReasoningEfforts) ? value.supportedReasoningEfforts : []).map(entry => object(entry).reasoningEffort).filter((effort): effort is string => typeof effort === 'string' && /^[a-z0-9_-]+$/i.test(effort)),
            defaultEffort: typeof value.defaultReasoningEffort === 'string' ? value.defaultReasoningEffort : undefined, isDefault: value.isDefault === true })
        }
        cursor = typeof response.nextCursor === 'string' ? response.nextCursor : undefined
        if (cursor && cursors.has(cursor)) throw Error('Invalid model catalog pagination')
        if (cursor) cursors.add(cursor)
      } while (cursor && models.length < 500 && cursors.size < 10)
      const defaultModel = models.find(model => model.isDefault)
      return { models, defaultModel: defaultModel?.id, defaultEffort: defaultModel?.defaultEffort }
    } finally { peer?.close(); this.transports.delete(transport); await transport.close() }
  }
  async stop(): Promise<void> { this.stopped = true; this.cache.clear(); await Promise.allSettled([...this.transports].map(transport => transport.close())) }
}
