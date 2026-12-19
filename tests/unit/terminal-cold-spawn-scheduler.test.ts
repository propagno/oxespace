// OXE-513 · Cold-spawn scheduler: workspace bursts may have a separate bound. A free slot goes by rank (focused, visible, active workspace hidden, hidden workspace), and a started
// shell holds its slot until it printed and went quiet (or a ceiling passed).
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { createColdSpawnScheduler, WINDOWS_COLD_SPAWN, type ColdSpawnRank } from '../../src/components/Panes/coldSpawnScheduler'

interface Pane { id: string; ws: string; rank: ColdSpawnRank; output?: (data?: string) => void }

function harness(options: { concurrency?: number; activeConcurrency?: number; active?: string; backgroundConcurrency?: number; quietMs?: number } = {}) {
  let active = options.active ?? 'ws-a'
  const panes = new Map<string, Pane>()
  const started: string[] = []
  const scheduler = createColdSpawnScheduler({
    concurrency: options.concurrency ?? 2,
    activeConcurrency: options.activeConcurrency,
    minHoldMs: 800,
    quietMs: options.quietMs ?? 1_000,
    backgroundConcurrency: options.backgroundConcurrency,
    maxHoldMs: 5_000,
    subscribeOutput: (paneId, onOutput) => {
      const pane = panes.get(paneId)!
      pane.output = onOutput
      return () => { pane.output = undefined }
    }
  })
  const request = (id: string, ws: string, rank: ColdSpawnRank, run?: () => Promise<void>) => {
    const pane: Pane = { id, ws, rank }
    panes.set(id, pane)
    return scheduler.schedule({
      paneId: id,
      workspaceId: ws,
      rank: () => pane.rank,
      inActiveWorkspace: () => active === ws,
      run: run ?? (async () => { started.push(id) })
    })
  }
  return { scheduler, panes, started, request, setActive: (ws: string) => { active = ws } }
}

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe('OXE-513 · cold-spawn scheduler', () => {
  test('at most N shells of other workspaces start at once; the rest wait for one to settle', async () => {
    const h = harness({ concurrency: 2, active: 'ws-home' })
    for (const [id, ws] of [['b1', 'ws-b'], ['b2', 'ws-b'], ['c1', 'ws-c'], ['c2', 'ws-c'], ['d1', 'ws-d']] as const) h.request(id, ws, 1)
    await vi.advanceTimersByTimeAsync(0)
    expect(h.started).toEqual(['b1', 'b2'])
    expect(h.scheduler.settlingCount()).toBe(2)
    expect(h.scheduler.pendingCount()).toBe(3)

    // b1 prints its prompt at 300 ms and goes quiet: its slot frees at max(300 + 1,000, 800) = 1,300 ms, not before.
    await vi.advanceTimersByTimeAsync(300)
    h.panes.get('b1')!.output!()
    await vi.advanceTimersByTimeAsync(999)
    expect(h.started).toEqual(['b1', 'b2'])
    await vi.advanceTimersByTimeAsync(1)
    expect(h.started).toEqual(['b1', 'b2', 'c1'])

    // More output keeps the slot: b2 prints at 1,300 ms and again at 2,000 ms, quiet until 3,000 ms.
    h.panes.get('b2')!.output!()
    await vi.advanceTimersByTimeAsync(700)
    h.panes.get('b2')!.output!()
    await vi.advanceTimersByTimeAsync(999)
    expect(h.started).toEqual(['b1', 'b2', 'c1'])
    await vi.advanceTimersByTimeAsync(1)
    expect(h.started).toEqual(['b1', 'b2', 'c1', 'c2'])

    // A shell that never prints frees its slot at the 5 s ceiling (c1 started at 1,300 ms).
    expect(h.started).not.toContain('d1')
    await vi.advanceTimersByTimeAsync(1_300 + 5_000 - 3_000 - 1)
    expect(h.started).not.toContain('d1')
    await vi.advanceTimersByTimeAsync(1)
    expect(h.started).toContain('d1')
  })

  test('limits background starts to pairs on Windows and advances a newly focused workspace first', async () => {
    const h = harness(WINDOWS_COLD_SPAWN)
    h.request('one', 'old', 3)
    h.request('two', 'old', 3)
    h.request('three', 'old', 3)
    h.request('focused', 'ws-a', 0)
    await vi.advanceTimersByTimeAsync(0)
    expect(h.started).toEqual(['one', 'two'])
    h.panes.get('one')!.output!('ready')
    await vi.advanceTimersByTimeAsync(799)
    expect(h.started).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(h.started).toEqual(['one', 'two', 'focused'])
    await vi.advanceTimersByTimeAsync(5_000)
    expect(h.started.at(-1)).toBe('three')
  })

  test('bounds a Windows workspace burst and gives the next slot to the focused pane', async () => {
    const h = harness(WINDOWS_COLD_SPAWN)
    for (let i = 0; i < 11; i++) h.request('p' + i, 'ws-a', 1)
    h.request('focused', 'ws-a', 0)
    await vi.advanceTimersByTimeAsync(0)
    expect(h.started).toEqual(['p0', 'p1', 'p2', 'p3'])
    h.panes.get('p0')!.output!('ready')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(h.started.at(-1)).toBe('focused')
    expect(h.scheduler.settlingCount()).toBe(4)
    await vi.advanceTimersByTimeAsync(16_000)
    expect(new Set(h.started).size).toBe(12)
    expect(h.scheduler.settlingCount()).toBe(0)
  })

  test("the active workspace's own shells never wait for each other", async () => {
    const h = harness({ concurrency: 2, active: 'ws-home' })
    // Boot: the active workspace's 4 panes, two of them hidden behind a maximized pane, all start at once.
    h.request('h1', 'ws-home', 0)
    h.request('h2', 'ws-home', 1)
    h.request('h3', 'ws-home', 2)
    h.request('h4', 'ws-home', 2)
    await vi.advanceTimersByTimeAsync(0)
    expect(h.started).toEqual(['h1', 'h2', 'h3', 'h4'])
    expect(h.scheduler.settlingCount()).toBe(4)

    // A hidden workspace's pane waits until nothing else is coming up, even while the home shells settle.
    h.request('x1', 'ws-x', 3)
    await vi.advanceTimersByTimeAsync(0)
    expect(h.started).not.toContain('x1')
    for (const id of ['h1', 'h2', 'h3']) h.panes.get(id)!.output!('PS C:\\repo> ')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(h.scheduler.settlingCount()).toBe(1)
    expect(h.started).not.toContain('x1')
    h.panes.get('h4')!.output!('PS C:\\repo> ')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(h.started).toContain('x1')
    expect(h.scheduler.settlingCount()).toBe(1)

    // Once a shell of another workspace is settling, a newly active workspace waits for a free slot instead.
    const g = harness({ concurrency: 2, active: 'ws-b' })
    g.request('b1', 'ws-b', 1); g.request('b2', 'ws-b', 1)
    g.setActive('ws-c')
    g.request('c1', 'ws-c', 1)
    await vi.advanceTimersByTimeAsync(0)
    expect(g.started).toEqual(['b1', 'b2'])
    g.panes.get('b1')!.output!()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(g.started).toEqual(['b1', 'b2', 'c1'])
  })

  test('a free slot goes to the focused pane, then visible, then hidden workspaces; a pane that becomes visible jumps the queue', async () => {
    const h = harness({ concurrency: 1, active: 'ws-home' })
    h.request('busy', 'ws-z', 3)
    h.request('hidden-old', 'ws-y', 3)
    h.request('home-hidden', 'ws-home', 2)
    h.request('visible', 'ws-v', 1)
    h.request('focused', 'ws-f', 0)
    await vi.advanceTimersByTimeAsync(0)
    expect(h.started).toEqual(['busy'])
    const settle = async (id: string): Promise<void> => { h.panes.get(id)!.output!(); await vi.advanceTimersByTimeAsync(1_000) }
    await settle('busy')
    expect(h.started.at(-1)).toBe('focused')
    await settle('focused')
    expect(h.started.at(-1)).toBe('visible')
    await settle('visible')
    expect(h.started.at(-1)).toBe('home-hidden')

    // hidden-old waits; a later hidden request becomes visible (its workspace was switched to) and goes first.
    h.request('hidden-new', 'ws-n', 3)
    h.panes.get('hidden-new')!.rank = 1
    h.scheduler.pump()
    await settle('home-hidden')
    expect(h.started.at(-1)).toBe('hidden-new')
    await settle('hidden-new')
    expect(h.started.at(-1)).toBe('hidden-old')

    // While only the active workspace's shells settle, its next pane starts at once and another workspace's waits.
    const g = harness({ concurrency: 1, active: 'ws-a' })
    g.request('a1', 'ws-a', 1)
    g.request('b1', 'ws-b', 3)
    await vi.advanceTimersByTimeAsync(0)
    g.request('a2', 'ws-a', 1)
    await vi.advanceTimersByTimeAsync(0)
    expect(g.started).toEqual(['a1', 'a2'])
    expect(g.started).not.toContain('b1')
  })

  test("a hidden workspace's shell starts only when nothing else is coming up; ConPTY's escape-only output does not settle a shell", async () => {
    const h = harness({ concurrency: 2, active: 'ws-home' })
    h.request('v1', 'ws-v', 1)
    h.request('bg1', 'ws-x', 3)
    h.request('bg2', 'ws-y', 3)
    await vi.advanceTimersByTimeAsync(0)
    expect(h.started).toEqual(['v1'])
    // ConPTY's opening clear, mode switches and an OSC title are not the shell's prompt: the slot stays held.
    h.panes.get('v1')!.output!('\x1b[2J\x1b[m\x1b[H\x1b[?25l\x1b]0;C:\\Windows\\powershell.exe\x07\x1b[?25h\r\n')
    await vi.advanceTimersByTimeAsync(3_000)
    expect(h.started).toEqual(['v1'])
    // The prompt is: quiet 1 s after it (before the 5 s ceiling), the slot frees and one background shell comes up, not two.
    h.panes.get('v1')!.output!('\x1b[?25lPS C:\\repo> \x1b[?25h')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(h.started).toEqual(['v1', 'bg1'])
    // A visible pane still finds the second slot while the background shell comes up.
    h.request('v2', 'ws-w', 1)
    await vi.advanceTimersByTimeAsync(0)
    expect(h.started).toEqual(['v1', 'bg1', 'v2'])
    expect(h.scheduler.pendingCount()).toBe(1)
  })

  test('a cancelled request never starts and a failed start frees its slot', async () => {
    const h = harness({ concurrency: 1, active: 'ws-home' })
    const failing = h.request('fail', 'ws-a', 3, async () => { throw new Error('spawn failed') })
    const failed = expect(failing.done).rejects.toThrow('spawn failed')
    const queued = h.request('gone', 'ws-b', 3)
    const next = h.request('next', 'ws-c', 3)
    queued.cancel()
    await expect(queued.done).resolves.toEqual({ cancelled: true })
    await failed
    await vi.advanceTimersByTimeAsync(0)
    expect(h.started).toEqual(['next'])
    await expect(next.done).resolves.toEqual({ cancelled: false, value: undefined })

    // A started pane that unmounts frees its slot at once.
    const after = h.request('after', 'ws-d', 3)
    await vi.advanceTimersByTimeAsync(0)
    expect(h.started).toEqual(['next'])
    next.cancel()
    await vi.advanceTimersByTimeAsync(0)
    expect(h.started).toEqual(['next', 'after'])
    after.cancel()
    expect(h.scheduler.settlingCount()).toBe(0)
    expect(h.scheduler.pendingCount()).toBe(0)
  })
})
