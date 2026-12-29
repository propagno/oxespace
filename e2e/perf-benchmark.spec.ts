/**
 * OXESpace runtime fluidity benchmark.
 *
 * Drives the REAL built app (mock-native mode → no DB/PTY noise, isolates
 * renderer/UI fluidity) via Playwright+Electron. One ISOLATED test per concern
 * so a crash/hang in one panel can't block the others (Playwright isolates
 * tests). Timing is in-renderer (performance.now across a rAF settle) →
 * click→painted, sub-ms, no protocol overhead.
 *
 * Build first: npm run build   ·   Run: npx playwright test e2e/perf-benchmark.spec.ts
 * Budgets: 1 frame @60fps = 16.7ms · 100ms = perceptible.
 */
import { daemonTiming, quitLines } from './helpers/quit-lines'
import { installStreamProbe, traceStream } from './helpers/stream-profile'
import { modeButton } from './helpers/modes'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import { freemem, tmpdir } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { findPaletteCommand, openConnections } from './helpers/panels'
import { installThreadFixtures, openThreadWithState, registerThreadProject } from './helpers/thread-fixtures'
import { armInputTimer, armInputTimerUntil, readInputTimer, sinceInput } from './helpers/input-timer'
import {
  CONFIRM_ON_CI,
  createWorkspace,
  ENFORCE_BUDGETS,
  formatLinuxRssSplit,
  installLongThreadReadPath,
  syntheticGuardTiming,
  instrumentKeystrokeLatency,
  killApp,
  launchApp,
  longThread,
  MAIN_MEMORY_BUDGETS_MB,
  mainMemoryStable,
  MAX_RENDERER_HEAP_MB,
  MAX_WORKING_SET_MB,
  measureThreadScrollFrames,
  PERF_BUDGETS_MS,
  pressShellShortcut,
  processFootprints,
  readKeystrokeDiagnostics,
  REPEATS,
  sampleMainProcessMemory,
  stats,
  report,
  THREAD_COUNT,
  timeDomToggle,
  timeModeSwitch,
  timePanelToggle,
  waitForSettledMainMemory
} from './helpers/perf-harness'

test('boot + workspace create', async () => {
  test.setTimeout(60_000)
  const tLaunch = performance.now()
  const { app, page, pid } = await launchApp()
  try {
    const tFirst = performance.now()
    await page.getByTestId('btn-new-workspace').waitFor({ state: 'visible' })
    const tInteractive = performance.now()
    report('boot: launch→firstWindow', [tFirst - tLaunch])
    report('boot: firstWindow→interactive', [tInteractive - tFirst])
    const { totalMs, inWindowMs } = await createWorkspace(page)
    report('workspace: create→grid (w/ input)', [totalMs])
    report('workspace: launch→grid (in-window)', [inWindowMs])
    expect(inWindowMs, 'in-window workspace launch→grid is positive').toBeGreaterThan(0)
    expect(inWindowMs, 'in-window workspace launch→grid excludes wizard input overhead').toBeLessThan(totalMs)
    const processMetrics = await app.evaluate(({ app }) => app.getAppMetrics())
    const workingSetMb = processMetrics.reduce((total, metric) => total + metric.memory.workingSetSize, 0) / 1024
    const peakWorkingSetMb = processMetrics.reduce((total, metric) => total + metric.memory.peakWorkingSetSize, 0) / 1024
    const rendererHeapMb = await page.evaluate(() => {
      const memory = (window.performance as Performance & { memory?: { usedJSHeapSize?: number } }).memory
      return (memory?.usedJSHeapSize ?? 0) / 1024 / 1024
    })
    console.log(
      `[RESULT] memory after workspace                    processes=${processMetrics.length} ` +
      `workingSet=${workingSetMb.toFixed(1)}MB peak=${peakWorkingSetMb.toFixed(1)}MB rendererHeap=${rendererHeapMb.toFixed(1)}MB`
    )
    if (ENFORCE_BUDGETS) {
      expect(workingSetMb, 'Electron working set after workspace').toBeLessThanOrEqual(MAX_WORKING_SET_MB)
      expect(rendererHeapMb, 'renderer JS heap after workspace').toBeLessThanOrEqual(MAX_RENDERER_HEAP_MB)
    }
  } finally {
    await killApp(app, pid)
  }
})

test('shell: sidebar, command menu, tools and split renderer', async () => {
  test.setTimeout(90_000)
  const { app, page, pid } = await launchApp({ mockNative: false })
  try {
    await createWorkspace(page)
    await page.locator('[data-ui="sidebar-header"] strong').last().click()
    if (await page.locator('.sidebar.sidebar-collapsed').count()) {
      await pressShellShortcut(page, 'Control+b')
      await page.locator('.sidebar.sidebar-collapsed').waitFor({ state: 'detached' })
    }
    if (await page.getByTestId('workspace-grid').count()) {
      await pressShellShortcut(page, 'F2')
      await page.getByTestId('workspace-split-grid').waitFor({ state: 'attached' })
    }

    const collapse: number[] = []
    const expand: number[] = []
    const commandOpen: number[] = []
    const commandClose: number[] = []
    const toolsOpen: number[] = []
    const toolsClose: number[] = []
    const legacyGrid: number[] = []
    const splitTree: number[] = []

    for (let i = 0; i < REPEATS; i++) {
      collapse.push(await timeDomToggle(page, () => pressShellShortcut(page, 'Control+b'), '.sidebar.sidebar-collapsed', true))
      expand.push(await timeDomToggle(page, () => pressShellShortcut(page, 'Control+b'), '.sidebar.sidebar-collapsed', false))

      commandOpen.push(await timeDomToggle(page, () => pressShellShortcut(page, 'Control+Shift+P'), 'input[placeholder="Search files and commands…"]', true))
      commandClose.push(await timeDomToggle(page, () => page.keyboard.press('Escape'), 'input[placeholder="Search files and commands…"]', false))

      toolsOpen.push(await timeDomToggle(page, () => page.getByTestId('btn-open-tools').click(), '[role="menu"]', true))
      toolsClose.push(await timeDomToggle(page, () => page.keyboard.press('Escape'), '[role="menu"]', false))

      legacyGrid.push(await timeDomToggle(page, () => pressShellShortcut(page, 'F2'), '[data-testid="workspace-grid"]', true))
      splitTree.push(await timeDomToggle(page, () => pressShellShortcut(page, 'F2'), '[data-testid="workspace-split-grid"]', true))
    }

    report('shell: sidebar collapse', collapse)
    report('shell: sidebar expand', expand)
    report('shell: command menu open', commandOpen)
    report('shell: command menu close', commandClose)
    report('shell: tools open', toolsOpen)
    report('shell: tools close', toolsClose)
    report('shell: split-tree→legacy grid', legacyGrid)
    report('shell: legacy grid→split-tree', splitTree)

    const paneCount = await page.getByTestId('pane-container').count()
    const runningCount = await page.getByTestId('terminal-status-label').filter({ hasText: 'running' }).count()
    await page.getByTestId('pane-container').first().click()
    await pressShellShortcut(page, 'Control+Shift+P')
    const commandInput = page.locator('input[placeholder="Search files and commands…"]')
    // By command id, not its words: the palette's labels are "Category: Action" (F17) and may be reworded.
    await commandInput.fill('split')
    const splitCommand = page.locator('[cmdk-item][data-value="cmd-split-vertical"]')
    await splitCommand.waitFor({ state: 'visible' })
    await armInputTimerUntil(page, [{ selector: '[data-testid="pane-container"]', countAbove: paneCount }])
    await splitCommand.click()
    const splitCreate = await readInputTimer(page, 5_000).catch(() => null)
    if (splitCreate === null) {
      const notices = await page.locator('.error-banner').allTextContents()
      throw new Error(`Split pane did not complete: ${notices.join(' | ') || 'no application error reported'}`)
    }
    report('shell: create split pane', [splitCreate])
    await page.waitForFunction(
      (count) => [...document.querySelectorAll('[data-testid="terminal-status-label"]')]
        .filter((node) => node.textContent?.trim() === 'running').length > count,
      runningCount
    )
    const splitRunning = await sinceInput(page)
    report('terminal: split→PTY running', [splitRunning])
  } finally {
    await killApp(app, pid)
  }
})

