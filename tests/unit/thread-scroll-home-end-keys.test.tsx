import { act, fireEvent, render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { ThreadSnapshot } from '../../shared/types/thread'
import { useThreadScrollAnchor } from '../../src/components/Threads/useThreadScrollAnchor'

const snapshot = {
  thread: { id: 'thread-keys' },
  events: [{ type: 'message', id: 'a1', role: 'assistant', text: 'x' }]
} as unknown as ThreadSnapshot

function Conversation({ onAnchor }: { onAnchor: (anchor: ReturnType<typeof useThreadScrollAnchor>) => void }) {
  const anchor = useThreadScrollAnchor(snapshot, 'thread-keys')
  onAnchor(anchor)
  return <div ref={anchor.timeline} tabIndex={0} data-testid="timeline" {...anchor.timelineProps}>
    <div ref={anchor.content} data-testid="content"><p>answer</p><button type="button">Copy</button></div>
  </div>
}

/** jsdom lays nothing out: the test sets the scroller's geometry, and scrollTop stays within the range as in a browser. */
function withGeometry(el: HTMLElement, size: { scrollHeight: number; clientHeight: number }) {
  let top = 0
  Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => size.scrollHeight })
  Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => size.clientHeight })
  Object.defineProperty(el, 'scrollTop', { configurable: true, get: () => top, set: (value: number) => { top = Math.max(0, Math.min(value, size.scrollHeight - size.clientHeight)) } })
}

/** Rows measured on the way to the end (estimate → real height) make the conversation taller after the key. */
async function rowsSettle(content: HTMLElement, size: { scrollHeight: number }, grownBy: number) {
  size.scrollHeight += grownBy
  await act(async () => {
    content.appendChild(document.createElement('p'))
    await Promise.resolve()
  })
}

/**
 * e2e/thread-view.spec.ts (CI, E2E linux 4/4): End on a long, virtualized conversation stopped 430 px short of the end
 * and stayed there. The browser's End is a smooth scroll aimed at the scroll range of the moment the key is pressed; the
 * rows it passes are measured on the way and move the end. The conversation now handles Home and End itself.
 */
describe('Home and End on the conversation go to its start and its end, whatever the rows measure on the way', () => {
  it('End lands on the end and stays there while the rows settle; Home lands on the start and stays there', async () => {
    let anchor: ReturnType<typeof useThreadScrollAnchor> | null = null
    const view = render(<Conversation onAnchor={value => { anchor = value }} />)
    const el = view.getByTestId('timeline'), content = view.getByTestId('content')
    const size = { scrollHeight: 10_000, clientHeight: 500 }
    withGeometry(el, size)
    // The reader scrolled up to the start: not following.
    anchor!.following.current = false
    el.scrollTop = 0

    expect(fireEvent.keyDown(el, { key: 'End' })).toBe(false)
    expect(el.scrollTop).toBe(9_500)
    expect(anchor!.following.current).toBe(true)
    expect(anchor!.showEnd).toBe(false)
    await rowsSettle(content, size, 430)
    expect(size.scrollHeight - size.clientHeight - el.scrollTop).toBe(0)

    expect(fireEvent.keyDown(el, { key: 'Home' })).toBe(false)
    expect(el.scrollTop).toBe(0)
    expect(anchor!.following.current).toBe(false)
    await rowsSettle(content, size, 200)
    expect(el.scrollTop).toBe(0)
    view.unmount()
  })

  it('leaves End to a control inside a message, and Shift+End to the selection', () => {
    let anchor: ReturnType<typeof useThreadScrollAnchor> | null = null
    const view = render(<Conversation onAnchor={value => { anchor = value }} />)
    const el = view.getByTestId('timeline')
    withGeometry(el, { scrollHeight: 10_000, clientHeight: 500 })
    anchor!.following.current = false
    el.scrollTop = 0

    expect(fireEvent.keyDown(view.getByRole('button', { name: 'Copy' }), { key: 'End' })).toBe(true)
    expect(fireEvent.keyDown(el, { key: 'End', shiftKey: true })).toBe(true)
    expect(el.scrollTop).toBe(0)
    expect(anchor!.following.current).toBe(false)
    view.unmount()
  })
})
