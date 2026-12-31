import { writeFileSync } from 'node:fs'
import { expect, test, type ElectronApplication } from '@playwright/test'
import { launchApp, layoutAtWidth, openDemoWorkspace } from './helpers/launch'
import { installThreadFixtures, openThreadWithState, registerThreadProject } from './helpers/thread-fixtures'

// Locator screenshots use CSS coordinates for the clip even under native window zoom.
async function capture(app: ElectronApplication, path: string): Promise<void> {
  const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'))
  writeFileSync(path, Buffer.from(png, 'base64'))
}

const csv = ['ID;Prioridade;Entrega;Critério original;Resultado e ressalvas;Responsáveis propostos;Prazo de conferência',
  ...Array.from({ length: 31 }, (_, i) => [
    'W' + i + '.04', i % 2 ? 'P0' : 'P1', 'Retomar a conversa',
    'Retomar a sessão certa sem apagar o rascunho. Preservar as permissões do projeto.',
    'A identificação do projeto permanece visível ao reabrir a janela. Conferir também em telas menores.',
    'Navegação e QA', 'Antes da integração'
  ].join(';'))].join('\n')

for (const appearance of ['dark', 'light'] as const) {
  const pt = appearance === 'light'
  const locale = pt ? 'pt-BR' : 'en-US'
  const options = { appearance, locale, density: pt ? 'comfortable' as const : 'compact' as const }

  test('CSV · readable columns, resizing and focus · ' + locale, async ({ browserName }, info) => {
    expect(browserName).toBe('chromium')
    test.setTimeout(100_000)
    const { app, page, workspaceRoot } = await launchApp(options)
    const sibling = 'C:/Projetos/medidas'
    try {
      await installThreadFixtures(app, workspaceRoot)
      await openDemoWorkspace(page, workspaceRoot)
      await registerThreadProject(app, page, workspaceRoot)
      await app.evaluate(({ ipcMain }, { root, sibling, csv }) => {
        const g = globalThis as Record<string, unknown>
        g.e2eWorkspaceId = 'thread:e2e-project'
        for (const channel of ['thread:projects', 'thread:places', 'thread:resolve-path', 'fs:read-file']) ipcMain.removeHandler(channel)
        ipcMain.handle('thread:projects', () => ({ projects: [{
          projectId: 'e2e-project', displayName: 'repo', identityLabel: root,
          contexts: [root, sibling].map(rootPath => ({ rootPath, label: 'repo' }))
        }], unavailable: [] }))
        ipcMain.handle('thread:places', () => ({ places: [] }))
        ipcMain.handle('thread:resolve-path', (_, id, path) => {
          if (id !== 'e2e-thread') throw new Error('Wrong conversation')
          return { kind: 'found', path, placeId: null, via: 'absolute' }
        })
        ipcMain.handle('fs:read-file', (_, input) => {
          if (input.workspaceId !== 'thread:e2e-project' || input.rootPath !== sibling) throw new Error('Wrong checkout')
          return { content: csv }
        })
      }, { root: workspaceRoot, sibling, csv })
      await openThreadWithState(app, page, workspaceRoot, 'conversation')
      const text = '[Checklist](' + sibling + '/dist/pendencias.csv)'
      await app.evaluate((_, text) => {
        const g = globalThis as unknown as Record<string, (s: unknown) => void>
        g.applyThreadState({ status: 'idle', title: 'Rust', events: [
          { type: 'message', id: 'q', role: 'user', text: 'Mostrar evidências' },
          { type: 'message', id: 'a', role: 'assistant', text },
          { type: 'completed', status: 'completed' }
        ] })
      }, text)
      const trigger = page.locator('.thread-markdown').getByRole('link', { name: /Checklist/ })
      await trigger.press('Enter')
      const dialog = page.getByRole('dialog')
      const table = dialog.getByRole('table')
      const grid = dialog.locator('.thread-sheet-grid')
      await expect(table).toBeVisible()
      const widths = []
      for (const w of [1440, 800]) {
        await layoutAtWidth(app, page, w, 820)
        await page.evaluate(async () => { await document.fonts.ready })
        await capture(app, info.outputPath('csv-' + locale + '-' + w + '.png'))
        if (w === 1440) await expect.poll(() => grid.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
        await expect(dialog.locator('[data-expand-dialog]')).toBeInViewport()
        widths.push(await table.evaluate(el => Array.from(el.querySelectorAll('th'), h => h.clientWidth)))
      }
      console.log('[csv]', JSON.stringify(widths))
      expect(widths.every(row => row[1] >= 100 && row[4] >= 240)).toBe(true)
      expect(await grid.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true)
      const pin = dialog.getByRole('button', { name: pt ? 'Fixar primeira coluna' : 'Pin first column' })
      await pin.press('Enter')
      await expect(pin).toHaveAttribute('aria-pressed', 'true')
      const firstColumn = table.locator('th').first()
      const left = await firstColumn.evaluate(el => el.getBoundingClientRect().left)
      await grid.evaluate(el => { el.scrollLeft = el.scrollWidth })
      expect(await firstColumn.evaluate(el => el.getBoundingClientRect().left)).toBeCloseTo(left, 0)
      await capture(app, info.outputPath('pinned-' + locale + '.png'))
      const secondGrip = table.getByRole('separator').nth(1)
      await secondGrip.focus()
      await expect(secondGrip).toBeFocused()
      await expect.poll(() => secondGrip.evaluate(el => {
        const fixed = el.closest('tr')!.querySelector('th')!
        return el.getBoundingClientRect().left - fixed.getBoundingClientRect().right
      })).toBeGreaterThanOrEqual(0)
      await grid.evaluate(el => { el.scrollLeft = 0 })
      await pin.press('Enter')
      const controls = table.getByRole('separator')
      const first = controls.first()
      const initial = Number(await first.getAttribute('aria-valuenow'))
      await first.press('ArrowRight')
      expect(Number(await first.getAttribute('aria-valuenow'))).toBeGreaterThan(initial)
      await first.press('ArrowLeft')
      await expect(first).toHaveAttribute('aria-valuenow', String(initial))
      const box = (await first.boundingBox())!
      await page.mouse.move(box.x + box.width / 2, box.y + 8)
      await page.mouse.down()
      await page.mouse.move(box.x + box.width / 2 + 42, box.y + 8)
      await page.mouse.up()
      expect(Number(await first.getAttribute('aria-valuenow'))).toBeGreaterThan(initial + 20)
      await grid.evaluate(el => { el.scrollLeft = el.scrollWidth; el.scrollTop = el.scrollHeight })
      await expect(table.locator('th').last()).toBeInViewport()
      const search = dialog.getByRole('searchbox')
      await search.fill('W21.04')
      await expect(table.getByRole('row')).toHaveCount(2)
      await dialog.locator('[data-expand-dialog]').press('Enter')
      await expect(dialog).toHaveAttribute('data-expanded', 'true')
      await expect(search).toHaveValue('W21.04')
      await dialog.locator('[data-expand-dialog]').press('Enter')
      await search.focus()
      await page.keyboard.press('Escape')
      await expect(search).toHaveValue('')
      await page.keyboard.press('Escape')
      await expect(trigger).toBeFocused()
    } finally { await app.close() }
  })

  test('Resources · one scroll surface, process alignment and filter · ' + locale, async ({ browserName }, info) => {
    expect(browserName).toBe('chromium')
    test.setTimeout(100_000)
    const { app, page, workspaceRoot } = await launchApp(options)
    try {
      await app.evaluate(({ ipcMain }) => {
        const channel = 'diagnostics:resource-usage'
        ipcMain.removeHandler(channel)
        ipcMain.handle(channel, () => {
          const mib = 2 ** 20
          const groups = Array.from({ length: 14 }, (_, i) => ({
            rootPid: 8010 + i, pids: [8010 + i], kind: 'agent', processes: 1,
            provider: ['Codex · Backend', 'OXESpace', 'Claude · Interface', 'Terminal · Demo'][i] || 'Worker ' + i,
            memoryBytes: (980 - 65 * i) * mib, privateResidentBytes: (630 - 45 * i) * mib,
            cpuPercent: i === 1 ? 12 : 0.5, readBps: 0, writeBps: 0
          }))
          return { at: Date.now(), warming: false, partial: false, ioAvailable: true,
            systemMemory: 16384 * mib, availableMemory: 1480 * mib, readBps: 26 * mib, writeBps: 4 * mib,
            memoryBytes: 7805 * mib, privateResidentBytes: 4725 * mib, privateCommitBytes: 8550 * mib,
            cpuPercent: 18.5, processes: groups.length, groups }
        })
      })
      await openDemoWorkspace(page, workspaceRoot)
      const trigger = page.getByRole('button', { name: pt ? /^Recursos do OXESpace · .+ PID$/ : /^OXESpace resources · .+ PID$/ })
      await trigger.press('Enter', { timeout: 18_000 })
      const dialog = page.getByTestId('resource-monitor')
      const search = dialog.getByRole('searchbox')
      await expect(dialog).toContainText('Codex · Backend', { timeout: 15000 })
      const scrollCounts = []
      for (const w of [1440, 800]) {
        await layoutAtWidth(app, page, w, 820)
        await capture(app, info.outputPath('resources-' + locale + '-' + w + '.png'))
        await expect(dialog.locator('[data-expand-dialog]')).toBeInViewport()
        await expect(dialog.getByRole('combobox').last()).toBeInViewport()
        expect(await dialog.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
        scrollCounts.push(await dialog.evaluate(el => [...el.querySelectorAll('*')].filter(node =>
          /auto|scroll/.test(getComputedStyle(node).overflowY) && node.scrollHeight > node.clientHeight + 1).length))
      }
      expect(scrollCounts).toEqual([1, 1])
      const metrics = dialog.locator('summary').filter({ hasText: pt ? 'Detalhes de memória e disco' : 'Memory and disk details' })
      await metrics.press('Enter')
      await expect(metrics.locator('..')).toHaveAttribute('open', '')
      await capture(app, info.outputPath('metrics-' + locale + '.png'))
      await metrics.press('Enter')
      await search.fill('8012')
      await expect(dialog).toContainText('Claude · Interface')
      await dialog.locator('[data-expand-dialog]').press('Enter', { timeout: 3000 })
      await expect(dialog).toHaveAttribute('data-expanded', 'true')
      await expect(search).toHaveValue('8012')
      await search.press('Escape')
      await expect(search).toHaveValue('')
      const sort = dialog.getByRole('combobox', { name: pt ? 'Ordenar por' : 'Sort by' })
      await sort.selectOption('cpu')
      const groups = dialog.locator('summary:has(svg)')
      await expect(groups.first()).toContainText('OXESpace')
      const cpu = dialog.getByRole('group', { name: pt ? 'Ordenar grupos por coluna' : 'Sort groups by column' }).getByRole('button', { name: /^CPU/ })
      await expect(cpu).toHaveAttribute('aria-pressed', 'true')
      await cpu.press('Enter')
      await expect(cpu).toHaveAccessibleName(pt ? 'CPU, Crescente' : 'CPU, Ascending')
      await expect(groups.first()).not.toContainText('OXESpace')
      await cpu.press('Space')
      await expect(groups.first()).toContainText('OXESpace')
      await groups.last().press('Enter')
      await expect(groups.last()).toBeInViewport()
      await page.keyboard.press('Escape')
      await expect(trigger).toBeFocused()
    } finally { await app.close() }
  })
}
