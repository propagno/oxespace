import { randomUUID } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readdirSync, realpathSync, rmdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { AgentProvider } from '../../../../shared/types/agent'
import type { ProviderAccountRecord } from '../../../../shared/types/agentAuth'
import type { ThreadProvider } from '../../../../shared/types/thread'
import type { AppDatabase } from '../../db'

export type AccountEnvKey = 'CLAUDE_CONFIG_DIR' | 'CODEX_HOME' | 'XDG_CONFIG_HOME'
export type ProviderAccountEnv = Partial<Record<AccountEnvKey, string>>

export interface ProviderAccountsOptions {
  accountsRoot?: string
  now?: () => number
}

interface ProviderAccountRow {
  id: string
  provider: string
  label: string
  email: string | null
  plan_label: string | null
  config_dir: string | null
  is_default: number
  created_at: number
  updated_at: number
}

const THREAD_PROVIDERS: readonly ThreadProvider[] = ['claude', 'codex', 'antigravity']
const DEFAULT_PREFIX = 'default:'
const MAX_LABEL_LENGTH = 80
const MAX_EMAIL_LENGTH = 160
const MAX_PLAN_LENGTH = 60

export function isThreadProvider(value: unknown): value is ThreadProvider {
  return value === 'claude' || value === 'codex' || value === 'antigravity'
}

export function defaultAccountId(provider: ThreadProvider): string {
  return `${DEFAULT_PREFIX}${provider}`
}

export function isDefaultAccountId(id: string): boolean {
  return id === 'default:claude' || id === 'default:codex' || id === 'default:antigravity'
}

function defaultProviderOf(id: string): ThreadProvider | null {
  if (!id.startsWith(DEFAULT_PREFIX)) return null
  const provider = id.slice(DEFAULT_PREFIX.length)
  return isThreadProvider(provider) ? provider : null
}

/** Maps a provider + isolated config directory to its native CLI environment variable. */
export function accountEnvForConfigDir(provider: ThreadProvider, configDir: string | null | undefined): ProviderAccountEnv {
  if (!configDir || !configDir.trim()) return {}
  if (provider === 'claude') return { CLAUDE_CONFIG_DIR: configDir }
  if (provider === 'codex') return { CODEX_HOME: configDir }
  return { XDG_CONFIG_HOME: configDir }
}

function isInsideRoot(root: string, candidate: string): boolean {
  const rel = relative(resolve(root), resolve(candidate))
  return rel !== '' && rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel)
}

function isRealPathInsideRoot(root: string, candidate: string): boolean {
  try {
    const realRoot = realpathSync.native(root)
    const realCandidate = realpathSync.native(candidate)
    const rel = relative(realRoot, realCandidate)
    return rel !== '' && rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel)
  } catch {
    return false
  }
}

function sanitizeLabel(value: string): string {
  if (typeof value !== 'string' || /[\r\n\0]/.test(value)) throw new Error('Account label must be a single line of text')
  const trimmed = value.trim()
  if (!trimmed) throw new Error('Account label is required')
  if (trimmed.length > MAX_LABEL_LENGTH) throw new Error(`Account label must be at most ${MAX_LABEL_LENGTH} characters`)
  return trimmed
}

function sanitizeOptionalText(value: string | null | undefined, maxLength: number): string | null | undefined {
  if (value === undefined) return undefined
  if (value === null) return null
  const trimmed = value.replace(/[\r\n\0]/g, '').trim()
  return trimmed ? trimmed.slice(0, maxLength) : null
}

function slugify(label: string): string {
  return label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24) || 'account'
}

export class ProviderAccountsService {
  private readonly accountsRoot: string
  private readonly now: () => number

  constructor(private readonly db: AppDatabase, options: ProviderAccountsOptions = {}) {
    this.accountsRoot = resolve(options.accountsRoot ?? join(homedir(), '.oxespace', 'accounts'))
    this.now = options.now ?? Date.now
  }

  private toRecord(row: ProviderAccountRow, fallbackDefault: boolean): ProviderAccountRecord {
    const provider = isThreadProvider(row.provider) ? row.provider : 'claude'
    const isVirtual = isDefaultAccountId(row.id)
    return {
      id: row.id,
      provider,
      label: row.label,
      email: row.email,
      planLabel: row.plan_label,
      isolated: !isVirtual && Boolean(row.config_dir),
      isDefault: isVirtual ? fallbackDefault : row.is_default === 1,
      createdAt: row.created_at,
      updatedAt: row.updated_at
    }
  }

  private virtualDefaultRecord(provider: ThreadProvider, isDefault: boolean): ProviderAccountRecord {
    return {
      id: defaultAccountId(provider),
      provider,
      label: 'Default',
      email: null,
      planLabel: null,
      isolated: false,
      isDefault,
      createdAt: 0,
      updatedAt: 0
    }
  }

