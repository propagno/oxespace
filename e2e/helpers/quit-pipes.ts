import type { ChildProcess } from 'node:child_process'
import type { Readable } from 'node:stream'

export interface QuitPipe {
  fd: number
  eofMs: number | null
  closedMs: number | null
}

/** Observe EOF independently of ChildProcess.close. Never consume, resume or destroy a pipe.
 * The e2e close guard can destroy the local ends later, which is not evidence of EOF. */
export function observeQuitPipes(child: ChildProcess) {
  const started = performance.now()
  const now = () => Math.round(performance.now() - started)
  const listeners: Array<() => void> = []
  const pipes: QuitPipe[] = []
  for (const [fd, stream] of child.stdio.entries()) {
    if (fd === 0 || !stream || !('readableEnded' in stream)) continue
    const input: Readable = stream
    const pipe = { fd, eofMs: input.readableEnded ? 0 : null, closedMs: input.closed ? 0 : null }
    pipes.push(pipe)
    const end = () => { pipe.eofMs = now() }
    const close = () => { pipe.closedMs = now() }
    input.once('end', end)
    input.once('close', close)
    listeners.push(() => {
      input.off('end', end)
      input.off('close', close)
    })
  }
  return {
    snapshot: () => pipes.map(pipe => ({ ...pipe })),
    dispose: () => { for (const remove of listeners) remove() }
  }
}
