import { useEffect, useState, type ReactElement } from 'react'
import { createPortal } from 'react-dom'
import styles from './TitleTooltips.module.css'

const DELAY_MS = 400
const CLICK_SUPPRESS_MS = 450
const CHROME = 44
const EDGE = 8
const SKIP = '.xterm, iframe, webview, [data-native-title]'

interface Tip { text: string; x: number; y: number; below: boolean }
type TriggerSource = 'pointer' | 'keyboard'

function hasLayoutGeometry(): boolean {
  return document.documentElement.getBoundingClientRect().width > 0 || document.body.getBoundingClientRect().width > 0
}

function isTruncated(target: HTMLElement): boolean {
  if (target.scrollWidth > target.clientWidth + 1) return true
  const style = window.getComputedStyle(target)
  if (style.display === 'inline' || (target.clientWidth === 0 && target.scrollWidth === 0)) {
    let box: HTMLElement | null = target.parentElement
    while (box && box.clientWidth === 0 && box.scrollWidth === 0) {
      box = box.parentElement
    }
    if (box) {
      if (box.scrollWidth > box.clientWidth + 1) return true
      const boxStyle = window.getComputedStyle(box)
      const clips = boxStyle.overflowX === 'hidden' || boxStyle.overflowX === 'clip' || boxStyle.textOverflow === 'ellipsis'
      if (clips && target.getBoundingClientRect().width > box.clientWidth + 1) return true
    }
  }
  for (const child of Array.from(target.children)) {
    if (child instanceof HTMLElement && child.scrollWidth > child.clientWidth + 1) return true
  }
  return false
}

function isTargetInvalid(target: HTMLElement, hadVisibleRect: boolean, source: TriggerSource | null): boolean {
  if (!target.isConnected) return true
  if (target.closest('[hidden], [inert]')) return true
  const style = window.getComputedStyle(target)
  if (style.display === 'none' || style.visibility === 'hidden') return true
  const rect = target.getBoundingClientRect()
  const hasLayout = hadVisibleRect || hasLayoutGeometry()
  if (hasLayout && (rect.width === 0 || rect.height === 0)) return true
  if (source === 'pointer' && hasLayout && typeof document.elementFromPoint === 'function') {
    const topEl = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
    if (topEl && !target.contains(topEl) && !topEl.contains(target)) return true
  }
  return false
}

/**
 * Shows every native `title` hint as a styled tooltip that follows the theme.
 * Pointer hover and keyboard focus (the last input was a key, not :focus-visible) both wait 400 ms.
 * Tab only moves focus: it must not dismiss the hint that focus starts. Escape and leaving restore the title.
 * The attribute is lifted off the element while the hint is pending or visible and restored afterwards,
 * so accessible names and tests that read `title` at rest are unchanged.
 */
