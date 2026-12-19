import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { isPortuguese, togglePanel } from './helpers/panels'

/**
 * Flows that carry the 1.0 maturity claim of the items added for the release, written once and
 * run twice: against the unpackaged app in the normal E2E job, and against the shipped binary in
 * the packaged smoke (see packaged-win.spec.ts and packaged-linux.spec.ts).
 *
 * The app runs in its real mode, not the E2E mock mode: the point is the real database, the real
 * window settings and the real agent detection.
 *
 * Covered: window hardening as Chromium reports it, database version stable across launches,
 * the first-run card, and keyboard navigation of the file tree.
 */
export interface MaturityFlowsOptions {
  /** Title prefix, e.g. "Windows packaged". */
  label: string
  /** Opens the app with these extra environment variables. */
  launch: (env: Record<string, string>) => Promise<ElectronApplication>
  /** True when launching the shipped binary: also asserts `app.isPackaged`. */
  packaged: boolean
  /** Host this registration is meaningful on; skipped elsewhere. */
  platform?: NodeJS.Platform
}

const ENV = { OXESPACE_DISABLE_SINGLE_INSTANCE: '1' }

/** Launcher for the shipped binary named by OXESPACE_PACKAGED_EXECUTABLE, as the packaged smoke uses. */
export function packagedLauncher(): MaturityFlowsOptions['launch'] {
  return env => {
    const executablePath = process.env.OXESPACE_PACKAGED_EXECUTABLE
    expect(executablePath, 'OXESPACE_PACKAGED_EXECUTABLE').toBeTruthy()
    expect(existsSync(executablePath!), `packaged executable ${executablePath}`).toBe(true)
    // A packaged build ignores OXESPACE_DB_PATH (T50): the flows' database is <root>/oxespace.sqlite3, which is
    // where the app keeps it when --user-data-dir is <root>.
    const args = env.OXESPACE_DB_PATH ? [`--user-data-dir=${dirname(env.OXESPACE_DB_PATH)}`] : []
    return electron.launch({ executablePath, args, env: { ...process.env, ...env } as Record<string, string> })
  }
}

async function boot(options: MaturityFlowsOptions, databasePath: string): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await options.launch({ ...ENV, OXESPACE_DB_PATH: databasePath })
  const page = await app.firstWindow()
  await page.getByTestId('btn-new-workspace').waitFor({ state: 'visible', timeout: 30_000 })
  if (options.packaged) expect(await app.evaluate(({ app: electronApp }) => electronApp.isPackaged)).toBe(true)
  return { app, page }
}

function scratch(name: string): { root: string; database: string; workspace: string } {
  const root = mkdtempSync(join(tmpdir(), `oxe-maturity-${name}-`))
  const workspace = join(root, 'workspace')
  mkdirSync(workspace, { recursive: true })
  return { root, database: join(root, 'oxespace.sqlite3'), workspace }
}

function seed(workspace: string): void {
  for (const [path, text] of [['README.md', '# Fixture\n'], ['src/app.ts', 'export const app = 1\n'], ['src/lib/util.ts', 'export const util = 2\n']] as const) {
    mkdirSync(dirname(join(workspace, path)), { recursive: true })
    writeFileSync(join(workspace, path), text)
  }
}

async function userVersion(databasePath: string): Promise<number> {
  const { default: Database } = await import('better-sqlite3')
  const db = new Database(databasePath, { readonly: true, fileMustExist: true })
  try {
    return db.pragma('user_version', { simple: true }) as number
  } finally {
    db.close()
  }
}

async function openSinglePaneWorkspace(page: Page, workspace: string): Promise<void> {
  await page.getByTestId('btn-new-workspace').click()
  await page.getByTestId('wizard-dir-input').fill(workspace)
  await page.getByTestId('wizard-layout-card-1').click()
  // This helper leaves the first run itself: the unpackaged harness must not click too (OXE-390).
  await page.evaluate(() => { (window as unknown as { __oxeE2eHelperLeaves?: boolean }).__oxeE2eHelperLeaves = true })
  await page.getByTestId('wizard-launch-btn').click()
  // OXE-331: a workspace made from the first run leaves it on screen; its footer OxeCode opens the workspace.
  await page.getByTestId('wizard-launch-btn').waitFor({ state: 'hidden', timeout: 30_000 })
  const firstRun = page.getByTestId('first-run')
  if (await firstRun.isVisible()) await firstRun.getByRole('button', { name: /^Code\b/ }).click({ timeout: 5_000 }).catch(() => undefined)
  await page.waitForSelector('[data-testid="workspace-grid"], [data-testid="workspace-split-grid"]', { timeout: 30_000 })
}

