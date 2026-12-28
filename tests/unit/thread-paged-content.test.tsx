import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import '../../src/i18n'
import { ThreadActivityGroup } from '../../src/components/Threads/ThreadActivityGroup'
import { useThreadPrefs } from '../../src/store/thread-prefs.store'
import { ThreadCodePages } from '../../src/components/Threads/ThreadCodePages'
import { stepOutputTail } from '../../src/components/Threads/toolOutputCut'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('keeps output tails equivalent across line endings and bounded expansions', () => {
  for (const output of ['', '\n', '\n\n', 'x\n'.repeat(11), 'x\n'.repeat(12), '文🚀\r\n'.repeat(5000)]) {
    const lines = output.split('\n')
    for (const limit of [12, 212, 412]) {
      expect(stepOutputTail(output, false, limit)).toEqual({
        shown: lines.slice(-limit).join('\n'), hidden: Math.max(0, lines.length - limit)
      })
    }
    expect(stepOutputTail(output, true)).toEqual({ shown: output, hidden: 0 })
  }
})

it.each([true, false])('keeps exact text and decorates visible pages only, diff=%s', diff => {
  let update: (rows: Partial<IntersectionObserverEntry>[]) => void
  const disconnect = vi.fn()
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: typeof update) { update = callback }
    observe() {}
    unobserve() {}
    disconnect = disconnect
  })
  const text = '+line\n'.repeat(2000) + '+last'
  const tokens = diff ? null : Array.from({ length: 2001 }, (_, index) => ({
    text: index < 2000 ? '+line\n' : '+last', kind: 'added' as const
  }))
  const { container, unmount, rerender } = render(<ThreadCodePages text={text} tokens={tokens} diff={diff} />)
  const pages = container.querySelectorAll('[data-code-page]')
  expect(pages.length).toBeGreaterThan(2)
  expect(container.textContent).toBe(text)
  expect(container.querySelectorAll('.tk-added')).toHaveLength(0)
  act(() => update([{ target: pages[0], isIntersecting: true }]))
  expect(container.querySelectorAll('.tk-added')).toHaveLength(diff ? 96 : 256)
  if (tokens) {
    // A later chunk may change token kinds even when a page's text did not change.
    const next = tokens.map((token, i) => i === 0 ? { ...token, kind: 'removed' as const } : { ...token })
    rerender(<ThreadCodePages text={text} tokens={next} diff={false} />)
    expect(pages[0].firstElementChild).toHaveClass('tk-removed')
    expect(container.querySelectorAll('.tk-added')).toHaveLength(255)
  }
  expect(container.textContent).toBe(text)
  act(() => update([{ target: pages[0], isIntersecting: false }, { target: pages[pages.length - 1], isIntersecting: true }]))
  expect(pages[0].childElementCount).toBe(0)
  expect(container.textContent).toBe(text)
  unmount()
  expect(disconnect).toHaveBeenCalledOnce()
})

it('retracts only confirmed same-command retries and respects manual expansion', () => {
  const previous = useThreadPrefs.getState().autoExpandFailures
  useThreadPrefs.setState({ autoExpandFailures: true })
  try {
    const failed = { type: 'tool', name: 'Bash', detail: 'pnpm test', state: 'failed', id: 'one', output: 'error', exitCode: 1 } as const
    const success = { ...failed, state: 'completed', exitCode: 0, output: 'ok', id: 'two' } as const
    const view = render(<ThreadActivityGroup mode="normal" events={[failed, { ...success, agentId: 'another' }]} />)
    const step = view.container.querySelector('[data-ui="step"]')!
    expect(step.getAttribute('data-open')).toBe('true')
    view.rerender(<ThreadActivityGroup mode="normal" events={[failed, success]} />)
    expect(step.getAttribute('data-open')).toBe('false')
    fireEvent.click(step.querySelector('.thread-step-toggle')!)
    view.rerender(<ThreadActivityGroup mode="normal" events={[failed, success]} />)
    expect(step.getAttribute('data-open')).toBe('true')
  } finally { useThreadPrefs.setState({ autoExpandFailures: previous }) }
})

it.each(['completed', 'failed', 'interrupted'] as const)('closes automatic error details on turn %s but preserves a manual choice', status => {
  const failed = { type: 'tool', name: 'Bash', detail: 'npm test', state: 'failed', id: 'one', output: 'error', exitCode: 1 } as const
  const done = { type: 'completed', status } as const
  const view = render(<ThreadActivityGroup mode="normal" events={[failed]} turnEvents={[failed]} />)
  const toggle = view.container.querySelector('.thread-step-toggle')!
  expect(toggle.getAttribute('aria-expanded')).toBe('true')
  view.rerender(<ThreadActivityGroup mode="normal" events={[failed]} turnEvents={[failed, done]} />)
  expect(toggle.getAttribute('aria-expanded')).toBe('false')
  fireEvent.click(toggle)
  view.rerender(<ThreadActivityGroup mode="normal" events={[failed]} turnEvents={[failed, done]} />)
  expect(toggle.getAttribute('aria-expanded')).toBe('true')
})

it('mounts table rows progressively and copies the full table from the first page', async () => {
  const { installStubWorker, renderWorker } = await import('../oxe160/oxe125/render-worker-stub')
  const { resetThreadRenderClientForTest } = await import('../../src/components/Threads/threadRenderClient')
  const { parseThreadMarkdown } = await import('../../src/components/Threads/threadRenderCore')
  const { ThreadMarkdown } = await import('../../src/components/Threads/ThreadMarkdown')
  installStubWorker()
  resetThreadRenderClientForTest()
  const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
  const writeText = vi.fn(async (_text: string) => {})
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  try {
    const rows = Array.from({ length: 205 }, (_, index) => '| r' + index + ' | 12 |')
    const view = render(<ThreadMarkdown text={['| Item | Count |', '| --- | --- |', ...rows].join('\n')} />)
    const mounted = () => view.container.querySelectorAll('tbody tr').length
    const worker = renderWorker()!
    const request = worker.posted[0]
    expect(mounted()).toBe(0)
    expect(request.text).toContain('r204')
    worker.reply({ id: request.id, tree: parseThreadMarkdown(request.text) })
    expect(mounted()).toBe(100)
    fireEvent.click(view.getByRole('button', { name: /Copy|Copiar/ }))
    expect(writeText.mock.calls[0][0].split('\n')).toHaveLength(206)
    expect(writeText.mock.calls[0][0]).toContain('r204\t12')
    fireEvent.click(view.getByRole('button', { name: /100/ }))
    expect(mounted()).toBe(200)
    fireEvent.click(view.getByRole('button', { name: /5/ }))
    expect(mounted()).toBe(205)
    await act(async () => {})
  } finally {
    resetThreadRenderClientForTest()
    if (original) Object.defineProperty(navigator, 'clipboard', original)
    else Reflect.deleteProperty(navigator, 'clipboard')
  }
})