test('workspace transition: mounted native terminals', async () => {
  test.setTimeout(120_000)
  const { app, page, pid } = await launchApp({ mockNative: false })
  try {
    const fixtureRoot = join(tmpdir(), `oxe-switch-${Date.now()}`)
    const alphaRoot = join(fixtureRoot, 'alpha-repo')
    const betaRoot = join(fixtureRoot, 'beta-repo')
    await createWorkspace(page, alphaRoot)
    await page.locator('.workspace-host:not(.workspace-host-hidden)').getByTestId('terminal-status-label').filter({ hasText: 'running' }).first().waitFor()
    await createWorkspace(page, betaRoot)
    await page.locator('.workspace-host:not(.workspace-host-hidden)').getByTestId('terminal-status-label').filter({ hasText: 'running' }).first().waitFor()

    const switchTimes: number[] = []
    for (let i = 0; i < REPEATS; i++) {
      const label = i % 2 === 0 ? 'alpha-repo' : 'beta-repo'
      const target = page.getByTestId('sidebar-workspace-item').filter({ hasText: label })
      await armInputTimerUntil(page, [{ selector: '[data-testid="sidebar-workspace-item"][data-active]', text: label }])
      await target.getByTestId('sidebar-workspace-select').click()
      switchTimes.push(await readInputTimer(page))
    }
    report('workspace: native A↔B transition', switchTimes)
  } finally {
    await killApp(app, pid)
  }
})

/**
 * The case that was multi-second: returning to a workspace that fell out of the
 * mounted MRU. Eviction used to kill the workspace's PTYs, so coming back meant
 * spawning PowerShell and loading the user's $PROFILE again. Shells now outlive
 * their view, so this should cost a replay, not a respawn.
 *
 * Shell startup time is platform-dependent (Bash can respawn much faster than
 * PowerShell), so identity is verified from retained PTY output instead of
 * inferred from latency alone.
 */
test('workspace transition: returning to an evicted workspace', async () => {
  test.setTimeout(180_000)
  const { app, page, pid } = await launchApp({ mockNative: false })
  try {
    // Force eviction: a cap of 2 with four workspaces guarantees the first is
    // unmounted by the time we come back to it.
    await page.getByTestId('btn-new-workspace').waitFor({ state: 'visible' })
    await page.evaluate(() => {
      const raw = localStorage.getItem('oxe-settings')
      const parsed = raw ? JSON.parse(raw) : { state: {}, version: 0 }
      parsed.state = { ...parsed.state, visitedWorkspacesCap: 2 }
      localStorage.setItem('oxe-settings', JSON.stringify(parsed))
    })
    await page.reload()
    await page.getByTestId('btn-new-workspace').waitFor({ state: 'visible' })

    const fixtureRoot = join(tmpdir(), `oxe-evict-${Date.now()}`)
    const names = ['alpha-repo', 'beta-repo', 'gamma-repo', 'delta-repo']
    const identityMarker = `OXE_PTY_IDENTITY_${Date.now()}`
    let alphaPaneId = ''
    for (const name of names) {
      await createWorkspace(page, join(fixtureRoot, name))
      await page.locator('.workspace-host:not(.workspace-host-hidden)')
        .getByTestId('terminal-status-label').filter({ hasText: 'running' }).first().waitFor()
      if (name === 'alpha-repo') {
        alphaPaneId = await page.locator('.workspace-host:not(.workspace-host-hidden)')
          .getByTestId('terminal-pane').first().getAttribute('data-pane-id') ?? ''
        expect(alphaPaneId, 'active terminal exposes its pane identity').toBeTruthy()
        await page.evaluate(
          ({ paneId, marker }) => window.oxe.terminal.write({ paneId, data: `echo ${marker}\r` }),
          { paneId: alphaPaneId, marker: identityMarker }
        )
        await expect.poll(
          async () => {
            const found = await page.evaluate(
              ({ paneId, marker }) => window.oxe.terminal.attach({ paneId }).then((result) => result.replay.includes(marker)),
              { paneId: alphaPaneId, marker: identityMarker }
            )
            // A PTY process can be alive a fraction before its shell is ready
            // to consume input (notably PowerShell on a busy Windows runner).
            // Retry the idempotent marker instead of turning startup variance
            // into a false terminal-persistence regression.
            if (!found) await page.evaluate(
              ({ paneId, marker }) => window.oxe.terminal.write({ paneId, data: `echo ${marker}\r` }),
              { paneId: alphaPaneId, marker: identityMarker }
            )
            return found
          },
          { message: 'identity marker reaches the original PTY buffer', timeout: 15_000, intervals: [250, 500, 1_000] }
        ).toBe(true)
      }
    }

    const returnTimes: number[] = []
    for (let i = 0; i < REPEATS; i++) {
      // Bounce to the far end of the MRU, then back — 'alpha-repo' is evicted.
      const label = i % 2 === 0 ? 'alpha-repo' : 'delta-repo'
      const target = page.getByTestId('sidebar-workspace-item').filter({ hasText: label })
      // Ends on a live terminal in the shown workspace, not merely a painted shell: a blank-but-fast terminal would be
      // a failed fix.
      await armInputTimerUntil(page, [
        { selector: '[data-testid="sidebar-workspace-item"][data-active]', text: label },
        { selector: '.workspace-host:not(.workspace-host-hidden) [data-testid="terminal-status-label"]', text: 'running' }
      ])
      await target.getByTestId('sidebar-workspace-select').click()
      returnTimes.push(await readInputTimer(page))
    }
    report('workspace: evicted A↔D transition', returnTimes)
    await expect.poll(
      () => page.evaluate(
        ({ paneId, marker }) => window.oxe.terminal.attach({ paneId }).then((result) => result.replay.includes(marker)),
        { paneId: alphaPaneId, marker: identityMarker }
      ),
      { message: 'returning to an evicted workspace preserves the original PTY buffer' }
    ).toBe(true)
  } finally {
    await killApp(app, pid)
  }
})

