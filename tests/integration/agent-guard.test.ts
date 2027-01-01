// @vitest-environment node
import { spawn } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { resolveRustDaemonExecutable } from '../../electron/main/services/terminal/daemon-pty'
import { daemonStarter, isPidAlive, waitFor } from '../helpers/rust-daemon-fixture'
import { NODE_EXECUTABLE } from '../helpers/node-child'
import { removeTempDir } from '../helpers/removeTempDir'

const rustBin = resolveRustDaemonExecutable()
describe.skipIf(!rustBin && process.env.OXESPACE_REQUIRE_RUST_DAEMON !== '1')('native process monitor', () => {
  const cleanups: Array<() => Promise<void> | void> = []
  afterEach(async () => {
    for (const fn of cleanups.splice(0).reverse()) await fn()
  })

  const startRustDaemon = daemonStarter(rustBin!, cleanups)

  it('reports disjoint collection intervals on a real RPC', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'oxe-resource-timings-'))
    cleanups.push(() => removeTempDir(dir))
    const { client } = await startRustDaemon(dir, 'timing')
    const start = performance.now()
    const usage = await client.getResourceUsage([process.pid])
    const elapsed = performance.now() - start
    expect(usage.timings).toEqual({
      queueUs: expect.any(Number), prepareUs: expect.any(Number), collectUs: expect.any(Number), enrichUs: expect.any(Number)
    })
    const values = Object.values(usage.timings!)
    expect(values.every(n => Number.isSafeInteger(n) && n >= 0)).toBe(true)
    expect(values.reduce((sum, us) => sum + us, 0) / 1000).toBeLessThanOrEqual(elapsed + 1)
  })

  it.runIf(process.env.OXE_RESOURCE_BENCH === '1')('samples a private daemon without polling the UI', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'oxe-resource-bench-'))
    cleanups.push(() => removeTempDir(dir))
    const { client } = await startRustDaemon(dir, 'bench')
    for (let sample = 0; sample <= 12; sample++) {
      const start = performance.now()
      const usage = await client.getResourceUsage([process.pid])
      const rpc = performance.now() - start
      const timings = usage.timings!
      expect(timings).toBeDefined()
      if (sample) console.log('[resource-phases]', JSON.stringify({ sample, rpc, ...timings }))
      await new Promise(resolve => setTimeout(resolve, 250))
    }
  }, 60_000)

  it.runIf(process.platform === 'win32')('kills the tracked agent tree including later children holding stdout', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'oxe-agent-guard-'))
    cleanups.push(() => removeTempDir(dir))
    const { client } = await startRustDaemon(dir, 'guard')
    // Spawn the child after registration and wait for its own stdout before
    // closing the parent. Both fixtures also self-expire.
    const parent = spawn(NODE_EXECUTABLE, ['-e', `
      setTimeout(() => process.exit(0), 20000)
      process.stdin.once('data', () => {
        require('node:child_process').spawn(${JSON.stringify(NODE_EXECUTABLE)}, ['-e',
          'console.log(process.pid); setTimeout(() => process.exit(0), 15000)'], { stdio: ['ignore', 'inherit', 'ignore'], windowsHide: true })
      })
    `], { windowsHide: true, stdio: 'pipe' })
    cleanups.push(() => { parent.kill() })
    const pid = parent.pid!
    let closed = false, output = ''
    parent.once('close', () => { closed = true })
    parent.stdout.on('data', chunk => { output += chunk })
    await client.trackProcess({ groupId: 'agent:' + pid, kind: 'agent', label: 'fixture', pid })
    parent.stdin.write('start')
    const sub = await waitFor<number>(() => output.includes('\n') && Number(output.trim()))
    expect(sub).toBeGreaterThan(1)
    expect(isPidAlive(sub)).toBe(true)
    expect(await client.killProcessTree(pid)).toMatchObject({ terminated: true })
    await waitFor(() => !isPidAlive(pid))
    await waitFor(() => closed && !isPidAlive(sub), 2500)
    expect(closed).toBe(true)
  }, 20000)
})