export function registerMaturityFlows(options: MaturityFlowsOptions): void {
  const { label, platform } = options
  const guard = (): void => { if (platform) test.skip(process.platform !== platform, `${label} maturity flows`) }

  test(`${label}: every window and guest is isolated, sandboxed and has no Node`, async () => {
    test.setTimeout(90_000)
    guard()
    const dirs = scratch('hardening')
    const { app, page } = await boot(options, dirs.database)
    try {
      // Open a Web Preview so a guest exists, not only the main window.
      await openSinglePaneWorkspace(page, dirs.workspace)

      const contents = await app.evaluate(({ webContents }) => webContents.getAllWebContents()
        .filter(item => !item.isDestroyed() && ['window', 'webview', 'browserView'].includes(item.getType()))
        .map(item => {
          const preferences = (item as unknown as { getLastWebPreferences(): Electron.WebPreferences | null }).getLastWebPreferences() ?? {}
          return { type: item.getType(), contextIsolation: preferences.contextIsolation, nodeIntegration: preferences.nodeIntegration, sandbox: preferences.sandbox }
        }))
      expect(contents.length, 'at least the main window').toBeGreaterThan(0)
      for (const item of contents) {
        expect(item.contextIsolation, `${item.type} contextIsolation`).toBe(true)
        expect(item.nodeIntegration, `${item.type} nodeIntegration`).toBeFalsy()
        expect(item.sandbox, `${item.type} sandbox`).toBe(true)
      }
      // What the page itself can see: nothing from Node.
      expect(await page.evaluate(() => [typeof require, typeof process, typeof module, typeof Buffer])).toEqual(['undefined', 'undefined', 'undefined', 'undefined'])
    } finally {
      await app.close()
    }
  })

  test(`${label}: the database keeps one version across launches and takes no extra backup`, async () => {
    test.setTimeout(150_000)
    guard()
    const dirs = scratch('reopen')
    const versions: number[] = []
    for (let launch = 1; launch <= 3; launch++) {
      const { app } = await boot(options, dirs.database)
      await app.close()
      versions.push(await userVersion(dirs.database))
    }
    expect(versions[0], 'a real, migrated version').toBeGreaterThan(0)
    expect(new Set(versions).size, `versions per launch: ${versions.join(', ')}`).toBe(1)
    expect(existsSync(join(dirs.root, 'db-backups')), 'a database already at the latest version is not backed up again').toBe(false)
  })

  test(`${label}: the empty screen says whether an agent CLI is available`, async () => {
    test.setTimeout(90_000)
    guard()
    const dirs = scratch('first-run')
    const { app, page } = await boot(options, dirs.database)
    try {
      // BRD-12 (OXE-77): a fresh profile opens on the first run; its agents step says, for each agent CLI, whether it
      // is ready, missing (How to install) or needs a sign-in. The first launch checks the machine once.
      const pt = await isPortuguese(page)
      const firstRun = page.getByTestId('first-run')
      await expect(firstRun).toBeVisible()
      await expect(firstRun.getByRole('heading', { name: pt ? 'Conectar um agente' : 'Connect an agent' })).toBeVisible()
      await expect(firstRun.getByText(pt ? /^(Pronto|Como instalar|Entrar\b)/ : /^(Ready|How to install|Sign in(\b|$))/).first()).toBeVisible({ timeout: 60_000 })
    } finally {
      await app.close()
    }
  })

  // The "gh auth login" hint lives where OXE-211 puts it: the GitHub / Commit & PR panel while not connected, and the
  // Integrations page.
  test(`${label}: the gh auth login hint shows in the GitHub panel while not connected and on the Integrations page (OXE-211)`, async () => {
    test.setTimeout(120_000)
    guard()
    const dirs = scratch('gh-auth-hint')
    seed(dirs.workspace)
    const { app, page } = await boot(options, dirs.database)
    try {
      await openSinglePaneWorkspace(page, dirs.workspace)

      const pt = await isPortuguese(page)
      // Open Settings › Devices & Integrations › GitHub and verify the "gh auth login" command and copy button.
      await page.getByRole('button', { name: pt ? /Abrir (as )?configurações/i : /Open settings/i }).first().click()
      await page.getByRole('button', { name: pt ? /^Dispositivos & Integrações/i : /^Devices & Integrations\b/i }).click()
      await page.getByRole('tablist', { name: pt ? 'Páginas desta seção' : 'Pages in this section' }).getByRole('tab', { name: 'GitHub', exact: true }).click()
      const ghPage = page.getByTestId('settings-github-page')
      await expect(ghPage).toBeVisible()
      await expect(ghPage).toContainText('gh auth login')
      await expect(ghPage.getByRole('button', { name: pt ? /Copiar.*gh auth login/i : /Copy.*gh auth login/i })).toBeVisible()
    } finally {
      await app.close()
    }
  })

  test(`${label}: the file tree is a keyboard-navigable ARIA tree`, async () => {
    test.setTimeout(120_000)
    guard()
    const dirs = scratch('tree')
    seed(dirs.workspace)
    const { app, page } = await boot(options, dirs.database)
    try {
      await openSinglePaneWorkspace(page, dirs.workspace)
      await togglePanel(page, 'Files')
      const panel = page.getByTestId('workspace-editor-panel')
      await expect(panel).toBeVisible()

      const tree = panel.getByRole('tree', { name: await isPortuguese(page) ? /Arquivos|Editor/ : /Files|Editor/ })
      await expect(tree).toBeVisible()
      const src = tree.getByRole('treeitem', { name: 'src', exact: true })
      await expect(src).toHaveAttribute('aria-expanded', 'false')
      await expect(src).toHaveAttribute('aria-level', '1')
      // One tab stop for the whole tree, not one per file.
      await expect.poll(async () => tree.getByRole('treeitem').evaluateAll(rows => rows.filter(row => (row as HTMLElement).tabIndex === 0).length)).toBe(1)

      await src.focus()
      await page.keyboard.press('ArrowRight')
      await expect(src).toHaveAttribute('aria-expanded', 'true')
      await expect(tree.getByRole('treeitem', { name: 'app.ts' })).toBeVisible()
      await page.keyboard.press('ArrowRight')
      await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute('aria-level'))).toBe('2')
      await page.keyboard.press('ArrowLeft')
      await expect(src).toBeFocused()
      await page.keyboard.press('ArrowLeft')
      await expect(src).toHaveAttribute('aria-expanded', 'false')

      const readme = tree.getByRole('treeitem', { name: 'README.md' })
      await readme.focus()
      await page.keyboard.press('Enter')
      await expect(panel.getByRole('tab', { name: /README\.md/ })).toBeVisible({ timeout: 15_000 })
    } finally {
      await app.close()
    }
  })

  test(`${label}: OxeQuery opens and gives focus back when the connection dialog closes`, async () => {
    test.setTimeout(120_000)
    guard()
    const dirs = scratch('oxequery')
    const { app, page } = await boot(options, dirs.database)
    try {
      const pt = await isPortuguese(page)
      await page.getByRole('tablist', { name: pt ? 'Visão do aplicativo' : 'Application view' }).getByRole('tab', { name: 'Query' }).click()
      await expect(page.locator('.oq-view')).toBeVisible({ timeout: 15_000 })
      await expect(page.getByRole('complementary', { name: pt ? 'Barra lateral do Query' : 'Query sidebar' })).toBeVisible()

      // The connection dialog: focus moves into it, Escape closes it and focus returns to the trigger.
      const trigger = page.getByRole('button', { name: pt ? 'Nova conexão' : 'New connection' }).first()
      await trigger.focus()
      await trigger.click()
      const dialog = page.getByRole('dialog')
      await expect(dialog).toBeVisible()
      await expect.poll(() => page.evaluate(() => Boolean(document.activeElement?.closest('[role="dialog"]')))).toBe(true)
      await page.keyboard.press('Escape')
      await expect(dialog).toBeHidden()
      await expect(trigger).toBeFocused()
    } finally {
      await app.close()
    }
  })
}
