import { Session } from 'node:inspector/promises'
import type { Profiler } from 'node:inspector'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'

// CPU sampling is opt-in. Keep only compiled line numbers, never script URLs,
// source, argument values, function names or the raw profile.
export function stallFrames(profile: Profiler.Profile, duration: number) {
  const nodes = new Map(profile.nodes.map(node => [node.id, node]))
  const parent = new Map<number, number>()
  for (const node of profile.nodes) for (const child of node.children ?? []) parent.set(child, node.id)
  const count = new Map<string, number>()
  let time = profile.startTime
  for (const [i, sample] of (profile.samples ?? []).entries()) {
    time += profile.timeDeltas?.[i] ?? 0
    if (time < profile.endTime - duration * 1000) continue
    const frames: string[] = []
    let id: number | undefined = sample
    while (id !== undefined && frames.length < 10) {
      const frame = nodes.get(id)?.callFrame
      if (frame?.url.includes('/out/main/')) frames.push((frame.lineNumber + 1) + ':' + (frame.columnNumber + 1))
      id = parent.get(id)
    }
    if (!frames.length) continue
    const key = frames.join(' ')
    count.set(key, (count.get(key) ?? 0) + 1)
  }
  return [...count.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8)
}

export function startStallSampler(directory: string) {
  const session = new Session()
  let timer: NodeJS.Timeout | undefined
  let closed = false
  let rotations = 0
  const stop = () => {
    if (closed) return
    closed = true
    clearInterval(timer)
    session.disconnect()
  }
  async function run() {
    session.connect()
    await session.post('Profiler.enable')
    await session.post('Profiler.setSamplingInterval', { interval: 10000 })
    await session.post('Profiler.start')
    let started = performance.now()
    let previous = started
    let rotating = false
    timer = setInterval(() => {
      if (rotating) return
      const now = performance.now()
      const duration = now - previous
      previous = now
      if (duration < 400 && now - started < 30000) return
      rotating = true
      void session.post('Profiler.stop').then(async ({ profile }) => {
        if (closed) return
        if (duration >= 400) {
          const trace = { at: Date.now(), duration, samples: stallFrames(profile, duration) }
          await writeFile(join(directory, 'main-stall-' + (rotations++ % 4) + '.json'), JSON.stringify(trace))
        }
        if (!closed) await session.post('Profiler.start')
        started = previous = performance.now()
        rotating = false
      }).catch(stop)
    }, 100)
    timer.unref()
  }
  void run().catch(stop)
  return stop
}
