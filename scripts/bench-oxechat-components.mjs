// Keep Vitest and its worker pool out of the measured process. The Python
// driver creates a new output directory and checks the result for completeness.
import { buildSync } from 'esbuild'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const [run, profile] = process.argv.slice(2)
if (!run || !/^oxechat-scale-[a-z0-9_-]+$/.test(run) || !['quick', 'full'].includes(profile)) {
  throw new Error('Use scripts/benchmark-oxechat-scale.py')
}
const outfile = join('dist', run, 'components.cjs')
buildSync({
  stdin: {
    contents: "import { runScale } from './tests/bench/oxechat-scale'; runScale(process.argv[2], process.argv[3] === 'full').catch(error => { console.error(error); process.exitCode = 1 })",
    resolveDir: process.cwd()
  },
  // The bundled DB loader resolves its migration directory relative to this module.
  define: { 'import.meta.url': JSON.stringify(pathToFileURL(resolve('electron/main/db/index.ts')).href) },
  bundle: true, format: 'cjs', platform: 'node', external: ['electron', 'better-sqlite3'], outfile
})
const electron = createRequire(import.meta.url)('electron')
execFileSync(electron, ['--max-old-space-size=384', outfile, run, profile], {
  env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  stdio: 'inherit', timeout: 600_000, windowsHide: true
})
