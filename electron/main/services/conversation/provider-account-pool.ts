import type { AccountPoolStrategy, ConversationThread, ThreadFailure, ThreadModelChoice, ThreadProvider } from '../../../../shared/types/thread'

/**
 * Account pool (front B4, OpenBot-style). With more than one account of a provider, a usage or rate limit on one moves
 * the conversation to another account of the same provider and model before any backup model, and a new conversation
 * starts on the account the strategy picks. Off by default.
 *
 * - `fillFirst`: the accounts in their order (the default first), passing over one at 85% or more while another is
 *   below, and one at 95% or more (or held by a limit until its reset) whenever another is usable.
 * - `spread`: the least used account; a conversation already on an account stays there unless it is used more than
 *   1.25 times the best one, so conversations don't bounce between two accounts with nearly the same use.
 *
 * The use of an account is what its provider last reported with a limit (the windows of a refused turn), kept while
 * this app runs and dropped at the window's reset. An account never reported counts as unused. No account is ever
 * signed in or out here; one that is not signed in fails its turn and is passed over like any other.
 */
export type { AccountPoolStrategy }
export const ACCOUNT_POOL_STRATEGIES: readonly AccountPoolStrategy[] = ['off', 'fillFirst', 'spread']
export const POOL_SOFT_PERCENT = 85
export const POOL_HARD_PERCENT = 95
export const SPREAD_HYSTERESIS = 1.25
/** A limit reported without a reset holds the account this long. */
const HOLD_WITHOUT_RESET_MS = 60 * 60_000

/** `null` is the provider's default account (a conversation that never picked one). */
export type PoolAccount = string | null

export interface AccountPoolSource {
  strategy(): AccountPoolStrategy
  /** The provider's accounts in order, the default one as `null` and first. */
  accounts(provider: ThreadProvider): PoolAccount[]
}

interface Reading { usedPercent: number; until: number }

export class AccountUsageBook {
  private readonly readings = new Map<string, Reading>()

  /** Keeps what a limit failure says about the account it happened on; other failures say nothing about use. */
  record(provider: ThreadProvider, account: PoolAccount, failure: ThreadFailure | undefined, now: number): void {
    if (!failure || (failure.code !== 'usage' && failure.code !== 'rate-limit')) return
    const windows = failure.usage?.windows ?? []
    const usedPercent = failure.code === 'usage' ? 100 : Math.max(POOL_HARD_PERCENT, ...windows.map(window => window.usedPercent))
    const resets = windows.filter(window => window.resetsAt && window.resetsAt > now).map(window => window.resetsAt!)
    const until = resets.length ? Math.min(...resets) : now + HOLD_WITHOUT_RESET_MS
    this.readings.set(key(provider, account), { usedPercent: Math.min(100, Math.max(0, usedPercent)), until })
  }

  /** The last reported use, or 0 when none is known or its window reset. */
  usage(provider: ThreadProvider, account: PoolAccount, now: number): number {
    const reading = this.readings.get(key(provider, account))
    return reading && reading.until > now ? reading.usedPercent : 0
  }

  clear(): void { this.readings.clear() }
}

const key = (provider: ThreadProvider, account: PoolAccount) => `${provider}|${account ?? ''}`

/** The accounts in the order the strategy tries them; the held ones (at the hard limit) last. */
export function orderAccounts(strategy: AccountPoolStrategy, provider: ThreadProvider, accounts: readonly PoolAccount[], book: AccountUsageBook, now: number): PoolAccount[] {
  const use = (account: PoolAccount) => book.usage(provider, account, now)
  const indexed = accounts.map((account, index) => ({ account, index, use: use(account) }))
  if (strategy === 'spread') indexed.sort((a, b) => a.use - b.use || a.index - b.index)
  else {
    const tier = (value: number) => value >= POOL_HARD_PERCENT ? 2 : value >= POOL_SOFT_PERCENT ? 1 : 0
    indexed.sort((a, b) => tier(a.use) - tier(b.use) || a.index - b.index)
  }
  return indexed.map(entry => entry.account)
}

/** The account a conversation should run on; `current` is kept under `spread` unless another is clearly less used. */
export function pickAccount(strategy: AccountPoolStrategy, provider: ThreadProvider, accounts: readonly PoolAccount[], book: AccountUsageBook, now: number, current: PoolAccount): PoolAccount {
  if (strategy === 'off' || accounts.length < 2) return current
  const ordered = orderAccounts(strategy, provider, accounts, book, now)
  const best = ordered[0]
  if (strategy === 'spread' && accounts.includes(current)) {
    // +1 so two unused accounts (0 and 0) compare as equal instead of dividing by nothing.
    const mine = book.usage(provider, current, now) + 1, theirs = book.usage(provider, best, now) + 1
    if (mine < POOL_HARD_PERCENT + 1 && mine <= theirs * SPREAD_HYSTERESIS) return current
  }
  return best
}

let source: AccountPoolSource | null = null
export const accountUsage = new AccountUsageBook()

/** Set once at startup (thread IPC); `null` turns the pool off (tests). */
export function setAccountPoolSource(value: AccountPoolSource | null): void { source = value }

export function accountPoolStrategy(): AccountPoolStrategy {
  try { return source?.strategy() ?? 'off' } catch { return 'off' }
}

function poolAccounts(provider: ThreadProvider): PoolAccount[] {
  try { return source?.accounts(provider) ?? [] } catch { return [] }
}

/** After a limit on the conversation's account: the same model on the provider's other accounts, best first. */
export function poolCandidates(thread: ConversationThread, failure: ThreadFailure | undefined, now: number): ThreadModelChoice[] {
  const strategy = accountPoolStrategy()
  if (strategy === 'off' || !failure || (failure.code !== 'usage' && failure.code !== 'rate-limit')) return []
  const accounts = poolAccounts(thread.provider)
  if (accounts.length < 2) return []
  const current = thread.accountId ?? null
  return orderAccounts(strategy, thread.provider, accounts, accountUsage, now)
    .filter(account => account !== current && accountUsage.usage(thread.provider, account, now) < 100)
    .map(account => ({ provider: thread.provider, accountId: account, ...(thread.model ? { model: thread.model } : {}), ...(thread.reasoningEffort ? { reasoningEffort: thread.reasoningEffort } : {}) }))
}

/** Before a conversation's first turn: the account the strategy picks, when the person never picked one. */
export function firstTurnAccount(thread: ConversationThread, hasTurns: boolean, now: number): PoolAccount | undefined {
  const strategy = accountPoolStrategy()
  if (strategy === 'off' || hasTurns || thread.accountId !== undefined) return undefined
  const accounts = poolAccounts(thread.provider)
  const picked = pickAccount(strategy, thread.provider, accounts, accountUsage, now, null)
  return picked === null ? undefined : picked
}
