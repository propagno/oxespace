import { describe, expect, it, vi } from 'vitest'
import { attachThreadHttpAudit } from '../../electron/main/services/conversation/thread-http-audit'
import type { ConversationThread, ThreadEvent } from '../../shared/types/thread'

function fixture(count: number) {
  const thread = { id: 'large', workspaceId: 'ws', provider: 'codex' } as ConversationThread
  const events: ThreadEvent[] = Array.from({ length: count }, (_, i) => ({
    type: 'tool', id: String(i), name: 'commandExecution', detail: 'echo ok', state: 'completed'
  }))
  let notify!: (id: string) => void
  const calls: string[] = []
  const stop = attachThreadHttpAudit({
    subscribe: (_, cb) => { notify = cb; return () => {} },
    readBackgroundSource: () => ({ thread, events })
  }, { ingest: input => { calls.push(String((input.record as { tool_use_id: string }).tool_use_id)); return 1 } })
  return { calls, events, stop, emit: () => notify(thread.id) }
}

describe('HTTP audit on long live conversations', () => {
  it('yields on initial backfill, prioritizes live calls, and cancels the outstanding work on shutdown', () => {
    vi.useFakeTimers()
    const f = fixture(600)
    try {
      f.emit()
      expect(f.calls).toHaveLength(0)
      f.events.push({ type: 'tool', id: 'live', name: 'WebFetch', detail: 'https://example.org', state: 'completed' })
      f.emit()
      expect(f.calls).toEqual(['live'])
      vi.advanceTimersToNextTimer()
      expect(f.calls.length).toBeGreaterThan(1)
      expect(f.calls.length).toBeLessThanOrEqual(33)
      f.stop()
      const stoppedAt = f.calls.length
      vi.runAllTimers()
      expect(f.calls).toHaveLength(stoppedAt)
    } finally {
      vi.useRealTimers()
    }
  })

  it('joins a delayed separate result, deduplicates replay and handles a rewind', () => {
    const f = fixture(0)
    f.events.push({ type: 'tool', id: 'fetch', name: 'WebFetch', detail: 'https://example.org', state: 'running' })
    f.emit()
    f.events.push({ type: 'tool', id: 'fetch', name: 'Tool result', state: 'completed', detail: '' })
    f.emit()
    f.events.push({ type: 'tool', id: 'fetch', name: 'WebFetch', state: 'completed', detail: 'https://example.org' })
    f.emit()
    f.events.splice(0, 3, { type: 'tool', id: 'new', name: 'WebFetch', state: 'failed', detail: 'https://example.org/other' })
    f.emit()
    expect(f.calls).toEqual(['fetch', 'new'])
    f.stop()
  })

  it('does not re-ingest the history on a command output update beyond the old cache limit', () => {
    vi.useFakeTimers()
    const f = fixture(8854)
    try {
      f.emit()
      vi.runAllTimers()
      expect(f.calls).toHaveLength(8854)
      f.events.push({ type: 'tool', id: 'live', name: 'commandExecution', detail: 'curl https://example.org', state: 'running' })
      f.emit()
      vi.runAllTimers()
      expect(f.calls).toHaveLength(8854)
      f.events.push({ type: 'message', id: 'm', role: 'assistant', text: 'ok' })
      f.emit()
      f.events[8854] = { type: 'tool', id: 'live', name: 'commandExecution', detail: 'curl https://example.org', state: 'failed' }
      f.emit()
      f.emit()
      vi.runAllTimers()
      expect(f.calls).toHaveLength(8855)
      expect(f.calls.at(-1)).toBe('live')
    } finally {
      f.stop()
      vi.useRealTimers()
    }
  })
})