test('repository: Files ↔ Source Control', async () => {
  test.setTimeout(90_000)
  const { app, page, pid } = await launchApp()
  try {
    await createWorkspace(page)
    await timePanelToggle(page, 'Files', 'workspace-editor-panel', true)
    const toSourceControl: number[] = []
    const toFiles: number[] = []

    for (let i = 0; i < REPEATS; i++) {
      toSourceControl.push(await timeDomToggle(
        page,
        () => page.getByTestId('workspace-editor-panel').getByRole('button', { name: /^(Commit & pull request|Git)$/ }).click(),
        '[data-testid="workspace-github-panel"]',
        true
      ))
      toFiles.push(await timePanelToggle(page, 'Files', 'workspace-editor-panel', true))
    }

    report('repository: Files→Source Control', toSourceControl)
    report('repository: Source Control→Files', toFiles)
  } finally {
    await killApp(app, pid)
  }
})

test('modal surfaces: agents, MCP, workspace settings and usage', async () => {
  test.setTimeout(120_000)
  const { app, page, pid } = await launchApp()
  try {
    await createWorkspace(page)
    const modalRepeats = 3
    const surfaces: Array<{
      label: string
      selector: string
      trigger: () => Promise<void>
      /** Untimed setup before the trigger (opening and filtering the palette). */
      prepare?: () => Promise<void>
    }> = []
    let option: Locator | null = null
    const fromPalette = (label: string, selector: string, title: string) => ({
      label,
      selector,
      prepare: async () => { option = await findPaletteCommand(page, title) },
      trigger: () => option!.click()
    })
    surfaces.push(
      {
        label: 'Agent Settings',
        selector: '.settings-center',
        trigger: () => page.getByRole('button', { name: 'Open settings' }).click()
      },
      {
        label: 'MCP servers',
        selector: '[role="dialog"][aria-label="MCP servers"]',
        trigger: () => openConnections(page)
      },
      fromPalette('Workspace Settings', '.workspace-settings-modal-v2', 'Workspace settings')
    )

    for (const surface of surfaces) {
      const opens: number[] = []
      const closes: number[] = []
      for (let i = 0; i < modalRepeats; i++) {
        await surface.prepare?.()
        opens.push(await timeDomToggle(page, surface.trigger, surface.selector, true))
        closes.push(await timeDomToggle(
          page,
          () => surface.label === 'Agent Settings' || surface.label === 'Workspace Settings'
            ? page.getByRole('button', { name: 'Back to work', exact: true }).click()
            : page.locator(surface.selector).getByRole('button', { name: /^Close/ }).first().click(),
          surface.selector,
          false
        ))
      }
      report(`modal open:  ${surface.label}`, opens)
      report(`modal close: ${surface.label}`, closes)
    }

    const usageOpen: number[] = []
    const usageClose: number[] = []
    for (let i = 0; i < modalRepeats; i++) {
      // Settings restores terminal focus; move to navigation before an app shortcut. Finding the command is setup;
      // the measured interaction is choosing it.
      await page.locator('[data-ui="sidebar-header"] strong').last().click()
      await page.keyboard.press('Control+Shift+P')
      const input = page.locator('input[placeholder="Search files and commands…"]')
      await input.fill('usage')
      const usageCommand = page.locator('[cmdk-item][data-value="cmd-open-usage"]')
      await usageCommand.waitFor({ state: 'visible' })
      await armInputTimer(page, '[data-testid="usage-modal"]', true)
      await usageCommand.click()
      usageOpen.push(await readInputTimer(page))
      usageClose.push(await timeDomToggle(page, () => page.getByTestId('usage-modal').getByRole('button', { name: 'Close' }).click(), '[data-testid="usage-modal"]', false))
    }
    report('modal open:  Usage & limits', usageOpen)
    report('modal close: Usage & limits', usageClose)
  } finally {
    await killApp(app, pid)
  }
})

// The panels of the Panels menu (multi-repo coordination and background activity have their own buttons).
const PANELS: Array<{ label: string; testId: string; closeButtonName?: string }> = [
  { label: 'Commit & pull request', testId: 'workspace-github-panel' },
  { label: 'Files', testId: 'workspace-editor-panel' },
  { label: 'Changes', testId: 'workspace-review-panel' },
  { label: 'Worktrees', testId: 'workspace-worktree-panel' },
  { label: 'Find in files', testId: 'workspace-search-panel' },
  { label: 'Browser', testId: 'workspace-web-preview-panel' }
]

for (const { label, testId, closeButtonName } of PANELS) {
  test(`panel: ${label}`, async () => {
    test.setTimeout(45_000)
    const { app, page, pid } = await launchApp()
    try {
      await createWorkspace(page)
      await page.waitForTimeout(250)
      const openS: number[] = []
      const closeS: number[] = []
      for (let i = 0; i < REPEATS; i++) {
        openS.push(await timePanelToggle(page, label, testId, true))
        await page.waitForTimeout(30)
        closeS.push(await timePanelToggle(page, label, testId, false, closeButtonName))
        await page.waitForTimeout(30)
      }
      if (openS.length) report(`panel open:  ${label}`, openS)
      if (closeS.length) report(`panel close: ${label}`, closeS)
    } finally {
      await killApp(app, pid)
    }
  })
}

