interface ReadingPosition {
  side: 'old' | 'new'
  line: string
  offset: number
}

/** Store a source line instead of a row index. Adjacent replacements share a row in split mode. */
export function readPosition(pane: HTMLElement, previous?: ReadingPosition): ReadingPosition | undefined {
  if (!pane.scrollTop) return
  const rows = pane.querySelectorAll<HTMLElement>('[data-review-old], [data-review-new]')
  const top = pane.getBoundingClientRect().top
  let lo = 0
  let hi = rows.length
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2)
    if (rows[mid].getBoundingClientRect().bottom <= top) lo = mid + 1
    else hi = mid
  }
  const row = rows[lo]
  if (!row) return
  const bounds = row.getBoundingClientRect()
  if (bounds.top >= top + pane.clientHeight) return
  const { reviewOld, reviewNew } = row.dataset
  const old = !reviewNew || (previous?.side === 'old' && previous.line === reviewOld)
  const line = old ? reviewOld : reviewNew
  if (line) return { line, side: old ? 'old' : 'new', offset: bounds.top - top }
}

export function restorePosition(pane: HTMLElement, position: ReadingPosition): void {
  const row = pane.querySelector<HTMLElement>(`[data-review-${position.side}="${position.line}"]`)
  if (row) pane.scrollTop += row.getBoundingClientRect().top - pane.getBoundingClientRect().top - position.offset
}
