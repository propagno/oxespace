export interface LaunchMark {
  id: number
  sequence: number
  stage: string
  elapsedMs: number
}

// Never combine samples from different turns or infer a missing provider phase.
// Elapsed times share the launch origin. Some providers open only during send.
export function launchPhases(marks: LaunchMark[]) {
  if (!marks.length || marks.some((m, i) => m.id !== marks[0].id || m.sequence !== i + 1 ||
    !Number.isFinite(m.elapsedMs) || m.elapsedMs < 0 || (i > 0 && m.elapsedMs < marks[i - 1].elapsedMs))) return null
  const times = new Map<string, number>()
  for (const mark of marks) if (!times.has(mark.stage)) times.set(mark.stage, mark.elapsedMs)
  const round = (ms: number) => Math.round(ms * 10) / 10
  function span(start: string, end: string) {
    const a = times.get(start), b = times.get(end)
    return a === undefined || b === undefined || b < a ? null : round(b - a)
  }
  const start = times.get('catalogRequest'), end = times.get('catalogReply'), connected = times.get('connected')
  return {
    account: times.has('accountCached') ? 'cached' : times.has('accountJoined') ? 'joined'
      : times.has('accountProbe') ? 'probe' : null,
    // Older captures have none of these marks. Keep their original shape.
    ...(times.has('mcpPrepareStart') || times.has('managedStart') || times.has('adapterStart') ? {
      mcpPrepareMs: span('mcpPrepareStart', 'mcpPrepareEnd'),
      managedSetupMs: span('managedStart', 'managedEnd'),
      adapterStartMs: span('adapterStart', 'adapterReady')
    } : {}),
    accountCheckMs: span('accountStart', 'checked'),
    accountProcessSpawnMs: span('accountSpawnStart', 'accountSpawnReturn'),
    adapterProcessSpawnMs: span('spawnStart', 'spawnReturn'),
    sessionRequestMs: span('sessionRequest', 'session'),
    catalogMs: span('catalogRequest', 'catalogReply'),
    // Overlap, not necessarily time blocked. Do not add to adapterSendMs.
    catalogAfterConnectMs: start === undefined || end === undefined || connected === undefined || end < start
      ? null : round(Math.max(0, end - Math.max(connected, start)))
  }
}