export function TitleTooltips(): ReactElement | null {
  const [tip, setTip] = useState<Tip | null>(null)

  useEffect(() => {
    let current: HTMLElement | null = null
    let text = ''
    let timer = 0
    let lastWasKey = false
    let triggeredBy: TriggerSource | null = null
    let hadVisibleRect = false
    let suppressPointerUntil = 0
    let observer: MutationObserver | null = null

    const stopObserving = (): void => {
      observer?.disconnect()
      observer = null
    }
    const restore = (): void => {
      window.clearTimeout(timer)
      timer = 0
      stopObserving()
      if (current && text && !current.hasAttribute('title')) current.setAttribute('title', text)
      current = null; text = ''; triggeredBy = null; hadVisibleRect = false
      setTip(null)
    }
    const startObserving = (): void => {
      stopObserving()
      if (typeof MutationObserver === 'undefined' || !document.body) return
      observer = new MutationObserver(() => {
        if (!current) { stopObserving(); return }
        if (isTargetInvalid(current, hadVisibleRect, triggeredBy)) restore()
      })
      observer.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['hidden', 'style', 'class', 'inert', 'aria-hidden']
      })
    }
    const dismissPointer = (): void => {
      lastWasKey = false
      suppressPointerUntil = Date.now() + CLICK_SUPPRESS_MS
      restore()
    }
    const begin = (target: HTMLElement, source: TriggerSource): void => {
      if (target === current || target.closest(SKIP)) return
      const title = target.getAttribute('title')?.trim()
      if (!title) return
      restore()
      current = target; text = title; triggeredBy = source
      const initialRect = target.getBoundingClientRect()
      hadVisibleRect = initialRect.width > 0 && initialRect.height > 0
      target.removeAttribute('title')
      startObserving()
      // Truncation-only tooltips suppress the native OS box while only rendering when ellipsized.
      if (target.hasAttribute('data-truncate-tip') && hadVisibleRect && !isTruncated(target)) {
        return
      }
      timer = window.setTimeout(() => {
        if (!current || current !== target || isTargetInvalid(target, hadVisibleRect, source)) { restore(); return }
        if (target.hasAttribute('data-truncate-tip') && !isTruncated(target)) { return }
        const rect = target.getBoundingClientRect()
        if (rect.width > 0 && rect.height > 0) hadVisibleRect = true
        const below = rect.bottom + 40 < window.innerHeight
        setTip({ text, x: rect.left + rect.width / 2, y: below ? rect.bottom + 6 : Math.max(rect.top - 6, CHROME), below })
      }, DELAY_MS)
    }
    const titled = (node: EventTarget | null): HTMLElement | null =>
      (node instanceof Element ? (node.closest('[title]') as HTMLElement | null) : null)
    const leave = (next: EventTarget | null): void => {
      if (!current || (next instanceof Node && current.contains(next))) return
      restore()
    }
    const docListeners: Array<[keyof DocumentEventMap, EventListener]> = [
      ['pointerover', (e) => {
        const pe = e as PointerEvent
        if (pe.pointerType === 'touch' || Date.now() < suppressPointerUntil) return
        const t = titled(pe.target)
        if (t) begin(t, 'pointer')
      }],
      ['pointerout', (e) => leave((e as PointerEvent).relatedTarget)],
      ['pointerdown', dismissPointer],
      ['click', dismissPointer],
      ['auxclick', dismissPointer],
      ['contextmenu', dismissPointer],
      ['keydown', (e) => { lastWasKey = true; if ((e as KeyboardEvent).key !== 'Tab') restore() }],
      ['focusin', (e) => { if (lastWasKey) { const t = titled(e.target); if (t) begin(t, 'keyboard') } }],
      ['focusout', (e) => leave((e as FocusEvent).relatedTarget)],
      ['scroll', (e) => {
        if (!current) return
        const target = e.target
        if (target === document || target === document.documentElement || (target instanceof Node && target.contains(current))) {
          restore()
        }
      }],
      ['visibilitychange', restore]
    ]
    const winListeners: Array<[keyof WindowEventMap, EventListener]> = [
      ['blur', restore],
      ['resize', restore],
      ['hashchange', restore],
      ['popstate', restore]
    ]
    for (const [ev, fn] of docListeners) document.addEventListener(ev, fn, true)
    for (const [ev, fn] of winListeners) window.addEventListener(ev, fn)
    return () => {
      restore()
      for (const [ev, fn] of docListeners) document.removeEventListener(ev, fn, true)
      for (const [ev, fn] of winListeners) window.removeEventListener(ev, fn)
    }
  }, [])

  if (!tip) return null
  const clamp = (el: HTMLDivElement | null): void => {
    if (!el) return
    const half = (el.getBoundingClientRect().width || el.offsetWidth) / 2
    const min = EDGE + half
    el.style.left = `${Math.min(Math.max(tip.x, min), Math.max(min, window.innerWidth - EDGE - half))}px`
  }
  return createPortal(
    <div ref={clamp} role="tooltip" className={styles.tip} style={{ left: Math.min(Math.max(tip.x, EDGE), Math.max(EDGE, window.innerWidth - EDGE)), top: tip.y, transform: tip.below ? 'translateX(-50%)' : 'translate(-50%, -100%)' }}>{tip.text}</div>,
    document.body
  )
}
