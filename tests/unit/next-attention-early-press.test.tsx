// @vitest-environment jsdom
// 1.6.16 hotfix: Ctrl+Shift+U pressed before the lazy NextAttentionHost loads is kept and answered when it mounts
// (PM-02·10 failed in CI when the press landed before the host's chunk).
import { afterEach, describe, expect, it, vi } from 'vitest'
import { listenNextAttention, NEXT_ATTENTION_EVENT, requestNextAttention } from '../../src/app/nextAttentionRequest'

describe('next attention before its host listens', () => {
  const stops: Array<() => void> = []
  afterEach(() => { while (stops.length) stops.pop()!() })

  it('keeps one early press and delivers it once when the host subscribes', () => {
    requestNextAttention()
    requestNextAttention()
    const handler = vi.fn()
    stops.push(listenNextAttention(handler))
    expect(handler).toHaveBeenCalledTimes(1)
    requestNextAttention()
    expect(handler).toHaveBeenCalledTimes(2)
  })

  it('a host that listens gets presses and palette events right away, with nothing left over', () => {
    const handler = vi.fn()
    stops.push(listenNextAttention(handler))
    window.dispatchEvent(new CustomEvent(NEXT_ATTENTION_EVENT))
    expect(handler).toHaveBeenCalledTimes(1)
    stops.pop()!()
    const next = vi.fn()
    stops.push(listenNextAttention(next))
    expect(next).not.toHaveBeenCalled()
  })
})
