interface ProfileNode {
  id: number
  callFrame: { url?: string; functionName?: string }
}

export interface StartupEvent {
  name: string
  ph: string
  pid: number
  tid: number
  ts: number
  dur?: number
  id?: string
  args?: { data?: {
    startTime?: number
    cpuProfile?: { nodes?: ProfileNode[]; samples?: number[] }
    timeDeltas?: number[]
  } }
}

type Bucket = 'entry' | 'vendor' | 'otherAsset' | 'gc' | 'unattributed'

function bucket({ url, functionName }: ProfileNode['callFrame']): Bucket {
  if (functionName === '(garbage collector)') return 'gc'
  const asset = url?.match(/\/assets\/([\w.-]+)\.js$/)?.[1]
  if (!asset) return 'unattributed'
  if (asset.startsWith('vendor-')) return 'vendor'
  if (asset.startsWith('index-')) return 'entry'
  return 'otherAsset'
}

// Samples, not durations. Chrome emits chunks on a tracing thread, keyed by
// profile id within the renderer. Deltas continue across chunk boundaries.
// Keep only the leaf category. Never emit URLs, function names or stack traces.
export function moduleSamples(renderer: StartupEvent[], commit: StartupEvent, end: number) {
  const spans = renderer.filter(e => e.name === 'v8.evaluateModule' && e.ph === 'X' &&
    e.tid === commit.tid && e.ts < end && e.dur)
  const counts: Record<Bucket, number> = { entry: 0, vendor: 0, otherAsset: 0, gc: 0, unattributed: 0 }
  const profiles = new Map<string, { at: number; nodes: Map<number, Bucket> }>()
  for (const event of renderer) {
    const data = event.args?.data
    if (!event.id || !data || event.pid !== commit.pid) continue
    if (event.name === 'Profile' && event.tid === commit.tid && data.startTime !== undefined) {
      profiles.set(event.id, { at: data.startTime, nodes: new Map() })
    }
    const profile = profiles.get(event.id)
    if (!profile || event.name !== 'ProfileChunk' || !data.cpuProfile) continue
    for (const node of data.cpuProfile.nodes ?? []) profile.nodes.set(node.id, bucket(node.callFrame))
    const samples = data.cpuProfile.samples ?? []
    if (!samples.length) continue
    const deltas = data.timeDeltas
    if (deltas?.length !== samples.length) throw Error('Incomplete CPU sample timestamps')
    for (const [index, id] of samples.entries()) {
      profile.at += deltas[index]
      const at = profile.at
      if (at < end && spans.some(s => at >= s.ts && at < s.ts + (s.dur ?? 0))) {
        counts[profile.nodes.get(id) ?? 'unattributed']++
      }
    }
  }
  return counts
}
