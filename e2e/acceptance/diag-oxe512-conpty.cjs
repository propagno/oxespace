/**
 * OXE-512 · DIAGNOSTIC ONLY (scratch, removed before the card closes). Run on Electron's Node
 * (ELECTRON_RUN_AS_NODE=1) from the repo root: spawns `<shell> [args]` through node-pty with the app's ConPTY options
 * (bundled conpty.dll, inherit cursor), outside the app, and times key → echo for a first key and warm keys.
 * Prints one `[DIAG-CONPTY] {json}` line.
 */
const { spawn } = require('node-pty')
const { mkdtempSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')

const [label, file, ...args] = process.argv.slice(2)
const cwd = mkdtempSync(join(tmpdir(), 'oxe512-'))
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

async function main() {
  const t0 = performance.now()
  const pty = spawn(file, args, { name: 'xterm-256color', cols: 120, rows: 30, cwd, env: process.env, useConptyDll: true, conptyInheritCursor: true })
  let last = performance.now()
  let firstOut = 0
  let waiter = null
  pty.onData(data => {
    last = performance.now()
    if (!firstOut) firstOut = last - t0
    if (data.includes('\x1b[6n')) pty.write('\x1b[1;1R')
    if (waiter && data.includes(waiter.ch)) { const w = waiter; waiter = null; w.resolve(performance.now()) }
  })
  // Prompt drawn: at least 3 s after spawn and 1.5 s of quiet.
  const deadline = performance.now() + 30_000
  while (performance.now() < deadline && (performance.now() - t0 < 3_000 || performance.now() - last < 1_500)) await sleep(50)
  const keys = []
  for (let i = 0; i < 6; i++) {
    const ch = 'q'
    const echoed = new Promise(resolve => { waiter = { ch, resolve } })
    const start = performance.now()
    pty.write(ch)
    const end = await Promise.race([echoed, sleep(5_000).then(() => NaN)])
    keys.push(Math.round((end - start) * 10) / 10)
    await sleep(300)
    pty.write('\x7f')
    await sleep(400)
  }
  console.log(`[DIAG-CONPTY] ${JSON.stringify({ label, file, firstOutMs: Math.round(firstOut), keys })}`)
  try { pty.kill() } catch { /* gone */ }
  await sleep(500)
  process.exit(0)
}
main().catch(error => { console.log(`[DIAG-CONPTY] ${JSON.stringify({ label, file, error: String(error) })}`); process.exit(0) })
