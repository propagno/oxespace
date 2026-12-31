import { afterEach, expect, it, vi } from 'vitest'
import { batchKind } from '../../shared/batch-command'
import { assessBuild, buildBudget, installBuildSampler, observeBuildMemory, observeBuildStart } from '../../electron/main/services/build-admission'

const mib = 1024 ** 2
afterEach(() => vi.useRealTimers())

it('classifies only explicit finite commands and never parses wrappers or quoted shell text', () => {
  for (const [cmd, kind] of [
    ['npm run typecheck', 'typecheck'], ['cargo check --release', 'typecheck'],
    ['tsc --noEmit -p tsconfig.json', 'typecheck'], ['tsc --noEmit --project tsconfig.e2e.json', 'typecheck'],
    ['node node_modules/typescript/bin/tsc --noEmit -p tsconfig.json', 'typecheck'],
    ['tsc --noEmit', 'typecheck'], ['npx --no-install tsc --noEmit', 'typecheck'],
    ['pnpm exec vitest run', 'test'], ['cargo test --release', 'test'], ['yarn run build', 'build']
  ]) {
    expect(batchKind(cmd)).toBe(kind)
    expect(batchKind(cmd.split(' '))).toBe(kind)
  }
  for (const cmd of ['npm test', 'vitest', 'npm run test', 'npm run dev', 'tsc --watch',
    'tsc --noEmit -p tsconfig.json --watch', 'tsc --noEmit -p ../tsconfig.json',
    'node node_modules/typescript/bin/tsc --noEmit --watch', 'tsc --noEmit -p tsconfig.json && echo done',
    'vitest run --watch', 'a && cargo test', 'cmd /c cargo test', 'npm run build\necho ok',
    'npm run "build"', 'cargo build | cat', 'npx vitest run', 'vitest run;']) expect(batchKind(cmd)).toBeUndefined()
  expect(batchKind(['cargo test'])).toBeUndefined()
})

it('requires explicit calibration and valid readings, preserving the system floor', () => {
  expect(buildBudget('build', { OXESPACE_BUILD_BUDGET_MIB: '2048' })).toBe(2048 * mib)
  for (const value of ['', '0', '-3', '1.5', '1e3', 'Infinity']) {
    expect(buildBudget('test', { OXESPACE_TEST_BUDGET_MIB: value })).toBeUndefined()
  }
  expect(assessBuild(undefined)).toBe('unknown')
  expect(assessBuild(mib, NaN, 100 * mib)).toBe('unknown')
  expect(assessBuild(mib, 0, 0)).toBe('unknown')
  expect(assessBuild(1000 * mib, 2000 * mib, 10000 * mib)).toBe('fit')
  expect(assessBuild(1000 * mib, 1999 * mib, 10000 * mib)).toBe('wait')
})

it('accounts only for unconsumed reservations, ages out evidence and releases on close', () => {
  vi.useFakeTimers()
  const decide = () => assessBuild(1000 * mib, 2400 * mib, 10000 * mib)
  const release = observeBuildStart('a', 1000 * mib)
  const job = { kind: 'job' as const, jobId: 'a', rootPid: 1, pids: [1], processes: 1,
    memoryBytes: 900 * mib, cpuPercent: 0, readBps: 0, writeBps: 0, privateResidentBytes: 700 * mib }
  const snapshot = { ...job, groups: [job], partial: true, at: Date.now(), availableMemory: 2400 * mib,
    systemMemory: 10000 * mib, warming: false, ioAvailable: false }
  try {
    observeBuildMemory(snapshot)
    expect(decide()).toBe('wait')
    vi.advanceTimersByTime(1)
    observeBuildMemory({ ...snapshot, at: Date.now(), partial: false })
    expect(decide()).toBe('fit')
    vi.advanceTimersByTime(8000)
    expect(decide()).toBe('unknown')
  } finally {
    release()
  }
  expect(decide()).toBe('fit')
})

it('shares one bounded sampler, survives errors and stops after the last job closes', async () => {
  vi.useFakeTimers()
  let finish!: () => void
  const sample = vi.fn(async () => {})
    .mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve }))
    .mockRejectedValueOnce(new Error('offline'))
  const dispose = installBuildSampler(sample)
  try {
    expect(vi.getTimerCount()).toBe(0)
    const a = observeBuildStart('job-1', mib)
    const b = observeBuildStart('job-2', mib)
    await vi.advanceTimersByTimeAsync(8000)
    expect(sample).toHaveBeenCalledTimes(1)
    expect(a()?.privateFrames).toBe(0)
    finish()
    await vi.advanceTimersByTimeAsync(4000)
    expect(sample).toHaveBeenCalledTimes(3)
    expect(b()?.peakPrivateMiB).toBeUndefined()
    expect(vi.getTimerCount()).toBe(0)
  } finally { dispose() }
})

