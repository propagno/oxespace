// @vitest-environment node
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { PassThrough } from 'node:stream'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getVersion: () => '9.9.9', getPath: () => tmpdir(), isPackaged: false } }))
vi.mock('node:child_process', async importOriginal => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  const mockedSpawn = vi.fn()
  return { ...actual, default: { ...actual, spawn: mockedSpawn }, spawn: mockedSpawn }
})

import { LATEST_DB_VERSION, openInMemoryDatabase, type AppDatabase } from '../../electron/main/db'
import {
  ProviderAccountsService,
  defaultAccountId,
  resolveAccountEnv,
  resolveConfigDir
} from '../../electron/main/services/conversation/provider-accounts.service'
import { AgentProcessTransport, type AccountConfigEnv } from '../../electron/main/services/conversation/process-transport'
import {
  NativeAccountService,
  authScopeId,
  type AccountTransport,
  type NativeAuthScope
} from '../../electron/main/services/conversation/native-account.service'
import { AgentCreditsService } from '../../electron/main/services/agentCredits'
import { removeTempDir } from '../helpers/removeTempDir'

class FakeAccountTransport implements AccountTransport {
  data: (data: Uint8Array) => void = () => {}
  diagnostic: (data: Uint8Array) => void = () => {}
  closed: () => void = () => {}
  exitCode: number | null = null
  writes: string[] = []
  constructor(private readonly reply: (method: string) => unknown = () => ({})) {}
  write(line: string): void {
    this.writes.push(line)
    if (!line.startsWith('{')) return
    const req = JSON.parse(line) as { id?: number; method: string }
    if (req.id !== undefined) queueMicrotask(() => this.emit({ id: req.id, result: this.reply(req.method) }))
  }
  emit(value: unknown): void { this.data(Buffer.from(JSON.stringify(value) + '\n')) }
  onData(listener: (data: Uint8Array) => void): void { this.data = listener }
  onDiagnostic(listener: (data: Uint8Array) => void): void { this.diagnostic = listener }
  onClose(listener: () => void): void { this.closed = listener }
  endInput(): void {}
  close = vi.fn(async () => {})
}

