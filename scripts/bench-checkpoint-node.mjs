// Exercise the same selector, lazy import and N-API worker that the main process uses.
import { build } from 'esbuild'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = mkdtempSync(join(tmpdir(), 'oxe-counts-'))
const entry = join(root, 'bench.mjs')
try {
  mkdirSync(join(root, 'out/native'), { recursive: true })
  copyFileSync('out/native/oxe-chat.node', join(root, 'out/native/oxe-chat.node'))
  await build({
    stdin: { contents: `
      import { app } from 'electron'
      import { createRequire } from 'node:module'
      import { fileURLToPath } from 'node:url'
      import assert from 'node:assert/strict'
      import { CheckpointCounts } from './electron/main/services/conversation/checkpoint-counts'
      const require = createRequire(import.meta.url)
      app.setPath('userData', fileURLToPath(new URL('./profile', import.meta.url)))
      app.whenReady().then(async () => {
      try {
        const binary = require.resolve('./out/native/oxe-chat.node')
        const startLoad = performance.now()
        const addon = require(binary)
        console.log('first require ms', (performance.now() - startLoad).toFixed(3))
        let calls = 0
        require.cache[binary].exports = { checkpointCounts(files) { calls++; return addon.checkpointCounts(files) } }
        for (const [name, n, base] of [['tiny', 1, 'x'], ['lines', 32, 'line\\n'.repeat(500)],
          ['sparse', 32, 'x'.repeat(2500)], ['unicode', 32, 'ação 🚀\\n'.repeat(500)]]) {
          const samples = {off: [], 'checkpoint-node': [], 'checkpoint-auto': []}
          const files = Array.from({ length:n }, (_, i) => [base + i, base + 'edit' + i])
          for (let i = -6; i < 60; i++) {
            for (let j = 0; j < 3; j++) {
              const mode = Object.keys(samples)[(i + 6 + j) % 3]
              process.env.OXE_RUST_CHAT = mode
              const prior = calls
              const start = performance.now()
              const batch = new CheckpointCounts()
              const targets = []
              for (const [before, after] of files) {
                const target = {}
                const flush = batch.add(target, before, after)
                if (flush) await flush
                targets.push(target)
              }
              await batch.flush()
              const elapsed = performance.now() - start
              const expected = mode === 'checkpoint-node' || mode === 'checkpoint-auto' && name === 'lines'
              assert.equal(calls - prior, Number(expected), name + ' ' + mode)
              for (const target of targets) assert.deepEqual(target, { additions: 1, deletions: 1 })
              if (i >= 0) samples[mode].push(elapsed)
            }
          }
          for (const [mode, times] of Object.entries(samples)) {
            times.sort((a,b) => a-b)
            console.log(name, mode, 'n=60 p50/p95 ms', times[29].toFixed(3), times[56].toFixed(3))
          }
        }
        console.log('verified Node-API calls', calls)
        app.exit(0)
      } catch (error) { console.error(error); app.exit(1) }
      })
    `, resolveDir: process.cwd() },
    bundle: true, platform: 'node', format: 'esm', packages: 'external', outfile: entry
  })
  const electron = createRequire(import.meta.url)('electron')
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  mkdirSync(join(root, 'profile'))
  // Reuse the exact same binary so fresh-copy costs are reported separately.
  for (const launch of ['fresh copy', 'reopen', 'reopen again']) {
    console.log(launch)
    execFileSync(electron, ['--user-data-dir=' + join(root, 'profile'), entry], {
      env, timeout: 60000, windowsHide: true, stdio: 'inherit'
    })
  }
} finally {
  rmSync(root, { recursive: true, force: true, maxRetries: 3 })
}
