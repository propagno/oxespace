import { useEffect, useId, useState, type ReactElement } from 'react'
import { createPortal } from 'react-dom'
import styles from './TitleTooltips.module.css'

const DELAY_MS = 400
const CLICK_SUPPRESS_MS = 450
const CHROME = 44
const EDGE = 8
const SKIP = '.xterm, iframe, webview, [data-native-title]'

interface Tip { text: string; anchor: DOMRect; preferAbove: boolean }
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
  const tipId = useId()

  useEffect(() => {
    let current: HTMLElement | null = null
    let text = ''
    let timer = 0
    let leaveTimer = 0
    let temporaryName = false
    let visible = false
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
      window.clearTimeout(leaveTimer)
      timer = 0
      stopObserving()
      if (current && temporaryName && current.getAttribute('aria-label') === text) current.removeAttribute('aria-label')
      const ids = current?.getAttribute('aria-describedby')?.split(/\s+/)
      if (current && ids?.includes(tipId)) {
        const remaining = ids.filter(id => id !== tipId).join(' ')
        if (remaining) current.setAttribute('aria-describedby', remaining)
        else current.removeAttribute('aria-describedby')
      }
      if (current && text && !current.hasAttribute('title')) current.setAttribute('title', text)
      temporaryName = false
      visible = false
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
      // Icon-only controls can still depend on the legacy title as their accessible name.
      temporaryName = target.matches('button, a[href], [role="button"], [role="menuitem"]')
        && !target.matches('[aria-label], [aria-labelledby]')
        && !target.textContent?.trim() && !target.querySelector('[alt], [aria-label], [aria-labelledby]')
        && !(target instanceof HTMLButtonElement && target.labels.length)
      if (temporaryName) target.setAttribute('aria-label', title)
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
        const name = target.getAttribute('aria-label') ?? target.textContent?.trim()
        if (text !== name) {
          const ids = target.getAttribute('aria-describedby')
          target.setAttribute('aria-describedby', ids ? `${ids} ${tipId}` : tipId)
        }
        visible = true
        setTip({ text, anchor: rect, preferAbove: !!target.closest('[data-tooltip-side="top"]') })
      }, DELAY_MS)
    }
    const titled = (node: EventTarget | null): HTMLElement | null =>
      (node instanceof Element ? (node.closest('[title]') as HTMLElement | null) : null)
    const within = (next: EventTarget | null): boolean =>
      next instanceof Node && Boolean(current?.contains(next) || document.getElementById(tipId)?.contains(next))
    const leave = (next: EventTarget | null, pointer = false): void => {
      if (!current || within(next)) return
      if (pointer && triggeredBy === 'keyboard' && current.contains(document.activeElement)) return
      if (pointer && visible && hadVisibleRect && next) {
        window.clearTimeout(leaveTimer)
        leaveTimer = window.setTimeout(restore, 180)
        return
      }
      restore()
    }
    const docListeners: Array<[keyof DocumentEventMap, EventListener]> = [
      ['pointerover', (e) => {
        const pe = e as PointerEvent
        if (pe.pointerType === 'touch' || Date.now() < suppressPointerUntil) return
        if (current && within(pe.target)) { window.clearTimeout(leaveTimer); return }
        const t = titled(pe.target)
        if (t) begin(t, 'pointer')
      }],
      ['pointerout', (e) => leave((e as PointerEvent).relatedTarget, true)],
      ['pointerdown', dismissPointer],
      ['click', dismissPointer],
      ['auxclick', dismissPointer],
      ['contextmenu', dismissPointer],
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
    const onKey = (event: KeyboardEvent): void => {
      lastWasKey = true
      if (event.key === 'Escape' && visible) {
        event.preventDefault()
        event.stopPropagation()
      }
      if (event.key !== 'Tab') restore()
    }
    window.addEventListener('keydown', onKey, true)
    for (const [ev, fn] of docListeners) document.addEventListener(ev, fn, true)
    for (const [ev, fn] of winListeners) window.addEventListener(ev, fn)
    return () => {
      restore()
      window.removeEventListener('keydown', onKey, true)
      for (const [ev, fn] of docListeners) document.removeEventListener(ev, fn, true)
      for (const [ev, fn] of winListeners) window.removeEventListener(ev, fn)
    }
  }, [tipId])

  if (!tip) return null
  const clamp = (el: HTMLDivElement | null): void => {
    if (!el) return
    const rect = el.getBoundingClientRect()
    const anchor = tip.anchor
    const below = window.innerHeight - EDGE - anchor.bottom
    const above = anchor.top - CHROME
    // Controls above a native view can keep their hint outside the guest when space permits.
    const placeBelow = tip.preferAbove && above >= rect.height + 6 ? false : below >= rect.height + 6 || below >= above
    const top = placeBelow ? anchor.bottom + 6 : anchor.top - rect.height - 6
    const left = anchor.left + (anchor.width - rect.width) / 2
    el.style.left = `${Math.max(EDGE, Math.min(left, window.innerWidth - EDGE - rect.width))}px`
    el.style.top = `${Math.max(CHROME, Math.min(top, window.innerHeight - EDGE - rect.height))}px`
    el.dataset.side = placeBelow ? 'bottom' : 'top'
  }
  return createPortal(
    <div id={tipId} ref={clamp} role="tooltip" className={styles.tip}>{tip.text}</div>,
    document.body
  )
}
