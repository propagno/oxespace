// @vitest-environment node
import { mkdtempSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setImmediate as yieldLoop } from 'node:timers/promises'
import { afterEach, expect, it, vi } from 'vitest'
import { catalogReader } from '../../electron/main/services/conversation/oxe-agents-reader'
import { OxeAgentsService } from '../../electron/main/services/conversation/oxe-agents.service'
import { removeTempDir } from '../helpers/removeTempDir'

const roots: string[] = []
function catalog() {
  const rootDir = mkdtempSync(join(tmpdir(), 'oxe-sliced-catalog-'))
  roots.push(rootDir)
  return new OxeAgentsService({ rootDir })
}

afterEach(() => {
  for (const dir of roots.splice(0)) removeTempDir(dir)
})

it('shares concurrent reads, yields to edits and discards the stale scan', async () => {
  const service = catalog()
  const one = service.create({ name: 'Caju', brief: 'Olá' })
  service.create({ name: 'Ramo' })
  mkdirSync(join(service.rootDir, 'invalid'))
  const read = catalogReader(service)
  const scans = vi.spyOn(service, 'catalogSteps')
  let now = 0
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => (now += 6))
  try {
    const first = read()
    expect(read()).toBe(first)
    expect(scans).not.toHaveBeenCalled()
    await yieldLoop()
    expect(scans).toHaveBeenCalledTimes(1)
    new OxeAgentsService({ rootDir: service.rootDir }).update(one.id, { name: 'Cajuína' })
    const result = await first
    expect(scans).toHaveBeenCalledTimes(2)
    expect(result).toEqual(service.list())
    service.delete(one.id)
    expect(await read()).toEqual(service.list())
  } finally {
    clock.mockRestore()
    scans.mockRestore()
  }
})

it('limits retries under continuous changes and accepts a later read', async () => {
  const service = catalog()
  service.create({ name: 'Caju' })
  const read = catalogReader(service)
  const scans = vi.spyOn(service, 'catalogSteps')
  let now = 0
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => (now += 6))
  try {
    const request = read()
    for (let i = 0; i < 3; i++) {
      await yieldLoop()
      service.invalidateCache()
    }
    await expect(request).rejects.toThrow('changed')
    expect(scans).toHaveBeenCalledTimes(3)
    expect(await read()).toEqual(service.list())
  } finally {
    clock.mockRestore()
    scans.mockRestore()
  }
})

it('releases the pending request after a failed scan', async () => {
  const service = catalog()
  const read = catalogReader(service)
  vi.spyOn(service, 'catalogSteps').mockImplementationOnce(() => { throw new Error('failed') })
  await expect(read()).rejects.toThrow('failed')
  expect(await read()).toEqual([])
})

// Opt in to compare main-loop gaps and total latency independently.
it.runIf(process.env.OXE_CATALOG_BENCH === '1')('profiles bounded synthetic catalog scans', async () => {
  const service = catalog()
  const read = catalogReader(service)
  const measure = async (sliced: boolean) => {
    if (process.env.OXE_CATALOG_COLD === '1') service.invalidateCache()
    let gap = 0
    const start = performance.now()
    let last = start
    const tick = () => {
      const now = performance.now()
      gap = Math.max(gap, now - last)
      last = now
    }
    const timer = setInterval(tick, 5)
    try {
      const records = sliced ? await read() : service.list()
      tick()
      return { records, gap: Math.round(gap), wall: Math.round(last - start) }
    } finally {
      clearInterval(timer)
    }
  }
  try {
    for (let i = 0; i < 8; i++) {
      const agent = service.create({ name: 'Agent ' + i, brief: 'synthetic' })
      for (let j = 0; j < 4; j++) {
        service.saveSkill(agent.id, { name: 'Skill ' + j, description: 'example', body: 'synthetic' })
      }
    }
    for (let pair = 0; pair <= 6; pair++) {
      const a = await measure(pair % 2 === 0)
      const b = await measure(pair % 2 !== 0)
      expect(a.records).toEqual(b.records)
      expect(a.records).toHaveLength(8)
      const [sync, sliced] = pair % 2 === 0 ? [b, a] : [a, b]
      if (pair) console.log('[catalog]', JSON.stringify({ pair, syncGap: sync.gap, syncWall: sync.wall,
        slicedGap: sliced.gap, slicedWall: sliced.wall }))
    }
  } finally {
    service.invalidateCache()
  }
}, 90_000)

// Keep cold and warm samples separate. Cold means an empty application cache,
// not a flushed OS disk cache. Measure the asynchronous IPC-facing reader.
it.runIf(process.env.OXE_CATALOG_CAPACITY === '1')('measures catalog capacity with 30 paired samples', async () => {
  const service = catalog()
  const read = catalogReader(service)
  let count = 0
  const sample = async () => {
    const start = performance.now()
    const records = await read()
    const elapsed = performance.now() - start
    expect(records).toHaveLength(count)
    expect(new Set(records.map(record => record.id)).size).toBe(count)
    return Number(elapsed.toFixed(3))
  }
  const summary = (samples: number[]) => {
    const ordered = [...samples].sort((a, b) => a - b)
    const at = (q: number) => ordered[Math.ceil(q * ordered.length) - 1]
    return { p50: at(0.5), p95: at(0.95), p99: at(0.99), samples }
  }
  try {
    for (const size of [1, 10, 25, 50]) {
      while (count < size) {
        const agent = service.create({ name: 'Sample ' + ++count, brief: 'Sample '.repeat(128) })
        service.saveSkill(agent.id, { name: 'Summarize', description: '', body: 'Sample '.repeat(128) })
      }
      await sample()
      const cold: number[] = []
      const warm: number[] = []
      for (let i = 0; i < 30; i++) {
        service.invalidateCache()
        cold.push(await sample())
        warm.push(await sample())
      }
      console.log(JSON.stringify({ benchmark: 'personal-catalog-ms', size, platform: process.platform,
        arch: process.arch, node: process.version, cold: summary(cold), warm: summary(warm) }))
    }
  } finally {
    service.invalidateCache()
  }
}, 240_000)
