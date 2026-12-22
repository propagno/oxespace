import { memoryPressure } from './memoryPressure'

// Only reconstructible presentation work belongs here. Input, approvals, cancellation
// and canonical events never queue behind a preload or a preview.
type Job = { start: () => void; skip: () => void }
export function createWindowWork() {
  const visible = new Set<Job>()
  const idle = new Set<Job>()
  let active = 0
  let warming = false
  function pump(): void {
    const pressured = memoryPressure() !== 'normal'
    if (pressured) for (const job of idle) job.skip()
    while (visible.size && active < (pressured ? 1 : 3)) visible.values().next().value!.start()
    if (!active && !warming && idle.size) idle.values().next().value!.start()
  }
  function schedule<T>(kind: 'visible' | 'idle', task: () => Promise<T>, signal?: AbortSignal): Promise<T | undefined> {
    if (signal?.aborted || (kind === 'idle' && memoryPressure() !== 'normal')) return Promise.resolve(undefined)
    const queue = kind === 'visible' ? visible : idle
    return new Promise((resolve, reject) => {
      const remove = () => {
        queue.delete(job)
        signal?.removeEventListener('abort', job.skip)
      }
      const job = {
        skip() { remove(); resolve(undefined) },
        start() {
          remove()
          if (kind === 'idle') warming = true
          else active++
          void Promise.resolve().then(() => signal?.aborted ? undefined : task()).then(resolve, reject).finally(() => {
            if (kind === 'idle') warming = false
            else active--
            pump()
          })
        }
      }
      signal?.addEventListener('abort', job.skip, { once: true })
      queue.add(job)
      pump()
    })
  }
  return { schedule, stats: () => ({ active, warming, visible: visible.size, idle: idle.size }) }
}
export const windowWork = createWindowWork()
