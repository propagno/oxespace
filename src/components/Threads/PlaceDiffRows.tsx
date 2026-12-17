import { useEffect, useRef, useState, type ReactElement } from 'react'

const BLOCK_ROWS = 48
type Listener = (entry: IntersectionObserverEntry) => void
const panels = new WeakMap<Element, { observer: IntersectionObserver; listeners: Map<Element, Listener> }>()

// One observer per scrolling panel, including when several checkouts are open.
function observe(block: HTMLElement, listener: Listener): () => void {
  const root = block.closest('.places-changes')!
  let panel = panels.get(root)
  if (!panel) {
    const listeners = new Map<Element, Listener>()
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) listeners.get(entry.target)?.(entry)
    }, { root, rootMargin: '600px 0px' })
    panel = { observer, listeners }
    panels.set(root, panel)
  }
  const { observer, listeners } = panel
  listeners.set(block, listener)
  observer.observe(block)
  return () => {
    observer.unobserve(block)
    listeners.delete(block)
    if (!listeners.size) {
      observer.disconnect()
      panels.delete(root)
    }
  }
}

function Block({ count, children }: { count: number; children: () => ReactElement[] }): ReactElement {
  const ref = useRef<HTMLDivElement>(null)
  const [visible, setVisible] = useState(false)
  const [focused, setFocused] = useState(false)
  const [height, setHeight] = useState<number>()
  useEffect(() => {
    const block = ref.current!
    return observe(block, entry => {
      // Keep the measured height for wrapped text and inline comments.
      if (!entry.isIntersecting && block.childElementCount) setHeight(entry.boundingClientRect.height || undefined)
      setVisible(entry.isIntersecting)
    })
  }, [])
  const mounted = visible || focused
  return <div ref={ref} onFocus={() => setFocused(true)}
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false) }}
    style={mounted ? undefined : { height: height ?? `calc(var(--control-sm, 24px) * ${count})` }}>
    {mounted && children()}
  </div>
}

export function PlaceDiffRows<T>({ rows, windowed, children }: {
  rows: T[]
  windowed: boolean
  children: (row: T, index: number) => ReactElement
}): ReactElement {
  if (!windowed || typeof IntersectionObserver === 'undefined') return <>{rows.map(children)}</>
  return <>{Array.from({ length: Math.ceil(rows.length / BLOCK_ROWS) }, (_, index) => {
    const start = index * BLOCK_ROWS
    const end = Math.min(start + BLOCK_ROWS, rows.length)
    return <Block key={start} count={end - start}>
      {() => rows.slice(start, end).map((row, i) => children(row, start + i))}
    </Block>
  })}</>
}
