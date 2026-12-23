// OXE-511: a streaming answer must not change size when one of its blocks closes. Since OXE-485 a closed block goes
// to the render worker; until its tree arrived it was drawn as plain text (p.thread-markdown-pending), a frame after
// the same text had been drawn as Markdown in the tail, so it shrank and grew back: 0.23 → 0.28 turn CLS against
// v1.6.2 (perf-gate 46167770067, probe-163). The worker is the OXE-125 stub: it answers only when the test says so.
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import '../../src/i18n'
import { observeThreadTiming, threadTiming } from '../../src/lib/threadTiming'
import { ThreadMarkdown } from '../../src/components/Threads/ThreadMarkdown'
import { resetThreadRenderClientForTest } from '../../src/components/Threads/threadRenderClient'
import { parseThreadMarkdown } from '../../src/components/Threads/threadRenderCore'
import { installStubWorker, renderWorker } from '../oxe160/oxe125/render-worker-stub'
import { answerStreaming } from '../../src/components/Threads/ThreadMessageRow'
import type { ThreadEvent } from '../../shared/types/thread'

afterEach(() => {
  cleanup()
  resetThreadRenderClientForTest()
  vi.unstubAllGlobals()
})

const pending = (container: HTMLElement): number => container.querySelectorAll('.thread-markdown-pending').length

describe('OXE-511 · a streaming answer keeps its size while its blocks settle', () => {
  it('replaces a large diff immediately when the active block changes', () => {
    const { container, rerender } = render(<ThreadMarkdown streaming text="previous" />)
    rerender(<ThreadMarkdown streaming text={'~~~diff\n+new ' + 'x'.repeat(2100)} />)
    expect(container.querySelector('code')?.textContent).toContain('+new')
    expect(container.textContent).not.toContain('previous')
  })

  it('a block that settles keeps the tree the tail drew until the worker answers', () => {
    installStubWorker()
    const first = 'The client retries with **full jitter**'
    const { container, rerender } = render(<ThreadMarkdown streaming text={first} />)
    expect(container.querySelector('strong')?.textContent).toBe('full jitter')

    const next = `${first}\n\n- first item\n- second item`
    rerender(<ThreadMarkdown streaming text={next} />)
    const worker = renderWorker()!
    // The closed paragraph went to the worker, and is still drawn as Markdown meanwhile.
    expect(worker.posted.map(request => request.text)).toContain(first)
    expect(pending(container), 'no plain-text frame').toBe(0)
    expect(container.querySelector('strong')?.textContent).toBe('full jitter')
    expect(container.querySelectorAll('li')).toHaveLength(2)

    const before = container.innerHTML
    const request = worker.posted.find(posted => posted.text === first)!
    worker.reply({ id: request.id, tree: parseThreadMarkdown(first) })
    expect(container.innerHTML).toBe(before)
  })

  it('a block that closes within one chunk (a heading and its blank line) is drawn as Markdown at once', () => {
    installStubWorker()
    const { container, rerender } = render(<ThreadMarkdown streaming text="Here is the plan." />)
    rerender(<ThreadMarkdown streaming text={'Here is the plan.\n\n## Step 2\n\n'} />)
    expect(container.querySelector('h2')?.textContent).toBe('Step 2')
    expect(pending(container)).toBe(0)
    expect(renderWorker()!.posted.map(request => request.text)).toContain('## Step 2')
  })

  it('the finished answer keeps its streamed blocks until the worker answers', () => {
    installStubWorker()
    const head = 'Retries use **backoff**'
    const full = `${head}\n\n- one\n- two`
    const { container, rerender } = render(<ThreadMarkdown streaming text={head} />)
    rerender(<ThreadMarkdown streaming text={full} />)
    rerender(<ThreadMarkdown streaming={false} text={full} />)

    const worker = renderWorker()!
    expect(worker.posted.at(-1)?.text, 'the whole answer goes to the worker').toBe(full)
    expect(pending(container), 'no plain-text frame at the end of the stream').toBe(0)
    expect(container.querySelector('strong')?.textContent).toBe('backoff')
    expect(container.querySelectorAll('li')).toHaveLength(2)

    worker.reply({ id: worker.posted.at(-1)!.id, tree: parseThreadMarkdown(full) })
    expect(pending(container)).toBe(0)
    expect(container.querySelector('strong')?.textContent).toBe('backoff')
    expect(container.querySelectorAll('li')).toHaveLength(2)
  })

  it('an answer opened mid-stream asks the worker for its closed blocks and parses only the tail', () => {
    installStubWorker()
    const { container } = render(<ThreadMarkdown streaming text={'Opened **late**\n\n- tail item'} />)
    expect(renderWorker()!.posted.map(request => request.text)).toEqual(['Opened **late**'])
    // Nothing was drawn before for that block: it shows plainly until the worker answers, as OXE-485 had it.
    expect(pending(container)).toBe(1)
    expect(container.querySelectorAll('li')).toHaveLength(1)
  })
})

