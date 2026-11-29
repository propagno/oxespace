// OXE-510: the first conversation opened in a session must not wait for the render worker to boot. Before the fix its
// answers stayed plain until the worker's module had loaded (110–125 ms on CI) and then reformatted one reply at a
// time, while the person was already reading and clicking (/resume, open the resumed conversation: 74 → 140 ms on
// Windows against v1.6.2). The worker is a stub here (tests/oxe160/oxe125/render-worker-stub.ts) and the frames are
// run by hand, so "one frame later" is exact.
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '../../src/i18n'
import { ThreadMarkdown } from '../../src/components/Threads/ThreadMarkdown'
import {
  BOOT_SYNC_BUDGET,
  WARM_START_DELAY_MS,
  getCachedThreadTree,
  requestThreadTree,
  resetThreadRenderClientForTest,
  warmThreadRenderWorker
} from '../../src/components/Threads/threadRenderClient'
import { parseThreadMarkdown } from '../../src/components/Threads/threadRenderCore'
import { installStubWorker, renderWorker, StubWorker } from '../oxe160/oxe125/render-worker-stub'
import { ThreadGrid } from '../../src/components/Threads/ThreadGrid'
import { useThreadStore } from '../../src/store/thread.store'

// The grid's conversations are not under test here: ThreadView stands in as an empty cell.
vi.mock('../../src/components/Threads/ThreadView', () => ({ ThreadView: () => <div data-testid="thread-view" /> }))

/** A settled answer with a table, highlighted code and a diff (no formula: KaTeX loads lazily on the sync path). */
const answer = (index: number): string => [
  '| Area | Status |',
  '| --- | --- |',
  `| Parser ${index} | **done** |`,
  '',
  '```ts',
  `const total: number = ${index}`,
  '```',
  '',
  '```diff',
  '- old line',
  '+ new line',
  '```'
].join('\n')

let frames: FrameRequestCallback[] = []
let idles: Array<() => void> = []
/** The opening has settled: the warm-up delay passes (fake timers), then the window is idle. */
function afterOpening(): void {
  act(() => { vi.advanceTimersByTime(WARM_START_DELAY_MS) })
  idle()
}
/** Runs the idle callbacks requested so far. */
function idle(): void {
  act(() => {
    const due = idles
    idles = []
    for (const callback of due) callback()
  })
}
/** Runs the frames requested so far, as the browser does at the next paint. */
function nextFrame(): void {
  act(() => {
    const due = frames
    frames = []
    for (const callback of due) callback(performance.now())
  })
}

function Conversation({ count }: { count: number }) {
  return <>{Array.from({ length: count }, (_, index) => <section key={index} data-answer={index}><ThreadMarkdown text={answer(index)} /></section>)}</>
}

beforeEach(() => {
  frames = []
  idles = []
  vi.stubGlobal('requestIdleCallback', (callback: () => void) => idles.push(callback))
  vi.stubGlobal('cancelIdleCallback', (handle: number) => { idles[handle - 1] = () => undefined })
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback))
  vi.stubGlobal('cancelAnimationFrame', (handle: number) => { frames[handle - 1] = () => undefined })
})