describe('Onda 2A — ProviderAccountsService & Migration 115', () => {
  let db: AppDatabase
  let accountsRoot: string
  let service: ProviderAccountsService

  beforeEach(() => {
    db = openInMemoryDatabase()
    accountsRoot = mkdtempSync(join(tmpdir(), 'oxe-accounts-'))
    service = new ProviderAccountsService(db, { accountsRoot })
  })

  afterEach(() => {
    db.close()
    removeTempDir(accountsRoot)
  })

  it('migrates database to latest schema (>= 115) and exposes virtual default accounts per provider', () => {
    expect(LATEST_DB_VERSION).toBeGreaterThanOrEqual(115)
    expect(db.pragma('user_version', { simple: true })).toBe(LATEST_DB_VERSION)

    const all = service.list()
    expect(all.map(a => a.id)).toEqual(['default:claude', 'default:codex', 'default:antigravity'])
    for (const acc of all) {
      expect(acc.isolated).toBe(false)
      expect(acc.isDefault).toBe(true)
      expect(acc.label).toBe('Default')
      expect(service.resolveConfigDir(acc.provider, acc.id)).toBeNull()
      expect(service.resolveAccountEnv(acc.provider, acc.id)).toEqual({})
    }
  })

  it('creates isolated accounts with contained dirs and maps native CLI env vars per provider', () => {
    const claude = service.create({ provider: 'claude', label: 'Work Claude' })
    const codex = service.create({ provider: 'codex', label: 'Team Codex' })
    const agy = service.create({ provider: 'antigravity', label: 'Personal Agy' })

    expect(claude.isolated).toBe(true)
    expect(claude.isDefault).toBe(false)
    expect(claude.id).toMatch(/^work-claude-[0-9a-f]{8}$/)

    const claudeDir = resolveConfigDir(service, 'claude', claude.id)
    const codexDir = resolveConfigDir(service, 'codex', codex.id)
    const agyDir = resolveConfigDir(service, 'antigravity', agy.id)

    expect(claudeDir).toBe(join(resolve(accountsRoot), 'claude', claude.id))
    expect(codexDir).toBe(join(resolve(accountsRoot), 'codex', codex.id))
    expect(agyDir).toBe(join(resolve(accountsRoot), 'antigravity', agy.id))
    expect(statSync(claudeDir!).isDirectory()).toBe(true)
    expect(statSync(codexDir!).isDirectory()).toBe(true)
    expect(statSync(agyDir!).isDirectory()).toBe(true)

    expect(resolveAccountEnv(service, 'claude', claude.id)).toEqual({ CLAUDE_CONFIG_DIR: claudeDir })
    expect(resolveAccountEnv(service, 'codex', codex.id)).toEqual({ CODEX_HOME: codexDir })
    expect(resolveAccountEnv(service, 'antigravity', agy.id)).toEqual({ XDG_CONFIG_HOME: agyDir })

    // Cross-provider account lookup must never leak another provider's config dir.
    expect(service.resolveConfigDir('codex', claude.id)).toBeNull()
    expect(service.resolveConfigDir('copilot', claude.id)).toBeNull()
  })

  it('supports rename, updateMetadata, setDefault, and safe delete semantics', () => {
    const work = service.create({ provider: 'claude', label: 'Work' })
    const personal = service.create({ provider: 'claude', label: 'Personal' })
    const workDir = service.resolveConfigDir('claude', work.id)!
    const personalDir = service.resolveConfigDir('claude', personal.id)!

    const renamed = service.rename(work.id, 'Enterprise')
    expect(renamed.label).toBe('Enterprise')

    const updated = service.updateMetadata(work.id, { email: 'dev@corp.test', planLabel: 'Max' })
    expect(updated).toMatchObject({ email: 'dev@corp.test', planLabel: 'Max' })

    const updatedDefault = service.updateMetadata(defaultAccountId('claude'), { email: 'me@home.test', planLabel: 'Pro' })
    expect(updatedDefault).toMatchObject({ id: 'default:claude', email: 'me@home.test', planLabel: 'Pro', isolated: false, isDefault: true })

    // Switch default to isolated account -> omitted accountId resolves to workDir.
    service.setDefault(work.id)
    expect(service.getDefault('claude').id).toBe(work.id)
    expect(service.get('default:claude')?.isDefault).toBe(false)
    expect(service.resolveConfigDir('claude')).toBe(workDir)
    expect(service.resolveConfigDir('claude', 'default:claude')).toBeNull()
    // Other providers stay on their own defaults.
    expect(service.getDefault('codex').id).toBe('default:codex')

    // Refuses deleting default:* accounts.
    expect(() => service.delete('default:claude')).toThrow(/default/i)

    // Non-empty isolated directory is preserved safely when account row is deleted.
    writeFileSync(join(workDir, '.credentials.json'), '{}')
    service.delete(work.id)
    expect(service.get(work.id)).toBeNull()
    expect(existsSync(workDir)).toBe(true)
    // Deleting the default custom account falls back to virtual default:claude.
    expect(service.getDefault('claude').id).toBe('default:claude')
    expect(service.getDefault('claude').isDefault).toBe(true)

    // Empty isolated directory is cleaned up when deleted.
    expect(existsSync(personalDir)).toBe(true)
    service.delete(personal.id)
    expect(existsSync(personalDir)).toBe(false)
  })
})

describe('Onda 2A — AgentProcessTransport account env isolation', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.mocked(spawn).mockReset()
  })

  it('merges allowlisted account config dirs after subscriptionEnvironment while stripping API keys', async () => {
    const child = Object.assign(new EventEmitter(), {
      pid: 9012,
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      exitCode: 0,
      signalCode: null
    }) as unknown as ChildProcessWithoutNullStreams
    vi.mocked(spawn).mockReturnValue(child)
    vi.stubEnv('ANTHROPIC_API_KEY', 'sk-ant-host-secret')
    vi.stubEnv('OPENAI_API_KEY', 'sk-openai-host-secret')
    vi.stubEnv('CLAUDE_CONFIG_DIR', '/host/default-claude')

    const isolatedClaude = join(tmpdir(), 'isolated-claude-dir')
    const isolatedCodex = join(tmpdir(), 'isolated-codex-dir')
    const isolatedXdg = join(tmpdir(), 'isolated-agy-xdg')

    const transport1 = new AgentProcessTransport(
      resolve('package.json'),
      ['auth', 'status'],
      process.cwd(),
      { OPENAI_API_KEY: 'injected-secret', ANTHROPIC_API_KEY: 'injected-secret' },
      {},
      { CLAUDE_CONFIG_DIR: isolatedClaude }
    )
    const env1 = vi.mocked(spawn).mock.calls[0]?.[2]?.env
    expect(env1?.CLAUDE_CONFIG_DIR).toBe(isolatedClaude)
    expect(env1).not.toHaveProperty('ANTHROPIC_API_KEY')
    expect(env1).not.toHaveProperty('OPENAI_API_KEY')
    await transport1.close()

    const transport2 = new AgentProcessTransport(
      resolve('package.json'),
      ['app-server'],
      process.cwd(),
      { CODEX_HOME: isolatedCodex, XDG_CONFIG_HOME: isolatedXdg, GEMINI_API_KEY: 'forbidden' }
    )
    const env2 = vi.mocked(spawn).mock.calls[1]?.[2]?.env
    expect(env2?.CODEX_HOME).toBe(isolatedCodex)
    expect(env2?.XDG_CONFIG_HOME).toBe(isolatedXdg)
    expect(env2).not.toHaveProperty('GEMINI_API_KEY')
    await transport2.close()

    child.stdin.destroy(); child.stdout.destroy(); child.stderr.destroy()
  })
})

