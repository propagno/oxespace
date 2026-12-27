import { classifyToolRowKind } from '../../../shared/thread-tool-rows'
import type { ResourceSnapshot } from '../../../shared/types/resources'
import { SAMPLE_MS } from './resourceHistory'
import type { ThreadEvent } from '../../../shared/types/thread'

type Tool = Extract<ThreadEvent, { type: 'tool' }>
type Report = { pid: number; start: number; state: 'running' | 'failed' | 'completed' | 'stopped'; finished?: number }
export interface ObservedCommand {
  launch: Tool
  latest: Tool
  report?: Report
  external: boolean
}

// A sample can corroborate a reported PID, never establish ownership.
export function observedAt(report: Report | undefined, threadId: string, sample?: ResourceSnapshot, now = Date.now()): number | undefined {
  if (!report || report.state !== 'running' || !sample || sample.warming || sample.partial ||
    sample.at < report.start || sample.at > now || now - sample.at > 2 * SAMPLE_MS) return
  let matched = false
  for (const group of sample.groups) {
    if (!group.pids.includes(report.pid)) continue
    if (matched || group.kind !== 'agent' || group.threadId !== threadId) return
    matched = true
  }
  return matched ? sample.at : undefined
}

// Tool output is untrusted. Treat a supervisor's JSON as a report only, never
// as permission to inspect a path, read a log or signal a process.
function reports(text: string): Report[] {
  if (!text.includes('"owner"')) return []
  const found: Report[] = []
  for (const match of text.slice(-16384).matchAll(/\{[^{}]{1,2048}\}/g)) {
    try {
      const data = JSON.parse(match[0])
      const start = Date.parse(data.started)
      if (!Number.isSafeInteger(data.owner) || data.owner <= 0 || !Number.isFinite(start) ||
          !['running', 'failed', 'completed', 'stopped'].includes(data.state)) continue
      const finished = Date.parse(data.finished)
      found.push({ pid: data.owner, start, state: data.state, finished: finished >= start ? finished : undefined })
    } catch { /* partial output */ }
  }
  return found
}

const launches = /\bStart-Process\s|\bStart-Job\s|\bnohup\s|\bStart-ThreadJob\s/i
export function observedCommands(events: readonly ThreadEvent[], active: boolean): ObservedCommand[] {
  const commands: ObservedCommand[] = []
  const linked = new Map<string, ObservedCommand>()
  for (const event of events) {
    if (event.type !== 'tool' || classifyToolRowKind(event.name) !== 'run') continue
    const detail = event.detail ?? ''
    const external = launches.test(detail) && !/-Wait\b/i.test(detail)
    let added = false
    if (external || linked.size) for (const report of reports(event.output ?? '')) {
      const key = report.pid + ':' + report.start
      const current = linked.get(key)
      if (current) {
        added = true
        if (current.report?.state !== 'running' ||
            (current.latest.completedAt ?? 0) > (event.completedAt ?? event.startedAt ?? 0)) continue
        current.latest = event
        current.report = report
      } else if (external && event.startedAt && report.start >= event.startedAt - 5000 &&
          report.start <= (event.completedAt ?? event.startedAt) + 5000) {
        const row = { launch: event, latest: event, external, report }
        linked.set(key, row)
        commands.push(row)
        added = true
      }
    }
    if (!added && (external || (active && event.state === 'running' && !event.interrupted))) {
      commands.push({ launch: event, latest: event, external })
    }
  }
  return commands.reverse()
}