/**
 * Time to interactive as the app measures it: process start to the renderer reporting its first painted
 * screen (electron/main/startup-timing.ts, `oxe:interactive`). Unlike launch→firstWindow above, it leaves
 * out Playwright's own launch and attach overhead. The first launch of a job is cold (disk cache, V8 code
 * cache); report() gates on the warm launches only.
 */
test('boot: window interactive', async () => {
  test.setTimeout(90_000)
  const interactive: number[] = []
  const readyToShow: number[] = []
  for (let i = 0; i < 4; i++) {
    const { app, page, pid } = await launchApp()
    try {
      await page.getByTestId('btn-new-workspace').waitFor({ state: 'visible' })
      const readMeasures = (): Promise<Record<string, number>> => app.evaluate(() => Object.fromEntries(
        performance.getEntriesByType('measure').filter(entry => entry.name.startsWith('oxe:')).map(entry => [entry.name, entry.duration])
      ))
      await expect.poll(readMeasures, { message: 'the renderer reports its first painted screen' }).toHaveProperty('oxe:interactive')
      const measures = await readMeasures()
      interactive.push(measures['oxe:interactive'])
      readyToShow.push(measures['oxe:ready-to-show'])
      if (process.env.OXE_BOOT_PAINT === '1') {
        // Window creation itself can move. Keep every timestamp relative to process start.
        const origin = await app.evaluate(() => performance.timeOrigin)
        await expect.poll(() => page.evaluate(() => performance.getEntriesByName('first-contentful-paint').length))
          .toBeGreaterThan(0)
        const paint = await page.evaluate(start => {
          const navigation = performance.timeOrigin - start
          const entry = window.performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming
          const fcp = performance.getEntriesByName('first-contentful-paint')[0].startTime
          return {
            navigation, responseStart: navigation + entry.responseStart, response: navigation + entry.responseEnd,
            parsed: navigation + entry.domInteractive,
            dom: navigation + entry.domContentLoadedEventEnd, fcp: navigation + fcp
          }
        }, origin)
        console.log('[boot-phases]', JSON.stringify(measures))
        console.log('[boot-paint]', JSON.stringify({ ...paint, ready: measures['oxe:ready-to-show'], interactive: measures['oxe:interactive'] }))
      }
    } finally {
      await killApp(app, pid)
    }
  }
  // Both samples already exist. A missed first-frame budget must not hide
  // the interactive result, including when both budgets fail.
  const failures: unknown[] = []
  for (const [metric, samples] of [
    ['boot: process→ready-to-show', readyToShow],
    ['boot: process→interactive', interactive]
  ] as const) {
    try { report(metric, samples) } catch (error) { failures.push(error) }
  }
  if (failures.length === 1) throw failures[0]
  if (failures.length) throw new AggregateError(failures, failures.map(String).join('\n'))
})

/**
 * Code, Thread and OxeQuery stay mounted once visited (App.tsx hides the inactive ones), so after the first
 * visit a switch only restyles the surface and swaps the sidebar. The first visit of each mode loads its
 * lazy chunks and is setup here, not part of the measurement.
 */
test('mode switch: Code ↔ Thread ↔ OxeQuery', async () => {
  test.setTimeout(90_000)
  const { app, page, pid } = await launchApp()
  try {
    await createWorkspace(page)
    const nav = page.getByRole('tablist', { name: 'Application view' })
    await modeButton(page, 'thread').click()
    await page.locator('.thread-host').waitFor({ state: 'visible' })
    await nav.getByRole('tab', { name: 'Query', exact: true }).click()
    await page.locator('.oq-host').waitFor({ state: 'visible' })
    await modeButton(page, 'code').click()
    await page.waitForTimeout(250)
    const toThread: number[] = []
    const toData: number[] = []
    const toCode: number[] = []
    for (let i = 0; i < REPEATS; i++) {
      toThread.push(await timeModeSwitch(page, 'thread'))
      toData.push(await timeModeSwitch(page, 'data'))
      toCode.push(await timeModeSwitch(page, 'code'))
    }
    report('mode switch: Code→Thread', toThread)
    report('mode switch: Thread→OxeQuery', toData)
    report('mode switch: OxeQuery→Code', toCode)
  } finally {
    await killApp(app, pid)
  }
})

// The opt-in load test is additional. Always keep the original 5k release metrics.
test('thread: 5,000 events, scroll and streaming append', () => benchmarkTimeline(5_000))
if (process.env.OXE_TIMELINE_12K === '1') {
  test('thread: 12,000 events, scroll and streaming append', () => benchmarkTimeline(12_000))
}