describe('Onda 2A — NativeAccountService multi-account scope isolation', () => {
  it('computes distinct scopeIds, isolates verified caches, forwards accountEnv, and allows concurrent distinct account logins', async () => {
    const envA: AccountConfigEnv = { CLAUDE_CONFIG_DIR: '/accounts/claude/acct-a' }
    const envB: AccountConfigEnv = { CLAUDE_CONFIG_DIR: '/accounts/claude/acct-b' }
    expect(authScopeId('claude', 'claude', '/repo', 'acct-a', envA)).not.toBe(
      authScopeId('claude', 'claude', '/repo', 'acct-b', envB)
    )

    const seenEnvs: Array<{ args: string[]; env?: AccountConfigEnv }> = []
    const loginTransports = new Map<string, FakeAccountTransport>()

    const makeScope = (accountId: string): NativeAuthScope => {
      const accountEnv = accountId === 'acct-a' ? envA : envB
      return {
        id: authScopeId('claude', 'claude', '/repo', accountId, accountEnv),
        provider: 'claude',
        command: 'claude',
        cwd: '/repo',
        accountId,
        accountEnv
      }
    }

    const service = new NativeAccountService({
      resolve: async ctx => makeScope(ctx.accountId ?? 'acct-a'),
      openExternal: vi.fn(async () => {}),
      changed: vi.fn(),
      transport: (_cmd, args, _cwd, accountEnv) => {
        seenEnvs.push({ args, env: accountEnv })
        const t = new FakeAccountTransport()
        if (args.includes('status')) {
          const email = accountEnv?.CLAUDE_CONFIG_DIR === envA.CLAUDE_CONFIG_DIR ? 'a@corp.test' : 'b@corp.test'
          const plan = accountEnv?.CLAUDE_CONFIG_DIR === envA.CLAUDE_CONFIG_DIR ? 'max' : 'pro'
          t.endInput = () => {
            queueMicrotask(() => {
              t.emit({ loggedIn: true, authMethod: 'claude.ai', email, subscriptionType: plan })
              t.exitCode = 0
              t.closed()
            })
          }
        } else if (args.includes('login')) {
          const key = accountEnv?.CLAUDE_CONFIG_DIR === envA.CLAUDE_CONFIG_DIR ? 'acct-a' : 'acct-b'
          loginTransports.set(key, t)
        }
        return t
      }
    })

    // Read both accounts independently: distinct cached snapshots and propagated accountId.
    const snapA = await service.read({ provider: 'claude', workspaceId: 'ws', accountId: 'acct-a' })
    const snapB = await service.read({ provider: 'claude', workspaceId: 'ws', accountId: 'acct-b' })
    expect(snapA).toMatchObject({ state: 'connected', accountId: 'acct-a', accountLabel: 'a@corp.test', planLabel: 'max' })
    expect(snapB).toMatchObject({ state: 'connected', accountId: 'acct-b', accountLabel: 'b@corp.test', planLabel: 'pro' })
    expect(seenEnvs.map(entry => entry.env)).toEqual([envA, envB])

    // Concurrent login on acct-b must NOT block requireSubscription for acct-a, and MUST block acct-b.
    const loginB = await service.login({ provider: 'claude', workspaceId: 'ws', accountId: 'acct-b' })
    expect(loginB).toMatchObject({ state: 'awaiting-browser', accountId: 'acct-b' })
    await expect(service.requireSubscription({ provider: 'claude', workspaceId: 'ws', accountId: 'acct-a' })).resolves.toBeUndefined()
    await expect(service.requireSubscription({ provider: 'claude', workspaceId: 'ws', accountId: 'acct-b' })).rejects.toThrow('THREAD_AUTH_REQUIRED')

    // Concurrent login on acct-a succeeds alongside acct-b's active login!
    const loginA = await service.login({ provider: 'claude', workspaceId: 'ws', accountId: 'acct-a' })
    expect(loginA).toMatchObject({ state: 'awaiting-browser', accountId: 'acct-a' })
    expect(loginA.attemptId).not.toBe(loginB.attemptId)
    expect(loginTransports.size).toBe(2)

    await service.stop()
  })
})

