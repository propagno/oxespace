import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import '../../src/i18n'
import { ThreadMarkdown } from '../../src/components/Threads/ThreadMarkdown'
import { deferRichParse, deferTableParse, getCachedThreadTree, parseWhileWarming, releaseThreadRenderWorker, requestThreadTree,
  resetThreadRenderClientForTest, warmThreadRenderWorker } from '../../src/components/Threads/threadRenderClient'
import { parseThreadMarkdown } from '../../src/components/Threads/threadRenderCore'
import { observeThreadTiming } from '../../src/lib/threadTiming'
import { installStubWorker, renderWorker, StubWorker } from '../oxe160/oxe125/render-worker-stub'

const table = (size: number, marker = 'Sergipe') => '| Lugar | Valor |\n| --- | ---: |\n' +
  Array.from({ length: size }, (_, i) => '| **' + marker + '** \\| 🌵 | ' + i + ' |').join('\n')
const reply = (i: number) => {
  const worker = renderWorker()!
  const { id, text } = worker.posted[i]
  worker.reply({ id, tree: parseThreadMarkdown(text) })
}

afterEach(() => {
  cleanup()
  resetThreadRenderClientForTest()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('large streaming tables', () => {
  it('releases both worker slots on a synchronous post failure and ignores late replies', () => {
    installStubWorker()
    const heavy = table(125)
    const seen = vi.fn()
    const short = vi.fn()
    requestThreadTree(heavy, seen)
    const worker = renderWorker()!
    vi.spyOn(worker, 'postMessage').mockImplementationOnce(() => { throw new Error('post failed') })
    requestThreadTree('pending', short)
    expect(short).toHaveBeenCalledOnce()
    expect(seen).toHaveBeenCalledOnce()
    expect(JSON.stringify(seen.mock.calls[0][0])).toContain('thread-markdown-pending')
    expect(getCachedThreadTree(heavy)).toBeUndefined()
    worker.reply({ id: worker.posted[0].id, tree: { type: 'root', children: [] } })
    expect(seen).toHaveBeenCalledOnce()
    const next = vi.fn()
    requestThreadTree('next', next)
    expect(next).toHaveBeenCalledOnce()
  })

  it('resolves pending requests once when a worker reply cannot be decoded', () => {
    installStubWorker()
    const events = new EventTarget()
    vi.spyOn(StubWorker.prototype, 'addEventListener').mockImplementation((type, fn) => {
      events.addEventListener(type, fn as EventListener)
    })
    const seen = vi.fn()
    const cancelled = vi.fn()
    requestThreadTree(table(128), seen)
    requestThreadTree(table(129), cancelled)()
    events.dispatchEvent(new Event('messageerror'))
    expect(seen).toHaveBeenCalledOnce()
    events.dispatchEvent(new Event('error'))
    expect(seen).toHaveBeenCalledOnce()
    expect(cancelled).not.toHaveBeenCalled()
  })

  it('routes by delimiter, keeps short tables and ordinary prose synchronous', () => {
    expect(deferTableParse(table(4))).toBe(false)
    expect(deferTableParse(table(100))).toBe(false)
    expect(deferTableParse('some | text\n'.repeat(500))).toBe(false)
    expect(deferTableParse('A | B\r\n:--- | --:\r\n' + '1 | 2\r\n'.repeat(200))).toBe(true)
    expect(deferTableParse('> | A |\n> |:-:|\n' + '> | 1 |\n'.repeat(200))).toBe(true)
  })

  it('skips warm-up and boot fallback, keeps pagination, copy and the final tree', () => {
    vi.useFakeTimers()
    installStubWorker()
    warmThreadRenderWorker()
    const text = table(125)
    const keys: string[] = []
    const stop = observeThreadTiming(key => keys.push(key))
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { clipboard: { writeText } }))
    try {
      expect(parseWhileWarming(text)).toBeUndefined()
      const view = render(<ThreadMarkdown streaming text={text} />)
      act(() => { vi.advanceTimersByTime(100) })
      expect(view.container.textContent).toBe(text)
      expect(getCachedThreadTree(text)).toBeUndefined()
      view.rerender(<ThreadMarkdown text={text} />)
      expect(renderWorker()!.posted.map(p => p.text)).toEqual([text])
      reply(0)
      expect(keys).toEqual(expect.arrayContaining(['stream:queue', 'stream:worker', 'stream:tree']))
      expect(keys).not.toContain('stream:parse')
      expect(view.container.querySelectorAll('tbody tr')).toHaveLength(100)
      expect(view.container.querySelector('td strong')?.textContent).toBe('Sergipe')
      fireEvent.click(view.container.querySelector('button[aria-label="Copy"]')!)
      expect(writeText.mock.calls[0][0].split('\n')).toHaveLength(126)
      expect(writeText.mock.calls[0][0]).toContain('Sergipe | 🌵\t124')
      fireEvent.click(view.container.querySelector('[data-ui="md-table"] button')!)
      expect(view.container.querySelectorAll('tbody tr')).toHaveLength(125)
    } finally { stop() }
  })

  it('retains only the newest queued revision, leaves room for small replies and ignores superseded results', () => {
    installStubWorker()
    vi.useFakeTimers()
    const view = render(<ThreadMarkdown streaming text={table(140)} />)
    const append = (n: number) => {
      view.rerender(<ThreadMarkdown streaming text={table(n)} />)
      act(() => { vi.advanceTimersByTime(60) })
    }
    for (let i = 141; i < 152; i++) append(i)
    const small = vi.fn()
    requestThreadTree('quick', small)
    const worker = renderWorker()!
    expect(worker.posted.map(p => p.text)).toEqual([table(140), 'quick'])
    reply(0)
    expect(getCachedThreadTree(table(140))).toBeUndefined()
    expect(view.container.textContent).toBe(table(151))
    reply(1)
    expect(small).toHaveBeenCalledOnce()
    expect(worker.posted.map(p => p.text)).toEqual([table(140), 'quick', table(151)])
    reply(2)
    expect(view.container.querySelectorAll('tbody tr')).toHaveLength(100)
    append(152)
    expect(view.container.querySelectorAll('tbody tr')).toHaveLength(100)
    view.rerender(<ThreadMarkdown streaming text={table(153, 'Recife')} />)
    expect(view.container.textContent).not.toContain('Sergipe')
    reply(3)
    expect(view.container.textContent).toBe(table(153, 'Recife'))
    reply(4)
    expect(view.container.querySelectorAll('tbody tr')).toHaveLength(100)
  })

  it('preserves visible rows through the threshold and keeps an expanded page after settlement', () => {
    vi.useFakeTimers()
    installStubWorker()
    const view = render(<ThreadMarkdown streaming text={table(90)} />)
    const rows = () => view.container.querySelectorAll('tbody tr').length
    expect(rows()).toBe(90)
    expect(renderWorker()).toBeUndefined()
    view.rerender(<ThreadMarkdown streaming text={table(150)} />)
    act(() => { vi.advanceTimersByTime(60) })
    expect(rows()).toBe(90)
    reply(0)
    expect(rows()).toBe(100)
    fireEvent.click(view.container.querySelector('[data-ui="md-table"] button')!)
    view.rerender(<ThreadMarkdown text={table(150)} />)
    expect(rows()).toBe(150)
    expect(renderWorker()!.posted).toHaveLength(1)
  })

  it('routes a long open code fence to the worker while keeping diagram previews local', () => {
    installStubWorker()
    warmThreadRenderWorker()
    const lines = '// ' + 'abc'.repeat(3000)
    const text = '```ts\n' + lines
    expect(deferRichParse('~~~js\n' + lines)).toBe(true)
    expect(deferRichParse('```mermaid\n' + lines)).toBe(false)
    expect(deferRichParse('```math\n' + lines)).toBe(false)
    expect(parseWhileWarming(text)).toBeUndefined()
    const view = render(<ThreadMarkdown streaming text={text} />)
    expect(view.container.querySelector('pre')).toBeNull()
    expect(renderWorker()!.posted.map(post => post.text)).toEqual([text])
    reply(0)
    expect(view.container.querySelector('pre code')?.textContent?.trimEnd()).toBe(lines)
    view.rerender(<ThreadMarkdown text={text} />)
    expect(renderWorker()!.posted).toHaveLength(1)
    expect(view.container.querySelector('pre code')?.textContent?.trimEnd()).toBe(lines)
  })

  it('does not parse a newly closed table inline or mislabel a throttled prefix as the full block', () => {
    installStubWorker()
    const view = render(<ThreadMarkdown streaming text="intro" />)
    const text = table(500)
    view.rerender(<ThreadMarkdown streaming text={text + '\n\n**fim**'} />)
    expect(view.container.querySelector('table')).toBeNull()
    expect(view.container.querySelector('strong')?.textContent).toBe('fim')
    expect(renderWorker()!.posted.map(p => p.text)).toEqual([text])
    act(() => releaseThreadRenderWorker())
    expect(view.container.querySelector('table')).toBeNull()
    expect(view.container.textContent).toContain(text)
    expect(getCachedThreadTree(text)).toBeUndefined()
  })

  it('shows escaped text when unavailable and retries on the next mount with a worker', () => {
    const text = table(150, '<img src="x">')
    vi.stubGlobal('Worker', undefined)
    const view = render(<ThreadMarkdown text={text} />)
    expect(view.container.querySelector('img')).toBeNull()
    expect(view.container.textContent).toBe(text)
    view.unmount()
    installStubWorker()
    render(<ThreadMarkdown text={text} />)
    expect(renderWorker()!.posted[0].text).toBe(text)
  })

  it('does not strand a warm request when a table starts the worker before the boot frame', () => {
    installStubWorker()
    warmThreadRenderWorker()
    const ready = vi.fn()
    requestThreadTree('waiting', ready)
    requestThreadTree(table(150), vi.fn())
    expect(renderWorker()!.posted.map(p => p.text)).toEqual(['waiting', table(150)])
    reply(0)
    expect(ready).toHaveBeenCalledOnce()
  })
})
