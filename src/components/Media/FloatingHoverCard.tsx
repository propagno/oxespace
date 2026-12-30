import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactElement, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import styles from './FloatingHoverCard.module.css'

export interface FloatingHoverCardProps {
  /** Trigger element; receives hover/focus handlers via wrapper. */
  children: ReactNode | ((open: boolean) => ReactNode)
  /** Card content rendered inside document.body portal while open. */
  content: ReactNode | (() => ReactNode)
  /** Preferred side relative to trigger; flips automatically if viewport clips. */
  preferredSide?: 'top' | 'bottom' | 'right' | 'left'
  /** Open hover-intent delay in ms (default 120ms). */
  openDelay?: number
  /** Close bridge delay in ms so moving into the card or sibling triggers never flickers (default 80ms). */
  closeDelay?: number
  /** Max width in px (default 380). */
  maxWidth?: number
  /** Disable hover card completely. */
  disabled?: boolean
  /** Optional callback when card opens (e.g. lazy hydrate PR summaries). */
  onOpen?: () => void
  /** Extra class on the trigger wrapper. */
  className?: string
  /** Optional test id on the floating card. */
  testId?: string
}

interface Coords {
  top: number
  left: number
  origin: string
}

const GAP = 8
const PAD = 12

function computePosition(
  trigger: DOMRect,
  card: { width: number; height: number },
  preferred: 'top' | 'bottom' | 'right' | 'left'
): Coords {
  const vw = window.innerWidth
  const vh = window.innerHeight

  const fitsTop = trigger.top - GAP - card.height >= PAD
  const fitsBottom = trigger.bottom + GAP + card.height <= vh - PAD
  const fitsRight = trigger.right + GAP + card.width <= vw - PAD
  const fitsLeft = trigger.left - GAP - card.width >= PAD

  let side = preferred
  if (side === 'top' && !fitsTop && fitsBottom) side = 'bottom'
  else if (side === 'bottom' && !fitsBottom && fitsTop) side = 'top'
  else if (side === 'right' && !fitsRight && fitsLeft) side = 'left'
  else if (side === 'left' && !fitsLeft && fitsRight) side = 'right'

  let top: number
  let left: number
  let origin: string

  if (side === 'top' || side === 'bottom') {
    top = side === 'top' ? trigger.top - GAP - card.height : trigger.bottom + GAP
    left = trigger.left + trigger.width / 2 - card.width / 2
    origin = side === 'top' ? 'center bottom' : 'center top'
  } else {
    left = side === 'right' ? trigger.right + GAP : trigger.left - GAP - card.width
    top = trigger.top + trigger.height / 2 - card.height / 2
    origin = side === 'right' ? 'left center' : 'right center'
  }

  left = Math.max(PAD, Math.min(vw - PAD - card.width, left))
  top = Math.max(PAD, Math.min(vh - PAD - card.height, top))
  return { top, left, origin }
}