describe('Onda 2A — Per-account AgentCreditsService', () => {
  let root: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'oxe-credits-multi-'))
  })

  afterEach(() => {
    removeTempDir(root)
    vi.unstubAllGlobals()
  })

  it('isolates Codex rollout readings and Claude OAuth credentials per accountId and keeps lastGood caches separate', async () => {
    const codexA = join(root, 'codex-a')
    const codexB = join(root, 'codex-b')
    const writeCodexRollout = (dir: string, plan: string, weeklyPct: number) => {
      const dayDir = join(dir, 'sessions', '2026', '12', '02')
      mkdirSync(dayDir, { recursive: true })
      writeFileSync(join(dayDir, 'rollout-1.jsonl'), JSON.stringify({
        timestamp: '2026-12-02T10:00:00Z',
        type: 'event_msg',
        payload: {
          type: 'token_count',
          rate_limits: {
            plan_type: plan,
            primary: { used_percent: 10, window_minutes: 300, resets_in_seconds: 3600 },
            secondary: { used_percent: weeklyPct, window_minutes: 10080, resets_in_seconds: 86400 }
          }
        }
      }))
    }
    writeCodexRollout(codexA, 'plus', 25)
    writeCodexRollout(codexB, 'pro', 80)

    const claudeA = join(root, 'claude-a')
    const claudeB = join(root, 'claude-b')
    mkdirSync(claudeA, { recursive: true })
    mkdirSync(claudeB, { recursive: true })
    writeFileSync(join(claudeA, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'tok-A', subscriptionType: 'max' } }))
    writeFileSync(join(claudeB, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'tok-B', subscriptionType: 'pro', expiresAt: 1 } }))

    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const auth = (init?.headers as Record<string, string> | undefined)?.Authorization
      if (auth === 'Bearer tok-A') {
        return { ok: true, status: 200, json: async () => ({ seven_day: { utilization: 0.35 } }) }
      }
      return { ok: false, status: 401, json: async () => ({}) }
    })
    vi.stubGlobal('fetch', fetchMock)

    const dirs: Record<string, string | null> = {
      'codex:acct-a': codexA,
      'codex:acct-b': codexB,
      'claude:acct-a': claudeA,
      'claude:acct-b': claudeB
    }
    const credits = new AgentCreditsService(undefined, (provider, accountId) => dirs[`${provider}:${accountId ?? 'default'}`] ?? null)

    const snapCodexA = await credits.getCredits('codex', true, false, 'acct-a')
    const snapCodexB = await credits.getCredits('codex', true, false, 'acct-b')
    expect(snapCodexA).toMatchObject({ available: true, planLabel: 'plus', display: { kind: 'weekly', usedPct: 25 } })
    expect(snapCodexB).toMatchObject({ available: true, planLabel: 'pro', display: { kind: 'weekly', usedPct: 80 } })

    const snapClaudeA = await credits.getCredits('claude', true, false, 'acct-a')
    const snapClaudeB = await credits.getCredits('claude', true, false, 'acct-b')
    expect(snapClaudeA).toMatchObject({ available: true, planLabel: 'max', display: { kind: 'weekly', usedPct: 35 } })
    expect(snapClaudeB).toMatchObject({ available: false, installed: true, planLabel: 'pro', error: 'oauth_expired' })

    // A transient 429 on acct-a still falls back to acct-a's lastGood, unaffected by acct-b's oauth_expired.
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 429,
      headers: { get: () => '60' },
      json: async () => ({})
    } as never)
    const staleA = await credits.getCredits('claude', true, false, 'acct-a')
    expect(staleA).toMatchObject({ available: true, stale: true, display: { kind: 'weekly', usedPct: 35 } })
  })
})
