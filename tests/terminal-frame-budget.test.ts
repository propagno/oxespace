// OXE-499 · The frame budget shared by the terminal write schedulers (lever F): more than one slice per frame for a
// pane printing alone, one slice per frame each for many, and the panes without focus waiting while the user types.
import { describe, expect, test } from 'vitest'
import { createTerminalFrameBudget, frameBudgetWriter, type TerminalFrameBudget } from '../src/components/Terminal/terminalFrameBudget'
import { createTerminalWriteScheduler, MAX_BYTES_PER_FRAME } from '../src/components/Terminal/terminalWriteScheduler'
import { terminalFrameBudgetOn, terminalLevers } from '../shared/terminal-levers'

const KIB = 1024
/** A fake xterm parsing 64 KiB per millisecond on a fake clock: its callback runs in the task that parsed the slice. */
const PARSE_CHARS_PER_MS = 64 * KIB

function harness(options: { inputPending?: () => boolean } = {}) {
  let clock = 0
  const budget = createTerminalFrameBudget({ now: () => clock, inputPending: options.inputPending ?? (() => false), listenInput: () => () => undefined })
  const frames: Array<(timestamp: number) => void> = []
  const panes: Array<{ written: string[]; slicesByFrame: number[]; focused: boolean; scheduler: ReturnType<typeof createTerminalWriteScheduler> }> = []
  let frame = 0
  const addPane = (withBudget: boolean, focused = false) => {
    const pane = { written: [] as string[], slicesByFrame: [] as number[], focused, scheduler: null as unknown as ReturnType<typeof createTerminalWriteScheduler> }
    pane.scheduler = createTerminalWriteScheduler({
      immediateBytes: 0,
      maxBufferedBytes: Number.POSITIVE_INFINITY,
      budget: withBudget ? budget.register({ focused: () => pane.focused }) : undefined,
      write: (chunk, done) => {
        clock += chunk.length / PARSE_CHARS_PER_MS
        pane.written.push(chunk)
        pane.slicesByFrame[frame] = (pane.slicesByFrame[frame] ?? 0) + chunk.length
        done()
      },
      scheduleFrame: (cb) => { frames.push(cb as (timestamp: number) => void); return frames.length },
      cancelFrame: () => undefined
    })
    panes.push(pane)
    return pane
  }
  /** One animation frame: every callback queued before it gets the same timestamp, as in the browser. */
  const runFrame = () => {
    frame++
    clock = Math.max(clock, frame * 16)
    const timestamp = clock
    const due = frames.splice(0)
    for (const cb of due) cb(timestamp)
  }
  return { budget, addPane, runFrame, advance: (ms: number) => { clock += ms }, frameIndex: () => frame }
}

const output = (size: number, tag: string): string[] => {
  const chunks: string[] = []
  for (let at = 0, n = 0; at < size; at += 32 * KIB, n++) chunks.push(`${tag}${n}:`.padEnd(32 * KIB, tag))
  return chunks
}

