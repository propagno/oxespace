/** Keep presentation polling dormant in a hidden window and catch up on return. */
export function visibleInterval(tick: () => void, ms: number, immediate = false): () => void {
  let timer: number | undefined
  function stop() {
    if (timer !== undefined) window.clearInterval(timer)
    timer = undefined
  }
  let nativeVisible = true
  function start(refresh: boolean) {
    if (!nativeVisible || document.hidden || timer !== undefined) return
    timer = window.setInterval(tick, ms)
    if (refresh) tick()
  }
  function sync() {
    if (!nativeVisible || document.hidden) stop()
    else start(true)
  }
  document.addEventListener('visibilitychange', sync)
  let attached = false
  const unsubscribe = window.oxe?.diagnostics?.onWindowVisible?.(value => {
    nativeVisible = value
    if (attached) sync()
  })
  attached = true
  start(immediate)
  return () => {
    unsubscribe?.()
    document.removeEventListener('visibilitychange', sync)
    stop()
  }
}
