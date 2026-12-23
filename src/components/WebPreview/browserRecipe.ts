import type { BrowserPreviewAgentAction } from '../../../shared/types/browser-preview'

export type RecordedAction = BrowserPreviewAgentAction & { succeeded: boolean }

// Never interpolate page text, input values, filenames, URLs or selectors into runnable code.
const buttons = [
  'Details', 'Filter', 'Search', 'Expand', 'Collapse', 'Next', 'Previous', 'Help',
  'Detalhes', 'Filtrar', 'Buscar', 'Expandir', 'Recolher', 'Próximo', 'Anterior', 'Ajuda'
]

export function browserRecipe(steps: readonly RecordedAction[]): string | null {
  const commands: string[] = []
  for (const step of steps.slice(-20)) {
    if (!step.succeeded || (step.kind !== 'click' && step.kind !== 'hover')) continue
    const name = buttons.find(label => label === step.label)
    if (name) commands.push(`  await page.getByRole('button', { name: ${JSON.stringify(name)}, exact: true }).${step.kind}()`)
  }
  if (!commands.length) return null
  return `import { test, expect } from '@playwright/test'

test.use({ storageState: { cookies: [], origins: [] }, serviceWorkers: 'block' })

test('OXESpace local button interactions', async ({ page }) => {
  const site = new URL(process.env.OXE_TEST_URL || 'http://127.0.0.1:5173/')
  if (site.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(site.hostname)
    || site.username || site.password || site.search || site.hash) throw new Error('Expected a local fixture URL')
  await page.context().route('**/*', route => {
    const request = route.request()
    return request.method() === 'GET' && new URL(request.url()).origin === site.origin
      ? route.continue() : route.abort()
  })
  await page.goto(site.href)
  await expect(page.locator('body')).toBeVisible()
${commands.join('\n')}
})
`
}