afterEach(() => {
  vi.useRealTimers()
  cleanup()
  resetThreadRenderClientForTest()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('OXE-510 · the first conversation does not wait for the render worker to boot', () => {
  it('while the worker boots, the answers still waiting one frame later are drawn from the main thread, all in that frame', () => {
    // The reference: the synchronous path, the DOM a reader sees when there is no Worker at all.
    const reference = render(<Conversation count={3} />).container.innerHTML
    cleanup()
    resetThreadRenderClientForTest()

    installStubWorker()
    const { container } = render(<Conversation count={3} />)
    const worker = renderWorker()!
    expect(worker.posted.map(request => request.text)).toEqual([answer(0), answer(1), answer(2)])
    // At first paint the answers are plain text, as the OXE-125 contract asks (no half-parsed answer).
    expect(container.querySelector('table')).toBeNull()
    expect(container.textContent).toContain('const total: number = 2')

    nextFrame()
    expect(container.querySelectorAll('table')).toHaveLength(3)
    expect(container.querySelectorAll('code .tk-added')).toHaveLength(3)
    expect(container.innerHTML).toBe(reference)

    // The worker's late replies change nothing: those answers are drawn already.
    for (const request of worker.posted) worker.reply({ id: request.id, tree: { type: 'root', children: [{ type: 'text', value: 'late reply' }] } })
    expect(container.innerHTML).toBe(reference)
    expect(container.textContent).not.toContain('late reply')
  })

  it('once the worker has answered, an answer waits for the worker and the main thread does not parse it', () => {
    installStubWorker()
    const first = render(<ThreadMarkdown text={answer(0)} />)
    const worker = renderWorker()!
    worker.reply({ id: worker.posted[0].id, tree: parseThreadMarkdown(answer(0)) })
    expect(first.container.querySelector('table')).not.toBeNull()
    cleanup()

    const { container } = render(<ThreadMarkdown text={answer(1)} />)
    expect(worker.posted.at(-1)?.text).toBe(answer(1))
    nextFrame()
    nextFrame()
    expect(container.querySelector('table'), 'still plain: the booted worker parses it').toBeNull()
    expect(getCachedThreadTree(answer(1))).toBeUndefined()

    worker.reply({ id: worker.posted.at(-1)!.id, tree: parseThreadMarkdown(answer(1)) })
    expect(container.querySelector('table')).not.toBeNull()
  })

  it('the main thread parses at most BOOT_SYNC_BUDGET characters per boot; the rest waits for the worker', () => {
    installStubWorker()
    const big = `${'word '.repeat(Math.floor((BOOT_SYNC_BUDGET - 10) / 5))}`.trimEnd()
    const small = `**over the budget** ${'x'.repeat(40)}`
    const gotBig = vi.fn()
    const gotSmall = vi.fn()
    requestThreadTree(big, gotBig)
    requestThreadTree(small, gotSmall)
    nextFrame()
    expect(gotBig).toHaveBeenCalledTimes(1)
    expect(gotSmall, 'past the budget: left to the worker').not.toHaveBeenCalled()

    const worker = renderWorker()!
    const request = worker.posted.find(posted => posted.text === small)!
    const tree = parseThreadMarkdown(small)
    worker.reply({ id: request.id, tree })
    expect(gotSmall).toHaveBeenCalledWith(tree)
  })

  it('an answer whose row unmounted before the frame is not parsed on the main thread', () => {
    installStubWorker()
    const view = render(<ThreadMarkdown text={answer(7)} />)
    view.unmount()
    nextFrame()
    expect(getCachedThreadTree(answer(7))).toBeUndefined()
  })

  it('while the worker warms, the opening conversation is drawn rich at its first render, and the worker starts at idle', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const reference = render(<Conversation count={3} />).container.innerHTML
    cleanup()
    resetThreadRenderClientForTest()

    installStubWorker()
    warmThreadRenderWorker()
    warmThreadRenderWorker()
    const { container } = render(<Conversation count={3} />)
    // Drawn once, rich, as v1.6.2 drew it: no plain frame, no reformat one reply at a time, no worker yet.
    expect(container.innerHTML).toBe(reference)
    expect(StubWorker.all, 'the worker boots at idle, not during the opening').toHaveLength(0)
    nextFrame()
    expect(container.innerHTML).toBe(reference)

    afterOpening()
    expect(StubWorker.all).toHaveLength(1)
    const worker = renderWorker()!
    expect(worker.posted, 'a ping tells when it is ready').toEqual([{ id: 0, text: '' }])
    worker.reply({ id: 0, tree: { type: 'root', children: [] } })

    // Ready: the next answer goes to it and shows plainly until it answers (the OXE-125 contract).
    cleanup()
    const next = render(<ThreadMarkdown text={answer(9)} />)
    expect(worker.posted.at(-1)?.text).toBe(answer(9))
    expect(next.container.querySelector('table')).toBeNull()
    worker.reply({ id: worker.posted.at(-1)!.id, tree: parseThreadMarkdown(answer(9)) })
    expect(next.container.querySelector('table')).not.toBeNull()
  })

  it('while warming, an answer past BOOT_SYNC_BUDGET starts the worker and goes to it at once', () => {
    installStubWorker()
    warmThreadRenderWorker()
    const big = 'word '.repeat(Math.ceil(BOOT_SYNC_BUDGET / 5) + 10)
    const { container } = render(<ThreadMarkdown text={big} />)
    expect(container.querySelector('.thread-markdown-pending')).not.toBeNull()
    expect(renderWorker()!.posted.map(request => request.text)).toEqual([big])
  })

  it('an answer still waiting when the worker starts at idle is posted to it; one whose row unmounted is dropped', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    installStubWorker()
    warmThreadRenderWorker()
    const kept = vi.fn()
    const big = 'word '.repeat(Math.floor(BOOT_SYNC_BUDGET / 5) - 2).trimEnd()
    requestThreadTree(big, () => undefined)
    requestThreadTree('**left over** past the budget', kept)
    const cancel = requestThreadTree('**gone** before the worker', () => undefined)
    cancel()
    nextFrame()
    expect(kept, 'over the budget left after the first one').not.toHaveBeenCalled()
    afterOpening()
    const worker = renderWorker()!
    expect(worker.posted.map(request => request.text)).toEqual(['**left over** past the budget', ''])
    const request = worker.posted[0]
    const tree = parseThreadMarkdown(request.text)
    worker.reply({ id: request.id, tree })
    expect(kept).toHaveBeenCalledWith(tree)
  })

  it('the worker starts only after the opening has settled, at idle', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    installStubWorker()
    warmThreadRenderWorker()
    act(() => { vi.advanceTimersByTime(WARM_START_DELAY_MS - 1) })
    expect(idles, 'nothing asked of the idle callback during the opening').toHaveLength(0)
    expect(renderWorker()).toBeUndefined()
    act(() => { vi.advanceTimersByTime(1) })
    expect(idles).toHaveLength(1)
    idle()
    expect(renderWorker()!.posted).toEqual([{ id: 0, text: '' }])
  })

  it('the OxeChat grid warms the render worker at its first render; the worker itself starts when the window is idle', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    installStubWorker()
    useThreadStore.setState({ selectedId: null, snapshot: null, secondaryId: null, activeCell: 'primary' } as never)
    render(<ThreadGrid />)
    expect(renderWorker()).toBeUndefined()
    afterOpening()
    expect(renderWorker(), 'the render worker is booting').toBeDefined()
    expect(renderWorker()!.posted).toEqual([{ id: 0, text: '' }])
  })
})
