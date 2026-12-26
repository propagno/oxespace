import { expect, test } from '@playwright/test'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { availableParallelism, freemem } from 'node:os'
import { join } from 'node:path'
import { launchApp } from './helpers/launch'

const compiler = process.env.OXE_BENCH_BUILD_TSC === '1'
const split = compiler || process.env.OXE_BENCH_BUILD_SPLIT === '1'
const budget = compiler ? '512' : '256'
for (const scenario of split ? ['observe', 'pilot', 'adaptive', 'overrun'] : ['observe', 'pilot']) {
  const overrun = scenario === 'overrun'
  const mode = overrun ? 'adaptive' : scenario
  test(`build admission without resource panel • ${scenario}`, async () => {
    test.skip(process.env.OXE_BENCH_BUILD_ADMISSION !== '1', 'Requires native resource counters')
    test.setTimeout(90_000)
    if (freemem() < 3 * 1024 ** 3) throw Error('Insufficient free memory for calibration')
    const queued = mode !== 'observe'
    const serial = overrun || mode === 'pilot' || (mode === 'adaptive' && availableParallelism() < 4)
    const { app, page, root, workspaceRoot } = await launchApp({ realClock: true, env: {
      OXESPACE_E2E_MOCK_NATIVE: '0', OXESPACE_DISABLE_AUTO_UPDATE: '1',
      OXESPACE_BUILD_ADMISSION: mode, OXESPACE_SERIAL_BUILDS: queued ? '1' : '0',
      OXESPACE_BUILD_BUDGET_MIB: overrun ? '1' : budget, OXESPACE_TYPECHECK_BUDGET_MIB: budget
    } })
    let elapsedMs: number
    try {
      expect(await app.evaluate(({ app }) => app.getPath('userData'))).toBe(join(root, 'user-data'))
      writeFileSync(join(workspaceRoot, 'package.json'), JSON.stringify({
        name: 'synthetic', scripts: { build: 'node hold.cjs build', typecheck: 'node hold.cjs typecheck' }
      }))
      const tsc = join(process.cwd(), 'node_modules', 'typescript', 'bin', 'tsc')
      const workload = compiler ? `
        const { execFileSync } = require('node:child_process')
        for (let part = 0; part < 4; part++) {
          const args = ['--strict', '--skipLibCheck', '--target', 'es2022', 'fixture' + part + '.ts']
          if (name === 'typecheck') args.push('--noEmit')
          execFileSync(process.execPath, [${JSON.stringify(tsc)}, ...args], { windowsHide: true, timeout: 20000 })
        }
        mark('end')
      ` : `
        const bytes = Buffer.alloc(64 * 1024 ** 2, 42)
        setTimeout(() => { if (bytes[0] !== 42) process.exitCode = 1; mark('end') }, 6500)
      `
      writeFileSync(join(workspaceRoot, 'hold.cjs'), `
        const fs = require('node:fs')
        const name = process.argv[2]
        const mark = phase => fs.appendFileSync(require('node:path').join(__dirname, '..', 'events.log'), name + '-' + phase + '\\n')
        mark('start')
        ${workload}
      `)
      if (compiler) {
        // Real compiler work on isolated input. Never build the developer's checkout.
        const input = Array.from({ length: 6000 }, (_, i) =>
          'export const f' + i + ' = (x: { value: number }) => ({ ...x, value: x.value + ' + i + ' })')
        for (let part = 0; part < 4; part++) writeFileSync(join(workspaceRoot, 'fixture' + part + '.ts'), input.join('\n'))
      }
      const roots = [workspaceRoot]
      if (split) {
        const other = join(root, 'second-repo')
        mkdirSync(other)
        for (const file of ['package.json', 'hold.cjs']) copyFileSync(join(workspaceRoot, file), join(other, file))
        if (compiler) for (let part = 0; part < 4; part++) {
          const file = 'fixture' + part + '.ts'
          copyFileSync(join(workspaceRoot, file), join(other, file))
        }
        roots.push(other)
      }
      const workspaces = await page.evaluate(async roots => {
        const result = []
        for (const rootPath of roots) {
          const workspace = await window.oxe.workspace.create({ rootPath, layoutPreset: 1, autoStart: false })
          if (!('id' in workspace)) throw Error('Expected an isolated workspace')
          result.push({ workspaceId: workspace.id, workspaceRootPath: rootPath })
        }
        return result
      }, roots)
      const start = Date.now()
      const jobs = await page.evaluate(async workspaces => {
        const jobs = []
        for (const [index, command] of ['npm run build', 'npm run typecheck'].entries()) {
          const target = workspaces[index] ?? workspaces[0]
          jobs.push(await window.oxe.background.start({ ...target, command, allowQueue: true, confirmed: true }))
        }
        return jobs.map(j => j.status)
      }, workspaces)
      expect(jobs).toEqual(queued ? ['pending', 'pending'] : ['running', 'running'])
      await expect.poll(() => page.evaluate(async workspaces => {
        const lists = await Promise.all(workspaces.map(w => window.oxe.background.list(w.workspaceId)))
        return lists.flat().filter(job => job.status === 'exited' && job.exitCode === 0).length
      }, workspaces), { timeout: 45_000 }).toBe(2)
      elapsedMs = Date.now() - start
      if (compiler) for (let part = 0; part < 4; part++) {
        const file = 'fixture' + part + '.js'
        expect(readFileSync(join(workspaceRoot, file), 'utf8')).toContain('f5999')
        expect(existsSync(join(roots[1], file))).toBe(false)
      }
      const events = readFileSync(join(root, 'events.log'), 'utf8').trim().split('\n')
      expect(events.slice(0, 2).sort()).toEqual(serial ? ['build-end', 'build-start'] : ['build-start', 'typecheck-start'])
      expect(events.sort()).toEqual(['build-end', 'build-start', 'typecheck-end', 'typecheck-start'])
    } finally { await app.close() }
    const lines = readFileSync(join(root, 'user-data', 'diagnostics', 'runtime.0.jsonl'), 'utf8').trim().split('\n')
    const closed = lines.map(line => JSON.parse(line)).filter(e => e.event === 'build-admission' && e.state === 'closed')
    expect(closed.map(e => e.kind).sort()).toEqual(['build', 'typecheck'])
    for (const row of closed) {
      expect(row.privateFrames).toBeGreaterThan(0)
      expect(row.frames).toBeGreaterThanOrEqual(row.privateFrames)
      expect(row.peakPrivateMiB).toBeGreaterThanOrEqual(64)
      if (overrun && row.kind === 'build') {
        expect(row.budgetMiB).toBe(1)
        expect(row.peakPrivateMiB).toBeGreaterThan(row.budgetMiB)
      }
      if (serial) expect(row.peakBatchMiB).toBe(row.peakPrivateMiB)
      else expect(row.peakBatchMiB).toBeGreaterThanOrEqual(128)
      expect(row.minFreeMiB).toBeGreaterThan(0)
    }
    console.log('[admission]', JSON.stringify({ mode, scenario, compiler, elapsedMs, jobs: closed.map(
      ({ kind, queueMs, durationMs, frames, privateFrames, peakPrivateMiB, peakBatchMiB, minFreeMiB }) =>
        ({ kind, queueMs, durationMs, frames, privateFrames, peakPrivateMiB, peakBatchMiB, minFreeMiB })
    ) }))
  })
}
