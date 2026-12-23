// OXE-560: find in the conversation highlights the text it found (also on a row that mounts late or is drawn again),
// a query without a match keeps the reading position, and closing without choosing a match goes back to where the
// search was opened.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { ThreadFindBar } from '../../src/components/Threads/ThreadFindBar'
import type { ThreadTimelineItem } from '../../src/components/Threads/threadTimelineModel'
import { changeLanguage } from '../../src/i18n'

const row = (key: string, text: string): ThreadTimelineItem => ({ key, event: { type: 'message', id: key, role: 'assistant', text }, turnId: key, turnEvents: [], firstInTurn: true, lastInTurn: true })
const ROWS = Array.from({ length: 40 }, (_, index) => row(`r${index}`, index % 2 ? `Resposta ${(index - 1) / 2}` : `Pergunta ${index / 2}`))

/** The CSS Custom Highlight registry Chromium has and jsdom lacks: it keeps the ranges each name was given. */
const registry = new Map<string, Range[]>()
class FakeHighlight { ranges: Range[]; constructor(...ranges: Range[]) { this.ranges = ranges } }

/** A scroll root with a settable scrollTop, holding the rows given (as the virtualizer would mount them). */
function scrollRoot(mounted: string[] = []): HTMLDivElement {
  const root = document.createElement('div')
  let top = 0
  Object.defineProperty(root, 'scrollTop', { get: () => top, set: value => { top = Number(value) }, configurable: true })
  for (const key of mounted) mount(root, key)
  document.body.append(root)
  return root
}
function mount(root: HTMLElement, key: string, text = ROWS.find(value => value.key === key)!.event.type === 'message' ? (ROWS.find(value => value.key === key)!.event as { text: string }).text : ''): HTMLElement {
  const element = document.createElement('div')
  element.setAttribute('data-thread-row', key)
  element.innerHTML = `<p>${text}</p>`
  root.append(element)
  return element
}
const highlighted = (): string[] => (registry.get('thread-find') ?? []).map(range => range.toString())

beforeAll(async () => {
  await changeLanguage('en')
  ;(globalThis as Record<string, unknown>).Highlight = FakeHighlight
})
beforeEach(() => {
  registry.clear()
  const css = (globalThis as { CSS?: Record<string, unknown> }).CSS ?? {}
  ;(globalThis as { CSS?: unknown }).CSS = {
    ...css,
    escape: (value: string) => value,
    highlights: { set: (name: string, value: FakeHighlight) => registry.set(name, value.ranges), delete: (name: string) => registry.delete(name) }
  }
  Element.prototype.scrollIntoView = function scrollIntoView() { /* placed by the test's scrollTo */ }
})
afterEach(() => { cleanup(); document.body.innerHTML = '' })

describe('OXE-560 · find in the conversation', () => {
  it('the found text is covered by a non-empty highlight', async () => {
    const root = scrollRoot(ROWS.map(value => value.key))
    render(<ThreadFindBar rows={ROWS} scrollRoot={{ current: root }} scrollTo={vi.fn()} onClose={vi.fn()} />)
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Resposta 12' } })
    await waitFor(() => expect(highlighted()).toEqual(['Resposta 12']))
  })

  it('the highlight is rebuilt when the matched row mounts after scrolling', async () => {
    const root = scrollRoot()
    // The virtualizer mounts the row only after the jump, a few frames later.
    const scrollTo = vi.fn((index: number) => { setTimeout(() => mount(root, ROWS[index].key), 50) })
    render(<ThreadFindBar rows={ROWS} scrollRoot={{ current: root }} scrollTo={scrollTo} onClose={vi.fn()} />)
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Resposta 12' } })
    await waitFor(() => expect(highlighted()).toEqual(['Resposta 12']))
    // The row's Markdown is drawn again: the old ranges would collapse to nothing; the highlight follows the new nodes.
    const element = root.querySelector('[data-thread-row="r25"]')!
    act(() => { element.innerHTML = '<p>The answer: <strong>Resposta 12</strong></p>' })
    await waitFor(() => {
      const ranges = registry.get('thread-find') ?? []
      expect(ranges).toHaveLength(1)
      expect(ranges[0].toString()).toBe('Resposta 12')
      expect(ranges[0].startContainer.isConnected).toBe(true)
    })
  })

  it('a query with no match keeps the reading position', async () => {
    const root = scrollRoot(ROWS.map(value => value.key))
    root.scrollTop = 400
    const scrollTo = vi.fn((index: number) => { root.scrollTop = index * 100 })
    render(<ThreadFindBar rows={ROWS} scrollRoot={{ current: root }} scrollTo={scrollTo} onClose={vi.fn()} />)
    const input = screen.getByRole('searchbox')
    fireEvent.change(input, { target: { value: 'Resposta 12' } })
    await waitFor(() => expect(root.scrollTop).toBe(2500))
    fireEvent.keyDown(input, { key: 'Enter' })
    // Typing on: a prefix that matches near the top moves the view, then the query matches nothing.
    fireEvent.change(input, { target: { value: 'Pergunta 0' } })
    await waitFor(() => expect(root.scrollTop).toBe(0))
    fireEvent.change(input, { target: { value: 'xyzzy' } })
    expect(screen.getByText('No results')).toBeInTheDocument()
    await waitFor(() => expect(root.scrollTop).toBe(2500))
  })

  it('closing the find bar restores the position it was opened at', async () => {
    const root = scrollRoot(ROWS.map(value => value.key))
    root.scrollTop = 700
    const onClose = vi.fn()
    render(<ThreadFindBar rows={ROWS} scrollRoot={{ current: root }} scrollTo={(index: number) => { root.scrollTop = index * 100 }} onClose={onClose} />)
    const input = screen.getByRole('searchbox')
    fireEvent.change(input, { target: { value: 'Pergunta 3' } })
    await waitFor(() => expect(root.scrollTop).toBe(600))
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(onClose).toHaveBeenCalled()
    await waitFor(() => expect(root.scrollTop).toBe(700))
  })
})