  private hasCustomDefault(provider: ThreadProvider): boolean {
    const row = this.db
      .prepare('SELECT 1 AS found FROM provider_accounts WHERE provider = ? AND is_default = 1 AND id != ? LIMIT 1')
      .get(provider, defaultAccountId(provider)) as { found: number } | undefined
    return Boolean(row)
  }

  private getRow(id: string): ProviderAccountRow | undefined {
    return this.db
      .prepare('SELECT id, provider, label, email, plan_label, config_dir, is_default, created_at, updated_at FROM provider_accounts WHERE id = ?')
      .get(id) as ProviderAccountRow | undefined
  }

  list(provider?: ThreadProvider): ProviderAccountRecord[] {
    if (provider !== undefined && !isThreadProvider(provider)) {
      throw new Error('Invalid account provider')
    }
    const providers = provider ? [provider] : THREAD_PROVIDERS
    const records: ProviderAccountRecord[] = []
    for (const current of providers) {
      const rows = this.db
        .prepare('SELECT id, provider, label, email, plan_label, config_dir, is_default, created_at, updated_at FROM provider_accounts WHERE provider = ? ORDER BY created_at ASC, id ASC')
        .all(current) as ProviderAccountRow[]
      const defId = defaultAccountId(current)
      const defaultRow = rows.find(row => row.id === defId)
      const customRows = rows.filter(row => row.id !== defId)
      const customDefault = customRows.some(row => row.is_default === 1)
      records.push(defaultRow ? this.toRecord(defaultRow, !customDefault) : this.virtualDefaultRecord(current, !customDefault))
      for (const row of customRows) {
        records.push(this.toRecord(row, false))
      }
    }
    return records
  }

  get(id: string): ProviderAccountRecord | null {
    const row = this.getRow(id)
    const defaultProvider = defaultProviderOf(id)
    if (defaultProvider) {
      const isDefault = !this.hasCustomDefault(defaultProvider)
      return row ? this.toRecord(row, isDefault) : this.virtualDefaultRecord(defaultProvider, isDefault)
    }
    if (!row) return null
    return this.toRecord(row, false)
  }

  getDefault(provider: ThreadProvider): ProviderAccountRecord {
    if (!isThreadProvider(provider)) throw new Error('Invalid account provider')
    const defId = defaultAccountId(provider)
    const custom = this.db
      .prepare('SELECT id, provider, label, email, plan_label, config_dir, is_default, created_at, updated_at FROM provider_accounts WHERE provider = ? AND is_default = 1 AND id != ? LIMIT 1')
      .get(provider, defId) as ProviderAccountRow | undefined
    if (custom) return this.toRecord(custom, false)
    return this.get(defId) ?? this.virtualDefaultRecord(provider, true)
  }

  create(input: { provider: ThreadProvider; label: string }): ProviderAccountRecord {
    if (!isThreadProvider(input.provider)) throw new Error('Invalid account provider')
    const label = sanitizeLabel(input.label)
    const id = `${slugify(label)}-${randomUUID().slice(0, 8)}`
    const targetDir = resolve(this.accountsRoot, input.provider, id)
    if (!isInsideRoot(this.accountsRoot, targetDir)) {
      throw new Error('Isolated account directory escapes accounts root')
    }
    mkdirSync(this.accountsRoot, { recursive: true, mode: 0o700 })
    mkdirSync(targetDir, { recursive: true, mode: 0o700 })
    try { chmodSync(targetDir, 0o700) } catch { /* best-effort on Windows */ }
    if (!isRealPathInsideRoot(this.accountsRoot, targetDir)) {
      throw new Error('Isolated account directory failed containment check')
    }
    const timestamp = this.now()
    this.db.prepare(
      'INSERT INTO provider_accounts (id, provider, label, email, plan_label, config_dir, is_default, created_at, updated_at) VALUES (?, ?, ?, NULL, NULL, ?, 0, ?, ?)'
    ).run(id, input.provider, label, targetDir, timestamp, timestamp)
    return this.get(id)!
  }

  rename(id: string, label: string): ProviderAccountRecord {
    const clean = sanitizeLabel(label)
    const timestamp = this.now()
    const defaultProvider = defaultProviderOf(id)
    if (defaultProvider) {
      const existing = this.getRow(id)
      if (existing) {
        this.db.prepare('UPDATE provider_accounts SET label = ?, updated_at = ? WHERE id = ?').run(clean, timestamp, id)
      } else {
        const isDefault = this.hasCustomDefault(defaultProvider) ? 0 : 1
        this.db.prepare(
          'INSERT INTO provider_accounts (id, provider, label, email, plan_label, config_dir, is_default, created_at, updated_at) VALUES (?, ?, ?, NULL, NULL, NULL, ?, ?, ?)'
        ).run(id, defaultProvider, clean, isDefault, timestamp, timestamp)
      }
      return this.get(id)!
    }
    const existing = this.getRow(id)
    if (!existing) throw new Error('Account not found')
    this.db.prepare('UPDATE provider_accounts SET label = ?, updated_at = ? WHERE id = ?').run(clean, timestamp, id)
    return this.get(id)!
  }

