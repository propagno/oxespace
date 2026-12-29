import { afterEach, describe, expect, it, vi } from 'vitest'
import { defaultUrlTransform } from 'react-markdown'
import { parseThreadMarkdown } from '../../src/components/Threads/threadRenderCore'
import { sanitizeThreadHast } from '../../src/components/Threads/threadMarkdownParse'
import {
  getCachedThreadTree,
  markdownCacheMetrics,
  warmThreadRenderWorker,
  requestThreadTree,
  resetThreadRenderClientForTest
} from '../../src/components/Threads/threadRenderClient'
import { installStubWorker, renderWorker, StubWorker } from '../oxe160/oxe125/render-worker-stub'

afterEach(() => {
  resetThreadRenderClientForTest()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('OXE-125 · threadRenderCore & sanitizeThreadHast', () => {
  it('precomputes syntax tokens, diff tokens, language names and KaTeX HTML in hast node data', () => {
    const md = [
      'Inline $a_1 + b_2$ and broken $\\frac{a}{$.',
      '',
      '```ts',
      'const count: number = 42',
      '```',
      '',
      '```diff',
      '- old',
      '+ new',
      '```',
      '',
      '$$',
      'E = mc^2',
      '$$'
    ].join('\n')

    const tree = parseThreadMarkdown(md)
    expect(tree.type).toBe('root')
    const serialized = JSON.stringify(tree)
    expect(serialized).toContain('"threadLanguageName":"TypeScript"')
    expect(serialized).toContain('"kind":"keyword"')
    expect(serialized).toContain('"threadLanguageName":"Diff"')
    expect(serialized).toContain('"kind":"added"')
    expect(serialized).toContain('"kind":"removed"')
    expect(serialized).toContain('"threadMathHtml":"<span class=\\"katex\\">')
    expect(serialized).toContain('"threadMathHtml":null')
  })

  it('drops raw nodes, executable tags, on* handlers, javascript URLs and invalid data tokens', () => {
    const hostile = {
      type: 'root',
      children: [
        { type: 'raw', value: '<script>alert(1)</script>' },
        { type: 'element', tagName: 'script', properties: {}, children: [{ type: 'text', value: 'x' }] },
        { type: 'element', tagName: 'iframe', properties: { src: 'https://example.com' }, children: [] },
        {
          type: 'element',
          tagName: 'a',
          properties: { href: 'javascript:alert(1)', onClick: 'alert(2)', onerror: 'alert(3)', title: 'ok' },
          children: [{ type: 'text', value: 'link' }]
        },
        {
          type: 'element',
          tagName: 'code',
          properties: {},
          children: [{ type: 'text', value: 'x' }],
          data: { threadTokens: [{ text: 'x', kind: 'injected" onclick="alert(1)' }], threadLanguageName: 'TS' }
        }
      ]
    }
    const clean = sanitizeThreadHast(hostile, url => defaultUrlTransform(url))
    expect(clean.children).toHaveLength(2)
    const link = clean.children[0]
    expect(link.type).toBe('element')
    if (link.type === 'element') {
      expect(link.tagName).toBe('a')
      expect(link.properties.href).toBe('')
      expect(link.properties.title).toBe('ok')
      expect('onClick' in link.properties).toBe(false)
      expect('onerror' in link.properties).toBe(false)
    }
    const code = clean.children[1]
    expect(code.type).toBe('element')
    if (code.type === 'element') {
      expect(code.data?.threadTokens).toBeUndefined()
      expect(code.data?.threadLanguageName).toBe('TS')
    }
  })
})

describe('OXE-125 · threadRenderClient worker singleton, deduplication and LRU', () => {
  it('drops obsolete revisions before warm-up and bounds queued IDs behind a stalled worker', () => {
    installStubWorker()
    warmThreadRenderWorker()
    const ignored = vi.fn()
    const first = requestThreadTree('boot', ignored)
    const second = requestThreadTree('boot', vi.fn())
    first()
    expect(markdownCacheMetrics().pending).toBe(1)
    second()
    expect(markdownCacheMetrics().pending).toBe(0)
    resetThreadRenderClientForTest()
    requestThreadTree('first', vi.fn())
    requestThreadTree('second', vi.fn())
    requestThreadTree('keep', vi.fn())
    let cancel = requestThreadTree('previous', ignored)
    for (let i = 0; i < 10_000; i++) {
      const next = requestThreadTree('version ' + i, ignored)
      cancel()
      cancel = next
    }
    expect(markdownCacheMetrics().pending).toBe(4)
    expect(markdownCacheMetrics().queueSlots).toBeLessThanOrEqual(40)
    const worker = renderWorker()!
    for (const { id } of worker.posted.slice()) worker.reply({ id, tree: parseThreadMarkdown('ok') })
    expect(worker.posted.map(post => post.text)).toEqual(['first', 'second', 'version 9999', 'keep'])
    expect(ignored).not.toHaveBeenCalled()
    expect(markdownCacheMetrics().queueSlots).toBe(0)
  })

  it('reuses one worker, deduplicates in-flight requests and caches up to 300 entries in LRU order', () => {
    installStubWorker()
    const first = vi.fn()
    const second = vi.fn()
    requestThreadTree('hello **world**', first)
    requestThreadTree('hello **world**', second)
    expect(StubWorker.all).toHaveLength(1)
    const worker = renderWorker()!
    expect(worker.posted).toHaveLength(1)

    const tree = parseThreadMarkdown('hello **world**')
    worker.reply({ id: worker.posted[0].id, tree })
    expect(first).toHaveBeenCalledWith(tree)
    expect(second).toHaveBeenCalledWith(tree)
    expect(getCachedThreadTree('hello **world**')).toBe(tree)

    // Fill cache past 300 entries and verify oldest entry is evicted.
    for (let i = 0; i < 305; i++) {
      const text = `entry-${i}`
      requestThreadTree(text, () => undefined)
      const last = worker.posted.at(-1)!
      worker.reply({ id: last.id, tree: { type: 'root', children: [{ type: 'text', value: text }] } })
    }
    expect(getCachedThreadTree('hello **world**')).toBeUndefined()
    expect(getCachedThreadTree('entry-0')).toBeUndefined()
    expect(getCachedThreadTree('entry-304')).toBeDefined()
  })

  it('falls back synchronously when Worker construction throws', () => {
    vi.stubGlobal('Worker', class BrokenWorker {
      constructor() { throw new Error('blocked') }
    })
    const received = vi.fn()
    requestThreadTree('**fallback**', received)
    expect(received).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(received.mock.calls[0][0])).toContain('"tagName":"strong"')
  })

  it('trips a session circuit breaker on startup crash before first reply and stops respawning until reset or constructor change', () => {
    let spawns = 0
    class StartupCrashWorker {
      onmessage: ((event: MessageEvent) => void) | null = null
      private readonly errorListeners = new Set<(event: Event) => void>()
      constructor() { spawns += 1 }
      addEventListener(type: string, listener: (event: Event) => void): void {
        if (type === 'error') this.errorListeners.add(listener)
      }
      postMessage(): void {
        const event = new Event('error')
        for (const listener of this.errorListeners) listener(event)
      }
      terminate(): void { /* noop */ }
    }

    vi.stubGlobal('Worker', StartupCrashWorker)

    const first = vi.fn()
    requestThreadTree('first **crash**', first)
    expect(spawns).toBe(1)
    expect(first).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(first.mock.calls[0][0])).toContain('"tagName":"strong"')

    // Subsequent requests must stay on sync fallback without spawning more crashing workers.
    const second = vi.fn()
    requestThreadTree('second **message**', second)
    expect(spawns).toBe(1)
    expect(second).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(second.mock.calls[0][0])).toContain('"tagName":"strong"')

    // Reset helper re-enables attempts on the same constructor.
    resetThreadRenderClientForTest()
    const third = vi.fn()
    requestThreadTree('third **after-reset**', third)
    expect(spawns).toBe(2)

    // Swapping globalThis.Worker to a healthy constructor also clears the circuit breaker.
    installStubWorker()
    const fourth = vi.fn()
    requestThreadTree('fourth **healthy**', fourth)
    expect(StubWorker.all).toHaveLength(1)
    expect(renderWorker()!.posted).toHaveLength(1)
  })
})
