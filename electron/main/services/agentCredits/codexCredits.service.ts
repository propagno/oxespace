import { open, readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { emptyAgentCredits, type AgentCreditsSnapshot, type CreditsWindow } from '../../../../shared/types/agentCredits'
import type { AgentCreditsProvider } from './types'

/**
 * Codex (OpenAI) writes its subscription rate limits into the session rollout
 * logs at `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`. Each `token_count`
 * event carries a `rate_limits` object with two windows:
 *
 *   "payload": { "type": "token_count", "rate_limits": {
 *     "plan_type": "plus",
 *     "primary":   { "used_percent": 55.0, "window_minutes": 300,   "resets_at": 1780001724 },
 *     "secondary": { "used_percent": 48.0, "window_minutes": 10080, "resets_at": 1780180553 }
 *   } }
 *
 * `primary` is the short (~5h) window, `secondary` the weekly one. The figure is
 * account-wide — the same across every Codex session — so we read the newest
 * rollout that carries `rate_limits` rather than filtering by workspace. No auth
 * and no network: it's all local files.
 *
 * Reset is reported as either `resets_at` (absolute epoch seconds — this build)
 * or `resets_in_seconds` (relative — exec/older builds); we handle both. In
 * `exec` mode `rate_limits` can be null, so we skip past such events/files.
 */

// Local files only: cheap enough for the status bar's live reading.
const TTL_MS = 30_000
const MAX_SESSION_TAIL_BYTES = 4 * 1024 * 1024
const SCAN_WINDOW_MS = 14 * 24 * 60 * 60 * 1000
/** Windows up to this length count as the short "session" window; longer = weekly. */
const SESSION_WINDOW_MAX_MIN = 600

interface RawRateWindow {
  used_percent?: number
  window_minutes?: number
  resets_at?: number
  resets_in_seconds?: number
}
interface RawRateLimits {
  primary?: RawRateWindow
  secondary?: RawRateWindow
  plan_type?: string | null
}

export class CodexCreditsService implements AgentCreditsProvider {
  readonly provider = 'codex' as const
  private cache: { value: AgentCreditsSnapshot; at: number } | null = null
  /**
   * OXE-516: what each rollout held the last time it was read, while it keeps its size and mtime. A busy Codex user has
   * hundreds of rollouts; a file is read again only when it changed.
   */
  private readonly files = new Map<string, { size: number; mtimeMs: number; limits: RawRateLimits | null }>()

  constructor(
    private readonly sessionsRoot: string = join(process.env.CODEX_HOME?.trim() || join(homedir(), '.codex'), 'sessions'),
    private readonly now: () => number = Date.now
  ) {}

  async getCredits(force = false): Promise<AgentCreditsSnapshot> {
    const currentNow = this.now()
    if (!force && this.cache && currentNow - this.cache.at < TTL_MS) {
      return this.cache.value
    }
    const value = await this.readLatest()
    this.cache = { value, at: this.now() }
    return value
  }

  /** OXE-516: every read is asynchronous; it ran synchronously on main, over 14 days of rollouts, every 30 s. */
  private async readLatest(): Promise<AgentCreditsSnapshot> {
    const base = emptyAgentCredits(this.provider)
    try { await stat(this.sessionsRoot) } catch { return base }
    base.installed = true

    const currentNow = this.now()
    const files = await this.recentRolloutsNewestFirst(currentNow)
    const seen = new Set(files.map(file => file.path))
    for (const path of [...this.files.keys()]) if (!seen.has(path)) this.files.delete(path)
    for (const file of files) {
      const limits = await this.limitsOf(file)
      if (limits) return buildSnapshot(limits, file.mtimeMs, currentNow)
    }
    return base
  }

  private async limitsOf(file: { path: string; size: number; mtimeMs: number }): Promise<RawRateLimits | null> {
    const known = this.files.get(file.path)
    if (known && known.size === file.size && known.mtimeMs === file.mtimeMs) return known.limits
    const limits = await readTail(file.path, file.size).then(readLatestRateLimits, () => null)
    this.files.set(file.path, { size: file.size, mtimeMs: file.mtimeMs, limits })
    return limits
  }

  /** All rollout-*.jsonl from the last ~14 days, newest mtime first. */
  private async recentRolloutsNewestFirst(currentNow: number): Promise<Array<{ path: string; size: number; mtimeMs: number }>> {
    const cutoff = currentNow - SCAN_WINDOW_MS
    const out: Array<{ path: string; size: number; mtimeMs: number }> = []
    for (const year of await safeReaddir(this.sessionsRoot)) {
      const yearDir = join(this.sessionsRoot, year)
      for (const month of await safeReaddir(yearDir)) {
        const monthDir = join(yearDir, month)
        for (const day of await safeReaddir(monthDir)) {
          const dayDir = join(monthDir, day)
          const names = (await safeReaddir(dayDir)).filter(file => file.endsWith('.jsonl'))
          const stats = await Promise.all(names.map(file => stat(join(dayDir, file)).then(info => ({ path: join(dayDir, file), size: info.size, mtimeMs: info.mtimeMs }), () => null)))
          for (const info of stats) if (info && info.mtimeMs >= cutoff) out.push(info)
        }
      }
    }
    out.sort((a, b) => b.mtimeMs - a.mtimeMs)
    return out
  }
}

async function safeReaddir(dir: string): Promise<string[]> {
  try { return await readdir(dir) } catch { return [] }
}

/** The last `token_count` event carrying rate_limits in a file's text (most recent wins), read from the end. */
function readLatestRateLimits(raw: string): RawRateLimits | null {
  let end = raw.length
  while (end > 0) {
    const start = raw.lastIndexOf('\n', end - 1)
    const line = raw.slice(start + 1, end)
    end = start < 0 ? 0 : start
    if (line.length === 0 || !line.includes('rate_limits')) continue
    // `rate_limits: null` (exec sessions) fills whole rollouts: a line naming no window is never parsed.
    if (!line.includes('"primary"') && !line.includes('"secondary"')) continue
    let record: { payload?: { type?: string; rate_limits?: RawRateLimits | null } }
    try { record = JSON.parse(line) } catch { continue }
    if (record.payload?.type !== 'token_count') continue
    const limits = record.payload.rate_limits
    if (limits && (limits.primary || limits.secondary)) return limits
  }
  return null
}

/** The file's last MAX_SESSION_TAIL_BYTES, from its first whole line; '' when they never name rate_limits. */
async function readTail(filePath: string, size: number): Promise<string> {
  const handle = await open(filePath, 'r')
  try {
    const length = Math.min(size, MAX_SESSION_TAIL_BYTES)
    const offset = size - length
    const buf = Buffer.alloc(length)
    const { bytesRead } = await handle.read(buf, 0, length, offset)
    const bytes = buf.subarray(0, bytesRead)
    // Most rollouts of a busy day carry no limits; the bytes are searched before anything is decoded.
    if (!bytes.includes('rate_limits')) return ''
    const raw = bytes.toString('utf8')
    return offset ? raw.slice(raw.indexOf('\n') + 1) : raw
  } finally {
    await handle.close()
  }
}

/**
 * True when a window recorded at `observedAtMs` had a future reset time (`observedAtMs < resetsAtMs`)
 * that has already passed (`resetsAtMs <= now`). Requiring `observedAtMs < resetsAtMs` preserves
 * static historical fixtures written in tests while catching every real past session whose quota reset.
 */
export function isWindowExpiredSinceObservation(window: CreditsWindow, observedAtMs: number, now: number = Date.now()): boolean {
  return window.resetsAtMs !== null
    && Number.isFinite(window.resetsAtMs)
    && observedAtMs < window.resetsAtMs
    && window.resetsAtMs <= now
}

function buildSnapshot(limits: RawRateLimits, observedAtMs: number, now: number = Date.now()): AgentCreditsSnapshot {
  const parsed: CreditsWindow[] = []
  for (const raw of [limits.primary, limits.secondary]) {
    const win = toWindow(raw, now)
    if (win) parsed.push(win)
  }
  const windows = parsed.filter((win) => !isWindowExpiredSinceObservation(win, observedAtMs, now))
  const planLabel = normalizeCodexPlanLabel(limits.plan_type)
  if (parsed.length > 0 && windows.length === 0) {
    return {
      provider: 'codex',
      available: false,
      installed: true,
      planLabel,
      display: null,
      windows: [],
      source: 'local-session',
      observedAtMs,
      stale: false,
      error: null,
      windowsExpired: true
    }
  }
  const display = windows.find((w) => w.kind === 'weekly') ?? windows[0] ?? null
  return {
    provider: 'codex',
    available: display !== null,
    installed: true,
    planLabel,
    display,
    windows,
    source: 'local-session',
    observedAtMs,
    stale: now - observedAtMs > 30 * 60_000,
    error: null
  }
}

/** Codex emits stable machine identifiers, not the labels shown in its UI. */
function normalizeCodexPlanLabel(value: string | null | undefined): string | null {
  if (typeof value !== 'string' || !value.trim()) return null
  const normalized = value.trim().toLowerCase()
  const known: Record<string, string> = { free: 'Free', plus: 'Plus', pro: 'Pro', prolite: 'Pro Lite', team: 'Team', business: 'Business', enterprise: 'Enterprise' }
  return known[normalized] ?? value.trim()
}

function toWindow(raw: RawRateWindow | undefined, now: number): CreditsWindow | null {
  if (!raw || typeof raw.used_percent !== 'number') return null
  const minutes = typeof raw.window_minutes === 'number' ? raw.window_minutes : 0
  return {
    kind: minutes > SESSION_WINDOW_MAX_MIN ? 'weekly' : 'session',
    usedPct: clampPct(raw.used_percent),
    resetsAtMs: resolveReset(raw, now)
  }
}

function resolveReset(raw: RawRateWindow, now: number): number | null {
  if (typeof raw.resets_at === 'number' && Number.isFinite(raw.resets_at)) {
    return raw.resets_at * 1000
  }
  if (typeof raw.resets_in_seconds === 'number' && Number.isFinite(raw.resets_in_seconds)) {
    return now + raw.resets_in_seconds * 1000
  }
  return null
}

function clampPct(n: number): number {
  if (!Number.isFinite(n)) return 0
  return Math.max(0, Math.min(100, Math.round(n)))
}
