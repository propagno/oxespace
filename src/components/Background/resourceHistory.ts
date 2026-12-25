import { batchKind } from '../../../shared/batch-command'
import { ALL_PROVIDERS, type AgentProvider } from '../../../shared/types/agent'
import type { ResourceGroup, ResourceKind, ResourceSnapshot } from '../../../shared/types/resources'

export const SAMPLE_MS = 5_000
const MAX_SAMPLES = 120
export const HISTORY_MS = SAMPLE_MS * MAX_SAMPLES

export function primaryMemory(sample: ResourceSnapshot, platform?: string) {
  if (!sample.partial && platform === 'linux' && sample.pssBytes !== undefined &&
    sample.pssProcesses === sample.processes && sample.pssSampledAt !== undefined && sample.at - sample.pssSampledAt <= 30_000) {
    return { metric: 'pss', bytes: sample.pssBytes } as const
  }
  if (!sample.partial && platform === 'win32' && sample.privateResidentBytes !== undefined) {
    return { metric: 'privateRam', bytes: sample.privateResidentBytes } as const
  }
  return { metric: 'ram', bytes: sample.memoryBytes } as const
}

interface Contributor {
  kind: ResourceKind
  provider?: AgentProvider
  job?: 'build' | 'typecheck' | 'test'
  bytes: number
  processes: number
}

export interface MemoryPoint {
  at: number
  partial: boolean
  available: number
  bytes: number
  top: Contributor[]
  remaining: number
}

// Keep only fixed categories. Project names, raw commands, PIDs and labels must
// stay out of history, even after a job disappears from the live store.
function jobCategory(command?: string): Contributor['job'] {
  if (!command) return
  const alias = /^(?:npm|pnpm|yarn) (?:run )?(build|typecheck|test)$/.exec(command.trim())
  return batchKind(command) ?? (alias?.[1] as Contributor['job'])
}

function contributor(group: ResourceGroup, lookup: JobLookup): Contributor {
  const kind = group.kind
  const provider = typeof group.provider === 'string' ? group.provider.toLowerCase() : undefined
  return {
    kind: ['app', 'daemon', 'terminal', 'agent', 'mcp', 'job', 'instance'].includes(kind) ? kind : 'other',
    provider: provider ? ALL_PROVIDERS.find(name => name === provider) : undefined,
    job: kind === 'job' && group.workspaceId && group.jobId ? jobCategory(lookup(group.workspaceId, group.jobId)) : undefined,
    bytes: group.memoryBytes, processes: group.processes
  }
}

type JobLookup = (workspaceId: string, jobId: string) => string | undefined

export function appendMemoryPoint(points: MemoryPoint[], sample: ResourceSnapshot, lookup: JobLookup): MemoryPoint[] {
  const recent = points.filter(p => p.at > sample.at - HISTORY_MS && p.at < sample.at)
  if (sample.warming) return recent
  // Older clients can provide an unsorted partition. Never sort the live view in place.
  const top = [...sample.groups].sort((a, b) => b.memoryBytes - a.memoryBytes)
    .slice(0, 5).map(group => contributor(group, lookup))
  const remaining = sample.memoryBytes - top.reduce((sum, row) => sum + row.bytes, 0)
  recent.push({
    at: sample.at, partial: sample.partial, available: sample.availableMemory,
    bytes: sample.memoryBytes, top, remaining
  })
  return recent.slice(-MAX_SAMPLES)
}

export function memoryPeak(points: MemoryPoint[], now: number) {
  let peak: MemoryPoint | undefined
  let gap = false
  let previous: number | undefined
  for (const point of points) {
    if (previous !== undefined && point.at - previous > SAMPLE_MS * 1.5) gap = true
    if (!peak || point.bytes >= peak.bytes) peak = point
    previous = point.at
  }
  return { peak, gap: gap || (previous !== undefined && now - previous > SAMPLE_MS * 1.5) }
}
