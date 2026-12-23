/**
 * OXE-568 · A layout change (find in files closed, a pane maximized or restored, a split) must not leave the focus on
 * `<body>`. When the focused element is hidden or removed by the new layout, the browser drops focus there; Ctrl+Shift+F,
 * Ctrl+Shift+Enter and Ctrl+Shift+\ all did. Opening Find in files focuses its own field (SearchPanel).
 * Lives in the workspace surface's chunk, not the renderer entry.
 */
import { useEffect, useRef } from 'react'

/** True when focus sits on a visible element other than the page itself. */
function focusIsVisible(): boolean {
  const active = document.activeElement as HTMLElement | null
  if (!active || active === document.body || !active.isConnected) return false
  // A hidden ancestor (display: none, a hidden workspace host) leaves the element focused but unreachable.
  return active.getClientRects().length > 0
}

function paneContainer(paneId: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-testid="pane-container"][data-pane-id="${paneId.replace(/["\\]/g, '\\$&')}"]`)
}

/**
 * After the layout settles (two frames: the grid re-renders, then the pane is measurable), focus the pane `paneId()`
 * names: its terminal when it has one, else the pane itself. `whenLost` leaves a visible focus where it is. A pane that
 * is not on screen (another workspace) is never focused.
 */
export function focusPaneAfterLayout(paneId: () => string | null | undefined, options: { whenLost?: boolean } = {}): void {
  requestAnimationFrame(() => requestAnimationFrame(() => {
    const id = paneId()
    const pane = id ? paneContainer(id) : null
    if (!id || !pane || pane.getClientRects().length === 0) return
    if (options.whenLost && focusIsVisible()) return
    if (pane.contains(document.activeElement) && focusIsVisible()) return
    window.dispatchEvent(new CustomEvent('oxe:focus-pane', { detail: { paneId: id } }))
    // Panes without a terminal (browser, editor) do not answer the event: the pane container takes the focus.
    if (!focusIsVisible() || !pane.contains(document.activeElement)) pane.focus({ preventScroll: true })
  }))
}

/**
 * The workspace surface's guard: when the layout changes (maximize or restore, Find in files closed, a pane added or
 * removed) and the focus was lost with it, the active pane takes it. A focus still on something visible stays there,
 * so a refused split changes nothing.
 */
export function useLayoutFocusGuard(activePaneId: string | null, layoutKey: string): void {
  const active = useRef(activePaneId)
  active.current = activePaneId
  const first = useRef(true)
  useEffect(() => {
    if (first.current) { first.current = false; return }
    focusPaneAfterLayout(() => active.current, { whenLost: true })
  }, [layoutKey])
}
