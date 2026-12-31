import { appendFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isPidAlive } from '../../tests/helpers/rust-daemon-fixture'
import { expect, test } from '@playwright/test'
import { launchReal, openRepo, quitReal, realProfile } from './real-app'

for (const locale of ['en-US', 'pt-BR']) {
  test(`private memory in the real monitor (${locale})`, async () => {
    test.skip(process.platform !== 'win32' || !process.env.OXE_VERIFY_PRIVATE_MEMORY, 'Requires a qualified Windows daemon')
    const daemon = process.env.OXESPACE_RUST_PTY_DAEMON
    if (!daemon) throw Error('Provide the Windows daemon under test')
    const pt = locale === 'pt-BR'
    const profile = realProfile('memory', {
      OXESPACE_LOCALE: locale,
      OXESPACE_DISABLE_AUTO_UPDATE: '1',
      OXESPACE_RUST_PTY_DAEMON: daemon
    })
    const { app, page } = await launchReal(profile)
    try {
      await openRepo(page, profile.repo)
      const nativeWindow = await app.browserWindow(page)
      const visible = () => page.evaluate(() => {
        let value: boolean | undefined
        const off = window.oxe.diagnostics.onWindowVisible!(next => { value = next })
        off()
        return value
      })
      await expect.poll(visible).toBe(true)
      await nativeWindow.evaluate(win => win.hide())
      await expect.poll(visible).toBe(false)
      await nativeWindow.evaluate(win => win.show())
      await expect.poll(visible).toBe(true)
      const button = page.getByRole('button', { name: pt ? /^Recursos do OXESpace · .+ PID$/ : /^OXESpace resources · .+ PID$/ })
      const dialog = page.getByTestId('resource-monitor')
      for (const mode of ['dark', 'light']) {
        await page.setViewportSize({ width: mode === 'dark' ? 1280 : 900, height: 768 })
        await page.evaluate(value => { document.documentElement.dataset.mode = value }, mode)
        await button.focus({ timeout: 15000 })
        await page.keyboard.press('Enter')
        await expect(dialog).toBeVisible()
        for (const label of pt ? ['RAM privada', 'Compromisso privado', 'Soma residente'] : ['Private RAM', 'Private commit', 'Resident sum']) {
          await expect(dialog).toContainText(label, { timeout: 15000 })
        }
        expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true)
        await dialog.screenshot({ path: test.info().outputPath(mode + '.png') })
        const filter = dialog.getByRole('searchbox', { name: pt ? 'Filtrar por nome ou PID' : 'Filter by name or PID' })
        await filter.fill('synthetic-unmatched-process')
        await expect(dialog).toContainText(pt ? 'Nenhum processo encontrado.' : 'No matching processes.')
        await filter.press('Escape')
        await expect(filter).toHaveValue('')
        await expect(dialog).toBeVisible()
        const sort = dialog.getByRole('combobox', { name: pt ? 'Ordenar por' : 'Sort by' })
        await sort.selectOption('cpu')
        await expect(sort).toHaveValue('cpu')
        const peak = dialog.getByTestId('resource-memory-peak')
        await peak.locator('summary').press('Enter', { timeout: 15000 })
        await expect(peak).toHaveAttribute('open', '')
        await expect(peak).toContainText('RSS')
        await page.keyboard.press('Escape')
        await expect(dialog).toBeHidden()
      }
    } finally {
      await quitReal(app)
    }
  })
}

test('reclaims the disposable PTY after forced Electron exit', async () => {
  const daemon = process.env.OXESPACE_RUST_PTY_DAEMON
  test.skip(!process.env.OXE_VERIFY_PRIVATE_MEMORY, 'Requires a qualified daemon')
  if (!daemon) throw Error('Provide the daemon under test')
  const profile = realProfile('forced-exit', {
    OXESPACE_DISABLE_AUTO_UPDATE: '1', OXESPACE_RUST_PTY_DAEMON: daemon
  })
  const { app, page } = await launchReal(profile)
  try {
    await openRepo(page, profile.repo)
    const file = join(profile.root, 'user-data', 'pty-daemon.json')
    const { pid } = JSON.parse(readFileSync(file, 'utf8')) as { pid: number }
    expect(isPidAlive(pid)).toBe(true)
    // Target only the ChildProcess returned by this isolated launch.
    expect(app.process().kill('SIGKILL')).toBe(true)
    await expect.poll(() => isPidAlive(pid), { timeout: 15000 }).toBe(false)
  } finally {
    await quitReal(app)
  }
})