async function benchmarkTimeline(count: 5_000 | 12_000): Promise<void> {
  const label = count === 5_000 ? 'thread 5k' : 'thread 12k'
  const repeats = count === 5_000 ? REPEATS : Math.max(30, REPEATS)
  const sample = (metric: string, values: number[], minimum: number) => {
    const name = label + ': ' + metric
    expect(values.length, name + ' sample count').toBeGreaterThanOrEqual(minimum)
    expect(values.every(value => Number.isFinite(value) && value >= 0), name + ' invalid samples').toBe(true)
    report(name, values)
    if (count === 12_000) expect(stats(values).p95, name + ' raw p95').toBeLessThanOrEqual(PERF_BUDGETS_MS[name])
  }
  test.setTimeout(150_000)
  const { app, page, pid } = await launchApp()
  const child = app.process()
  const repo = join(tmpdir(), `oxe-thread-perf-${Date.now()}`, 'repo')
  try {
    mkdirSync(repo, { recursive: true })
    await installThreadFixtures(app, repo)
    await createWorkspace(page, repo)
    await registerThreadProject(app, page, repo)
    await openThreadWithState(app, page, repo, 'empty')
    // The production read path (thread-history.ts readWindow/readSince): the renderer holds the events with a
    // sync cursor and streamed events arrive as deltas, so earlier events keep their identity. `thread:send`
    // appends one event the way a streaming turn does.
    await installLongThreadReadPath(app, longThread(count / 4), repo)
    const space = page.locator('.thread-virtual-space')
    await expect(space).toHaveAttribute('data-total-rows', /^\d{4,}$/)
    const totalRows = Number(await space.getAttribute('data-total-rows'))
    const mountedRows = Number(await space.getAttribute('data-mounted-rows'))
    console.log(`[RESULT] ${label}: rows total=${totalRows} mounted=${mountedRows}`)
    expect(totalRows, 'the complete benchmark history is loaded').toBe(count)
    expect(mountedRows).toBeGreaterThan(0)
    expect(mountedRows, 'the timeline stays virtualized').toBeLessThanOrEqual(80)

    // Typing re-renders the conversation view on every key, so per-render work over the events shows here.
    const composer = page.locator('textarea[data-thread-composer="true"]')
    await composer.focus()
    await instrumentKeystrokeLatency(composer)
    await page.keyboard.type('Check the latest change for regressions', { delay: 40 })
    await page.waitForTimeout(100)
    const keySamples = await page.evaluate(() => (window as unknown as { __keySamples: number[] }).__keySamples)
    // FL-24: only when a key was slow, one line with the slow keys, the long tasks and the app's own marks (idle
    // preload, chunk loads) around the typing window, so a spike on CI names its cause.
    const keyBudget = PERF_BUDGETS_MS[label + ': keystroke→paint']
    if (keySamples.some(sample => sample > keyBudget)) {
      const diag = await readKeystrokeDiagnostics(page, keyBudget)
      console.log(`[FL-24-DIAG] ${diag}`)
    }
    sample('keystroke→paint', keySamples, 30)
    await composer.fill('')

    const over = (frames: number[]): number[] => frames.filter(frame => frame > PERF_BUDGETS_MS[label + ': scroll frame'])
    let frames = await measureThreadScrollFrames(page)
    sample('scroll frame', frames, 150)
    let longFrames = over(frames)
    console.log(`[RESULT] ${label}: scroll frames over 50 ms = ${longFrames.length}/${frames.length} max=${Math.max(...frames).toFixed(1)} ms`)
    // On CI a pass with more than one long frame scrolls again and is judged on that second pass: a shared runner's
    // slow minute fails one pass, a real regression fails both (as perceived-perf's second round, #353).
    if (ENFORCE_BUDGETS && CONFIRM_ON_CI && longFrames.length > 1) {
      const first = longFrames.length
      frames = await measureThreadScrollFrames(page)
      expect(frames).toHaveLength(150)
      expect(frames.every(value => Number.isFinite(value) && value >= 0)).toBe(true)
      longFrames = over(frames)
      console.log(`[CONFIRM] ${label}: scroll frames over 50 ms, pass 1 ${first}, pass 2 ${longFrames.length}/${frames.length} → ${longFrames.length > 1 ? 'regression' : 'runner noise'}`)
    }
    // p95 alone would let 7 long frames through; the target is none. One is tolerated as a runner pause.
    if (ENFORCE_BUDGETS || count === 12_000) expect(longFrames.length, 'scroll frames over 50 ms').toBeLessThanOrEqual(1)

    // Streaming: one event arrives; time until the timeline has committed and painted it.
    await page.locator('.thread-timeline').evaluate(el => { el.scrollTop = el.scrollHeight })
    const appends: number[] = []
    for (let i = 0; i < repeats; i++) {
      appends.push(await page.evaluate(async (text) => {
        // Consecutive answers can share a row, so completion is the text on screen, not the row count.
        const shown = (): boolean => document.querySelector('.thread-virtual-space')?.textContent?.includes(text.trim()) ?? false
        const started = performance.now()
        void window.oxe.thread!.send('e2e-thread', text)
        await new Promise<void>((resolve) => {
          const check = (): void => { if (shown()) resolve(); else requestAnimationFrame(check) }
          check()
        })
        await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
        return performance.now() - started
      }, `Streaming output ${i}. `.repeat(20)))
    }
    sample('streaming append', appends, repeats)

    // The same keystrokes while an agent streams (OXE-105): one event every 100 ms through the same thread:send path
    // as the append above. Verify actual IPC activity as well as keystroke samples.
    const baseline = await app.evaluate(() => (globalThis as unknown as { perfReadCounts: { deltas: number } }).perfReadCounts.deltas)
    try {
      await composer.focus()
      await page.evaluate(() => {
        const box = window as unknown as { __keySamples: number[]; __perfStream?: number }
        box.__keySamples.length = 0
        let tick = 0
        box.__perfStream = window.setInterval(() => { void window.oxe.thread!.send('e2e-thread', `Streamed chunk ${tick++}. `.repeat(8)) }, 100)
      })
      await page.keyboard.type('Check the latest change for regressions', { delay: 40 })
      await page.waitForTimeout(100)
      const streamingKeys = await page.evaluate(() => [...(window as unknown as { __keySamples: number[] }).__keySamples])
      sample('keystroke→paint while streaming', streamingKeys, 30)
    } finally {
      await page.evaluate(() => window.clearInterval((window as unknown as { __perfStream?: number }).__perfStream))
    }
    const reads = await app.evaluate(() => (globalThis as Record<string, unknown>).perfReadCounts as { reads: number; deltas: number })
    expect(reads.deltas, 'IPC delivered updates during typing').toBeGreaterThan(baseline)
    expect(reads.deltas, 'streamed events arrive as deltas, not full rereads').toBeGreaterThanOrEqual(repeats)
    if (count === 12_000) {
      await composer.focus()
      const live = await page.evaluateHandle(() => {
        const box = window as unknown as { __keySamples: number[] }
        box.__keySamples.length = 0
        const sent: Promise<unknown>[] = []
        const parts: string[] = []
        const timer = window.setInterval(() => {
          const text = 'same-id-' + parts.length + ' '
          parts.push(text)
          sent.push(window.oxe.thread!.send('e2e-thread', text))
        }, 24)
        return async () => {
          window.clearInterval(timer)
          await Promise.all(sent)
          return { parts, samples: [...box.__keySamples] }
        }
      })
      await page.keyboard.type('Typing while the same reply is growing', { delay: 40 })
      await page.waitForTimeout(100)
      const { parts, samples } = await live.evaluate(stop => stop())
      await live.dispose()
      expect(parts.length).toBeGreaterThan(20)
      await expect(page.locator('.thread-virtual-space')).toContainText(parts.join('').trim())
      expect(samples.length).toBeGreaterThanOrEqual(30)
      const p95 = stats(samples).p95
      console.log('[RESULT] thread 12k same ID: chunks=' + parts.length + ' keys=' + samples.length + ' p95=' + p95.toFixed(1) + ' ms')
      expect(p95).toBeLessThanOrEqual(PERF_BUDGETS_MS[label + ': keystroke→paint while streaming'])
    }
  } finally {
    await closeSyntheticStream(app, page, child, pid)
  }
}

