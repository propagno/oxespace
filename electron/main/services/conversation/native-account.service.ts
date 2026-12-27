import { createHash, randomUUID } from 'node:crypto'
import { StringDecoder } from 'node:string_decoder'
import type { AgentAccountContext, AgentAccountSnapshot } from '../../../../shared/types/agentAuth'
import type { ThreadProvider } from '../../../../shared/types/thread'
import { markConnection } from './chat-timing'
import { AgentRpcPeer } from './rpc-peer'
import { ThreadAgentError } from './thread-failure'
import { AgentProcessTransport, type AccountConfigEnv } from './process-transport'
import { noteAccount } from '../diagnostics/facts'
import { recordRuntime } from '../runtime-diagnostics'
import { stripAnsi } from '../../utils/strip-ansi'

export interface NativeAuthScope { id: string; provider: ThreadProvider; command: string; cwd: string; accountId?: string; accountEnv?: AccountConfigEnv }
export interface AccountTransport {
  write(text: string): void
  onData(listener: (data: Uint8Array) => void): void
  onDiagnostic(listener: (data: Uint8Array) => void): void
  onClose(listener: () => void): void
  endInput(): void
  close(): Promise<void>
  readonly exitCode: number | null
}
export function authScopeId(provider: ThreadProvider, command: string, cwd: string, accountId?: string | null, accountEnv?: AccountConfigEnv): string {
  return createHash('sha256').update(JSON.stringify([
    provider,
    command,
    cwd,
    accountId ?? null,
    accountEnv?.CODEX_HOME ?? process.env.CODEX_HOME,
    accountEnv?.CLAUDE_CONFIG_DIR ?? process.env.CLAUDE_CONFIG_DIR,
    accountEnv?.XDG_CONFIG_HOME ?? process.env.XDG_CONFIG_HOME,
    process.env.USERPROFILE ?? process.env.HOME
  ])).digest('hex').slice(0, 24)
}
export function loginUrl(value: string, provider: ThreadProvider): string | null {
  try {
    const url = new URL(value)
    const hosts = provider === 'codex' ? ['auth.openai.com', 'chatgpt.com'] : provider === 'antigravity' ? ['accounts.google.com'] : ['claude.ai', 'claude.com', 'platform.claude.com', 'console.anthropic.com']
    return url.protocol === 'https:' && !url.username && !url.password && hosts.includes(url.hostname) ? url.href : null
  } catch { return null }
}
function object(value: unknown): Record<string, unknown> { return value && typeof value === 'object' ? value as Record<string, unknown> : {} }
/** Whether an ACP refusal says the account is signed out; the peer keeps the server's words, not its error code. */
function authRefusal(error: unknown): boolean {
  const words = [error instanceof Error ? error.message : '', error instanceof ThreadAgentError ? error.failure.detail ?? '' : ''].join(' ')
  return /auth|log ?in|sign(?:ed)? ?(?:in|out)|credential/i.test(words)
}
/** Matches AntigravityConversationAdapter: `agy acp` `session/list` returns sessions across workspaces and can exceed 1 MiB. */
const MAX_ACP_FRAME_BYTES = 32 * 1024 * 1024
/** Recognizes CLI prompts asking for an OAuth/verification/callback code without leaking raw process output. */
const CODE_PROMPT = /(?:paste|enter|input|provide|type)\s+(?:the\s+|your\s+)?(?:(?:verification|auth|authentication|authorization|login|sign[- ]?in|callback)\s+)?(?:code|callback\s+url(?:\s*(?:\/|or)\s*code)?)\b|\b(?:verification|auth|authentication|authorization|login|sign[- ]?in)\s+code\b(?!\s+(?:flow|grant)\b)|\bcallback\s+url\s*(?:\/|or)\s*code\b|(?<!\b(?:exit|error|status)\s+)\bcode:[ \t]*(?:\r?\n|$)/i
/** The start arguments of each provider's account process: status, sign-in and sign-out. */
const ACCOUNT_ARGS: Record<ThreadProvider, Record<'probe' | 'login' | 'logout', string[]>> = {
  codex: { probe: ['app-server', '--listen', 'stdio://'], login: ['app-server', '--listen', 'stdio://'], logout: ['app-server', '--listen', 'stdio://'] },
  claude: { probe: ['auth', 'status', '--json'], login: ['auth', 'login', '--claudeai'], logout: ['auth', 'logout'] },
  antigravity: { probe: ['acp'], login: ['acp', '--login'], logout: ['acp'] }
}
/**
 * OXE-515: a connected subscription is not checked again for this long. Past it, and up to ACCOUNT_USABLE_MS, a read
 * answers from it at once and checks again in the background; a turn that fails on authentication forgets it.
 */
