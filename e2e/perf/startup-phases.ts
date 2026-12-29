// Use starts as well as durations. A gap can cancel out an overlap in a sum.
export const earlyMeasures = [
  'oxe:app-ready', 'oxe:main-entry', 'oxe:main-setup', 'oxe:instance-lock', 'oxe:diagnostics-setup', 'oxe:ready-wait'
]

type Interval = { phase: string; start: number; ms: number }

export function verifyEarlyStartup(entries: Interval[], allowLegacy: boolean): Interval[] | null {
  const [total, ...phases] = earlyMeasures
  const read = (name: string) => {
    const matches = entries.filter(entry => entry.phase === name)
    if (matches.length !== 1) throw Error(`Expected one ${name} measure, found ${matches.length}`)
    const entry = matches[0]
    if (!Number.isFinite(entry.start) || !Number.isFinite(entry.ms) || entry.start < 0 || entry.ms < 0) {
      throw Error(`Invalid startup interval for ${name}`)
    }
    return entry
  }
  const ready = read(total)
  if (ready.start !== 0) throw Error('app-ready must start at the process origin')
  // Baseline packages before AL have none of the breakdown. Never accept a partial set.
  if (allowLegacy && !entries.some(entry => phases.includes(entry.phase))) return null
  const spans = phases.map(read)
  let end = 0
  for (const entry of spans) {
    if (Math.abs(entry.start - end) > 0.001) throw Error(`Gap or overlap before ${entry.phase}`)
    end = entry.start + entry.ms
  }
  if (Math.abs(end - ready.ms) > 0.001) throw Error('Early phases must cover app-ready')
  return spans
}

export const serviceMeasures = ['oxe:core-services', 'oxe:service-imports', 'oxe:workspace-imports']

// Attribute only the portion of the workspace barrier spent waiting on
// one dependency alone. Core may have finished before the barrier began.
export function serviceWaits(entries: Interval[], allowLegacy: boolean) {
  if (allowLegacy && !entries.some(e => e.phase === 'oxe:service-imports')) return null
  const [core, modules, barrier] = serviceMeasures.map(name => {
    const matches = entries.filter(e => e.phase === name)
    const entry = matches[0]
    if (matches.length !== 1 || !Number.isFinite(entry.start) || !Number.isFinite(entry.ms) ||
      entry.start < 0 || entry.ms < 0) throw Error('Invalid dependency timing for ' + name)
    return entry
  })
  const coreEnd = core.start + core.ms
  const modulesEnd = modules.start + modules.ms
  const end = barrier.start + barrier.ms
  if (core.start > barrier.start + 0.001 || modules.start < barrier.start - 0.001 ||
    Math.max(coreEnd, modulesEnd) > end + 0.001) throw Error('Inconsistent workspace dependency interval')
  return {
    coreOnlyMs: Math.max(0, coreEnd - modulesEnd),
    importsOnlyMs: Math.max(0, modulesEnd - Math.max(modules.start, coreEnd)),
    overlapMs: Math.max(0, Math.min(coreEnd, modulesEnd) - modules.start)
  }
}
