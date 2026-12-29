import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { ThreadPlaceStore } from '../../electron/main/services/conversation/thread-places'
import { complete, repository, runCleanup, sandbox, threadFixture, turn, write } from '../acceptance/f4/fixtures/thread-fixture'

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })
afterEach(() => { vi.restoreAllMocks(); return runCleanup() })

test('automatic checks skip a root without a base, but an explicit read still resolves its unborn branch', async () => {
  const repo = sandbox('oxe-unborn-drift-')
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo })
  const f = threadFixture(repo)
  const reads = vi.spyOn(ThreadPlaceStore.prototype, 'list')
  await turn(f)
  await complete(f)
  const view = await f.manager.places(f.id)
  expect(view.places[0]).toMatchObject({ kind: 'root', base: null, current: { branch: 'main', commit: null } })
  const checks = reads.mock.results.filter((_, i) => reads.mock.calls[i][2] === 'drift')
  expect(checks.length).toBeGreaterThanOrEqual(2)
  for (const result of checks) expect((await result.value).places).toEqual([])
})

test('a queued write establishes the base before the end-of-turn check', async () => {
  const repo = repository(sandbox('oxe-written-drift-'))
  const f = threadFixture(repo)
  const reads = vi.spyOn(ThreadPlaceStore.prototype, 'list')
  await turn(f)
  const file = join(repo, 'a.txt')
  write(file, 'changed')
  f.wrote([file], { kind: 'update' })
  await complete(f)
  await f.manager.places(f.id)
  const checks = reads.mock.results.filter((_, i) => reads.mock.calls[i][2] === 'drift')
  expect(checks.length).toBeGreaterThanOrEqual(2)
  const end = await checks.at(-1)!.value
  expect(end.places[0].base?.commit).toBeTruthy()
  expect(end.places[0].current?.commit).toBe(end.places[0].base?.commit)
})