// Only this disposable fixture leaves a simulated turn running. Confirm its dialog
// explicitly so a forced exit after the harness timeout cannot look like a clean close.
async function closeSyntheticStream(
  app: Awaited<ReturnType<typeof launchApp>>['app'], page: Page, child: import('node:child_process').ChildProcess, pid?: number
) {
  // Playwright drops its process handle on disconnect. Keep the original handle
  // and report an unexpected exit alongside the failing operation.
  if (child.exitCode !== null || child.signalCode !== null) {
    expect.soft(child.exitCode ?? child.signalCode, 'synthetic stream exited before teardown').toBeNull()
    return
  }
  const timing = daemonTiming()
  const guard = syntheticGuardTiming()
  const observe = quitLines(line => { timing.observe(line); guard.observe(line) })
  child.stdout?.on('data', observe)
  const start = performance.now()
  let clickedMs: number | null = null
  try {
    const closing = killApp(app, pid)
    const confirm = page.getByTestId('running-turns-proceed').click({ timeout: 3_000 })
      .then(() => { clickedMs = Math.round(performance.now() - start) })
      .catch(error => { if (!page.isClosed()) throw error })
    // Observe both failures. A forced exit must not hide a missing confirmation.
    const results = await Promise.allSettled([confirm, closing])
    const errors = results.flatMap(result => result.status === 'rejected' ? [result.reason] : [])
    if (errors.length) throw new AggregateError(errors, 'Synthetic close failed: ' + errors.map(String).join(' / '))
  } finally {
    child.stdout?.off('data', observe)
    console.log('[stream-close]', JSON.stringify({
      clickedMs, elapsedMs: Math.round(performance.now() - start), code: child.exitCode,
      ...timing.result(), guard: guard.result(), internal: timing.windowSpans()
    }))
  }
  expect(child.exitCode, 'synthetic stream exited cleanly').toBe(0)
}

// Fixed work rather than a time loop. Compare cumulative process CPU for the same visible output.
// Chromium's GPU process also spends CPU time. This is not a GPU hardware utilization counter.
test('thread: fixed code stream CPU', async () => {
  test.skip(process.env.OXE_CODE_STREAM_CPU !== '1', 'Opt in with OXE_CODE_STREAM_CPU=1')
  test.setTimeout(150_000)
  const { app, page, pid } = await launchApp()
  const child = app.process()
  const repo = join(tmpdir(), `oxe-code-stream-${Date.now()}`, 'repo')
  const profile = process.env.OXE_STREAM_TRACE === '1'
  try {
    if (profile) await installStreamProbe(page)
    mkdirSync(repo, { recursive: true })
    await installThreadFixtures(app, repo)
    await createWorkspace(page, repo)
    await registerThreadProject(app, page, repo)
    await openThreadWithState(app, page, repo, 'empty')
    await installLongThreadReadPath(app, longThread(1_250), repo)
    const space = page.locator('.thread-virtual-space')
    await expect(space).toHaveAttribute('data-total-rows', '5000')
    await page.locator('.thread-timeline').evaluate(el => { el.scrollTop = el.scrollHeight })
    await page.waitForTimeout(500)
    const sample = () => app.evaluate(({ app }) => app.getAppMetrics().map(({ type, pid, cpu }) =>
      ({ type, pid, seconds: cpu.cumulativeCPUUsage })))
    const finish = profile ? await traceStream(page) : null
    const before = await sample()
    const start = performance.now()
    await page.evaluate(async () => {
      const send = (text: string) => window.oxe.thread!.send('e2e-thread', 'same-code-' + text)
      await send('~~~ts\n')
      for (let i = 0; i < 150; i++) {
        await new Promise(resolve => window.setTimeout(resolve, 36))
        await send('const result' + i + ' = list.map(item => item.value) // sample ' + i + '\n')
      }
    })
    await expect(space).toContainText('result149')
    const duration = performance.now() - start
    const after = await sample()
    expect(after.map(p => p.pid).sort()).toEqual(before.map(p => p.pid).sort())
    const times = after.map(item => {
      const initial = before.find(entry => entry.pid === item.pid)!
      if (item.seconds === undefined || initial.seconds === undefined) throw Error('Cumulative CPU unavailable for ' + item.type)
      const cpuMs = Math.round(1000 * (item.seconds - initial.seconds))
      expect(cpuMs).toBeGreaterThanOrEqual(0)
      return [item.type, cpuMs]
    })
    console.log('[fixed]', JSON.stringify({ duration, times }))
    if (finish) console.log('[stream-profile]', JSON.stringify(await finish()))
  } finally {
    await closeSyntheticStream(app, page, child, pid)
  }
})

test('memory sampling waits for both resident and adjusted growth to settle', () => {
  const busy = { rss: 186, young: 26 }
  const released = { rss: 186, young: 1 }
  const reflected = { rss: 161, young: 1 }
  expect(mainMemoryStable(busy, released)).toBe(false)
  expect(mainMemoryStable(busy, reflected)).toBe(false)
  expect(mainMemoryStable(released, reflected)).toBe(false)
  expect(mainMemoryStable(reflected, { rss: 161.25, young: 1 })).toBe(false)
  expect(mainMemoryStable(reflected, { rss: 161.1, young: 1 })).toBe(true)
})

async function createMemoryThreads(page: Page, projectId: string): Promise<void> {
  const ids = await page.evaluate(async ({ projectId, count }) => {
    const created: string[] = []
    for (let index = 0; index < count; index++) created.push((await window.oxe.thread!.create({ projectId, provider: 'claude' })).thread.id)
    return created
  }, { projectId, count: THREAD_COUNT })
  expect(new Set(ids).size, 'ten distinct Threads were created').toBe(THREAD_COUNT)
  await expect(page.locator('.thread-navigation-item').first()).toBeVisible()
}

async function visitMemoryThreads(page: Page): Promise<void> {
  // Freeze identities before clicks can reorder the sidebar. An arbitrary
  // aria-current row could otherwise count the same conversation twice.
  const more = page.locator('.thread-show-more')
  if (await more.count()) await more.click()
  const rows = page.locator('.thread-navigation-row[data-thread-row]')
  await expect(rows).toHaveCount(THREAD_COUNT)
  const ids = await rows.evaluateAll(items => items.map(item => item.getAttribute('data-thread-row')))
  expect(new Set(ids).size).toBe(THREAD_COUNT)
  for (const id of ids) {
    if (!id || !/^[a-zA-Z0-9_-]+$/.test(id)) throw Error('Missing or invalid synthetic thread identifier')
    if (await more.count()) await more.click()
    const item = page.locator(`.thread-navigation-row[data-thread-row="${id}"] .thread-navigation-item`)
    await item.click()
    await expect(item).toHaveAttribute('aria-current', /^(page|true)$/)
    await page.locator('.thread-timeline').waitFor()
    await expect(page.locator('.thread-navigation-item[aria-current]')).toHaveCount(1)
  }
  await expect(page.locator('.thread-navigation-item')).toHaveCount(THREAD_COUNT)
}

