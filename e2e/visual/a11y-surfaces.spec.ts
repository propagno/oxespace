import { test, expect, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { scanSurface, writeReport, type Violation } from '../helpers/a11y'
import { blockingFindings } from '../helpers/a11y-gate'
import type { WorkbenchPanelId } from '../../src/components/Workbench/panelCatalog'
import { launchApp, layoutAtWidth, openDemoWorkspace, resizeWindow, type Appearance } from '../helpers/launch'
import { seedGitRepo } from '../helpers/seed'
import { installThreadFixtures, openThreadWithState, registerThreadProject, setThreadState, THREAD_STATES, type ThreadStateName } from '../helpers/thread-fixtures'
import { openSettings } from '../helpers/settings'

/**
 * Accessibility scan (axe, WCAG 2.0/2.1 A and AA) over the surfaces the visual suite already
 * reaches, in both themes. Run with `npm run test:a11y`.
 *
 * It records every finding in a JSON-lines report. By default it does not fail. With OXE_A11Y_STRICT=1
 * (the pull-request gate in .github/workflows/ci.yml) it fails on missing surfaces and critical or serious findings.
 * Moderate and minor violations stay in the report. The report goes to
 * OXE_A11Y_REPORT, default <tmp>/oxespace-a11y-report.jsonl: not under test-results, which Playwright
 * empties on every run.
 */
const code: typeof import('../../shared/locales/en/code.json') = JSON.parse(readFileSync(join(process.cwd(), 'shared/locales/en/code.json'), 'utf8'))
const REPORT = process.env.OXE_A11Y_REPORT ?? join(tmpdir(), 'oxespace-a11y-report.jsonl')
const STRICT = process.env.OXE_A11Y_STRICT === '1'
const THEMES: Appearance[] = ['light', 'dark']
const THREAD_SURFACES: ThreadStateName[] = ['empty', 'conversation', 'approval', 'question', 'usage-failure', 'workbench']

// The report covers the whole run. Playwright restarts the worker after a failed test, and beforeAll runs
// again in the new one; the runner's pid (the workers' parent) tells a restart from a new run.
test.beforeAll(() => {
  const marker = `${REPORT}.run`
  const run = String(process.ppid)
  if (existsSync(marker) && readFileSync(marker, 'utf8') === run) return
  rmSync(REPORT, { force: true })
  mkdirSync(dirname(REPORT), { recursive: true })
  writeFileSync(marker, run)
})

// The gate is checked once, over the whole report, so one theme's findings are not lost to the other's run.
test.afterAll(() => {
  if (!STRICT) return
  const found = existsSync(REPORT) ? readFileSync(REPORT, 'utf8').split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line) as Violation) : []
  expect(blockingFindings(found), 'missing surfaces or blocking accessibility findings').toEqual([])
})

async function record(violations: Violation[], found: Violation[]): Promise<void> {
  found.push(...violations)
  writeReport(REPORT, violations)
}

/**
 * Opens a surface and scans it. If the surface cannot be reached the failure is recorded as a
 * finding, not swallowed: a scan that silently skips a screen would overstate its coverage.
 */
async function reach(surface: string, found: Violation[], page: Page, open: () => Promise<void>): Promise<void> {
  try {
    await open()
    await record(await scanSurface(page, surface), found)
  } catch (error) {
    const firstLine = String(error).split(String.fromCharCode(10))[0].slice(0, 140)
    await record([{ surface, rule: 'scan-not-reached', impact: 'minor', help: `Could not open this surface: ${firstLine}`, nodes: [] }], found)
  }
}

async function openTool(page: Page, id: WorkbenchPanelId): Promise<void> {
  const toggle = page.getByTestId(`panel-toggle-${id}`).filter({ visible: true })
  const inBar = await toggle.isVisible()
  if (!inBar) await page.getByTestId('btn-open-tools').click()
  await expect(toggle).toHaveRole(inBar ? 'button' : 'menuitemcheckbox')
  await expect(toggle).toHaveAccessibleName(id === 'changes' ? /^Changes(?:,|$)/ : code.panels[id])
  await toggle.click()
}

