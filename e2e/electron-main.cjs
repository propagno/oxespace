const { pathToFileURL } = require('node:url')
const { dirname, join } = require('node:path')
const { app, dialog } = require('electron')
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
  timing.subscribe(stage => {
    const sample = globalThis.chatMainSample
    if (sample && sample.dispatch === undefined) sample[stage] ??= performance.now()
  })
}
// One isolated batch per application. Record durations only, without message or account data.
if (process.env.OXE_RESOURCE_LOAD) {
  const { channel } = require('node:diagnostics_channel')
  const { monitorEventLoopDelay } = require('node:perf_hooks')
  const delay = monitorEventLoopDelay({ resolution: 20 })
  const providers = []
  const monitorMs = []
  const launches = []
  let cpu
  channel('oxespace.chat.launch').subscribe(({ id, sequence, stage, elapsedMs }) => {
    if (cpu && launches.length < 128) launches.push({ id, sequence, stage, elapsedMs })
  })
  channel('oxespace.chat.provider').subscribe(({ id, localMs, firstDeltaMs }) => {
    if (providers.length < 8) providers.push({ id, localMs, firstDeltaMs })
  })
  channel('oxespace.chat.native').subscribe(({ operation, route, elapsedMs }) => {
    if (operation === 'resources' && route === 'monitor' && monitorMs.length < 128) monitorMs.push(elapsedMs)
  })
  globalThis.resourceProbe = {
    start() {
      providers.length = monitorMs.length = launches.length = 0
      cpu = process.cpuUsage()
      delay.reset()
      delay.enable()
    },
    finish() {
      delay.disable()
      const used = process.cpuUsage(cpu)
      cpu = undefined
      return { providers, launches, mainCpuMs: (used.user + used.system) / 1000,
        monitorMs, mainMaxDelayMs: delay.count ? delay.max / 1e6 : null }
    }
  }
}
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