export const ACCOUNT_FRESH_MS = 5 * 60_000
export const ACCOUNT_USABLE_MS = 24 * 60 * 60_000
function label(value: unknown): string | undefined { return typeof value === 'string' && value.length < 160 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) ? value : undefined }
function accountField(scope: NativeAuthScope): { accountId?: string } { return scope.accountId !== undefined ? { accountId: scope.accountId } : {} }
function normalizedAccountId(provider: ThreadProvider, accountId?: string | null): string {
  return !accountId || accountId === `default:${provider}` ? 'default' : accountId
}
export function claudeAccount(scope: NativeAuthScope, payload: unknown): AgentAccountSnapshot {
  const value = object(payload)
  if (typeof value.loggedIn !== 'boolean') throw Error('Invalid status')
  const method = value.authMethod === 'claude.ai' ? 'subscription' : value.authMethod === 'api_key' ? 'api' : value.loggedIn ? 'other' : 'unknown'
  return { provider: scope.provider, scopeId: scope.id, ...accountField(scope), state: value.loggedIn ? 'connected' : 'signed-out', method,
    checkedAt: Date.now(), accountLabel: label(value.email), planLabel: typeof value.subscriptionType === 'string' ? value.subscriptionType.slice(0, 40) : undefined }
}
export function codexAccount(scope: NativeAuthScope, payload: unknown): AgentAccountSnapshot {
  const value = object(payload)
  if (!('account' in value)) throw Error('Invalid status')
  const account = object(value.account)
  return { provider: scope.provider, scopeId: scope.id, ...accountField(scope), state: value.account ? 'connected' : 'signed-out',
    method: account.type === 'chatgpt' ? 'subscription' : account.type === 'apiKey' ? 'api' : value.account ? 'other' : 'unknown',
    accountLabel: label(account.email), planLabel: typeof account.planType === 'string' ? account.planType.slice(0, 40) : undefined, checkedAt: Date.now() }
}
interface Attempt {
  id: string; scope: NativeAuthScope; transport?: AccountTransport; rpc?: AgentRpcPeer; timer: ReturnType<typeof setTimeout>
  nativeId?: string; url?: string; completing?: boolean; earlyCompletion?: Record<string, unknown>
}
interface AccountDependencies {
  resolve(context: AgentAccountContext): Promise<NativeAuthScope>
  openExternal(url: string): Promise<unknown>
  changed(snapshot: AgentAccountSnapshot): void
  beforeLogin?(provider: ThreadProvider, accountId?: string): Promise<void>
  connected?(provider: ThreadProvider, accountId?: string): Promise<void>
  transport?(command: string, args: string[], cwd: string, accountEnv?: AccountConfigEnv): AccountTransport
  timeoutMs?: number
  probeTimeoutMs?: number
}
export class NativeAccountService {
  private readonly attempts = new Map<string, Attempt>()
  private readonly snapshots = new Map<string, AgentAccountSnapshot>()
  private stopped = false
  private readonly probes = new Set<() => Promise<void>>()
  /** The last connected subscription per provider, executable and account. */
  private readonly verified = new Map<string, AgentAccountSnapshot>()
  /** OXE-577: a check already running for this provider, executable and account, which a second reader joins instead of starting a CLI. */
  private readonly checking = new Map<string, Promise<AgentAccountSnapshot>>()
  constructor(private readonly deps: AccountDependencies, private readonly now: () => number = Date.now) {}
  private accountKey(provider: ThreadProvider, accountId?: string | null): string { return `${provider}:${normalizedAccountId(provider, accountId)}` }
  private verifiedKey(scope: NativeAuthScope): string {
    const account = normalizedAccountId(scope.provider, scope.accountId)
    return JSON.stringify([scope.provider, authScopeId(scope.provider, scope.command, '', account, scope.accountEnv), account])
  }
  /** A turn failed on authentication, or the person signs in or out: the next read checks the account again. */
  forget(provider: ThreadProvider, accountId?: string | null): void {
    const target = accountId !== undefined ? normalizedAccountId(provider, accountId) : null
    for (const key of new Set([...this.verified.keys(), ...this.checking.keys()])) {
      const parsed = JSON.parse(key) as string[]
      if (parsed[0] === provider && (target === null || parsed[2] === target)) {
        this.verified.delete(key)
        this.checking.delete(key)
      }
    }
  }
  private transport(scope: NativeAuthScope, args: string[]): AccountTransport {
    if (this.deps.transport) {
      return scope.accountEnv
        ? this.deps.transport(scope.command, args, scope.cwd, scope.accountEnv)
        : this.deps.transport(scope.command, args, scope.cwd)
    }
    return new AgentProcessTransport(scope.command, args, scope.cwd, {}, {}, scope.accountEnv)
  }
  private publish(snapshot: AgentAccountSnapshot): AgentAccountSnapshot {
    if (!this.stopped) { this.snapshots.set(snapshot.scopeId, snapshot); this.deps.changed(snapshot) }
    if (snapshot.state === 'connected' || snapshot.state === 'signed-out') noteAccount(snapshot.provider, snapshot.state === 'connected')
    return snapshot
  }
  private failure(scope: NativeAuthScope, code: AgentAccountSnapshot['errorCode']): AgentAccountSnapshot {
    return this.publish(this.failureSnapshot(scope, code))
  }
  private failureSnapshot(scope: NativeAuthScope, code: AgentAccountSnapshot['errorCode']): AgentAccountSnapshot {
    return { provider: scope.provider, scopeId: scope.id, ...accountField(scope), state: code === 'installation' ? 'missing-cli' : 'error', method: 'unknown', checkedAt: Date.now(), errorCode: code }
  }
  private async rpc(scope: NativeAuthScope, transport: AccountTransport, notification: (method: string, params: unknown) => void = () => {}): Promise<AgentRpcPeer> {
    const rpc = new AgentRpcPeer(line => transport.write(line), message => notification(message.method ?? '', message.params), message => {
      if (message.id !== undefined) rpc.rejectRequest(message.id)
    }, this.deps.probeTimeoutMs ?? 30000)
    transport.onData(chunk => { try { rpc.push(chunk) } catch { void transport.close() } })
    transport.onClose(() => rpc.close())
    await rpc.request('initialize', { clientInfo: { name: 'oxespace-accounts', title: 'OXESpace', version: '0.13.0' } })
    rpc.notify('initialized')
    return rpc
  }
  /** Antigravity's ACP handshake; its `agentCapabilities` say whether the server can sign out. */
  private async acp(transport: AccountTransport): Promise<{ rpc: AgentRpcPeer; capabilities: Record<string, unknown> }> {
    const rpc = new AgentRpcPeer(line => transport.write(line), () => {}, message => {
      if (message.id !== undefined) rpc.rejectRequest(message.id)
    }, this.deps.probeTimeoutMs ?? 30000, MAX_ACP_FRAME_BYTES)
    transport.onData(chunk => { try { rpc.push(chunk) } catch { void transport.close() } })
    transport.onClose(() => rpc.close())
    const handshake = object(await rpc.request('initialize', { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } }))
    return { rpc, capabilities: object(handshake.agentCapabilities) }
  }
  async read(context: AgentAccountContext): Promise<AgentAccountSnapshot> {
    let scope: NativeAuthScope
    try { scope = await this.deps.resolve(context) }
    catch {
      return this.failure({
        id: authScopeId(context.provider, '', context.workspaceId, context.accountId),
        provider: context.provider, command: '', cwd: '',
        ...(context.accountId ? { accountId: context.accountId } : {})
      }, 'configuration')
    }
    markConnection('accountResolved')
    const active = [...this.attempts.values()].find(attempt => attempt.scope.id === scope.id)
    if (active) return this.snapshots.get(scope.id)!
    if (this.stopped) return this.failure(scope, 'connection')
    const key = this.verifiedKey(scope)
    const known = this.verified.get(key), age = known ? this.now() - known.checkedAt : Infinity
    if (!known || age > ACCOUNT_USABLE_MS) {
      const result = await this.check(scope, key)
      return { ...result, scopeId: scope.id, ...accountField(scope) }
    }
    markConnection('accountCached')
    if (age > ACCOUNT_FRESH_MS && !this.checking.has(key)) void this.check(scope, key).catch(() => undefined)
    return { ...known, scopeId: scope.id, ...accountField(scope) }
  }

  // Cold reads and refreshes share the same account probe across workspaces.
  // A login or logout invalidates the outstanding probe as well as its cached answer.
  private check(scope: NativeAuthScope, key: string): Promise<AgentAccountSnapshot> {
    const running = this.checking.get(key)
    if (running) {
      markConnection('accountJoined')
      return running
    }
    markConnection('accountProbe')
    const check: Promise<AgentAccountSnapshot> = this.probe(scope, () => this.checking.get(key) === check)
      .finally(() => { if (this.checking.get(key) === check) this.checking.delete(key) })
    this.checking.set(key, check)
    return check
  }

  private async probe(scope: NativeAuthScope, current?: () => boolean): Promise<AgentAccountSnapshot> {
    const snapshot = await this.probeOnce(scope, current !== undefined), key = this.verifiedKey(scope)
    if (this.stopped || (current && !current())) {
      return this.failureSnapshot(scope, 'connection')
    }
    if (snapshot.state === 'connected' && snapshot.method === 'subscription') this.verified.set(key, { ...snapshot, checkedAt: this.now() })
    // An answer that could not be read keeps what was known; one that says otherwise replaces it.
    else if (snapshot.state !== 'error') this.verified.delete(key)
    return this.publish(snapshot)
  }
  private async probeOnce(scope: NativeAuthScope, sharedCheck: boolean): Promise<AgentAccountSnapshot> {
    let transport: AccountTransport
    try { transport = this.transport(scope, ACCOUNT_ARGS[scope.provider].probe) }
    catch { return this.failureSnapshot(scope, 'installation') }
    // stop() must join the very same close, even when the provider answered before its process tree exited.
    let closing: Promise<void> | undefined
    const close = (): Promise<void> => closing ??= transport.close().finally(() => this.probes.delete(close))
    this.probes.add(close)
    let verified = false
    try {
      const answer = await this.probeAnswer(scope, transport)
      markConnection('accountReply')
      verified = answer.state === 'connected' && answer.method === 'subscription'
      return answer
    } finally {
      // Overlap at most one verified probe's teardown with adapter startup. Keep login, refusals,
      // concurrent probes and shutdown serialized with cleanup. Never start an extra CLI to warm a turn.
      if (verified && sharedCheck && !this.stopped && this.probes.size === 1) {
        void close().catch(() => recordRuntime('process-error', { kind: 'agent', state: 'failed' }))
      } else await close()
    }
  }
  private async probeAnswer(scope: NativeAuthScope, transport: AccountTransport): Promise<AgentAccountSnapshot> {
    let rpc: AgentRpcPeer | undefined
    try {
      if (scope.provider === 'codex') {
        rpc = await this.rpc(scope, transport)
        markConnection('accountInitialized')
        return codexAccount(scope, await rpc.request('account/read', { refreshToken: true }))
      }
      if (scope.provider === 'antigravity') {
        // ACP has no account query: listing this folder's sessions answers only for a signed-in account.
        rpc = (await this.acp(transport)).rpc
        markConnection('accountInitialized')
        try { await rpc.request('session/list', { cwd: scope.cwd }) }
        catch (error) {
          if (!authRefusal(error)) throw error
          return { provider: scope.provider, scopeId: scope.id, ...accountField(scope), state: 'signed-out', method: 'unknown', checkedAt: Date.now() }
        }
        return { provider: scope.provider, scopeId: scope.id, ...accountField(scope), state: 'connected', method: 'subscription', planLabel: 'Google', checkedAt: Date.now() }
      }
      const json = await new Promise<string>((resolve, reject) => {
        let output = ''; const decoder = new StringDecoder('utf8')
        const timer = setTimeout(() => reject(Error('timeout')), this.deps.probeTimeoutMs ?? 30000)
        transport.onData(data => { output += decoder.write(Buffer.from(data)); if (output.length > 65536) { clearTimeout(timer); reject(Error('limit')) } })
        transport.onClose(() => { clearTimeout(timer); resolve(output + decoder.end()) })
        transport.endInput()
      })
      return claudeAccount(scope, JSON.parse(json))
    } catch { return this.failureSnapshot(scope, 'connection') }
    finally { rpc?.close() }
  }
  async requireSubscription(context: AgentAccountContext): Promise<void> {
    const initialKey = this.accountKey(context.provider, context.accountId)
    if ([...this.attempts.values()].some(attempt => this.accountKey(attempt.scope.provider, attempt.scope.accountId) === initialKey)) throw Error('THREAD_AUTH_REQUIRED')
    const status = await this.read(context)
    const resolvedKey = this.accountKey(context.provider, status.accountId ?? context.accountId)
    if ([...this.attempts.values()].some(attempt => this.accountKey(attempt.scope.provider, attempt.scope.accountId) === resolvedKey)) throw Error('THREAD_AUTH_REQUIRED')
    if (status.state === 'error' || status.state === 'missing-cli') throw Error('THREAD_ACCOUNT_UNAVAILABLE: Could not verify the provider account. Check the CLI connection and retry.')
    if (status.state !== 'connected' || status.method !== 'subscription') throw Error('THREAD_AUTH_REQUIRED')
  }
  async login(context: AgentAccountContext): Promise<AgentAccountSnapshot> {
    const scope = await this.deps.resolve(context)
    if (this.stopped) return this.failure(scope, 'connection')
    const existing = [...this.attempts.values()].find(attempt => attempt.scope.id === scope.id)
    if (existing) return this.snapshots.get(scope.id)!
    // Distinct isolated accounts for the same provider may log in concurrently; duplicate logins for the same account are rejected.
    const key = this.accountKey(scope.provider, scope.accountId)
    if ([...this.attempts.values()].some(attempt => this.accountKey(attempt.scope.provider, attempt.scope.accountId) === key)) return this.failure(scope, 'configuration')
    this.forget(scope.provider, scope.accountId ?? null)
    const id = randomUUID()
    const attempt: Attempt = { id, scope, timer: setTimeout(() => { void this.finish(attempt, 'timeout') }, this.deps.timeoutMs ?? 300000) }
    this.attempts.set(id, attempt)
    this.publish({ provider: scope.provider, scopeId: scope.id, ...accountField(scope), state: 'connecting', method: 'unknown', checkedAt: Date.now(), attemptId: id })
    try {
      try {
        await (scope.accountId !== undefined ? this.deps.beforeLogin?.(scope.provider, scope.accountId) : this.deps.beforeLogin?.(scope.provider))
      } catch { await this.finish(attempt, 'active-turn'); return this.snapshots.get(scope.id)! }
      if (!this.attempts.has(id) || this.stopped) return this.snapshots.get(scope.id)!
      const transport = attempt.transport = this.transport(scope, ACCOUNT_ARGS[scope.provider].login)
      if (scope.provider === 'codex') {
        const rpc = attempt.rpc = await this.rpc(scope, transport, (method, payload) => {
          if (method !== 'account/login/completed' || !this.attempts.has(id)) return
          const params = object(payload)
          if (!attempt.nativeId) { attempt.earlyCompletion = params; return }
          if (params.loginId === attempt.nativeId) void this.finish(attempt, params.success === true ? undefined : 'connection')
        })
        if (!this.attempts.has(id)) { await transport.close(); return this.snapshots.get(scope.id)! }
        const response = object(await rpc.request('account/login/start', { type: 'chatgpt' }))
        if (!this.attempts.has(id) || attempt.completing) return this.snapshots.get(scope.id)!
        if (typeof response.loginId !== 'string' || typeof response.authUrl !== 'string') throw Error('Unsupported login')
        attempt.nativeId = response.loginId
        attempt.url = loginUrl(response.authUrl, scope.provider) ?? undefined
        if (!attempt.url) throw Error('Invalid URL')
        this.publish({ provider: scope.provider, scopeId: scope.id, ...accountField(scope), state: 'awaiting-browser', method: 'unknown', checkedAt: Date.now(), attemptId: id, canOpenBrowser: true })
        await this.deps.openExternal(attempt.url)
        const early = attempt.earlyCompletion
        if (early?.loginId === attempt.nativeId) void this.finish(attempt, early.success === true ? undefined : 'connection')
        transport.onClose(() => { rpc.close(); if (!attempt.completing) void this.finish(attempt, 'connection') })
      } else {
        const decoder = new StringDecoder('utf8')
        let pending = ''
        let openedUrl: string | undefined
        const receive = (data: Uint8Array) => {
          if (!this.attempts.has(id)) return
          pending = (pending + decoder.write(Buffer.from(data))).slice(-16384)
          const clean = stripAnsi(pending)
          // Only recognized prompts/HTTPS URLs leave this parser, never raw process output.
          const urls = clean.match(/https:\/\/[^\s<>"\u001b]+/g) ?? []
          const url = urls.map(value => loginUrl(value, scope.provider)).find(Boolean)
          if (url) attempt.url = url
          // `agy acp --login` prints the OAuth URL when piped instead of launching a browser itself;
          // auto-open each complete URL once without aborting the attempt if the OS opener fails.
          const completeUrl = clean.match(/https:\/\/[^\s<>"\u001b]+(?=[\s<>"])/g)?.map(value => loginUrl(value, scope.provider)).find(Boolean)
          if (scope.provider === 'antigravity' && completeUrl && openedUrl !== completeUrl) {
            openedUrl = completeUrl
            try { void Promise.resolve(this.deps.openExternal(completeUrl)).catch(() => {}) } catch { /* manual Open browser remains available */ }
          }
          const codePrompt = CODE_PROMPT.test(clean)
          this.publish({ provider: scope.provider, scopeId: scope.id, ...accountField(scope), state: codePrompt ? 'awaiting-code' : 'awaiting-browser', method: 'unknown', checkedAt: Date.now(), attemptId: id, canOpenBrowser: Boolean(attempt.url) })
        }
        transport.onData(receive); transport.onDiagnostic(receive)
        transport.onClose(() => { void this.finish(attempt, transport.exitCode === 0 ? undefined : 'connection') })
        this.publish({ provider: scope.provider, scopeId: scope.id, ...accountField(scope), state: 'awaiting-browser', method: 'unknown', checkedAt: Date.now(), attemptId: id })
      }
    } catch { await this.finish(attempt, attempt.transport ? 'connection' : 'installation') }
    return this.snapshots.get(scope.id)!
  }
  async logout(context: AgentAccountContext): Promise<AgentAccountSnapshot> {
    const scope = await this.deps.resolve(context)
    if (this.stopped) return this.failure(scope, 'connection')
    const key = this.accountKey(scope.provider, scope.accountId)
    if ([...this.attempts.values()].some(attempt => this.accountKey(attempt.scope.provider, attempt.scope.accountId) === key)) return this.failure(scope, 'configuration')
    try {
      await (scope.accountId !== undefined ? this.deps.beforeLogin?.(scope.provider, scope.accountId) : this.deps.beforeLogin?.(scope.provider))
    } catch { return this.failure(scope, 'active-turn') }
    let transport: AccountTransport | undefined, rpc: AgentRpcPeer | undefined
    try {
      transport = this.transport(scope, ACCOUNT_ARGS[scope.provider].logout)
      if (scope.provider === 'codex') {
        rpc = await this.rpc(scope, transport)
        await rpc.request('account/logout', {})
      } else if (scope.provider === 'antigravity') {
        const session = await this.acp(transport)
        rpc = session.rpc
        if (!object(session.capabilities.auth).logout) throw Error('Unsupported logout')
        await rpc.request('auth/logout', {})
      } else {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => reject(Error('timeout')), 15000)
          transport!.onClose(() => { clearTimeout(timer); if (transport!.exitCode === 0) resolve(); else reject(Error('logout failed')) })
          transport!.endInput()
        })
      }
      this.forget(scope.provider, scope.accountId ?? null)
      return this.publish({ provider: scope.provider, scopeId: scope.id, ...accountField(scope), state: 'signed-out', method: 'unknown', checkedAt: Date.now() })
    } catch { return this.failure(scope, 'connection') }
    finally { rpc?.close(); await transport?.close().catch(() => {}) }
  }
  private async finish(attempt: Attempt, errorCode?: AgentAccountSnapshot['errorCode']): Promise<void> {
    if (!this.attempts.has(attempt.id) || attempt.completing) return
    attempt.completing = true
    clearTimeout(attempt.timer)
    if (errorCode && attempt.rpc && attempt.nativeId) await attempt.rpc.request('account/login/cancel', { loginId: attempt.nativeId }).catch(() => {})
    attempt.rpc?.close()
    await attempt.transport?.close()
    if (this.stopped) { this.attempts.delete(attempt.id); return }
    if (errorCode) { this.attempts.delete(attempt.id); this.failure(attempt.scope, errorCode); return }
    const status = await this.probe(attempt.scope)
    this.attempts.delete(attempt.id)
    if (status.state === 'connected' && status.method === 'subscription' && !this.stopped) {
      const notify = attempt.scope.accountId !== undefined
        ? this.deps.connected?.(attempt.scope.provider, attempt.scope.accountId)
        : this.deps.connected?.(attempt.scope.provider)
      await notify?.catch(() => { this.failure(attempt.scope, 'connection') })
    }
  }
  async cancel(id: string): Promise<void> { const attempt = this.attempts.get(id); if (attempt) await this.finish(attempt, 'cancelled') }
  async submitCode(id: string, code: string): Promise<void> {
    const attempt = this.attempts.get(id)
    const state = attempt ? this.snapshots.get(attempt.scope.id)?.state : undefined
    const trimmed = code.trim()
    if (!attempt || attempt.completing || attempt.scope.provider === 'codex' || (state !== 'awaiting-code' && state !== 'awaiting-browser') || !trimmed || code.length > 4096 || /[\r\n\0]/.test(code)) throw Error('Invalid login code')
    attempt.transport?.write(trimmed + '\n')
  }
  async openBrowser(id: string): Promise<void> { const attempt = this.attempts.get(id); if (!attempt?.url) throw Error('Login browser link unavailable'); await this.deps.openExternal(attempt.url) }
  async stop(): Promise<void> {
    this.stopped = true
    await Promise.all([...this.probes].map(close => close()))
    await Promise.all([...this.attempts.values()].map(attempt => this.finish(attempt, 'cancelled')))
  }
}
/** OXE-515: a turn that ended on an authentication failure makes the next turn check its provider's account again. */
export function forgetOnAuthFailure(accounts: Pick<NativeAccountService, 'forget'>, provider: ThreadProvider, event: { type: string; failure?: { code?: string } }): void {
  if (event.type === 'completed' && event.failure?.code === 'authentication') accounts.forget(provider)
}