it('drops stale credits, reports coverage and never lets late cleanup delete a new job', () => {
  vi.useFakeTimers()
  const old = observeBuildStart('job', 100 * mib)
  const close = observeBuildStart('job', 200 * mib)
  expect(old()).toBeUndefined()
  const group = { kind: 'job' as const, jobId: 'job', rootPid: 123, pids: [123], processes: 1,
    memoryBytes: 500 * mib, cpuPercent: 0, readBps: 0, writeBps: 0, privateResidentBytes: 150 * mib }
  const frame = { ...group, groups: [group], partial: false, at: Date.now(), availableMemory: 2400 * mib,
    systemMemory: 10000 * mib, warming: false, ioAvailable: true }
  const fit = () => assessBuild(1000 * mib, 2100 * mib, 10000 * mib)
  observeBuildMemory(frame)
  observeBuildMemory(frame)
  expect(fit()).toBe('fit')
  vi.advanceTimersByTime(20)
  observeBuildMemory({ ...frame, at: Date.now(), partial: true })
  expect(fit()).toBe('wait')
  expect(assessBuild(mib, 4000 * mib, 10000 * mib)).toBe('unknown')
  observeBuildMemory(frame)
  expect(fit()).toBe('wait')
  vi.advanceTimersByTime(20)
  observeBuildMemory({ ...frame, at: Date.now(), groups: [] })
  expect(close()).toEqual({ durationMs: 40, frames: 3, privateFrames: 1, peakPrivateMiB: 150, peakBatchMiB: 150, minFreeMiB: 2400, budgetMiB: 200 })
  expect(close()).toBeUndefined()
  expect(fit()).toBe('fit')
})

it('holds a second slot until a private sample confirms the first calibration', () => {
  const release = observeBuildStart('warming', 100 * mib)
  try {
    expect(assessBuild(mib, 4000 * mib, 10000 * mib)).toBe('unknown')
  } finally { release() }
})

it('holds a second slot after an observed overrun until the job closes', () => {
  vi.useFakeTimers()
  const release = observeBuildStart('busy', 100 * mib)
  const decide = () => assessBuild(mib, 4000 * mib, 10000 * mib)
  try {
    for (const size of [100, 101, 50]) {
      vi.advanceTimersByTime(1)
      const job = { kind: 'job' as const, jobId: 'busy', rootPid: 1, pids: [1], processes: 1,
        memoryBytes: size * mib, privateResidentBytes: size * mib, cpuPercent: 0, readBps: 0, writeBps: 0 }
      observeBuildMemory({ ...job, groups: [job], partial: false, at: Date.now(), availableMemory: 4000 * mib,
        systemMemory: 10000 * mib, warming: false, ioAvailable: true })
      expect(decide()).toBe(size === 100 ? 'fit' : 'wait')
    }
  } finally { release() }
  expect(decide()).toBe('fit')
})

it('measures aggregate private bytes only in the same complete frame', () => {
  vi.useFakeTimers()
  const a = observeBuildStart('a', 250 * mib)
  const b = observeBuildStart('b', 250 * mib)
  const group = (jobId: string, pid: number, size: number) => ({ kind: 'job' as const, jobId,
    rootPid: pid, pids: [pid], processes: 1, memoryBytes: size * mib, privateResidentBytes: size * mib,
    cpuPercent: 0, readBps: 0, writeBps: 0 })
  for (const [left, right] of [[100, 10], [10, 120], [200, 0]]) {
    vi.advanceTimersByTime(1)
    const groups = [group('a', 3, left)]
    if (right) groups.push(group('b', 4, right))
    observeBuildMemory({ ...groups[0], groups, partial: false, at: Date.now(), availableMemory: 2000 * mib,
      systemMemory: 8000 * mib, warming: false, ioAvailable: true })
  }
  expect(a()).toMatchObject({ peakPrivateMiB: 200, peakBatchMiB: 130, privateFrames: 3 })
  expect(b()).toMatchObject({ peakPrivateMiB: 120, peakBatchMiB: 130, privateFrames: 2 })
})
