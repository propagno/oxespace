/**
 * The only part of the idle preload in the boot bundle: the idle scheduler. What to preload, the most recent view,
 * the off switch and when to skip live in ./idlePreload, a chunk loaded once the window is idle.
 */

/** Let the first tree paint before optional chunks compete for parsing time.
 * A user opening the view earlier still starts its chunk directly. */
export function warmAfterPaint(task: () => void): () => void {
  if (typeof requestAnimationFrame !== 'function') return scheduleIdle(task)
  let stopIdle: (() => void) | undefined
  const frame = requestAnimationFrame(() => { stopIdle = scheduleIdle(task) })
  return () => {
    if (stopIdle) stopIdle()
    else cancelAnimationFrame(frame)
  }
}

/** Runs `task` when the window is idle, or after `timeoutMs` at the latest. Returns the cancel function. */
export function scheduleIdle(task: () => void, timeoutMs = 2_000): () => void {
  if (typeof requestIdleCallback === 'function') {
    const id = requestIdleCallback(() => task(), { timeout: timeoutMs })
    return () => cancelIdleCallback(id)
  }
  const id = setTimeout(task, timeoutMs)
  return () => clearTimeout(id)
}