test('records bounded idle samples with no conversation content', async () => {
  const minutes = Number(process.env.OXE_RESOURCE_SOAK_MINUTES)
  test.skip(!process.env.OXE_RESOURCE_SOAK_MINUTES, 'Opt-in sustained run')
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 480) throw Error('Choose 1 to 480 minutes')
  const daemon = process.env.OXESPACE_RUST_PTY_DAEMON
  if (!daemon) throw Error('Provide the daemon under test')
  test.setTimeout(minutes * 60_000 + 120_000)
  const profile = realProfile('idle', { OXESPACE_DISABLE_AUTO_UPDATE: '1', OXESPACE_RUST_PTY_DAEMON: daemon })
  const { app, page } = await launchReal(profile)
  const events = test.info().outputPath('lifecycle.jsonl')
  const record = (event: string, fields: object = {}) =>
    appendFileSync(events, JSON.stringify({ at: Date.now(), event, ...fields }) + '\n')
  const child = app.process()
  record('started', { launcherPid: child.pid, mainPid: await app.evaluate(() => process.pid) })
  child.once('exit', (code, signal) => record('exit', { code, signal }))
  page.once('crash', () => record('renderer-crash'))
  page.once('close', () => record('page-close'))
  app.once('close', () => record('app-close'))
  try {
    await app.evaluate(({ app, BrowserWindow }, path) => {
      const { appendFileSync } = process.getBuiltinModule('fs')
      const log = (event: string, details: object = {}) =>
        appendFileSync(path, JSON.stringify({ at: Date.now(), event, ...details }) + '\n')
      for (const win of BrowserWindow.getAllWindows()) {
        win.on('show', () => log('window-shown'))
        win.on('hide', () => log('window-hidden'))
        win.on('restore', () => log('window-restored'))
        win.on('query-session-end', () => log('session-ending'))
        win.on('close', event => log('window-close', {
          intercepted: event.defaultPrevented, visible: win.isVisible(), focused: win.isFocused()
        }))
        win.on('closed', () => log('window-closed'))
        win.webContents.on('unresponsive', () => log('renderer-unresponsive'))
        win.webContents.on('destroyed', () => log('contents-destroyed'))
        win.on('page-title-updated', event => event.preventDefault())
        win.setTitle('OXESpace — Qualificação em andamento • Idle benchmark')
      }
      app.on('before-quit', () => log('before-quit'))
      app.on('render-process-gone', (_, __, { reason, exitCode }) => log('renderer-gone', { reason, exitCode }))
      app.on('child-process-gone', (_, { type, reason, exitCode }) => log('child-gone', { type, reason, exitCode }))
    }, events)
    await openRepo(page, profile.repo)
    const hidden = process.env.OXE_RESOURCE_HIDDEN === '1'
    const hiddenWindow = hidden ? await app.browserWindow(page) : undefined
    if (hiddenWindow) {
      await hiddenWindow.evaluate(win => win.hide())
      await expect.poll(() => hiddenWindow.evaluate(win => win.isVisible())).toBe(false)
      // Production turns off background throttling. Chromium visibility can differ from BrowserWindow.
      record('hidden', { documentHidden: await page.evaluate(() => document.hidden) })
    } else if (process.env.OXE_RESOURCE_MINIMIZED === '1') {
      const window = await app.browserWindow(page)
      await window.evaluate(win => win.minimize())
      await expect.poll(() => window.evaluate(win => win.isMinimized())).toBe(true)
      record('minimized')
    }
    await page.waitForTimeout(10000)
    const cpu: number[] = []
    const start = Date.now()
    const until = start + minutes * 60000
    const milestones = [...new Set([5, 30, 120, minutes].filter(m => m <= minutes))].sort((a, b) => a - b)
    let nextReport = start
    let last = start
    let previous = -1
    for (let i = 0; i < minutes * 30 + 10 && (Date.now() < until || milestones.length > 0); i++) {
      await page.waitForTimeout(2000)
      if (hiddenWindow && await hiddenWindow.evaluate(win => win.isVisible())) throw Error('Window became visible')
      const sample = await page.evaluate(() => window.oxe.diagnostics?.resourceUsage?.())
      if (!sample) throw Error('Resource monitor unavailable')
      if (sample.availableMemory > 0 && sample.availableMemory < 900 * 1024 ** 2) {
        record('low-memory', { availableBytes: sample.availableMemory, sampleAt: sample.at })
        throw Error('Low system memory during isolated soak')
      }
      const now = Date.now()
      if (now - last > 30_000 || now < last) throw Error('Idle coverage interrupted')
      if (sample.at <= previous || sample.warming || sample.partial) continue
      last = now
      previous = sample.at
      const { at, cpuPercent, memoryBytes, privateResidentBytes, privateCommitBytes, processes } = sample
      // Only record process ownership on gaps. Avoid paths, command lines and conversation identifiers.
      if (process.platform === 'win32' && (privateResidentBytes == null || privateCommitBytes == null)) {
        record('missing-private-counters', {
          sampleAt: at,
          groups: sample.groups.filter(g => g.privateResidentBytes == null || g.privateCommitBytes == null)
            .map(g => ({ kind: g.kind, rootPid: g.rootPid, pids: g.pids,
              missingResident: g.privateResidentBytes == null, missingCommit: g.privateCommitBytes == null }))
        })
      }
      appendFileSync(test.info().outputPath('idle.jsonl'), JSON.stringify({ at, cpuPercent, memoryBytes, privateResidentBytes, privateCommitBytes, processes }) + '\n')
      cpu.push(cpuPercent)
      if (milestones.length && now >= start + milestones[0] * 60_000) {
        const minute = milestones.shift()!
        const ordered = [...cpu].sort((a, b) => a - b)
        const p95 = ordered[Math.ceil(ordered.length * 0.95) - 1]
        const valid = cpu.length >= minute * 10 && Number.isFinite(p95) && p95 < 2
        record('checkpoint', { minute, samples: cpu.length, p95, valid })
        if (!valid) throw Error('Insufficient coverage or idle CPU budget exceeded')
      }
      if (now >= nextReport) {
        const elapsedSeconds = Math.floor((now - start) / 1000)
        const progress = { elapsedSeconds, minutes, samples: cpu.length, processes, privateResidentBytes }
        record('progress', progress)
        console.log(JSON.stringify(progress))
        nextReport = now + 60_000
      }
    }
    expect(milestones).toEqual([])
    expect(last - start).toBeGreaterThanOrEqual(minutes * 60000 - 6000)
    expect(cpu.length).toBeGreaterThanOrEqual(minutes * 10)
    cpu.sort((a, b) => a - b)
    await test.info().attach('idle-cpu', { body: JSON.stringify({ count: cpu.length, p95: cpu[Math.ceil(cpu.length * 0.95) - 1] }), contentType: 'application/json' })
    record('sampling-complete', { samples: cpu.length })
  } finally {
    record('teardown', { exitCode: child.exitCode })
    await quitReal(app)
  }
})
