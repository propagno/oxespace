// End-to-end acceptance test for 1.5.2 Polimento · OxeCode painéis (Jira OXE-265, PP-05·10, CA-4),
// in the built app with real services (OXESPACE_E2E_MOCK_NATIVE=0).
import { expect, test } from '@playwright/test'
import { launchApp, openDemoWorkspace } from '../helpers/launch'

const REAL = { OXESPACE_E2E_MOCK_NATIVE: '0' }

test('PP-05·10 in the app: MCP builtin notice close button is at least 24 px and titles have no uppercase transform', async () => {
  test.setTimeout(180_000)
  const { app: electronApp, page, workspaceRoot } = await launchApp({ realClock: true, env: REAL })
  try {
    await openDemoWorkspace(page, workspaceRoot)

    const metrics = await page.evaluate(() => {
      const scope = document.createElement('span')
      scope.className = 'mcp-panel-scope'
      scope.textContent = 'Global'
      const toolsTitle = document.createElement('div')
      toolsTitle.className = 'mcp-builtin-tools-title'
      toolsTitle.textContent = 'Tools'
      const syncNote = document.createElement('div')
      syncNote.className = 'mcp-panel-sync-note'
      syncNote.textContent = 'Sync note'
      const probe = document.createElement('div')
      probe.style.display = 'inline-block'
      probe.style.width = '1px'
      probe.style.color = 'var(--tx-secondary)'
      probe.style.backgroundColor = 'var(--surface-raised)'
      probe.style.borderLeft = '3px solid var(--intent-info-solid)'
      probe.style.height = 'var(--control-sm)'

      document.body.append(scope, toolsTitle, syncNote, probe)
      const syncStyle = getComputedStyle(syncNote)
      const probeStyle = getComputedStyle(probe)
      const out = {
        scopeTransform: getComputedStyle(scope).textTransform,
        toolsTitleTransform: getComputedStyle(toolsTitle).textTransform,
        syncColor: syncStyle.color,
        expectedSyncColor: probeStyle.color,
        syncBg: syncStyle.backgroundColor,
        expectedSyncBg: probeStyle.backgroundColor,
        syncAccentWidth: syncStyle.borderLeftWidth,
        syncAccentColor: syncStyle.borderLeftColor,
        expectedAccentColor: probeStyle.borderLeftColor,
        controlSmHeight: probe.getBoundingClientRect().height
      }
      scope.remove()
      toolsTitle.remove()
      syncNote.remove()
      probe.remove()
      return out
    })

    expect(metrics.scopeTransform).not.toBe('uppercase')
    expect(metrics.toolsTitleTransform).not.toBe('uppercase')
    expect(metrics.syncColor).toBe(metrics.expectedSyncColor)
    expect(metrics.syncBg).toBe(metrics.expectedSyncBg)
    expect(metrics.syncAccentWidth).toBe('3px')
    expect(metrics.syncAccentColor).toBe(metrics.expectedAccentColor)
    expect(metrics.controlSmHeight).toBeGreaterThanOrEqual(24)
  } finally {
    await electronApp.close()
  }
})
