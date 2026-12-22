import type { BackgroundJobOutputEvent, BackgroundJobUpdateEvent } from '../../../shared/types/background'

// Batch only a synchronous burst (typically one stdout read). Lifecycle events
// are barriers, including a final partial line followed immediately by exit.
export function backgroundBroadcast(
  output: (payload: BackgroundJobOutputEvent | BackgroundJobOutputEvent[]) => void,
  update: (event: BackgroundJobUpdateEvent) => void
) {
  let lines: BackgroundJobOutputEvent[] = []
  let chars = 0
  let scheduled = false
  const flush = (): void => {
    if (!lines.length) return
    const batch = lines
    lines = []
    chars = 0
    output(batch.length === 1 ? batch[0] : batch)
  }
  return {
    emitOutput(event: BackgroundJobOutputEvent): void {
      if (chars + event.data.length > 32 * 1024) flush()
      lines.push(event)
      chars += event.data.length
      if (lines.length === 128) flush()
      if (scheduled) return
      scheduled = true
      queueMicrotask(() => {
        scheduled = false
        flush()
      })
    },
    emitUpdate(event: BackgroundJobUpdateEvent): void {
      flush()
      update(event)
    }
  }
}
