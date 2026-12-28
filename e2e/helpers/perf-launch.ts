import { _electron as electron, type ElectronApplication } from '@playwright/test'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { preparePerfProfile, syntheticPerfEnv } from './perf-profile'

const { leaveFirstRunScript, leavesFirstRun } = createRequire(import.meta.url)('./leave-first-run.cjs') as {
  leaveFirstRunScript: string
  leavesFirstRun: (env: NodeJS.ProcessEnv) => boolean
}

/**
 * One launcher for the benchmark specs (OXE-105), so the same spec measures the built app (e2e/electron-main.cjs over
 * out/, the CI gate's way) or the packaged binary named by OXESPACE_PACKAGED_EXECUTABLE (the release gate's way, in
 * .github/workflows/perf-gate.yml). Without that variable it launches exactly what the specs launched before.
 *
 * A packaged build ignores OXESPACE_DB_PATH and every OXESPACE_E2E_* mock switch (T48, T50): its data is isolated by
 * --user-data-dir = the database's folder, so the database is <folder>/oxespace.sqlite3, and it runs with its real
 * database, terminals and services. playwright.tools.config.ts's electron-close helper stubs its native dialogs.
 *
 * A packaged build never loads e2e/electron-main.cjs either, so it also misses that entry's first-run exit (OXE-331):
 * a fresh profile shows the first run, a wizard launch there stays on its Step 2 and the workspace grid never mounts.
 * The launch below installs the same page script from the main process (OXE-506), so both builds reach OxeCode the
 * same way and the specs measure the same path.
 */
export function packagedExecutable(): string | undefined {
  return process.env.OXESPACE_PACKAGED_EXECUTABLE || undefined
}

/** e2e/electron-main.cjs's first-run exit, for an app that did not start through it: every window, now and later. */
async function installFirstRunExit(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ app: electronApp, BrowserWindow }, script) => {
    const install = (win: InstanceType<typeof BrowserWindow>): void => {
      const run = (): void => { win.webContents.executeJavaScript(script).catch(() => undefined) }
      // A page that loads from now on gets it on dom-ready; one already parsed gets it now. The script runs once per
      // page (it marks window.__oxeE2eLeaveFirstRun), so a page that gets both keeps one copy.
      win.webContents.on('dom-ready', run)
      run()
    }
    for (const win of BrowserWindow.getAllWindows()) install(win)
    electronApp.on('browser-window-created', (_event, win) => install(win))
  }, leaveFirstRunScript)
}

export async function launchForPerf(processEnv: NodeJS.ProcessEnv, fixtureRoot?: string, traceStartup = false, quitDiagnostic?: 'disable-gpu'): Promise<ElectronApplication> {
  const env = syntheticPerfEnv(processEnv, fixtureRoot)
  const executablePath = packagedExecutable()
  if (quitDiagnostic && !executablePath) throw Error('Quit GPU diagnostic needs a packaged inspection copy')
  if (!executablePath) {
    const app = await electron.launch({ args: [join(process.cwd(), 'e2e', 'electron-main.cjs')], env })
    return withRevealDiagnostics(app)
  }
  const profile = preparePerfProfile(env.OXESPACE_DB_PATH)
  const args = [`--user-data-dir=${profile}`]
  if (quitDiagnostic === 'disable-gpu') args.push('--disable-gpu')
  if (traceStartup) args.push(
    '--trace-startup=devtools.timeline,blink.user_timing,cc,loading,v8,disabled-by-default-devtools.timeline.frame' +
      (process.env.OXE_BOOT_CPU_PROFILE === '1' ? ',disabled-by-default-v8.cpu_profiler' : ''),
    '--trace-startup-file=' + join(profile, 'startup-events.json'), '--trace-startup-format=json', '--trace-startup-duration=5'
  )
  // e2e/electron-main.cjs pins the locale for the unpackaged run; the specs read English text.
  const app = await electron.launch({ executablePath, args, env: { ...env, OXESPACE_LOCALE: env.OXESPACE_LOCALE || 'en-US' } })
  if (leavesFirstRun(env)) await installFirstRunExit(app)
  return withRevealDiagnostics(app)
}

async function withRevealDiagnostics(app: ElectronApplication): Promise<ElectronApplication> {
  if (process.env.OXE_REVEAL_TRACE === '1') {
    try {
      const { observeWorkspaceReveal } = await import('./workspace-reveal')
      await observeWorkspaceReveal(await app.firstWindow())
    } catch (cause) {
      await app.close().catch(() => undefined)
      throw cause
    }
  }
  return app
}
