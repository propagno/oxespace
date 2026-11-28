// OXE-499 · The frame budget shared by the terminal write schedulers (lever F): more than one slice per frame for a
// pane printing alone, one slice per frame each for many, and the panes without focus waiting while the user types.
import { describe, expect, test } from 'vitest'
import { createTerminalFrameBudget, frameBudgetWriter, type TerminalFrameBudget } from '../src/components/Terminal/terminalFrameBudget'
import { createTerminalWriteScheduler, MAX_BYTES_PER_FRAME } from '../src/components/Terminal/terminalWriteScheduler'
import { terminalAckAheadOn, terminalFrameBudgetOn, terminalLevers } from '../shared/terminal-levers'
import { createTerminalAckAhead } from '../src/components/Terminal/terminalAckAhead'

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
  test('um terminal sozinho escreve mais de 64 KiB por quadro quando o parse é rápido', () => {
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

  test('oito terminais dividem um orçamento por quadro', () => {
    const h = harness()
    const panes = Array.from({ length: 8 }, () => h.addPane(true))
    panes.forEach((pane, i) => { for (const chunk of output(512 * KIB, String.fromCharCode(97 + i))) pane.scheduler.enqueue(chunk) })
    expect(h.budget.waitingCount()).toBe(8)
    h.runFrame()
    // Eight terminals each write one slice of at most 64 KiB in the frame, none continues and none is left without one.
    for (const pane of panes) expect(pane.slicesByFrame[1]).toBe(MAX_BYTES_PER_FRAME)
    while (panes.some(pane => pane.scheduler.pendingLength() > 0)) h.runFrame()
    panes.forEach((pane, i) => expect(pane.written.join('')).toBe(output(512 * KIB, String.fromCharCode(97 + i)).join('')))
    expect(h.budget.waitingCount()).toBe(0)
  })

  test('entrada pendente interrompe a continuação no quadro', () => {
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

  test('while the user types, panes without focus wait when more than two are busy, the focused pane does not', () => {
    const h = harness()
    const focused = h.addPane(true, true)
    const busy = [h.addPane(true), h.addPane(true)]
    for (const chunk of output(1024 * KIB, 'f')) focused.scheduler.enqueue(chunk)
    busy.forEach((pane, i) => { for (const chunk of output(1024 * KIB, String(i))) pane.scheduler.enqueue(chunk) })
    h.budget.noteInput()
    h.runFrame()
    // Focused: a full slice (three waiting: no continuation for anyone).
    expect(focused.slicesByFrame[1]).toBe(MAX_BYTES_PER_FRAME)
    // Without focus: at most 8 KiB, then nothing until 100 ms have passed.
    for (const pane of busy) expect(pane.slicesByFrame[1]).toBe(8 * KIB)
    h.budget.noteInput()
    h.runFrame()
    h.budget.noteInput()
    h.runFrame()
    for (const pane of busy) {
      expect(pane.slicesByFrame[2] ?? 0).toBe(0)
      expect(pane.slicesByFrame[3] ?? 0).toBe(0)
    }
    expect(focused.slicesByFrame[2]).toBe(MAX_BYTES_PER_FRAME)
    // 150 ms after the last key, every pane is back to its full slice.
    h.advance(200)
    h.runFrame()
    expect(h.budget.interactive()).toBe(false)
    for (const pane of busy) expect(pane.slicesByFrame[h.frameIndex()]).toBe(MAX_BYTES_PER_FRAME)
    while ([focused, ...busy].some(pane => pane.scheduler.pendingLength() > 0)) h.runFrame()
    busy.forEach((pane, i) => expect(pane.written.join('')).toBe(output(1024 * KIB, String(i)).join('')))
    expect(focused.written.join('')).toBe(output(1024 * KIB, 'f').join(''))
  })

  test('panes that printed a moment ago still count as busy, so the one with output waiting is held while the user types', () => {
    const h = harness()
    const [a, b, c] = [h.addPane(true), h.addPane(true), h.addPane(true)]
    for (const pane of [a, b, c]) pane.scheduler.enqueue('p'.repeat(8 * KIB))
    h.runFrame()
    // Everything written: nothing is waiting, but all three printed in this frame.
    expect(h.budget.waitingCount()).toBe(0)
    expect(h.budget.busyCount()).toBe(3)
    h.budget.noteInput()
    a.scheduler.enqueue('q'.repeat(64 * KIB))
    h.runFrame()
    expect(a.slicesByFrame[2] ?? 0).toBe(0)
    // 250 ms later the other two are idle: the pane is alone again and writes in full.
    h.advance(300)
    expect(h.budget.busyCount()).toBe(1)
    h.runFrame()
    expect(a.written.join('')).toBe('p'.repeat(8 * KIB) + 'q'.repeat(64 * KIB))
  })

  test('one busy pane without focus is not held while the user types elsewhere', () => {
    const h = harness()
    const typing = h.addPane(true, true)
    const busy = h.addPane(true)
    for (const chunk of output(1024 * KIB, 'b')) busy.scheduler.enqueue(chunk)
    h.budget.noteInput()
    h.runFrame()
    // Alone with output waiting: it keeps the throughput path, continuation included.
    expect(busy.slicesByFrame[1]).toBeGreaterThan(MAX_BYTES_PER_FRAME)
    expect(typing.written).toEqual([])
  })

  test('o orçamento escreve exatamente a mesma saída', () => {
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

  test('saída que chega com o quadro aberto é escrita no mesmo quadro', () => {
    const h = harness()
    const pane = h.addPane(true)
    pane.scheduler.enqueue('x'.repeat(64 * KIB))
    h.runFrame()
    expect(pane.scheduler.pendingLength()).toBe(0)
    // The PTY answered the ACK within the frame: written now, not one frame later.
    pane.scheduler.enqueue('y'.repeat(64 * KIB))
    expect(pane.slicesByFrame[1]).toBe(128 * KIB)
    // Once the frame is past 12 ms, output waits for the next frame as before.
    h.advance(20)
    pane.scheduler.enqueue('z'.repeat(64 * KIB))
    expect(pane.slicesByFrame[1]).toBe(128 * KIB)
    h.runFrame()
    expect(pane.slicesByFrame[2]).toBe(64 * KIB)
    expect(pane.written.join('')).toBe('x'.repeat(64 * KIB) + 'y'.repeat(64 * KIB) + 'z'.repeat(64 * KIB))
  })

  test('lever A acknowledges output on arrival up to its window and the rest after parse, never less than parsed', () => {
    const acks: number[] = []
    const ahead = createTerminalAckAhead({ record: (chars) => acks.push(chars) }, 100)
    ahead.queued(60)
    ahead.queued(80)
    // 100 on arrival, 40 waiting for xterm.
    expect(acks.reduce((a, b) => a + b, 0)).toBe(100)
    ahead.written(70)
    // The oldest 70 were among the 100 acknowledged: the window moves on to the 40 still waiting.
    expect(acks.reduce((a, b) => a + b, 0)).toBe(140)
    ahead.written(70)
    expect(acks.reduce((a, b) => a + b, 0)).toBe(140)
    expect(ahead.ahead()).toBe(0)
    // Window 0 (lever A off): exactly the ACK on parse.
    const onParse: number[] = []
    const off = createTerminalAckAhead({ record: (chars) => onParse.push(chars) }, 0)
    off.queued(500)
    expect(onParse).toEqual([])
    off.written(500)
    expect(onParse).toEqual([500])
    expect(terminalAckAheadOn(undefined)).toBe(false)
    expect(terminalAckAheadOn('H,Q,F')).toBe(false)
    expect(terminalAckAheadOn('H,Q,F,A')).toBe(true)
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
