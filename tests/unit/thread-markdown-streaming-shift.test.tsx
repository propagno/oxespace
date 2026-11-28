// OXE-511: a streaming answer must not change size when one of its blocks closes. Since OXE-485 a closed block goes
// to the render worker; until its tree arrived it was drawn as plain text (p.thread-markdown-pending), a frame after
// the same text had been drawn as Markdown in the tail, so it shrank and grew back: 0.23 → 0.28 turn CLS against
// v1.6.2 (perf-gate 46167770067, probe-163). The worker is the OXE-125 stub: it answers only when the test says so.
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import '../../src/i18n'
import { ThreadMarkdown } from '../../src/components/Threads/ThreadMarkdown'
import { resetThreadRenderClientForTest } from '../../src/components/Threads/threadRenderClient'
import { parseThreadMarkdown } from '../../src/components/Threads/threadRenderCore'
import { installStubWorker, renderWorker } from '../oxe160/oxe125/render-worker-stub'

afterEach(() => {
  cleanup()
  resetThreadRenderClientForTest()
  vi.unstubAllGlobals()
})

const pending = (container: HTMLElement): number => container.querySelectorAll('.thread-markdown-pending').length

describe('OXE-511 · a streaming answer keeps its size while its blocks settle', () => {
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