describe('OXE-499 · one frame budget for every terminal', () => {
  test('one terminal alone writes more than 64 KiB in a frame when the parse is fast', () => {
    const h = harness()
    const alone = h.addPane(true)
    const before = h.addPane(false)
    for (const chunk of output(1024 * KIB, 'a')) alone.scheduler.enqueue(chunk)
    for (const chunk of output(1024 * KIB, 'b')) before.scheduler.enqueue(chunk)
    h.runFrame()
    // Without the budget: one slice per frame, the 3.75 MiB/s ceiling at 60 frames per second.
    expect(before.slicesByFrame[1]).toBe(MAX_BYTES_PER_FRAME)
    // With it: slices go on in the same frame while it is younger than 12 ms (1 ms of parse each here).
    expect(alone.slicesByFrame[1]).toBeGreaterThan(4 * MAX_BYTES_PER_FRAME)
    expect(alone.slicesByFrame[1]).toBeLessThan(1024 * KIB)
    while (alone.scheduler.pendingLength() > 0) h.runFrame()
    expect(alone.written.join('')).toBe(output(1024 * KIB, 'a').join(''))
  })

  test('eight terminals each write one slice per frame, none is left without one', () => {
    const h = harness()
    const panes = Array.from({ length: 8 }, () => h.addPane(true))
    panes.forEach((pane, i) => { for (const chunk of output(512 * KIB, String.fromCharCode(97 + i))) pane.scheduler.enqueue(chunk) })
    expect(h.budget.waitingCount()).toBe(8)
    h.runFrame()
    // The frame holds 8 slices of at most 64 KiB, not 8 runs of continuation.
    for (const pane of panes) expect(pane.slicesByFrame[1]).toBe(MAX_BYTES_PER_FRAME)
    while (panes.some(pane => pane.scheduler.pendingLength() > 0)) h.runFrame()
    panes.forEach((pane, i) => expect(pane.written.join('')).toBe(output(512 * KIB, String.fromCharCode(97 + i)).join('')))
    expect(h.budget.waitingCount()).toBe(0)
  })

  test('pending input stops the continuation in the frame', () => {
    let pendingInput = false
    const h = harness({ inputPending: () => pendingInput })
    const pane = h.addPane(true)
    for (const chunk of output(1024 * KIB, 'p')) pane.scheduler.enqueue(chunk)
    pendingInput = true
    h.runFrame()
    expect(pane.slicesByFrame[1]).toBe(MAX_BYTES_PER_FRAME)
    pendingInput = false
    h.runFrame()
    expect(pane.slicesByFrame[2]).toBeGreaterThan(MAX_BYTES_PER_FRAME)
  })

  test('while the user types, a pane without focus waits and the focused pane does not', () => {
    const h = harness()
    const focused = h.addPane(true, true)
    const busy = h.addPane(true)
    for (const chunk of output(1024 * KIB, 'f')) focused.scheduler.enqueue(chunk)
    for (const chunk of output(1024 * KIB, 'u')) busy.scheduler.enqueue(chunk)
    h.budget.noteInput()
    h.runFrame()
    // Focused: a full slice; no continuation for anyone while the input is fresh.
    expect(focused.slicesByFrame[1]).toBe(MAX_BYTES_PER_FRAME)
    // Without focus: at most 8 KiB, then nothing until 100 ms have passed.
    expect(busy.slicesByFrame[1]).toBe(8 * KIB)
    h.budget.noteInput()
    h.runFrame()
    h.budget.noteInput()
    h.runFrame()
    expect(busy.slicesByFrame[2] ?? 0).toBe(0)
    expect(busy.slicesByFrame[3] ?? 0).toBe(0)
    expect(focused.slicesByFrame[2]).toBe(MAX_BYTES_PER_FRAME)
    // 150 ms after the last key, both are back to the normal frame (two waiting: continuation allowed again).
    h.advance(200)
    h.runFrame()
    expect(h.budget.interactive()).toBe(false)
    expect(busy.slicesByFrame[h.frameIndex()]).toBeGreaterThan(0)
    while (busy.scheduler.pendingLength() > 0 || focused.scheduler.pendingLength() > 0) h.runFrame()
    expect(busy.written.join('')).toBe(output(1024 * KIB, 'u').join(''))
    expect(focused.written.join('')).toBe(output(1024 * KIB, 'f').join(''))
  })

  test('with the budget, xterm gets exactly the same characters, so the ACKs count all of them', () => {
    const inputs = ['tiny', ...output(300 * KIB, 'x'), '\x1b[31mred\x1b[0m', ...output(70 * KIB, 'y')]
    const run = (withBudget: boolean): string[] => {
      const h = harness()
      const pane = h.addPane(withBudget)
      for (const chunk of inputs) pane.scheduler.enqueue(chunk)
      h.budget.noteInput()
      while (pane.scheduler.pendingLength() > 0) { h.runFrame(); h.advance(40) }
      return pane.written
    }
    const withBudget = run(true)
    expect(withBudget.join('')).toBe(run(false).join(''))
    expect(withBudget.reduce((sum, chunk) => sum + chunk.length, 0)).toBe(inputs.join('').length)
  })

  test('lever F is on by default and off when OXESPACE_TERM_LEVERS names a list without it', () => {
    expect(terminalFrameBudgetOn(undefined)).toBe(true)
    expect(terminalFrameBudgetOn('')).toBe(true)
    expect(terminalFrameBudgetOn('H,Q,F')).toBe(true)
    expect(terminalFrameBudgetOn('H,Q')).toBe(false)
    expect(terminalFrameBudgetOn('none')).toBe(false)
    // The OXE-411 levers read as before.
    expect([...terminalLevers('H,Q,F')].sort()).toEqual(['H', 'Q'])
    const budget: TerminalFrameBudget = createTerminalFrameBudget({ listenInput: () => () => undefined })
    expect(frameBudgetWriter('H,Q', () => false, budget)).toBeUndefined()
    const writer = frameBudgetWriter(undefined, () => false, budget)
    expect(writer).toBeDefined()
    writer?.setWaiting(true)
    expect(budget.waitingCount()).toBe(1)
    writer?.dispose()
    expect(budget.waitingCount()).toBe(0)
  })
})