for (const theme of THEMES) {
  test(`a11y: empty state and Code surfaces — ${theme}`, async () => {
    test.setTimeout(180_000)
    const found: Violation[] = []
    const { app, page, root } = await launchApp({ appearance: theme })
    // Playwright's default for clicks and fills is no limit, so one control that never becomes actionable
    // would hold the whole test until it times out. 10 s turns that into a recorded 'scan-not-reached'.
    page.setDefaultTimeout(10_000)
    try {
      await resizeWindow(app, 1280, 800)
      await page.waitForSelector('[data-testid="btn-new-workspace"]')
      await record(await scanSurface(page, `${theme}/empty`), found)

      const repo = `${root}/repo`
      seedGitRepo(repo, { withBranchChanges: true })
      // A linked worktree, so the Worktrees panel offers a removal to confirm.
      execFileSync('git', ['worktree', 'add', '-q', '-b', 'a11y/tree', `${root}/repo-tree`], { cwd: repo })
      await page.getByTestId('btn-new-workspace').click()
      await page.getByTestId('wizard-dir-input').fill(repo)
      await page.getByTestId('wizard-layout-card-1').click()
      await record(await scanSurface(page, `${theme}/new-workspace-wizard`), found)
      await page.getByTestId('wizard-launch-btn').click()
      await expect(page.getByTestId('terminal-pane')).toHaveCount(1)
      await record(await scanSurface(page, `${theme}/workspace`), found)

      await page.getByTestId('btn-open-tools').click()
      await expect(page.getByRole('menu', { name: /Panels|More tools/ })).toBeVisible()
      await record(await scanSurface(page, `${theme}/tools-menu`), found)
      await page.keyboard.press('Escape')

      await page.keyboard.press('Control+Shift+P')
      await expect(page.locator('[cmdk-root]')).toBeVisible()
      await record(await scanSurface(page, `${theme}/command-palette`), found)
      await page.keyboard.press('Escape')

      await page.keyboard.press('Control+k')
      await expect(page.getByRole('combobox')).toBeVisible()
      await record(await scanSurface(page, `${theme}/command-bar`), found)
      await page.keyboard.press('Escape')

      await openTool(page, 'changes')
      const panel = page.getByTestId('changes-panel')
      await expect(panel).toBeVisible()
      await panel.getByRole('complementary', { name: 'Changed files' }).getByRole('treeitem', { name: 'app.ts' }).click()
      await expect(panel.locator('.monaco-diff-editor')).toContainText('unmodified lines', { timeout: 15_000 })
      await record(await scanSurface(page, `${theme}/changes`), found)

      // The Review panel is the active one right now. Reopened later it sits behind other panels in the
      // stack, and its "Classic" switch is then hidden, so this is scanned here.
      await reach(`${theme}/review-classic`, found, page, async () => {
        await page.getByText('Classic', { exact: true }).first().click()
        // The classic toolbar's base picker; a bare "Changes" text also matches hidden menu entries.
        await expect(page.getByRole('button', { name: /^Diff base branch/ })).toBeVisible()
      })

      await reach(`${theme}/github`, found, page, async () => {
        await openTool(page, 'git')
        await expect(page.getByTestId('workspace-github-panel')).toBeVisible()
      })

      await reach(`${theme}/find-in-files`, found, page, async () => {
        await openTool(page, 'search')
        await expect(page.getByTestId('workspace-search-panel')).toBeVisible()
      })
      await reach(`${theme}/editor`, found, page, async () => {
        await openTool(page, 'files')
        const editor = page.getByTestId('workspace-editor-panel')
        await expect(editor).toBeVisible()
        await editor.getByRole('tree', { name: code.panels.files }).getByRole('treeitem', { name: 'README.md' }).click()
        await expect(editor.getByRole('tab', { name: /README\.md/ })).toBeVisible()
      })
      await reach(`${theme}/web-preview`, found, page, async () => {
        await openTool(page, 'browser')
        await expect(page.getByTestId('workspace-web-preview-panel')).toBeVisible()
      })
      await reach(`${theme}/containers`, found, page, async () => {
        await openTool(page, 'containers')
        await expect(page.getByTestId('workspace-containers-panel')).toBeVisible()
      })
      // Close the docked Containers panel so switching out of OxeCode does not promote containersOpen to a modal over OxeQuery.
      if (await page.getByTestId('workspace-containers-panel').isVisible()) await openTool(page, 'containers')
      // Dialogs moved onto the ui Dialog (feat/ui-dialogs-1.1). Each is opened, scanned and closed.
      const dialogScan = async (name: string, open: () => Promise<void>, dialog: () => ReturnType<Page['getByRole']>): Promise<void> => {
        await reach(`${theme}/dialog-${name}`, found, page, async () => {
          await open()
          await expect(dialog()).toBeVisible()
        })
        await page.keyboard.press('Escape')
        await expect(dialog()).toHaveCount(0, { timeout: 5_000 }).catch(() => undefined)
      }
      await dialogScan('delegated-work', () => page.getByRole('button', { name: 'Delegated work', exact: true }).click(), () => page.getByRole('dialog', { name: 'Delegated work', exact: true }))
      await dialogScan('worktree-removal', async () => {
        await openTool(page, 'worktrees')
        await page.getByRole('button', { name: /^Remove worktree / }).first().click()
      }, () => page.getByRole('dialog').filter({ hasText: /Remove/ }).first())
      await reach(`${theme}/settings`, found, page, async () => {
        await openSettings(page)
        await expect(page.locator('.settings-center')).toBeVisible()
      })
      // Every page of the settings center, in each scope. Three things made the earlier loop time out on five
      // entries, and none of them was the app:
      //  - `.settings-center-nav button` also matches the scope buttons, "Back to work" and a compact copy of the
      //    category list (`.settings-compact-category`) that is `display: none` at this width, so clicking those
      //    entries waited for a visibility that never came;
      //  - the scope buttons rewrite the list of pages, so positions read before a scope change pointed at
      //    other entries, or past the end;
      //  - "Back to work" leaves the settings center.
      // So only the visible "Settings categories" navigation is used, and it is read again after each scope change.
      const slug = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]+/g, '-')
      const categories = page.getByRole('navigation', { name: 'Settings categories' }).getByRole('button')
      const count = Math.min(await categories.count().catch(() => 0), 20)
      for (let index = 0; index < count; index++) {
        const label = (await categories.nth(index).locator('span').first().innerText().catch(() => `page ${index}`)).trim()
        await reach(`${theme}/settings-${index}-${slug(label)}`, found, page, async () => {
          await categories.nth(index).click()
          await page.waitForTimeout(250)
        })
      }
      await dialogScan('agent-config', async () => {
        // The mock lists no agents, so the configuration opens for a new custom agent (Agents page).
        await page.getByRole('navigation', { name: 'Settings categories' }).getByRole('button', { name: /^Agents/ }).first().click()
        await page.getByTestId('btn-new-custom-agent').click()
      }, () => page.getByRole('dialog').last())
      await page.getByRole('button', { name: 'Close settings', exact: true }).click().catch(() => undefined)
      await reach(`${theme}/oxequery`, found, page, async () => {
        await page.getByRole('tablist', { name: 'Application view' }).getByRole('tab', { name: 'OxeQuery' }).click()
        await expect(page.locator('.oq-view')).toBeVisible({ timeout: 15_000 })
      })
      await reach(`${theme}/oxequery-connection-dialog`, found, page, async () => {
        await page.locator('.oq-view').getByRole('button', { name: 'New connection' }).first().click()
        await expect(page.getByRole('dialog')).toBeVisible()
      })
      // The mock answers a test through an SSH tunnel with an unknown host key.
      await reach(`${theme}/dialog-ssh-host-key`, found, page, async () => {
        const connection = page.getByRole('dialog', { name: 'New connection' })
        await connection.getByLabel('Name').fill('Behind bastion')
        await connection.getByLabel('Host', { exact: true }).fill('db.private')
        await connection.getByRole('button', { name: /SSH tunnel/ }).click()
        await connection.getByRole('checkbox', { name: /Connect through an SSH server/ }).check()
        await connection.getByLabel('SSH host').fill('bastion.example.com')
        await connection.getByLabel('SSH user').fill('deploy')
        await connection.getByRole('button', { name: 'Choose file…' }).click()
        await expect(connection.getByText('sshKey.pem')).toBeVisible()
        await connection.getByRole('button', { name: 'Test connection' }).click()
        await expect(page.getByRole('dialog', { name: 'Trust this SSH host key?' })).toBeVisible()
      })
      await page.keyboard.press('Escape')
      await page.keyboard.press('Escape')
    } finally {
      await app.close()
    }
  })

  test(`a11y: Thread states — ${theme}`, async () => {
    test.setTimeout(180_000)
    const found: Violation[] = []
    const { app, page, workspaceRoot } = await launchApp({ appearance: theme })
    try {
      await page.evaluate(() => localStorage.setItem('oxe.thread.viewMode', 'verbose'))
      await page.reload()
      await page.waitForLoadState('load')
      // Laid out 1280 px wide whatever the screen. A Windows runner's 1024×768 screen clamps the window to about
      // 1008×696; at that height the workbench state rests with a file row half under the top edge of the timeline,
      // and axe reads its 28 px button as an 11 px target. Measured: at 1280×800 the button is whole.
      await layoutAtWidth(app, page, 1280, 800)
      await installThreadFixtures(app, workspaceRoot)
      await openDemoWorkspace(page, workspaceRoot)
      await registerThreadProject(app, page, workspaceRoot)
      await openThreadWithState(app, page, workspaceRoot, THREAD_SURFACES[0])
      for (const state of THREAD_SURFACES) {
        await setThreadState(app, workspaceRoot, state)
        await expect(page.locator('.thread-view')).toContainText(THREAD_STATES[state].title.split(' ')[0])
        await record(await scanSurface(page, `${theme}/thread-${state}`), found)
      }
      // Thread dialogs on the ui Dialog. Each is opened, scanned and closed; one that cannot be opened in the
      // scripted state is recorded as 'scan-not-reached', not as clean.
      const dialogScan = async (name: string, open: () => Promise<void>, dialog: () => ReturnType<Page['getByRole']>): Promise<void> => {
        await reach(`${theme}/dialog-${name}`, found, page, async () => {
          await open()
          await expect(dialog()).toBeVisible()
        })
        await page.keyboard.press('Escape')
        await expect(dialog()).toHaveCount(0, { timeout: 5_000 }).catch(() => undefined)
      }
      page.setDefaultTimeout(10_000)
      const start = page.getByTestId('new-conversation')
      await reach(`${theme}/dialog-thread-new`, found, page, async () => {
        await page.getByRole('button', { name: /^New conversation/ }).first().click()
        await expect(start).toBeVisible()
      })
      await reach(`${theme}/dialog-thread-new-worktree`, found, page, async () => {
        const toggle = start.getByRole('switch', { name: 'Work in an isolated worktree' })
        await toggle.click()
        await expect(toggle).toHaveAttribute('aria-checked', 'true')
      })
      // Leave the in-place new-conversation screen so subsequent row and conversation dialog scans see the thread.
      await page.locator('.thread-navigation-row:not([data-thread-draft]) .thread-navigation-item').first().click()
      await expect(start).toBeHidden()
      // Row actions show on hover; the row is hovered first, as a person would.
      const rowMenu = async (item: string): Promise<void> => {
        const row = page.locator('.thread-navigation-row').first()
        await row.hover()
        await row.locator('button[aria-label^="Actions for "]').click()
        await page.getByRole('menuitem', { name: item }).click()
      }
      await dialogScan('thread-rename', () => rowMenu('Rename conversation…'), () => page.getByRole('dialog').first())
      await dialogScan('thread-project-settings', async () => {
        const actions = page.locator('button[data-project-actions]').first()
        await actions.locator('xpath=..').hover()
        await actions.click()
        await page.getByRole('menuitem', { name: 'Project settings' }).click()
      }, () => page.getByRole('dialog', { name: /^OxeChat project/ }))
      await dialogScan('thread-accounts', () => page.getByRole('button', { name: 'Agent accounts', exact: true }).click(), () => page.getByRole('dialog', { name: 'Agent accounts' }))
      // Command confirmations come from the real command router; Escape cancels them, so nothing is archived.
      // The fixtures stand in for the main process, so the confirmations are opened from the row menu (the
      // same dialogs /archive and /delete raise).
      await dialogScan('thread-confirm-archive', () => rowMenu('Archive conversation'), () => page.getByRole('dialog', { name: /^Archive/ }))
      await dialogScan('thread-confirm-delete', () => rowMenu('Delete conversation'), () => page.getByRole('dialog', { name: /^Delete/ }))
      await dialogScan('delegation-create', async () => {
        await page.getByRole('button', { name: 'More actions' }).first().click()
        await page.getByRole('menuitem', { name: /^Delegate/ }).click()
      }, () => page.getByRole('dialog', { name: 'Delegate work' }))
      await dialogScan('thread-confirm-full-access', async () => {
        await page.getByRole('button', { name: /^Permissions: / }).click()
        await page.locator('.thread-config-popover').getByRole('button', { name: /Full access/ }).click()
      }, () => page.getByRole('dialog', { name: 'Allow expanded access?' }))
    } finally {
      await app.close()
    }
  })
}
