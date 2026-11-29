/**
 * OXE-568 · A layout command run from the keyboard (find in files, maximize or restore a pane, split) must leave the
 * focus on something the person can see and type into. When the focused element is hidden or removed by the new
 * layout (the closed panel, the panes hidden by maximize), the browser drops focus on `<body>`.
 */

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
 * names: its terminal when it has one, else the pane itself. `whenLost` leaves a visible focus where it is.
 */
export function focusPaneAfterLayout(paneId: () => string | null | undefined, options: { whenLost?: boolean } = {}): void {
  requestAnimationFrame(() => requestAnimationFrame(() => {
    const id = paneId()
    if (!id) return
    const pane = paneContainer(id)
    if (options.whenLost && focusIsVisible()) return
    if (pane?.contains(document.activeElement) && focusIsVisible()) return
    window.dispatchEvent(new CustomEvent('oxe:focus-pane', { detail: { paneId: id } }))
    // Panes without a terminal (browser, editor) do not answer the event: the pane container takes the focus.
    if (!focusIsVisible() || !pane?.contains(document.activeElement)) pane?.focus({ preventScroll: true })
  }))
}

/** Find in files: opening puts the focus in its query field, closing gives it back to the active pane. */
export function toggleSearchWithFocus(open: boolean, setOpen: (open: boolean) => void, paneId: () => string | null | undefined): void {
  setOpen(open)
  if (!open) { focusPaneAfterLayout(paneId); return }
  requestAnimationFrame(() => requestAnimationFrame(() => {
    document.querySelector<HTMLInputElement>('[data-testid="search-panel"] input')?.focus()
  }))
}
