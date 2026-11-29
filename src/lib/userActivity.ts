/**
 * OXE-516 · When the person last used the window, for background polls that slow down while nobody is there.
 *
 * Any key, pointer or wheel in the window, the window getting focus, or the document becoming visible counts. The
 * listeners are installed once, on the first read, passive and in the capture phase, so no handler can hide an event.
 */
let lastActiveAt = 0
let installed = false

function mark(): void { lastActiveAt = Date.now() }

function install(): void {
  if (installed || typeof window === 'undefined') return
  installed = true
  lastActiveAt = Date.now()
  const options: AddEventListenerOptions = { capture: true, passive: true }
  for (const type of ['keydown', 'pointerdown', 'wheel']) window.addEventListener(type, mark, options)
  window.addEventListener('focus', mark, options)
  document.addEventListener('visibilitychange', () => { if (document.visibilityState !== 'hidden') mark() }, options)
}

/** True when nothing of the person reached the window for `quietMs` (default 60 s). */
export function isUserIdle(quietMs = 60_000): boolean {
  install()
  return Date.now() - lastActiveAt >= quietMs
}

/** True when the document is shown (not minimized, not a hidden tab). */
export function isDocumentShown(): boolean {
  return typeof document === 'undefined' || (!document.hidden && document.visibilityState !== 'hidden')
}

/** Test-only: forget the listeners and count activity from now. */
export function __resetUserActivityForTests(): void {
  lastActiveAt = Date.now()
}
