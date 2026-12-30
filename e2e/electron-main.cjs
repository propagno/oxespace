const { pathToFileURL } = require('node:url')
const { dirname, join } = require('node:path')
const { app, dialog } = require('electron')

// Mock IPC bypasses the production shutdown coordinator and its timing marks.
// Record only lifecycle boundaries to distinguish Chromium teardown from an app drain.
if (process.env.OXESPACE_E2E_MOCK_NATIVE === '1' && process.env.OXESPACE_QUIT_TRACE === '1') {
  const mark = phase => console.info('[quit] ' + JSON.stringify({ phase, atMs: Math.round(performance.now()) }))
  app.once('before-quit', () => mark('mock-before-quit'))
  app.once('will-quit', () => mark('mock-will-quit'))
  app.once('quit', () => mark('mock-quit'))
  app.once('browser-window-created', (_event, win) => {
    win.once('closed', () => mark('mock-window-closed'))
  })
}
// The isolated live spec runs one conversation at a time. Capture only
// the first observation per stage and reset before each submitted prompt.
if (process.env.OXE_CHAT_LIVE) {
  const { channel } = require('node:diagnostics_channel')
  const timing = channel('oxespace.chat.timing')
  channel('oxespace.chat.launch').subscribe(({ id, sequence, stage, elapsedMs }) => {
    const launches = globalThis.chatLaunches
    if (launches && launches.length < 64) launches.push({ id, sequence, stage, elapsedMs })
  })
  channel('oxespace.chat.native').subscribe(({ operation, route, result }) => {
    const counts = globalThis.chatNativeCounts
    if (counts) {
      const key = [operation, route, result].join('/')
      counts[key] = (counts[key] ?? 0) + 1
    }
  })
  // A single live turn can overlap other Git work in main. Record only fixed
  // categories and timings during preparation, never argv, cwd or output.
  channel('child_process').subscribe(({ process: child }) => {
    const sample = globalThis.chatMainSample
    const events = globalThis.chatGitProcesses
    if (!events || !sample || sample.persisted === undefined || sample.ready !== undefined || events.length >= 32) return
    const start = performance.now()
    child.once('spawn', () => {
      if (!/(?:^|[\\/])git(?:\.exe)?$/i.test(child.spawnfile) || events.length >= 32) return
      const kind = ['rev-parse', 'config', 'status', 'diff'].find(name => child.spawnargs?.includes(name)) ?? 'other'
      const event = { kind, offsetMs: Math.round(start - sample.persisted), durationMs: null }
      events.push(event)
      child.once('close', () => { event.durationMs = Math.round(performance.now() - start) })
    })
  })
  timing.subscribe(stage => {
    const sample = globalThis.chatMainSample
    if (sample && sample.dispatch === undefined) sample[stage] ??= performance.now()
  })
}
if (process.env.OXE_RESOURCE_LOAD) require('./helpers/resource-live-probe.cjs').installResourceProbe()
const { installNativeDialogStubs } = require('./helpers/native-dialogs.cjs')
const { leaveFirstRunScript, leavesFirstRun } = require('./helpers/leave-first-run.cjs')

// No native dialog on the runner's screen, before main can open one (opt in: OXESPACE_E2E_NATIVE_DIALOGS=1).
installNativeDialogStubs(dialog, process.env)

// The interface follows the system language; specs assert English text, so they pin it unless a spec asks otherwise.
process.env.OXESPACE_LOCALE ||= 'en-US'

if (process.env.OXESPACE_E2E_MOCK_NATIVE === '1' && process.env.OXESPACE_E2E_PREVIEW_HANDLERS) {
  globalThis.previewHandlers = import(pathToFileURL(process.env.OXESPACE_E2E_PREVIEW_HANDLERS).href)
}

// OXE-331: after a wizard launch the harness leaves the first run through its footer "OxeCode" (opt out:
// OXESPACE_E2E_FIRST_RUN=stay). The page script is shared with packaged launches: e2e/helpers/leave-first-run.cjs.
if (leavesFirstRun(process.env)) {
  app.on('browser-window-created', (_event, win) => {
    win.webContents.on('dom-ready', () => { win.webContents.executeJavaScript(leaveFirstRunScript).catch(() => undefined) })
  })
}

// Every E2E launch gets a unique database path. Keep Chromium/Electron state in
// the same isolated root as well; otherwise localStorage, caches and lock files
// leak between tests and make performance results order-dependent.
if (process.env.OXESPACE_DB_PATH) {
  app.setPath('userData', join(dirname(process.env.OXESPACE_DB_PATH), 'user-data'))
}

import(pathToFileURL(join(__dirname, '..', 'out', 'main', 'index.js')).href).catch((error) => {
  console.error(error)
  process.exit(1)
})
