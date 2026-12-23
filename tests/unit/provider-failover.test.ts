import { describe, expect, it } from 'vitest'
import { applyChoice, choiceKey, FAILOVER_COOLDOWN_MS, MAX_BACKUP_MODELS, normalizeBackupModels, planFailover, retryItem, returnDue, turnActed, USAGE_RETURN_FALLBACK_MS } from '../../electron/main/services/conversation/provider-failover'
import type { ConversationThread, ThreadEvent, ThreadFailure, ThreadSnapshot } from '../../shared/types/thread'

const NOW = 1_800_000_000_000
const thread = (extra: Partial<ConversationThread> = {}): ConversationThread => ({
  id: 't', workspaceId: 'w', projectId: 'p', rootPath: '/p', provider: 'claude', nativeSessionId: 'native-1', title: 'T', pinned: false,
  status: 'failed', createdAt: 1, updatedAt: 1, generation: 1, model: 'opus', accountId: null,
  backupModels: [{ provider: 'claude', model: 'sonnet' }, { provider: 'codex', model: 'gpt-5' }], ...extra
} as ConversationThread)
const snap = (events: ThreadEvent[] = [], extra: Partial<ConversationThread> = {}): ThreadSnapshot => ({
  thread: thread(extra),
  events: [{ type: 'message', id: 'turn-1', role: 'user', text: 'Fix the parser' }, ...events],
  turns: [{ id: 'turn-1', sequence: 1, startedAt: 1, status: 'failed' }]
} as ThreadSnapshot)
const failure = (code: ThreadFailure['code'], extra: Partial<ThreadFailure> = {}): ThreadFailure => ({ id: 'f', occurredAt: NOW, code, message: 'x', ...extra })

describe('backup model list', () => {
  it('keeps known providers, bounded strings, no duplicates', () => {
    expect(normalizeBackupModels([{ provider: 'codex', model: 'gpt-5' }, { provider: 'codex', model: 'gpt-5' }, { provider: 'claude', accountId: null }]))
      .toEqual([{ provider: 'codex', model: 'gpt-5' }, { provider: 'claude', accountId: null }])
  })
  it('refuses unknown providers, injected text and long lists', () => {
    expect(() => normalizeBackupModels([{ provider: 'gemini' }])).toThrow()
    expect(() => normalizeBackupModels([{ provider: 'codex', model: 'a\nb' }])).toThrow()
    expect(() => normalizeBackupModels(Array.from({ length: MAX_BACKUP_MODELS + 1 }, (_, i) => ({ provider: 'codex', model: `m${i}` })))).toThrow()
    expect(() => normalizeBackupModels('codex')).toThrow()
  })
})

describe('whether a turn acted', () => {
  it('is false with no output and true once text, a tool or a change appears', () => {
    expect(turnActed(snap().events, 'turn-1')).toBe(false)
    expect(turnActed(snap([{ type: 'delta', id: 'd', text: 'Hel' }]).events, 'turn-1')).toBe(true)
    expect(turnActed(snap([{ type: 'tool', id: 'x', name: 'Bash', state: 'running' } as ThreadEvent]).events, 'turn-1')).toBe(true)
    expect(turnActed(snap([{ type: 'tool', id: 'x', name: 'modelSwitch', state: 'completed' } as ThreadEvent]).events, 'turn-1')).toBe(false)
  })
  it('fails closed for an unknown turn', () => { expect(turnActed(snap().events, 'other')).toBe(true) })
})

describe('failover plan', () => {
  it('moves to the first backup on a provider error before any work', () => {
    const plan = planFailover(snap(), failure('rate-limit'), NOW)!
    expect(plan.to).toEqual({ provider: 'claude', model: 'sonnet' })
    expect(plan.reason).toBe('provider-error')
    expect(plan.state.original).toMatchObject({ provider: 'claude', model: 'opus' })
    expect(plan.state.returnAt).toBe(NOW + FAILOVER_COOLDOWN_MS)
  })
  it('never retries a turn that acted, a configuration or context failure, or a thread without backups', () => {
    expect(planFailover(snap([{ type: 'delta', id: 'd', text: 'x' }]), failure('rate-limit'), NOW)).toBeNull()
    expect(planFailover(snap(), failure('configuration'), NOW)).toBeNull()
    expect(planFailover(snap(), failure('context'), NOW)).toBeNull()
    expect(planFailover(snap([], { backupModels: [] }), failure('network'), NOW)).toBeNull()
    expect(planFailover(snap(), undefined, NOW)).toBeNull()
  })
  it('runs a message at most once per choice, then gives up', () => {
    const first = planFailover(snap(), failure('server'), NOW)!
    const second = planFailover(snap([], { ...first.to, failover: first.state }), failure('server'), NOW + 1)!
    expect(second.to).toEqual({ provider: 'codex', model: 'gpt-5' })
    const third = planFailover(snap([], { provider: 'codex', model: 'gpt-5', failover: second.state }), failure('server'), NOW + 2)
    expect(third).toBeNull()
  })
  it('holds a usage limit until the reported reset', () => {
    const resetsAt = NOW + 3 * 3600_000
    const plan = planFailover(snap(), failure('usage', { usage: { checkedAt: NOW, windows: [{ label: 'Weekly', usedPercent: 100, resetsAt }] } }), NOW)!
    expect(plan.reason).toBe('usage')
    expect(plan.state.returnAt).toBe(resetsAt)
    expect(planFailover(snap(), failure('usage'), NOW)!.state.returnAt).toBe(NOW + USAGE_RETURN_FALLBACK_MS)
  })
})

describe('return and switch', () => {
  it('goes back to the original once the hold ends, and not before', () => {
    const plan = planFailover(snap(), failure('rate-limit'), NOW)!
    const moved = { ...thread({ model: 'sonnet' }), failover: plan.state }
    expect(returnDue(moved, NOW + 1)).toBeNull()
    expect(returnDue(moved, plan.state.returnAt! + 1)).toEqual(plan.state.original)
  })
  it('keeps the native session for a model change and starts a fresh one for another provider', () => {
    const same = applyChoice(snap(), { provider: 'claude', model: 'sonnet' }, NOW)
    expect(same.thread).toMatchObject({ provider: 'claude', model: 'sonnet', nativeSessionId: 'native-1' })
    const other = applyChoice(snap(), { provider: 'codex', model: 'gpt-5', reasoningEffort: 'high' }, NOW)
    expect(other.thread).toMatchObject({ provider: 'codex', model: 'gpt-5', reasoningEffort: 'high', nativeSessionId: null, accountId: null })
    expect(choiceKey({ provider: 'codex', model: 'gpt-5' })).not.toBe(choiceKey({ provider: 'claude', model: 'gpt-5' }))
  })
})

describe('the retried message (A + B)', () => {
  it('keeps an agent author, so the retry runs inside the teammate envelope; a person message stays the person', () => {
    const author = { kind: 'agent' as const, label: 'Planner', threadId: 'other' }
    const agent = retryItem({ type: 'message', id: 'm1', role: 'user', text: 'run the migration', author }, ['a1'], 5)
    expect(agent).toEqual({ id: 'failover:m1:5', text: 'run the migration', attachmentIds: ['a1'], author, createdAt: 5, state: 'queued' })
    const person = retryItem({ type: 'message', id: 'm2', role: 'user', text: 'hi' }, undefined, 5)
    expect(person).not.toHaveProperty('author')
    expect(person).not.toHaveProperty('origin') // a retry is never the window's: it can't run a desktop command
  })
})