describe('OXE-511 · nothing moves when a tail closes or a turn starts', () => {
  it('the tail that closes leaves with its DOM: the next tail is a new paragraph, not the old one moved down', () => {
    installStubWorker()
    const first = 'The first paragraph of the answer'
    const { container, rerender } = render(<ThreadMarkdown streaming text={first} />)
    const oldTail = Array.from(container.querySelectorAll('p')).find(p => p.textContent === first)!
    expect(oldTail).toBeDefined()
    rerender(<ThreadMarkdown streaming text={`${first}\n\nThe second`} />)
    const newTail = Array.from(container.querySelectorAll('p')).find(p => p.textContent === 'The second')!
    expect(newTail, 'the next tail is drawn').toBeDefined()
    expect(newTail).not.toBe(oldTail)
    // The old paragraph is either gone or still holds its own text: no node took the next block's place.
    if (oldTail.isConnected) expect(oldTail.textContent).toBe(first)
  })

  it('a finished turn\'s answer is not streaming while the next turn runs', () => {
    const answer = { type: 'message', id: 'a1', role: 'assistant', text: 'Done.' } as Extract<ThreadEvent, { type: 'message' }>
    const finished = [{ type: 'message', id: 'u1', role: 'user', text: 'Q' }, answer, { type: 'completed', status: 'completed' }] as ThreadEvent[]
    const runningTurn = [{ type: 'message', id: 'u2', role: 'user', text: 'Q2' }, { ...answer, id: 'a2' }] as ThreadEvent[]
    expect(answerStreaming(answer, finished, true)).toBe(false)
    expect(answerStreaming({ ...answer, id: 'a2' }, runningTurn, true)).toBe(true)
    expect(answerStreaming({ ...answer, id: 'a2' }, runningTurn, false)).toBe(false)
  })
})

it('keeps a closed prefix through tail appends and invalidates it on replacement', () => {
  const stop = observeThreadTiming(() => {})
  try {
    const { container, rerender } = render(<ThreadMarkdown streaming text={'**fixed**\n\nopen'} />)
    const start = threadTiming!.workCounts().stablePasses
    for (let i = 1; i <= 30; i++) rerender(<ThreadMarkdown streaming text={'**fixed**\n\nopen' + '🚀'.repeat(i)} />)
    expect(threadTiming!.workCounts().stablePasses).toBe(start)
    expect(container.querySelector('strong')?.textContent).toBe('fixed')
    expect(container.textContent).toContain('🚀'.repeat(30))
    rerender(<ThreadMarkdown streaming text={'**other**\n\nnew'} />)
    expect(container.querySelector('strong')?.textContent).toBe('other')
    expect(threadTiming!.workCounts().stablePasses).toBeGreaterThan(start)
  } finally { stop() }
})
