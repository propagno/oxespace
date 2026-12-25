import { afterEach, expect, it, vi } from 'vitest'
import { batchKind } from '../../shared/batch-command'
import { assessBuild, buildBudget, observeBuildMemory, observeBuildStart } from '../../electron/main/services/build-admission'

const mib = 1024 ** 2
afterEach(() => vi.useRealTimers())

it('classifies only explicit finite commands and never parses wrappers or quoted shell text', () => {
  for (const [cmd, kind] of [
    ['npm run typecheck', 'typecheck'], ['cargo check --release', 'typecheck'],
    ['tsc --noEmit', 'typecheck'], ['npx --no-install tsc --noEmit', 'typecheck'],
    ['pnpm exec vitest run', 'test'], ['cargo test --release', 'test'], ['yarn run build', 'build']
  ]) {
    expect(batchKind(cmd)).toBe(kind)
    expect(batchKind(cmd.split(' '))).toBe(kind)
  }
  for (const cmd of ['npm test', 'vitest', 'npm run test', 'npm run dev', 'tsc --watch',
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
    observeBuildMemory({ ...snapshot, partial: false })
    expect(decide()).toBe('fit')
    vi.advanceTimersByTime(8000)
    expect(decide()).toBe('unknown')
  } finally {
    release()
  }
  expect(decide()).toBe('fit')
})
