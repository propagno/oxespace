import { observeAvailableMemory } from '../../lib/memoryPressure'
import { useSyncExternalStore } from 'react'
import { IDLE_REASONS, type ResourceSnapshot, type ResourceTotals } from '../../../shared/types/resources'
import { useBackgroundStore } from '../../store/background.store'
import { appendMemoryPoint, SAMPLE_MS, type MemoryPoint } from './resourceHistory'

interface Point { at: number; cpu: number; memory: number; partial: boolean }
interface State { sample?: ResourceSnapshot; history: Point[]; memoryHistory: MemoryPoint[]; failed?: boolean }
let state: State = { history: [], memoryHistory: [] }
const listeners = new Set<() => void>()
let timer: number | undefined
let reading = false
let visibilityRevision = 0
let nativeVisible = true
let releaseVisibility: (() => void) | undefined

export function memory(bytes: number): string {
  return bytes >= 2 ** 30 ? (bytes / 2 ** 30).toFixed(2) + ' GiB' : Math.round(bytes / 2 ** 20) + ' MiB'
}

export function rate(bytes: number): string {
  return bytes >= 2 ** 20 ? (bytes / 2 ** 20).toFixed(1) + ' MiB/s' : Math.round(bytes / 1024) + ' KiB/s'
}

export function cpu(data: ResourceTotals): string {
  return data.cpuPercent.toFixed(1) + '%'
}

export function resourceAlert({ sample, history }: State): 'low' | 'high' | undefined {
  if (!sample) return
  if (sample.availableMemory < sample.systemMemory * 0.1) return 'low'
  const last = history.slice(-4)
  if (last.length === 4 && sample.at - last[0].at >= 15000 && sample.at - last[0].at < 30000
    && last.every(p => p.partial === sample.partial && p.cpu >= 80)) return 'high'
}

// Older or partial IPC implementations can return an empty object.
export function validResourceSample(sample: ResourceSnapshot | null | undefined): sample is ResourceSnapshot {
  const optionalBytes = (n?: number): boolean => n === undefined || (Number.isSafeInteger(n) && n >= 0)
  if (!sample) return false
  const totals = (row: ResourceTotals): boolean => !!row && [row.cpuPercent, row.processes, row.memoryBytes, row.readBps, row.writeBps].every(Number.isFinite)
    && optionalBytes(row.privateResidentBytes) && optionalBytes(row.privateCommitBytes)
    && optionalBytes(row.pssBytes) && optionalBytes(row.swapPssBytes) && optionalBytes(row.pssSampledAt)
    && optionalBytes(row.pssProcesses) && (row.pssProcesses ?? 0) <= row.processes
    && ((row.pssProcesses ?? 0) > 0 ? !!row.pssSampledAt && row.pssSampledAt <= sample.at : row.pssSampledAt === undefined)
    && (row.pssBytes === undefined ? row.swapPssBytes === undefined : row.pssProcesses === row.processes && row.processes > 0)
  return totals(sample) && [sample.at, sample.availableMemory, sample.systemMemory].every(Number.isFinite)
    && Array.isArray(sample.groups) && sample.groups.every(group => totals(group) && Array.isArray(group.pids)
      && (group.idleReason === undefined || IDLE_REASONS.includes(group.idleReason)))
}

export async function refreshResources(): Promise<void> {
  if (reading || !nativeVisible || document.hidden || !listeners.size) return
  reading = true
  const revision = visibilityRevision
  window.clearTimeout(timer)
  try {
    const sample = await window.oxe.diagnostics.resourceUsage?.()
    if (revision !== visibilityRevision) return
    if (!validResourceSample(sample)) throw new Error('Unavailable')
    if (!sample.warming) observeAvailableMemory(sample.availableMemory, sample.systemMemory, sample.at)
    const history = state.history.filter(p => p.at > sample.at - 3600000 && p.at < sample.at)
    if (!sample.warming) history.push({ at: sample.at, cpu: sample.cpuPercent, memory: sample.memoryBytes, partial: sample.partial })
    const memoryHistory = appendMemoryPoint(state.memoryHistory, sample, (workspaceId, jobId) =>
      useBackgroundStore.getState().jobsByWorkspace[workspaceId]?.find(job => job.id === jobId)?.command)
    state = { sample, history, memoryHistory }
  } catch {
    if (revision !== visibilityRevision) return
    state = { failed: true, history: state.history, memoryHistory: state.memoryHistory }
  } finally {
    reading = false
    if (revision === visibilityRevision) listeners.forEach(listener => listener())
    if (listeners.size && nativeVisible && !document.hidden) {
      if (revision !== visibilityRevision) void refreshResources()
      else timer = window.setTimeout(() => void refreshResources(), SAMPLE_MS)
    }
  }
}

function visibilityChanged(): void {
  if (nativeVisible && !document.hidden) void refreshResources()
  else {
    visibilityRevision++
    window.clearTimeout(timer)
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  if (listeners.size === 1) {
    releaseVisibility = window.oxe?.diagnostics?.onWindowVisible?.(value => {
      nativeVisible = value
      visibilityChanged()
    })
    document.addEventListener('visibilitychange', visibilityChanged)
    void refreshResources()
  }
  return () => {
    listeners.delete(listener)
    if (!listeners.size) {
      visibilityRevision++
      window.clearTimeout(timer)
      releaseVisibility?.()
      releaseVisibility = undefined
      nativeVisible = true
      document.removeEventListener('visibilitychange', visibilityChanged)
    }
  }
}

export function useResources(): State {
  return useSyncExternalStore(subscribe, () => state)
}
