// @vitest-environment jsdom
import { afterEach, describe, expect, test, vi } from 'vitest'
import { isCodeViewShown } from '../../src/components/Terminal/terminalVisibility'
import { createWarmWebglPool, scheduleReleaseOutsideCode } from '../../src/components/Terminal/webglPool'

/**
 * OXE-494 · The warm WebGL pool (OXE-451) covers switches inside OxeCode only. Leaving OxeCode releases every hidden
 * warm pane, so the memory-footprint contract (hidden terminals hold no WebGL context) holds again.
 */
describe('OXE-494 · leaving OxeCode gives the warm WebGL contexts back', () => {
  afterEach(() => { document.body.innerHTML = '' })

  test('evictAllHidden releases every hidden warm pane, keeps visible ones, and cancels their idle timers', () => {
    vi.useFakeTimers()
    try {
      const evicted: string[] = []
      const pool = createWarmWebglPool({ maxWarm: 8, idleMs: 60_000 })
      for (const id of ['a', 'b', 'c']) pool.touchVisible(id, () => evicted.push(id))
      pool.markHidden('a', () => evicted.push('a'))
      pool.markHidden('b', () => evicted.push('b'))

      expect(pool.evictAllHidden()).toBe(2)
      expect(evicted).toEqual(['a', 'b'])
      expect(pool.has('a')).toBe(false)
      expect(pool.has('b')).toBe(false)
      expect(pool.has('c')).toBe(true)

      // The idle timers of the evicted panes were cancelled: nothing is evicted twice later.
      vi.advanceTimersByTime(120_000)
      expect(evicted).toEqual(['a', 'b'])
      expect(pool.evictAllHidden()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  test('the release after leaving OxeCode waits for idle, runs once, and is skipped if the user came back', () => {
    const idle: Array<() => void> = []
    const requestIdle = (fn: () => void) => { idle.push(fn); return () => undefined }
    const evicted: string[] = []
    const pool = createWarmWebglPool({ maxWarm: 8, idleMs: 60_000 })
    for (const id of ['a', 'b']) { pool.touchVisible(id, () => evicted.push(id)); pool.markHidden(id, () => evicted.push(id)) }

    let codeShown = false
    scheduleReleaseOutsideCode(pool, () => codeShown, { requestIdle })
    scheduleReleaseOutsideCode(pool, () => codeShown, { requestIdle })
    // Nothing is released inside the switch itself, and one switch schedules one release.
    expect(evicted).toEqual([])
    expect(idle).toHaveLength(1)
    idle.shift()!()
    expect(evicted).toEqual(['a', 'b'])

    // Back in OxeCode before the renderer went idle: the warm panes stay warm.
    pool.touchVisible('c', () => evicted.push('c'))
    pool.markHidden('c', () => evicted.push('c'))
    scheduleReleaseOutsideCode(pool, () => codeShown, { requestIdle })
    codeShown = true
    idle.shift()!()
    expect(evicted).toEqual(['a', 'b'])
    expect(pool.has('c')).toBe(true)
  })

  test('isCodeViewShown is true while a workspace host is shown and false when every host is hidden', () => {
    expect(isCodeViewShown()).toBe(false)

    const active = document.body.appendChild(document.createElement('div'))
    active.className = 'workspace-host'
    const other = document.body.appendChild(document.createElement('div'))
    other.className = 'workspace-host workspace-host-hidden'
    // Inside OxeCode: a workspace switch hides one host and shows another.
    expect(isCodeViewShown()).toBe(true)

    // OxeChat (or any other view): App marks every workspace host hidden.
    active.classList.add('workspace-host-hidden')
    expect(isCodeViewShown()).toBe(false)
  })
})
