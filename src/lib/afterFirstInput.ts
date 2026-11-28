/**
 * OXE-505 · Runs `task` once the person has first pressed a pointer or a key, at the next idle moment, so heavy warm-up
 * work (Monaco's evaluation, ~170–270 ms on CI) never lands while the window is still coming up. `fallbackMs` after the
 * call it runs anyway. Returns the cancel.
 */
export function afterFirstInput(task: () => void, fallbackMs = 20_000, target: Pick<Window, 'addEventListener' | 'removeEventListener'> = window): () => void {
  let done = false
  let fallback: ReturnType<typeof setTimeout> | null = null
  const stop = (): void => {
    target.removeEventListener('pointerdown', go, true)
    target.removeEventListener('keydown', go, true)
    if (fallback !== null) clearTimeout(fallback)
  }
  function go(): void {
    if (done) return
    done = true
    stop()
    const idle = (globalThis as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => void }).requestIdleCallback
    if (idle) idle(task, { timeout: 2_000 })
    else setTimeout(task, 0)
  }
  target.addEventListener('pointerdown', go, true)
  target.addEventListener('keydown', go, true)
  fallback = setTimeout(go, fallbackMs)
  return () => { done = true; stop() }
}
