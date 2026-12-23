import { join } from 'node:path'
import type { AgentProvider } from '../../../../shared/types/agent'
import { emptyAgentCredits, type AgentCreditsSnapshot } from '../../../../shared/types/agentCredits'
import { AntigravityCreditsService } from './antigravityCredits.service'
import { ClaudeCreditsService } from './claudeCredits.service'
import { CodexCreditsService } from './codexCredits.service'
import type { AgentCreditsProvider } from './types'
import { answerWithin } from '../../utils/background-read'

/** OXE-516: a poll with a reading in hand waits at most this for a new one, then gets the one in hand. */
export const CREDITS_POLL_GRACE_MS = 250
/** OXE-516: a poll with nothing in hand waits at most this, then gets `pending` (the read goes on). */
export const CREDITS_POLL_COLD_MS = 800

export type ResolveAccountDir = (provider: AgentProvider, accountId?: string | null) => string | null

export interface AgentCreditsServiceOptions {
  resolveAccountDir?: ResolveAccountDir
  createIsolatedProvider?: (provider: AgentProvider, configDir: string) => AgentCreditsProvider | null
}

function defaultIsolatedCreditsProvider(provider: AgentProvider, configDir: string): AgentCreditsProvider | null {
  if (provider === 'claude') return new ClaudeCreditsService(join(configDir, '.credentials.json'))
  if (provider === 'codex') return new CodexCreditsService(join(configDir, 'sessions'))
  return null
}

/**
 * Dispatches per-provider (and per-account) quota lookups. Mirrors `CopilotCreditsService` but for
 * the agents whose credits the app now surfaces (Claude, Codex, Antigravity). Copilot keeps
 * its own dedicated service/channel. A provider with no reader gets `available: false`.
 */
export class AgentCreditsService {
  private readonly providers: Map<AgentProvider, AgentCreditsProvider>
  private readonly isolatedProviders = new Map<string, { dir: string; impl: AgentCreditsProvider }>()
  private readonly lastDir = new Map<string, string | null>()
  private readonly lastGood = new Map<string, AgentCreditsSnapshot>()
  private readonly inFlight = new Map<string, Promise<AgentCreditsSnapshot>>()
  /** The last answer each provider+account's read gave, for the polls that do not wait. */
  private readonly lastAnswer = new Map<string, AgentCreditsSnapshot>()
  private readonly resolveAccountDir?: ResolveAccountDir
  private readonly createIsolatedProvider: (provider: AgentProvider, configDir: string) => AgentCreditsProvider | null

  constructor(providers?: AgentCreditsProvider[], options?: ResolveAccountDir | AgentCreditsServiceOptions) {
    const defaults: AgentCreditsProvider[] = providers ?? [
      new ClaudeCreditsService(),
      new CodexCreditsService(),
      new AntigravityCreditsService()
    ]
    this.providers = new Map(defaults.map((p) => [p.provider, p]))
    if (typeof options === 'function') {
      this.resolveAccountDir = options
      this.createIsolatedProvider = defaultIsolatedCreditsProvider
    } else {
      this.resolveAccountDir = options?.resolveAccountDir
      this.createIsolatedProvider = options?.createIsolatedProvider ?? defaultIsolatedCreditsProvider
    }
  }

  private accountKey(provider: AgentProvider, accountId?: string | null): string {
    const normalized = !accountId || accountId === `default:${provider}` ? 'default' : accountId
    return `${provider}:${normalized}`
  }

  private resolveProvider(provider: AgentProvider, accountId?: string | null): { key: string; impl: AgentCreditsProvider } | null {
    const key = this.accountKey(provider, accountId)
    const configDir = this.resolveAccountDir?.(provider, accountId) ?? null
    if (this.lastDir.has(key) && this.lastDir.get(key) !== configDir) {
      this.isolatedProviders.delete(key)
      this.lastGood.delete(key)
      this.lastAnswer.delete(key)
    }
    this.lastDir.set(key, configDir)
    if (configDir) {
      const cached = this.isolatedProviders.get(key)
      if (cached && cached.dir === configDir) return { key, impl: cached.impl }
      const created = this.createIsolatedProvider(provider, configDir)
      if (created) {
        this.isolatedProviders.set(key, { dir: configDir, impl: created })
        return { key, impl: created }
      }
    }
    const impl = this.providers.get(provider)
    return impl ? { key, impl } : null
  }

  /**
   * `force` ("Read now") and every caller but the renderer's polls wait for the source. A `poll` never waits on it
   * (OXE-516): the sources run a network call, a CLI or PowerShell, and the status bar asks every minute; the read
   * starts (or is joined) and the poll gets its answer if it comes within CREDITS_POLL_GRACE_MS, else the last
   * answer, else `pending` after CREDITS_POLL_COLD_MS.
   */
  async getCredits(provider: AgentProvider, force = false, poll = false, accountId?: string | null): Promise<AgentCreditsSnapshot> {
    const resolved = this.resolveProvider(provider, accountId)
    if (!resolved) return emptyAgentCredits(provider)
    const { key, impl } = resolved
    const read = this.inFlight.get(key) ?? this.read(key, impl, force)
    if (force || !poll) return read
    const last = this.lastAnswer.get(key)
    return answerWithin(read, last ? CREDITS_POLL_GRACE_MS : CREDITS_POLL_COLD_MS, () => last ?? { ...emptyAgentCredits(provider), pending: true })
  }

  private read(key: string, impl: AgentCreditsProvider, force: boolean): Promise<AgentCreditsSnapshot> {
    const read = impl.getCredits(force).then(value => {
      if (value.available) { this.lastGood.set(key, value); return value }
      if (value.windowsExpired || (value.error && /\b(?:401|403)\b|oauth_expired/.test(value.error))) {
        this.lastGood.delete(key)
        return value
      }
      const previous = this.lastGood.get(key)
      const age = Date.now() - (previous?.observedAtMs ?? 0)
      // Never present a former account's quota after authentication is rejected.
      if (previous && value.installed && value.error && age < 30 * 60_000) {
        return {
          ...previous,
          stale: true,
          error: value.error,
          ...(value.retryAtMs !== undefined ? { retryAtMs: value.retryAtMs } : {})
        }
      }
      return value
    }).then(answer => { this.lastAnswer.set(key, answer); return answer })
      .finally(() => { if (this.inFlight.get(key) === read) this.inFlight.delete(key) })
    this.inFlight.set(key, read)
    return read
  }
}
