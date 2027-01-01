import { describe, expect, it } from 'vitest'
import { buildAgentContext } from '../../electron/main/services/conversation/agent-context'
import type { ThreadEvent } from '../../shared/types/thread'

const choice = { provider: 'codex', accountRef: 'hidden-account', profileId: 'hidden-profile' } as const
const message = (id: string, text: string, role: 'user' | 'assistant' = 'user') => ({ type: 'message' as const, id, text, role })

describe('Agent continuation context', () => {
  it('keeps ordered public messages, collapses replay and redacts before selecting excerpts', () => {
    const events: ThreadEvent[] = [
      { ...message('u', 'Decision: password=hunter2'), brief: 'private', context: [{ path: 'private', bytes: 42 }] },
      { type: 'tool', id: 't', name: 'private', state: 'failed', output: 'private', detail: 'private' },
      { type: 'reasoning', id: 'r', text: 'private', startedAt: 1 },
      { type: 'delta', id: 'd', text: 'private' },
      { type: 'session', nativeSessionId: 'private' },
      { type: 'completed', status: 'failed', error: 'private' },
      { ...message('i', 'private', 'assistant'), phase: 'intermediate' },
      { ...message('p', 'private'), author: { kind: 'agent', label: 'bot' } },
      { ...message('s', 'private'), author: { kind: 'system', source: 'delegation' } },
      message('a', 'obsolete', 'assistant'),
      message('a', 'Agreed. Bearer examplecredential', 'assistant'),
      { type: 'completed', status: 'interrupted' }
    ]
    const context = buildAgentContext(events, choice)
    expect(context.sourceIds).toEqual(['u', 'a'])
    expect(context.text).toContain('Decision')
    expect(context.text).toContain('Agreed')
    expect(context.text).not.toMatch(/hunter2|private|hidden|examplecredential|obsolete/)
    expect(context.truncated).toBe(false)
    expect(buildAgentContext([], choice)).toEqual({ text: '', sourceIds: [], truncated: false })
  })

  it('bounds event access while preserving old decisions and the latest public reply', () => {
    let visits = 0
    const events = new Proxy(new Array<ThreadEvent>(100_000).fill(message('other', 'noise')), {
      get(target, key, receiver) {
        if (typeof key === 'string' && /^\d+$/.test(key)) {
          visits++
          if (key === '3') return message('early', 'Decisão: manter a janela de 35 segundos')
          if (key === '99999') return message('last', 'latest reply', 'assistant')
          return message(key, 'x'.repeat(4_096))
        }
        return Reflect.get(target, key, receiver)
      }
    })
    const context = buildAgentContext(events, choice)
    expect(visits).toBeLessThanOrEqual(4_096)
    expect(context.truncated).toBe(true)
    expect(context.text.length).toBeLessThanOrEqual(6_000)
    expect(context.sourceIds).toContain('early')
    expect(context.sourceIds.at(-1)).toBe('last')
    expect(context.text).toContain('35 segundos')
    expect(context.text).toContain('latest reply')
  })

  it('uses the destination model and only a matching provider window, counting escaped output', () => {
    const events: ThreadEvent[] = Array.from({ length: 100 }, (_, i) => message(String(i), '"'.repeat(2_000)))
    const size = (model: string) => buildAgentContext(events, { ...choice, provider: 'claude', model }).text.length
    expect(size('unknown')).toBeLessThanOrEqual(6_000)
    expect(size('claude-haiku-4')).toBeGreaterThan(size('unknown'))
    expect(size('claude-sonnet-4-6')).toBeGreaterThan(size('claude-haiku-4'))
    expect(size('claude-sonnet-4-6')).toBeLessThanOrEqual(18_000)
    const report = { source: 'claude-control' as const, model: 'claude-sonnet-4-6', windowTokens: 64_000,
      usedTokens: 1, capturedAt: 1, categories: [], percentage: 0 }
    events.push({ type: 'context-usage', report })
    expect(size(report.model)).toBeLessThanOrEqual(3_200)
    expect(size('claude-haiku-4')).toBeGreaterThan(6_000)
    expect(buildAgentContext(events, { ...choice, model: report.model }).text.length).toBeGreaterThan(3_200)
  })
})
