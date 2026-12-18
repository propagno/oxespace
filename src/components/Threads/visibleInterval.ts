/** Report the initial state and changes, including native minimization without a DOM event. */
export function observeWindowVisibility(listener: (visible: boolean) => void): () => void {
  let nativeVisible = true
  let previous: boolean | undefined
  function sync() {
    const visible = nativeVisible && !document.hidden
    if (previous === visible) return
    previous = visible
    listener(visible)
  }
  document.addEventListener('visibilitychange', sync)
  let attached = false
  const unsubscribe = window.oxe?.diagnostics?.onWindowVisible?.(value => {
    nativeVisible = value
    if (attached) sync()
  })
  attached = true
  sync()
  return () => {
    attached = false
    unsubscribe?.()
    document.removeEventListener('visibilitychange', sync)
  }
}

/** Keep presentation polling dormant in a hidden window and catch up on return. */
export function visibleInterval(tick: () => void, ms: number, immediate = false): () => void {
  let timer: number | undefined
  function stop() {
    if (timer !== undefined) window.clearInterval(timer)
    timer = undefined
  }
  const unsubscribe = observeWindowVisibility(visible => {
    if (visible) {
      timer = window.setInterval(tick, ms)
      if (immediate) tick()
    } else stop()
    immediate = true
  })
  return () => {
    unsubscribe()
    stop()
  }
}