  setDefault(id: string): ProviderAccountRecord {
    const timestamp = this.now()
    const defaultProvider = defaultProviderOf(id)
    if (defaultProvider) {
      this.db.transaction(() => {
        this.db.prepare('UPDATE provider_accounts SET is_default = 0 WHERE provider = ?').run(defaultProvider)
        if (this.getRow(id)) {
          this.db.prepare('UPDATE provider_accounts SET is_default = 1, updated_at = ? WHERE id = ?').run(timestamp, id)
        }
      })()
      return this.get(id)!
    }
    const existing = this.getRow(id)
    if (!existing) throw new Error('Account not found')
    this.db.transaction(() => {
      this.db.prepare('UPDATE provider_accounts SET is_default = 0 WHERE provider = ?').run(existing.provider)
      this.db.prepare('UPDATE provider_accounts SET is_default = 1, updated_at = ? WHERE id = ?').run(timestamp, id)
    })()
    return this.get(id)!
  }

  delete(id: string): void {
    if (isDefaultAccountId(id) || id.startsWith(DEFAULT_PREFIX)) {
      throw new Error('Cannot delete the default provider account')
    }
    const existing = this.getRow(id)
    if (!existing) throw new Error('Account not found')
    this.db.prepare('DELETE FROM provider_accounts WHERE id = ?').run(id)
    // Remove the isolated directory ONLY when empty and strictly contained inside accountsRoot.
    if (existing.config_dir && existsSync(existing.config_dir) && isRealPathInsideRoot(this.accountsRoot, existing.config_dir)) {
      try {
        if (readdirSync(existing.config_dir).length === 0) rmdirSync(existing.config_dir)
      } catch {
        // Leave non-empty or busy directories safely intact.
      }
    }
  }

  updateMetadata(id: string, input: { email?: string | null; planLabel?: string | null }): ProviderAccountRecord | null {
    const email = sanitizeOptionalText(input.email, MAX_EMAIL_LENGTH)
    const planLabel = sanitizeOptionalText(input.planLabel, MAX_PLAN_LENGTH)
    const timestamp = this.now()
    const defaultProvider = defaultProviderOf(id)
    if (defaultProvider) {
      const existing = this.getRow(id)
      if (existing) {
        this.db.prepare('UPDATE provider_accounts SET email = ?, plan_label = ?, updated_at = ? WHERE id = ?').run(
          email !== undefined ? email : existing.email,
          planLabel !== undefined ? planLabel : existing.plan_label,
          timestamp,
          id
        )
      } else {
        const isDefault = this.hasCustomDefault(defaultProvider) ? 0 : 1
        this.db.prepare(
          'INSERT INTO provider_accounts (id, provider, label, email, plan_label, config_dir, is_default, created_at, updated_at) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?)'
        ).run(id, defaultProvider, 'Default', email ?? null, planLabel ?? null, isDefault, timestamp, timestamp)
      }
      return this.get(id)
    }
    const existing = this.getRow(id)
    if (!existing) return null
    this.db.prepare('UPDATE provider_accounts SET email = ?, plan_label = ?, updated_at = ? WHERE id = ?').run(
      email !== undefined ? email : existing.email,
      planLabel !== undefined ? planLabel : existing.plan_label,
      timestamp,
      id
    )
    return this.get(id)
  }

  resolveConfigDir(provider: AgentProvider, accountId?: string | null): string | null {
    if (!isThreadProvider(provider)) return null
    const targetId = accountId && accountId.trim() ? accountId.trim() : this.getDefault(provider).id
    if (isDefaultAccountId(targetId)) return null
    const row = this.getRow(targetId)
    if (!row || row.provider !== provider || !row.config_dir) return null
    if (!isInsideRoot(this.accountsRoot, row.config_dir)) return null
    return row.config_dir
  }

  resolveAccountEnv(provider: ThreadProvider, accountId?: string | null): ProviderAccountEnv {
    return accountEnvForConfigDir(provider, this.resolveConfigDir(provider, accountId))
  }
}

export function resolveConfigDir(
  service: Pick<ProviderAccountsService, 'resolveConfigDir'>,
  provider: AgentProvider,
  accountId?: string | null
): string | null {
  return service.resolveConfigDir(provider, accountId)
}

export function resolveAccountEnv(
  service: Pick<ProviderAccountsService, 'resolveAccountEnv'>,
  provider: ThreadProvider,
  accountId?: string | null
): ProviderAccountEnv {
  return service.resolveAccountEnv(provider, accountId)
}
