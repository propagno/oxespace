// Test-only Electron entry. Drive exactly the same restore without CDP in both arms.
const { app, BrowserWindow } = require('electron')
const { existsSync, readFileSync } = require('node:fs')
const { dirname, join } = require('node:path')
const { setTimeout: pause } = require('node:timers/promises')

if (!process.env.OXE_QUIT_CONTROL || !process.env.OXESPACE_DB_PATH) throw Error('Missing control profile')
const root = dirname(process.env.OXESPACE_DB_PATH)
const deadline = Date.now() + 60_000
async function until(check) {
  while (Date.now() < deadline) {
    const result = await check()
    if (result) return result
    await pause(25)
  }
  throw Error('Control timed out')
}

let phase = 'window'
async function restore() {
  const win = await until(() => BrowserWindow.getAllWindows().find(w => w.isVisible() && !w.webContents.isLoading()))
  if (app.getPath('userData') !== join(root, 'user-data')) throw Error('Wrong profile')
  phase = 'mode'
  const run = source => win.webContents.executeJavaScript(source)
  await until(() => run('!!document.querySelector("button[data-app-mode=code]")'))
  await run('document.querySelector("button[data-app-mode=code]").click()')
  phase = 'workspace'
  const running = () => run(`(async () => {
    const panes = (await window.oxe.workspace.list()).flatMap(w => w.panes)
    const status = await Promise.all(panes.map(p => window.oxe.terminal.status(p.id)))
    return status.filter(s => s.running && s.pid).map(s => s.pid)
  })()`)
  const item = 'document.querySelectorAll("[data-testid=sidebar-workspace-item]")'
  await until(() => run(item + '.length === 2'))
  for (const index of [0, 1]) {
    const row = item + '[' + index + ']'
    await run(row + '.querySelector("[data-testid=sidebar-workspace-select]").click()')
    await until(() => run(row + '.hasAttribute("data-active") && !!document.querySelector(".workspace-host:not(.workspace-host-hidden) [data-testid=terminal-pane]")'))
    await until(async () => (await running()).length >= (index ? 16 : 1))
  }
  phase = 'shells'
  await pause(2000)
  const shells = await running()
  const { pid } = JSON.parse(readFileSync(join(app.getPath('userData'), 'pty-daemon.json'), 'utf8'))
  const roles = app.getAppMetrics().map(({ type, pid }) => ({ type, pid }))
  console.log('[control-ready] ' + JSON.stringify({ shells, pid, roles }))
  await until(() => existsSync(join(root, 'close-control')))
  console.log('[quit] ' + JSON.stringify({ phase: 'probe', atMs: Math.round(performance.now()) }))
  process.once('exit', () => console.log('[control-js-exit]'))
  win.close()
}
// Unlike Playwright's loader, a direct .cjs launch sets appPath to the script directory.
app.setAppPath(join(__dirname, '..', '..'))
require('../electron-main.cjs')
restore().catch(() => {
  console.error('[control-failed] ' + phase)
  app.quit()
})
