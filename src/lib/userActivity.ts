/**
 * OXE-516 · When the person last used the window (a key, a pointer, the wheel, focus, the document shown or hidden),
 * for background polls that slow down while nobody is there. Listeners go on at the first read, in the capture phase.
 */
let last = 0
let on = false
const mark = (): void => { last = Date.now() }

/** True when nothing of the person reached the window for `quietMs` (default 60 s). */
export function isUserIdle(quietMs = 60_000): boolean {
  if (!on) {
    on = true
    mark()
    for (const type of ['keydown', 'pointerdown', 'wheel', 'focus']) window.addEventListener(type, mark, true)
    document.addEventListener('visibilitychange', mark, true)
  }
  return Date.now() - last >= quietMs
}

/** True when the document is shown (not minimized, not hidden). */
export const isDocumentShown = (): boolean => document.visibilityState !== 'hidden'

/** Test-only: count activity from now. */
export const __resetUserActivityForTests = mark