export function FloatingHoverCard({
  children,
  content,
  preferredSide = 'top',
  openDelay = 120,
  closeDelay = 80,
  maxWidth = 380,
  disabled = false,
  onOpen,
  className,
  testId
}: FloatingHoverCardProps): ReactElement {
  const [open, setOpen] = useState(false)
  const [coords, setCoords] = useState<Coords | null>(null)
  const triggerRef = useRef<HTMLSpanElement | null>(null)
  const cardRef = useRef<HTMLDivElement | null>(null)
  const openTimer = useRef<number | null>(null)
  const closeTimer = useRef<number | null>(null)

  const clearTimers = useCallback(() => {
    if (openTimer.current !== null) { window.clearTimeout(openTimer.current); openTimer.current = null }
    if (closeTimer.current !== null) { window.clearTimeout(closeTimer.current); closeTimer.current = null }
  }, [])

  const scheduleOpen = useCallback(() => {
    if (disabled) return
    if (closeTimer.current !== null) { window.clearTimeout(closeTimer.current); closeTimer.current = null }
    if (open) return
    if (openTimer.current !== null) return
    openTimer.current = window.setTimeout(() => {
      openTimer.current = null
      setOpen(true)
      onOpen?.()
    }, openDelay)
  }, [disabled, open, openDelay, onOpen])

  const scheduleClose = useCallback(() => {
    if (openTimer.current !== null) { window.clearTimeout(openTimer.current); openTimer.current = null }
    if (!open) return
    if (closeTimer.current !== null) window.clearTimeout(closeTimer.current)
    closeTimer.current = window.setTimeout(() => {
      closeTimer.current = null
      if (triggerRef.current?.matches(':hover') || cardRef.current?.matches(':hover')) return
      setOpen(false)
    }, closeDelay)
  }, [open, closeDelay])

  useEffect(() => () => clearTimers(), [clearTimers])

  // Radix dialogs listen at document capture. A visible hint owns the first Escape.
  useEffect(() => {
    if (!open) return
    const dismiss = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      clearTimers()
      setOpen(false)
      // A hint behind a newer modal must never intercept that modal's Escape.
      const dialog = event.target instanceof Element && event.target.closest('[role="dialog"], [role="alertdialog"], dialog[open]')
      if (dialog && !dialog.contains(triggerRef.current)) return
      event.preventDefault()
      event.stopPropagation()
    }
    window.addEventListener('keydown', dismiss, true)
    return () => window.removeEventListener('keydown', dismiss, true)
  }, [open, clearTimers])

  useEffect(() => {
    if (disabled && open) setOpen(false)
  }, [disabled, open])

  const reposition = useCallback(() => {
    const tr = triggerRef.current
    const cd = cardRef.current
    if (!tr || !cd) return
    const rect = tr.getBoundingClientRect()
    const width = cd.offsetWidth || cd.getBoundingClientRect().width || maxWidth
    const height = cd.offsetHeight || cd.getBoundingClientRect().height || 180
    const next = computePosition(rect, { width, height }, preferredSide)
    setCoords(prev => (prev && prev.top === next.top && prev.left === next.left && prev.origin === next.origin ? prev : next))
  }, [maxWidth, preferredSide])

  useLayoutEffect(() => {
    if (!open) { setCoords(null); return }
    reposition()
    const raf = window.requestAnimationFrame(reposition)
    const onResize = () => reposition()
    window.addEventListener('resize', onResize)
    window.addEventListener('scroll', onResize, true)
    let ro: ResizeObserver | null = null
    if (typeof ResizeObserver !== 'undefined' && cardRef.current) {
      ro = new ResizeObserver(onResize)
      ro.observe(cardRef.current)
    }
    return () => {
      window.cancelAnimationFrame(raf)
      window.removeEventListener('resize', onResize)
      window.removeEventListener('scroll', onResize, true)
      ro?.disconnect()
    }
  }, [open, reposition])

  const cardStyle: CSSProperties = coords
    ? { top: coords.top, left: coords.left, maxWidth, transformOrigin: coords.origin }
    : { top: -9999, left: -9999, maxWidth, opacity: 0 }

  return (
    <span
      ref={triggerRef}
      className={className ? `${styles.trigger} ${className}` : styles.trigger}
      onMouseEnter={scheduleOpen}
      onMouseLeave={scheduleClose}
      onFocus={scheduleOpen}
      onBlur={scheduleClose}
      onClickCapture={event => {
        // A plain activator may immediately open a lightbox. Drop its hover bridge now.
        if (typeof children === 'function' || !event.currentTarget.contains(event.target as Node)) return
        clearTimers()
        setOpen(false)
      }}
      onClick={typeof children === 'function' ? event => {
        if (!event.currentTarget.contains(event.target as Node)) return
        event.stopPropagation()
        clearTimers()
        if (!open && !disabled) onOpen?.()
        setOpen(!disabled && !open)
      } : undefined}
    >
      {typeof children === 'function' ? children(open) : children}
      {open && typeof document !== 'undefined' && createPortal(
        <div
          ref={cardRef}
          className={styles.card}
          style={cardStyle}
          data-testid={testId}
          data-positioned={coords ? 'true' : undefined}
          onMouseEnter={scheduleOpen}
          onMouseLeave={scheduleClose}
        >
          {typeof content === 'function' ? content() : content}
        </div>,
        document.body
      )}
    </span>
  )
}
