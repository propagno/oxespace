import { test, expect } from '@playwright/test'
import { writeFileSync } from 'node:fs'
import { launchApp, layoutAtWidth, openDemoWorkspace } from './helpers/launch'
import { installThreadFixtures, openThreadWithState, registerThreadProject } from './helpers/thread-fixtures'
import { seedGitRepo } from './helpers/seed'

for (const { appearance, locale, density } of [
  { appearance: 'dark', locale: 'pt-BR', density: 'compact' },
  { appearance: 'light', locale: 'en-US', density: 'comfortable' }
] as const) {
  test(`review sidebar ${appearance} ${density} ${locale} keeps the selected diff and chat draft`, async () => {
    test.setTimeout(100_000)
    const { page, app, workspaceRoot } = await launchApp({ appearance, locale, density })
    const title = locale === 'pt-BR' ? 'Revisar documentação do projeto' : 'Review project documentation'
    const capture = async (name: string) => {
      await page.mouse.move(1, 1)
      await page.evaluate(async () => { await document.fonts.ready })
      const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'))
      writeFileSync(test.info().outputPath(name + '.png'), Buffer.from(png, 'base64'))
    }
    try {
      await layoutAtWidth(app, page, locale === 'en-US' ? 1440 : 1720, 960)
      await installThreadFixtures(app, workspaceRoot)
      seedGitRepo(workspaceRoot, { withBranchChanges: true })
      await openDemoWorkspace(page, workspaceRoot)
      await registerThreadProject(app, page, workspaceRoot)
      await openThreadWithState(app, page, workspaceRoot, 'conversation')
      const box = page.locator('[data-ui="composer"] textarea:visible').last()
      await box.fill('Conferir a documentação antes da revisão.')
      // The diff is real. The remote is a fixture and never reaches a provider.
      await app.evaluate(({ ipcMain }) => {
        const branch = 'feature/changes'
        let title = ''
        const handlers = {
          // The default Electron mock returns a null branch, even in the seeded repository.
          'git:get-branch': () => ({ branch, detached: false, error: null, shortSha: null }),
          'git:get-status': () => ({ branch, files: [], ahead: 0, behind: 0, upstream: 'origin/' + branch }),
          'github:get-workspace-status': () => ({ branch, isGitRepository: true, cli: { available: true, authenticated: true, user: 'demo', host: 'github.com' },
            repository: { fullName: 'demo/desktop', defaultBranch: 'main', detected: true, remoteName: 'origin' } }),
          'pull-request:state': () => ({ provider: 'github', cli: 'ok', pr: title ? { number: 417, head: branch, base: 'main', title, state: 'open', draft: true,
            url: 'https://github.com/demo/desktop/pull/417', reviewers: [{ name: 'Lia', vote: 'review-requested' }],
            checks: [{ name: 'Lint', state: 'pass', duration: 12 }, { name: 'Desktop', state: 'running', duration: null }] } : null }),
          'github:create-pull-request': (_event: unknown, value: { head: string; base: string; title: string; draft: boolean }) => {
            if (title || value.head !== branch || value.base !== 'main' || !value.draft) throw Error('Invalid PR submission')
            title = value.title
            return { ok: true, message: 'PR #417' }
          }
        }
        for (const [key, handler] of Object.entries(handlers)) {
          ipcMain.removeHandler(key)
          ipcMain.handle(key, handler)
        }
      })
      await page.getByTestId('panel-toggle-changes').first().click()
      const review = page.getByTestId('changes-panel').first()
      await expect(review.locator('.monaco-diff-editor')).toBeVisible({ timeout: 18000 })
      await capture('before-pr')
      await review.getByRole('button', { name: 'PR', exact: true }).press('Enter')
      const form = review.locator('.review-pr form')
      await expect(form).toBeVisible()
      await form.locator('input').first().fill(title)
      await form.locator('textarea').fill(locale === 'en-US' ? 'Updates the examples and reviews the application changes.' : 'Atualiza os exemplos e revisa as mudanças na aplicação.')
      await expect(review.locator('.changes-editor')).toBeVisible()
      await expect.poll(() => form.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true)
      await capture('pr-form')
      await review.getByRole('button', { name: 'PR', exact: true }).click()
      await expect(form).toBeHidden()
      await review.getByRole('button', { name: 'PR', exact: true }).click()
      await expect(form.locator('input').first()).toHaveValue(title)
      await form.locator('button[type="submit"]').press('Enter')
      await expect(review.getByText('Lia', { exact: true })).toBeVisible()
      await expect(review.locator('[data-check="running"]')).toBeVisible()
      const refresh = review.locator('.review-pr > .review-pr-line button')
      await expect(refresh).toBeFocused()
      await capture('pr-status')
      const checks = review.locator('.review-pr details').first()
      await checks.locator('summary').press('Enter')
      await expect(checks).not.toHaveAttribute('open')
      await refresh.press('Enter')
      await expect(review.getByText('Lia', { exact: true })).toBeVisible()
      await expect(refresh).toBeFocused()
      await expect(checks).not.toHaveAttribute('open')
      // A PR disclosure should never replace the Monaco model or its line range.
      const line = review.locator('.editor.modified .view-line', { hasText: 'CHANGED' }).first()
      await line.click()
      await page.keyboard.press('Home')
      await page.keyboard.press('Shift+ArrowDown')
      await page.keyboard.press('Shift+End')
      await line.hover()
      await review.locator('.editor.modified .oxe-diff-add-glyph').first().click()
      const comment = review.locator('.oxe-line-composer textarea')
      await expect(comment).toHaveAttribute('aria-label', /31–32/)
      await comment.fill('Check both lines')
      const toggle = review.getByRole('button', { name: 'PR', exact: true })
      await toggle.click()
      await toggle.click()
      await expect(comment).toHaveValue('Check both lines')
      await expect(comment).toHaveAttribute('aria-label', /31–32/)
      await comment.press('Escape')
      await expect(comment).toHaveCount(0)
      // Escape in Monaco belongs to the editor. Leave the panel from the same toolbar as before.
      await refresh.focus()
      await expect(refresh).toBeFocused()
      await page.keyboard.press('Escape')
      await expect(box).toHaveValue('Conferir a documentação antes da revisão.')
    } finally {
      await app.close()
    }
  })
}
