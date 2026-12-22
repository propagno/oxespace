import type { ResourceGroup } from '../../../shared/types/resources'

interface ProviderTotal {
  name: string
  cpu: number
  memory: number
  processes: number
  privateRam?: number
}

/** Resource groups partition the sample. Count only explicitly attributed groups. */
export function providerTotals(groups: readonly ResourceGroup[]): ProviderTotal[] {
  const totals = new Map<string, ProviderTotal>()
  for (const group of groups) {
    if (!group.provider) continue
    const entry = totals.get(group.provider) ?? { name: group.provider, cpu: 0, memory: 0, processes: 0, privateRam: 0 }
    entry.cpu += group.cpuPercent
    entry.processes += group.processes
    entry.memory += group.memoryBytes
    entry.privateRam = entry.privateRam !== undefined && group.privateResidentBytes !== undefined
      ? entry.privateRam + group.privateResidentBytes : undefined
    totals.set(entry.name, entry)
  }
  return [...totals.values()].sort((a, b) => b.memory - a.memory)
}
