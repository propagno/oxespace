import { expect, test } from '@playwright/test'
import { launchApp, openDemoWorkspace, layoutAtWidth } from './helpers/launch'
import { installThreadFixtures, registerThreadProject, openThreadWithState } from './helpers/thread-fixtures'

for (const pt of [true, false]) test('Agent · ' + (pt ? 'pt-BR' : 'en-US') + ' · navigation and author identity', async () => {
  const { app, page, workspaceRoot } = await launchApp({
    locale: pt ? 'pt-BR' : 'en-US', appearance: pt ? 'dark' : 'light',
    density: pt ? 'comfortable' : 'compact', realClock: true
  })
  const mode = (name: string) => page.locator('[data-app-mode="' + name + '"]')
  const shot = (name: string) => page.screenshot({ path: test.info().outputPath(name + '.png') })
  try {
    await installThreadFixtures(app, workspaceRoot)
    await app.evaluate(({ ipcMain }, root) => {
      const agents = ['Tráfego Orgânico', 'Roteirista Cinema', 'Revisor Audiovisual', 'Radar Viral'].map((name, i) => ({
        id: 'studio-' + i, slug: 'studio-' + i, name, role: 'Por Dentro Lab', brief: 'Revisão de roteiros',
        provider: 'codex', mode: 'agent', workspaceScope: 'active',
        face: { shape: 'mandacaru', color: '#14B88A', eyeStyle: 'curious' },
        createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
        skills: [], skillsCount: 0, memoryCount: 0, memory: { summary: 'Vídeos de até 35 segundos.', facts: [], notes: [], updatedAt: null }
      }))
      ipcMain.removeHandler('oxe-agents:list')
      ipcMain.handle('oxe-agents:list', () => agents)
      ipcMain.removeHandler('oxe-agents:get-memory')
      ipcMain.handle('oxe-agents:get-memory', () => agents[0].memory)
      const threads = ['Primeiros três segundos', 'Versão inicial'].map((title, i) => ({
        title, id: 'short-' + i, projectId: 'oxeagent:studio-0', customAgentId: 'personal:studio-0',
        workspaceId: 'personal', rootPath: root, provider: 'claude', status: i ? 'approval' : 'idle',
        pinned: false, createdAt: Date.now() - 8000, updatedAt: Date.now() - 4000 - i * 1000
      }))
      ;(globalThis as Record<string, unknown>).e2eExtraThreads = threads
    }, workspaceRoot)
    await openDemoWorkspace(page, workspaceRoot)
    await registerThreadProject(app, page, workspaceRoot)
    await openThreadWithState(app, page, workspaceRoot, 'conversation')
    await layoutAtWidth(app, page, 1440, 900)
    await expect(page.getByTestId('thread-personal-space-section')).toHaveCount(0)
    await expect(page.getByTestId('oxechat-sidebar-tabs')).toHaveCount(0)
    await shot('01-chat')
    await app.evaluate(({ ipcMain }) => {
      const threads = (globalThis as Record<string, unknown>).e2eExtraThreads as { id: string }[]
      ipcMain.removeHandler('agent-runtime:get')
      ipcMain.handle('agent-runtime:get', (_, target) => ({
        target, phase: 'ready', active: { provider: 'claude', accountRef: null }, revision: 1
      }))
      ipcMain.removeHandler('thread:read')
      ipcMain.handle('thread:read', (_, id) => {
        const thread = threads.find(row => row.id === id)
        if (!thread) return null
        return {
          thread,
          turns: ['codex', 'claude'].map((provider, i) => ({ id: 'q' + i, status: 'completed', sequence: i, configuration: {}, attachmentIds: [], startedAt: Date.now() - 2000, runtimeChoice: { provider, accountRef: null } })),
          events: [
            { type: 'message', id: 'q0', role: 'user', text: 'Quero abrir o vídeo com uma pergunta.' },
            { type: 'message', id: 'a0', role: 'assistant', text: 'Mostre o resultado logo após a pergunta.', phase: 'final' },
            { type: 'completed', status: 'completed' },
            { type: 'message', id: 'q1', role: 'user', text: 'Escreva a primeira frase.' },
            { type: 'message', id: 'a1', role: 'assistant', text: 'E se você cortasse os primeiros cinco segundos?', phase: 'final' },
            { type: 'completed', status: 'completed' }
          ]
        }
      })
    })
    await mode('agent').click()
    const workspace = page.getByTestId('agent-mode')
    await expect(workspace.getByText('E se você cortasse', { exact: false })).toBeVisible()
    const input = workspace.locator('textarea:visible').first()
    await input.fill('Rascunho do assunto')
    await expect(workspace.locator('.agent-runtime-marker')).toHaveCount(1)
    const header = workspace.locator('[data-ui="chat-header"]')
    await expect(header.locator('.agent-bar')).toHaveCount(1)
    await expect(header.locator('[data-testid="thread-header-agent-pill"]')).toHaveCount(0)
    await shot('02-agent')
    await workspace.getByRole('button', { name: pt ? 'Histórico de conversas' : 'Conversation history' }).click()
    await expect(workspace.locator('.agent-panel')).toContainText('Versão inicial')
    await page.keyboard.press('Escape')
    await expect(workspace.locator('.agent-panel')).toHaveCount(0)
    await workspace.getByRole('button', { name: pt ? 'Contexto' : 'Context', exact: true }).first().click()
    await expect(workspace.locator('.agent-panel')).toContainText('35 segundos')
    await shot('03-context')
    await page.keyboard.press('Escape')
    await mode('thread').click()
    await expect(workspace).toHaveCount(0)
    await mode('agent').click()
    await expect(input).toHaveValue('Rascunho do assunto')
    await layoutAtWidth(app, page, 960, 760)
    expect(await header.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
    await shot('04-compact')
  } finally { await app.close() }
})