/**
 * Main-process memory with ten Threads open. The app runs with its real main-process services (database,
 * Thread manager, MCP), ten real Threads are created through the Thread API and every one is opened in the UI,
 * the way a person works through a stack of conversations. No provider CLI is started: creating and opening a
 * Thread does not need one. The main process is sampled before and after (a forced GC first when the runtime
 * allows it, so the heap is live data), so the budget catches a per-Thread leak or an eager load of history.
 * Budgets are 25% above the baseline measured on the CI platforms (MAIN_MEMORY_BUDGETS_MB); the gate is
 * OXESPACE_PERF_GATE, like the timings above.
 *
 * The growth is counted outside V8's young generation. That space grows with how much was allocated during the
 * burst and stays resident after the collection with nothing live in it, so it measured how busy opening the Threads
 * was, not what they keep. Measured on CI (run 43145038852, 12/11/2026), first ten Threads then ten more:
 *   Linux    rss +12.3 then +9.4 MB · young generation +6.5 then +8.8 · outside it 5.8 then 0.6 · live heap 15.0 -> 16.1
 *   Windows  rss  +9.9 then +16.3 MB · young generation +4.7 then +14.5 · outside it 5.2 then 1.8 · live heap 15.3 -> 16.2
 * With the whole resident set under a 13 MB budget, Linux read 13.2, 13.6, 13.1, 13.5 and 12.3 MB on one code base.
 */
test('memory: main process with 10 Threads open', async () => {
  test.setTimeout(150_000)
  const { app, page, pid } = await launchApp({ mockNative: false })
  const repo = join(tmpdir(), `oxe-thread-mem-${Date.now()}`, 'repo')
  try {
    mkdirSync(repo, { recursive: true })
    await page.getByTestId('btn-new-workspace').waitFor({ state: 'visible' })

    const project = await page.evaluate(root => window.oxe.thread!.addProject(root), repo)
    await modeButton(page, 'thread').click()
    await page.locator('.thread-host').waitFor({ state: 'visible' })
    await page.waitForTimeout(1_500)
    // Keep diagnostics out of the uninstrumented gate. A change in physical
    // nursery size can magnify adjusted RSS without matching private growth.
    const snapshot = async (stage: 'before' | 'opened' | 'again') => {
      const sample = await waitForSettledMainMemory(app, page)
      if (process.env.OXE_MAIN_MEMORY_TRACE === '1') {
        console.log('[thread-memory]', JSON.stringify({ stage, ...sample, processes: await processFootprints(app) }))
      }
      return sample
    }
    const before = await snapshot('before')

    await createMemoryThreads(page, project.projectId)
    await visitMemoryThreads(page)
    await page.waitForTimeout(1_500)
    const after = await snapshot('opened')
    const total = after.rss - before.rss
    const youngGrowth = after.young - before.young
    const growth = total - youngGrowth
    console.log(
      `[RESULT] memory main process, ${THREAD_COUNT} Threads open   rss=${after.rss.toFixed(1)}MB heap=${after.heap.toFixed(1)}MB${formatLinuxRssSplit(after)} ` +
      `(before: rss=${before.rss.toFixed(1)}MB heap=${before.heap.toFixed(1)}MB${formatLinuxRssSplit(before)}) rssGrowth=${total.toFixed(1)}MB (young generation ${youngGrowth.toFixed(1)}MB, outside it ${growth.toFixed(1)}MB) gc=${after.gc} ` +
      `settled after ${before.waits}/${after.waits} waits`
    )
    console.log(`[RESULT] memory main process, where: before ${before.detail}`)
    console.log(`[RESULT] memory main process, where: after  ${after.detail}`)
    // Reported, not budgeted: ten more Threads, every one opened. A cost per Thread shows again in full here; what
    // the first ten paid once (code compiled on first use, caches, a grown young generation) does not.
    try {
      await page.evaluate(async ({ projectId, count }) => {
        for (let index = 0; index < count; index++) await window.oxe.thread!.create({ projectId, provider: 'claude' })
      }, { projectId: project.projectId, count: THREAD_COUNT })
      for (let index = 0; index < THREAD_COUNT * 2; index++) {
        if (await page.locator('.thread-show-more').count()) await page.locator('.thread-show-more').click()
        await page.locator('.thread-navigation-item').nth(index).click()
        await page.locator('.thread-timeline').waitFor()
      }
      await page.waitForTimeout(1_500)
      const again = await snapshot('again')
      console.log(`[RESULT] memory main process, ${THREAD_COUNT} more Threads   rss=${again.rss.toFixed(1)}MB heap=${again.heap.toFixed(1)}MB${formatLinuxRssSplit(again)} rssGrowth=${(again.rss - after.rss).toFixed(1)}MB (young generation ${(again.young - after.young).toFixed(1)}MB, outside it ${(again.rss - after.rss - (again.young - after.young)).toFixed(1)}MB)`)
      console.log(`[RESULT] memory main process, where: again  ${again.detail}`)
    } catch (error) {
      console.log(`[RESULT] memory main process, ${THREAD_COUNT} more Threads   not measured: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`)
    }
    const budget = MAIN_MEMORY_BUDGETS_MB[process.platform] ?? MAIN_MEMORY_BUDGETS_MB.default
    if (ENFORCE_BUDGETS) {
      expect(after.rss, `main process RSS after ${THREAD_COUNT} Threads (budget ${budget.rss} MB)`).toBeLessThanOrEqual(budget.rss)
      expect(after.heap, `main process heap after ${THREAD_COUNT} Threads (budget ${budget.heap} MB)`).toBeLessThanOrEqual(budget.heap)
      expect(growth, `main process RSS growth outside V8's young generation while opening ${THREAD_COUNT} Threads (budget ${budget.growth} MB)`).toBeLessThanOrEqual(budget.growth)
    }
  } finally {
    await killApp(app, pid)
  }
})

