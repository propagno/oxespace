import { act, render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { ThreadSnapshot } from '../../shared/types/thread'
import { useThreadScrollAnchor } from '../../src/components/Threads/useThreadScrollAnchor'

const snapshot = {
  thread: { id: 'thread-late' },
  events: [{ type: 'message', id: 'a1', role: 'assistant', text: 'x' }]
} as unknown as ThreadSnapshot

function Conversation({ following }: { following?: (anchor: ReturnType<typeof useThreadScrollAnchor>) => void }) {
  const anchor = useThreadScrollAnchor(snapshot, 'thread-late')
  following?.(anchor)
  return <div ref={anchor.timeline} data-testid="timeline"><div ref={anchor.content} data-testid="content"><p>answer</p></div></div>
}

/**
 * OXE-494 · A row's late content (the markdown worker's HTML replacing the plain first render) grows the conversation
 * between frames. Following the bottom, the conversation is pinned right after that DOM change, before the next frame,
 * instead of one frame later by the ResizeObserver (e2e/thread-jitter.spec.ts saw one frame 2 px off the bottom).
 */
describe('a following conversation stays at the bottom when a row swaps in its late content', () => {
  it('skips synchronous geometry reads on appended text and respects manual scroll before the observer runs', async () => {
    let anchor: ReturnType<typeof useThreadScrollAnchor>
    function Stream({ text }: { text: string }) {
      const value = { ...snapshot, events: [{ ...snapshot.events[0], text }] } as ThreadSnapshot
      anchor = useThreadScrollAnchor(value, 'thread-late')
      return <div ref={anchor.timeline} data-testid="stream"><div ref={anchor.content}>{text}</div></div>
    }
    const view = render(<Stream text="a" />)
    const el = view.getByTestId('stream')
    let reads = 0, height = 900, top = 0
    Object.defineProperty(el, 'scrollHeight', { get: () => height })
    Object.defineProperty(el, 'clientHeight', { get: () => { reads++; return 500 } })
    Object.defineProperty(el, 'scrollTop', { get: () => top, set: (v: number) => { top = Math.min(v, height - 500) } })
    // First visible snapshot restores the scroll anchor.
    await act(async () => { view.rerender(<Stream text="ab" />) })
    expect(top).toBe(400)
    reads = 0
    height = 960
    view.rerender(<Stream text="abc" />)
    expect(reads).toBe(0)
    await act(async () => { await Promise.resolve() })
    expect(top).toBe(460)
    height = 980
    view.rerender(<Stream text="abcd" />)
    anchor!.timelineProps.onWheel({ deltaY: -10 })
    top = 100
    await act(async () => { await Promise.resolve() })
    expect(top).toBe(100)
    view.unmount()
  })

  it('pins to the bottom right after the mutation, and leaves a reader who scrolled up alone', async () => {
    let anchor: ReturnType<typeof useThreadScrollAnchor> | null = null
    const view = render(<Conversation following={value => { anchor = value }} />)
    const el = view.getByTestId('timeline')
    const size = { scrollHeight: 1000, clientHeight: 500 }
    let top = 0
    Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => size.scrollHeight })
    Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => size.clientHeight })
    Object.defineProperty(el, 'scrollTop', { configurable: true, get: () => Math.min(top, size.scrollHeight - size.clientHeight), set: (value: number) => { top = value } })
    el.scrollTop = 500

    // The worker's result arrives: the answer becomes 2 px taller.
    const content = view.getByTestId('content')
    size.scrollHeight = 1002
    await act(async () => {
      content.querySelector('p')!.replaceWith(Object.assign(document.createElement('pre'), { textContent: 'answer, highlighted' }))
      await Promise.resolve()
    })
    expect(el.scrollTop).toBe(502)

    // A reader who left the end is not pulled back down.
    anchor!.following.current = false
    el.scrollTop = 200
    size.scrollHeight = 1010
    await act(async () => {
      content.appendChild(document.createElement('p'))
      await Promise.resolve()
    })
    expect(el.scrollTop).toBe(200)
    view.unmount()
  })
})
