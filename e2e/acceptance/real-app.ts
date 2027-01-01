import { _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { claimProfile, disposableRoot } from './owned-pty'
import { join } from 'node:path'

/**
 * The REAL app on a throwaway profile, for acceptance specs: no e2e doubles, a temp database, and agent config folders
 * that hold no account (CLAUDE_CONFIG_DIR, CODEX_HOME), so nothing can run on a person's paid accounts.
 */
export interface RealProfile { root: string; repo: string; db: string; env: Record<string, string> }

export function realProfile(prefix: string, extraEnv: Record<string, string> = {}): RealProfile {
  const root = disposableRoot(prefix)
  const repo = join(root, 'repo'); mkdirSync(repo)
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo })
  execFileSync('git', ['-c', 'user.email=acc@example.invalid', '-c', 'user.name=acc', 'commit', '-q', '--allow-empty', '-m', 'init'], { cwd: repo })
  const db = join(root, 'oxespace.sqlite3')
  // A run from inside a live OXESpace pane inherits that app's OXESPACE_* (its MCP port and token): never passed on
  // (SECURITY on #547). The spec adds back what it needs through extraEnv.
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('OXESPACE_'))) as Record<string, string>
  const env: Record<string, string> = {
    ...inherited,
    OXESPACE_DISABLE_SINGLE_INSTANCE: '1', OXESPACE_DB_PATH: db,
    CLAUDE_CONFIG_DIR: join(root, 'claude-config'), CODEX_HOME: join(root, 'codex-home'), ANTHROPIC_API_KEY: '', OPENAI_API_KEY: '',
    ...extraEnv
  }
  return { root, repo, db, env }
}

const cleanup = new WeakMap<ElectronApplication, () => Promise<void>>()

export async function launchReal(profile: RealProfile, ready: 'workspace' | 'agent' = 'workspace'): Promise<{ app: ElectronApplication; page: Page }> {
  const release = claimProfile(profile.root, profile.env.OXESPACE_DB_PATH)
  let app: ElectronApplication | undefined
  try {
    app = await electron.launch({ args: [join(process.cwd(), 'e2e', 'electron-main.cjs')], env: profile.env })
    cleanup.set(app, release)
    // Covers a main-process crash before the spec reaches its finally block.
    app.process().once('exit', () => { void release().catch(() => undefined) })
    const page = await app.firstWindow()
    const marker = ready === 'agent' ? page.locator('button[data-app-mode="agent"]') : page.getByTestId('btn-new-workspace')
    await marker.first().waitFor({ timeout: 30_000 })
    return { app, page }
  } catch (error) {
    if (app) await quitReal(app)
    else await release()
    throw error
  }
}

async function bounded(task: Promise<unknown>, ms: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined
  try {
    await Promise.race([task.catch(() => undefined), new Promise(resolve => { timer = setTimeout(resolve, ms) })])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Quits the app and releases Playwright's handle within ~12 s: app.exit, then close (bounded), then the process tree.
 * Exiting alone left the handle open: on CI the worker then waited out its teardown limit after a passing test.
 */
export async function quitReal(app: ElectronApplication): Promise<void> {
  try {
    await closeElectron(app)
  } finally {
    await cleanup.get(app)?.()
  }
}

async function closeElectron(app: ElectronApplication): Promise<void> {
  // A window the spec closed on purpose can take the app with it: then there is nothing left to quit.
  let proc: ReturnType<ElectronApplication['process']> | undefined
  try { proc = app.process() } catch { return }
  await bounded(app.evaluate(({ app }) => app.exit(0)), 2000)
  await bounded(app.close(), 10_000)
  if (proc.exitCode === null && proc.signalCode === null && proc.pid) {
    try {
      if (process.platform === 'win32') execFileSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore' })
      else process.kill(proc.pid, 'SIGKILL')
    } catch { /* already gone */ }
  }
}

/** Opens the repo as a one-pane workspace through the wizard, as a person would. */
export async function openRepo(page: Page, repo: string): Promise<void> {
  await page.getByTestId('btn-new-workspace').first().click()
  await page.getByTestId('wizard-dir-input').fill(repo)
  await page.getByTestId('wizard-layout-card-1').click().catch(() => undefined)
  // This helper leaves the first run itself: the harness must not click too (OXE-390).
  await page.evaluate(() => { (window as unknown as { __oxeE2eHelperLeaves?: boolean }).__oxeE2eHelperLeaves = true })
  await page.getByTestId('wizard-launch-btn').click()
  // OXE-331: a workspace made from the first run leaves it on screen; its footer OxeCode opens the workspace.
  await page.getByTestId('wizard-launch-btn').waitFor({ state: 'hidden', timeout: 30_000 })
  const firstRun = page.getByTestId('first-run')
  if (await firstRun.isVisible()) await firstRun.getByRole('button', { name: /^Code\b/ }).click({ timeout: 5_000 }).catch(() => undefined)
  await page.waitForTimeout(2_500)
}

export const mode = (page: Page, id: 'code' | 'thread' | 'data' | 'pods') => page.locator(`button[data-app-mode="${id}"]`).first().click()
