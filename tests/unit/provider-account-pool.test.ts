// B4 · the account pool: which account a limit moves a conversation to, and which one a new conversation starts on.
import { afterEach, describe, expect, it } from 'vitest'
import { accountUsage, AccountUsageBook, firstTurnAccount, orderAccounts, pickAccount, poolCandidates, setAccountPoolSource, type AccountPoolStrategy } from '../../electron/main/services/conversation/provider-account-pool'
import { planFailover } from '../../electron/main/services/conversation/provider-failover'
import type { ConversationThread, ThreadFailure, ThreadSnapshot } from '../../shared/types/thread'

const NOW = 1_800_000_000_000
const limit = (usedPercent: number, resetsAt = NOW + 3_600_000): ThreadFailure => ({ id: 'f', occurredAt: NOW, code: 'rate-limit', message: 'x', usage: { checkedAt: NOW, windows: [{ label: '5h', usedPercent, resetsAt }] } })
const usage = (resetsAt = NOW + 3_600_000): ThreadFailure => ({ id: 'f', occurredAt: NOW, code: 'usage', message: 'x', usage: { checkedAt: NOW, windows: [{ label: 'Weekly', usedPercent: 100, resetsAt }] } })
const thread = (extra: Partial<ConversationThread> = {}) => ({ id: 't', workspaceId: 'w', projectId: 'p', rootPath: '/p', provider: 'claude', nativeSessionId: 'n', title: 'T', pinned: false, status: 'failed', createdAt: 1, updatedAt: 1, generation: 1, model: 'opus', ...extra }) as ConversationThread
const pool = (strategy: AccountPoolStrategy, accounts = [null, 'acct-b', 'acct-c']) => setAccountPoolSource({ strategy: () => strategy, accounts: () => accounts })
afterEach(() => { setAccountPoolSource(null); accountUsage.clear() })

describe('the usage book', () => {
  it('keeps what a limit reports until its reset, and ignores other failures', () => {
    const book = new AccountUsageBook()
    book.record('claude', 'a', limit(90), NOW)
    expect(book.usage('claude', 'a', NOW)).toBe(95) // a rate limit is at least the hard line
    book.record('claude', 'b', usage(), NOW)
    expect(book.usage('claude', 'b', NOW)).toBe(100)
    expect(book.usage('claude', 'b', NOW + 3_600_001)).toBe(0)
    book.record('claude', 'c', { id: 'f', occurredAt: NOW, code: 'network', message: 'x' }, NOW)
    expect(book.usage('claude', 'c', NOW)).toBe(0)
  })
})

describe('strategies', () => {
  it('fillFirst keeps the order and passes over accounts at 85% and at 95%', () => {
    const book = new AccountUsageBook()
    expect(orderAccounts('fillFirst', 'claude', [null, 'b', 'c'], book, NOW)).toEqual([null, 'b', 'c'])
    book.record('claude', null, limit(95), NOW)
    expect(orderAccounts('fillFirst', 'claude', [null, 'b', 'c'], book, NOW)).toEqual(['b', 'c', null])
  })

  it('spread picks the least used and keeps a conversation where it is within 1.25 times the best', () => {
    const book = new AccountUsageBook()
    book.record('claude', 'b', limit(95), NOW)
    expect(orderAccounts('spread', 'claude', ['b', null, 'c'], book, NOW)).toEqual([null, 'c', 'b'])
    expect(pickAccount('spread', 'claude', [null, 'b', 'c'], book, NOW, 'c')).toBe('c')
    expect(pickAccount('spread', 'claude', [null, 'b', 'c'], book, NOW, 'b')).toBe(null)
    expect(pickAccount('off', 'claude', [null, 'b'], book, NOW, 'b')).toBe('b')
  })
})

describe('in failover', () => {
  const snap = (extra: Partial<ConversationThread> = {}): ThreadSnapshot => ({ thread: thread(extra), events: [{ type: 'message', id: 'turn-1', role: 'user', text: 'Fix the parser' }], turns: [{ id: 'turn-1', sequence: 1, startedAt: 1, status: 'failed' }] } as ThreadSnapshot)

  it('moves a limited conversation to another account of the same model, even without backups', () => {
    pool('fillFirst')
    accountUsage.record('claude', null, usage(), NOW)
    const plan = planFailover(snap(), usage(), NOW)!
    expect(plan.to).toEqual({ provider: 'claude', accountId: 'acct-b', model: 'opus' })
  })

  it('tries the pool before the backups, and never for a provider error', () => {
    pool('fillFirst')
    expect(planFailover(snap({ backupModels: [{ provider: 'codex', model: 'gpt-5' }] }), limit(100), NOW)!.to.accountId).toBe('acct-b')
    expect(poolCandidates(thread(), { id: 'f', occurredAt: NOW, code: 'server', message: 'x' }, NOW)).toEqual([])
    expect(planFailover(snap(), { id: 'f', occurredAt: NOW, code: 'server', message: 'x' }, NOW)).toBeNull()
  })

  it('does nothing while the pool is off or the provider has one account', () => {
    expect(planFailover(snap(), usage(), NOW)).toBeNull()
    pool('spread', [null])
    expect(planFailover(snap(), usage(), NOW)).toBeNull()
  })
})

describe('a new conversation', () => {
  it('starts on the picked account only when the person never chose one', () => {
    pool('fillFirst')
    accountUsage.record('claude', null, limit(95), NOW)
    expect(firstTurnAccount(thread(), false, NOW)).toBe('acct-b')
    expect(firstTurnAccount(thread({ accountId: null }), false, NOW)).toBeUndefined()
    expect(firstTurnAccount(thread(), true, NOW)).toBeUndefined()
    accountUsage.clear()
    expect(firstTurnAccount(thread(), false, NOW)).toBeUndefined() // the default is the pick: nothing to move
  })
})

describe('the setting', () => {
  it('is off until a known strategy is stored, and refuses anything else', async () => {
    const { openInMemoryDatabase } = await import('../../electron/main/db')
    const { readAccountPoolStrategy, writeAccountPoolStrategy } = await import('../../electron/main/services/conversation/account-pool-setting')
    const db = openInMemoryDatabase()
    try {
      expect(readAccountPoolStrategy(db)).toBe('off')
      expect(writeAccountPoolStrategy(db, 'spread')).toBe('spread')
      expect(readAccountPoolStrategy(db)).toBe('spread')
      expect(() => writeAccountPoolStrategy(db, 'roundRobin')).toThrow()
      db.prepare("UPDATE thread_settings SET value = 'weird' WHERE key = 'account_pool_strategy'").run()
      expect(readAccountPoolStrategy(db)).toBe('off')
    } finally { db.close() }
  })
})