// Revisit a fixed set. Opening ever more conversations would conflate retention with new data.
// Run separately from the 10-thread gate so extra GC and sampling do not affect its baseline.
test('memory: sustained conversation switching', async () => {
  const raw = process.env.OXE_THREAD_SOAK_MINUTES
  test.skip(!raw, 'Opt in with OXE_THREAD_SOAK_MINUTES')
  const minutes = Number(raw)
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 480) throw Error('Choose 1 to 480 minutes')
  test.setTimeout(minutes * 60_000 + 120_000)
  const { app, page, pid } = await launchApp({ mockNative: false })
  try {
    const repo = join(tmpdir(), `oxe-switch-${Date.now()}`, 'repo')
    mkdirSync(repo, { recursive: true })
    await page.getByTestId('btn-new-workspace').waitFor({ state: 'visible' })
    const project = await page.evaluate(root => window.oxe.thread!.addProject(root), repo)
    await modeButton(page, 'thread').click()
    await page.locator('.thread-host').waitFor({ state: 'visible' })
    // Diagnostic paired run only. Keep every assertion, including the post-GC
    // heap limit. Natural samples cannot certify the release budget.
    const natural = process.env.OXE_ALLOCATOR_PROFILE === 'natural'
    const profile = natural || process.env.OXE_ALLOCATOR_PROFILE === '1'
    let nextDump = performance.now() + 60_000
    let visits = 0
    const record = async (stage: string, sample: Awaited<ReturnType<typeof sampleMainProcessMemory>>) => {
      // A shrinking V8 nursery can inflate the adjusted RSS delta. Record private
      // bytes independently where available, without changing the RSS assertion.
      const processes = await processFootprints(app)
      console.log('[thread-soak]', JSON.stringify({ at: Date.now(), stage, visits, ...sample, processes }))
      if (profile && (stage !== 'switching' || performance.now() >= nextDump)) {
        nextDump = performance.now() + 60_000
        const { sampleAllocators } = await import('./helpers/allocator-profile')
        console.log('[allocators]', JSON.stringify({ stage, visits, ...await sampleAllocators(app, page) }))
      }
    }
    await record('before', await waitForSettledMainMemory(app, page, natural))
    await createMemoryThreads(page, project.projectId)
    await record('created', await waitForSettledMainMemory(app, page, natural))
    await visitMemoryThreads(page)
    visits += THREAD_COUNT
    const first = await waitForSettledMainMemory(app, page, natural)
    await record('opened', first)
    const end = performance.now() + minutes * 60_000
    let next = performance.now() + 15_000
    const budget = MAIN_MEMORY_BUDGETS_MB[process.platform] ?? MAIN_MEMORY_BUDGETS_MB.default
    while (performance.now() < end) {
      if (freemem() < 1024 ** 3) throw Error('Low system memory during conversation soak')
      await visitMemoryThreads(page)
      visits += THREAD_COUNT
      if (performance.now() >= next) {
        const sample = await sampleMainProcessMemory(app, natural)
        await record('switching', sample)
        if (ENFORCE_BUDGETS) {
          expect.soft(sample.heap).toBeLessThanOrEqual(budget.heap)
          expect.soft(sample.rss).toBeLessThanOrEqual(budget.rss)
        }
        next = performance.now() + 15_000
      }
      await page.waitForTimeout(1_000)
    }
    const last = await waitForSettledMainMemory(app, page, natural)
    await record('settled', last)
    console.log('[thread-soak-growth]', JSON.stringify({
      visits, rssMiB: last.rss - first.rss, heapMiB: last.heap - first.heap,
      youngMiB: last.young - first.young, outsideYoungMiB: last.rss - first.rss - (last.young - first.young)
    }))
    // Observe delayed page release without substituting a later, lower
    // reading for the end-of-load sample used by the gate.
    if (process.env.OXE_THREAD_SOAK_IDLE === '1') {
      for (const delay of [5_000, 10_000, 15_000]) {
        await page.waitForTimeout(delay)
        await record('idle', await sampleMainProcessMemory(app, natural))
      }
    }
    expect(visits).toBeGreaterThan(THREAD_COUNT)
    if (ENFORCE_BUDGETS) {
      expect(last.heap).toBeLessThanOrEqual(budget.heap)
      expect(last.rss).toBeLessThanOrEqual(budget.rss)
      expect(last.rss - first.rss - (last.young - first.young)).toBeLessThanOrEqual(budget.growth)
    }
  } finally {
    await killApp(app, pid)
  }
})

// Diagnostic only. Forcing renderer GC changes the workload, so keep this
// outside the main-process and latency budgets. Never capture document text.
test('memory: renderer retention across a fixed set of conversations', async () => {
  test.skip(process.env.OXE_RENDERER_RETENTION !== '1', 'Opt in with OXE_RENDERER_RETENTION')
  test.setTimeout(180_000)
  const { app, page, pid } = await launchApp({ mockNative: false })
  try {
    const root = join(tmpdir(), `oxe-renderer-${Date.now()}`, 'repo')
    mkdirSync(root, { recursive: true })
    await page.getByTestId('btn-new-workspace').waitFor({ state: 'visible' })
    const project = await page.evaluate(path => window.oxe.thread!.addProject(path), root)
    await modeButton(page, 'thread').click()
    await page.locator('.thread-host').waitFor({ state: 'visible' })
    const session = await page.context().newCDPSession(page)
    try {
      const sample = async (stage: string, visits: number) => {
        await page.waitForTimeout(500)
        const before = await session.send('Runtime.getHeapUsage')
        await session.send('HeapProfiler.collectGarbage')
        const retained = await session.send('Runtime.getHeapUsage')
        const dom = await session.send('Memory.getDOMCounters')
        const processes = await processFootprints(app)
        console.log('[renderer-retention]', JSON.stringify({
          stage, visits, beforeBytes: before.usedSize, retainedBytes: retained.usedSize,
          capacityBytes: retained.totalSize, unusedCapacityBytes: retained.totalSize - retained.usedSize,
          embedderBytes: retained.embedderHeapUsedSize ?? null, backingStorageBytes: retained.backingStorageSize ?? null,
          dom, processes
        }))
      }
      await sample('empty', 0)
      await createMemoryThreads(page, project.projectId)
      await sample('created', 0)
      await page.locator('.thread-navigation-item').first().click()
      await page.locator('.thread-timeline').waitFor()
      await sample('first', 1)
      for (let run = 1; run <= 6; run++) {
        await visitMemoryThreads(page)
        if (run === 1 || run === 3 || run === 6) await sample('visited', 1 + run * THREAD_COUNT)
      }
      await page.waitForTimeout(15_000)
      await sample('idle', 1 + 6 * THREAD_COUNT)
    } finally {
      await session.detach()
    }
  } finally {
    await killApp(app, pid)
  }
})
