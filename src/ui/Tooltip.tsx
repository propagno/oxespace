import { createContext, useContext, useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react'
import { Tooltip as RadixTooltip } from 'radix-ui'
import styles from './Overlay.module.css'

const TooltipProviderContext = createContext(false)

/** Wrap the app once so tooltips share their open and skip delays. */
export function TooltipProvider({ children, delayDuration = 400, skipDelayDuration = 300 }: { children: ReactNode; delayDuration?: number; skipDelayDuration?: number }): ReactElement {
  return <TooltipProviderContext.Provider value={true}>
    <RadixTooltip.Provider delayDuration={delayDuration} skipDelayDuration={skipDelayDuration}>{children}</RadixTooltip.Provider>
  </TooltipProviderContext.Provider>
}

/** A short hint on hover and keyboard focus. Never the only place for information a person needs. */
export function Tooltip({ content, children, side = 'top' }: { content: ReactNode; children: ReactElement; side?: 'top' | 'right' | 'bottom' | 'left' }): ReactElement {
  const hasTooltipProvider = useContext(TooltipProviderContext)
  const [open, setOpen] = useState(false)
  const suppressUntilLeave = useRef(false)
  const dismiss = () => {
    suppressUntilLeave.current = true
    setOpen(false)
  }
  useEffect(() => {
    if (!open) return
    const closeOpen = () => setOpen(false)
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape' || event.ctrlKey || event.metaKey) setOpen(false)
    }
    window.addEventListener('pointerdown', closeOpen, true)
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('scroll', closeOpen, true)
    window.addEventListener('blur', closeOpen)
    return () => {
      window.removeEventListener('pointerdown', closeOpen, true)
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('scroll', closeOpen, true)
      window.removeEventListener('blur', closeOpen)
    }
  }, [open])
  const root = <RadixTooltip.Root open={open} onOpenChange={next => {
    if (next && suppressUntilLeave.current) return
    setOpen(next)
  }}>
    {/* Inside a dialog a focus-opened tooltip would take the first Escape away from the dialog, so only hover opens it there. */}
    <RadixTooltip.Trigger asChild
      onPointerDown={dismiss}
      onClick={dismiss}
      onPointerLeave={() => { suppressUntilLeave.current = false }}
      onBlur={() => { suppressUntilLeave.current = false; setOpen(false) }}
      onFocus={event => { if (event.currentTarget.closest('[role="dialog"], [role="alertdialog"]')) event.preventDefault() }}>
      {children}
    </RadixTooltip.Trigger>
    <RadixTooltip.Portal><RadixTooltip.Content className={styles.tooltip} side={side} sideOffset={6} avoidCollisions={true} collisionPadding={8}>{content}</RadixTooltip.Content></RadixTooltip.Portal>
  </RadixTooltip.Root>
  // Fallback provider only when rendered in isolation (unit tests) without an ancestor TooltipProvider.
  return hasTooltipProvider ? root : <RadixTooltip.Provider delayDuration={400} skipDelayDuration={300}>{root}</RadixTooltip.Provider>
}
