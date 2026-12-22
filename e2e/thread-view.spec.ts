import { modeButton } from './helpers/modes'
import { threadCapabilityManifest } from '../electron/main/services/conversation/thread-capabilities'
import { _electron as electron, expect, test } from '@playwright/test'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkRunningCommand, checkUsageFailureCard, recordThreadVisualAudit } from './helpers/thread-visual-audit'
import { pressUntilValueChanges } from './helpers/pressUntilValueChanges'

test('Thread UI preserves Code terminals and renders a structured conversation', async () => {
  test.setTimeout(108000)
  const root = mkdtempSync(join(tmpdir(), 'oxespace-thread-ui-'))
  const repo = join(root, 'repo'); mkdirSync(repo)
  writeFileSync(join(repo, 'README.md'), '# Thread workbench fixture\n\nSearchable project content.\n')
  const previewServer = createServer((_request, response) => {
    response.setHeader('Content-Type', 'text/html')
    response.end('<!doctype html><title>Thread preview</title>Ready')
  })
  await new Promise<void>(resolve => previewServer.listen(0, '127.0.0.1', resolve))
  const address = previewServer.address()
  const previewUrl = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}/`
  const app = await electron.launch({ args: [join(process.cwd(), 'e2e/electron-main.cjs')], env: {
    ...process.env, OXESPACE_DISABLE_SINGLE_INSTANCE: '1', OXESPACE_E2E_MOCK_NATIVE: '1', OXESPACE_DB_PATH: join(root, 'app.sqlite3')
  } })
  try {
    const page = await app.firstWindow()
    // The assertions below inspect every action row; Normal (the default) folds them into summaries.
    await page.waitForLoadState('load')
    await page.evaluate(() => localStorage.setItem('oxe.thread.viewMode', 'verbose'))
    // OXESPACE_AUDIT_MODE=light|dark pins the appearance for visual review; unset follows the OS.
    if (process.env.OXESPACE_AUDIT_MODE) await page.evaluate(mode => localStorage.setItem('oxe-settings', JSON.stringify({ state: { appearance: mode, notificationsEnabled: true, visitedWorkspacesCap: 5 }, version: 3 })), process.env.OXESPACE_AUDIT_MODE)
    await page.reload()
    await page.waitForLoadState('domcontentloaded')
    if (process.env.OXESPACE_VISUAL_AUDIT_OUTPUT) {
      const screenshot = page.screenshot.bind(page)
      page.screenshot = async options => {
        await recordThreadVisualAudit(page, String(options?.path ?? 'checkpoint'))
        return screenshot(options)
      }
    }
    await app.evaluate(({ ipcMain, BrowserWindow }, { fixtureRoot, codexCapabilities }) => {
      // A pull request with one failing check, for the CI status bar.
      ipcMain.removeHandler('github:get-pull-request-status')
      ipcMain.handle('github:get-pull-request-status', () => ({
        number: 42, title: 'Improve the Thread workbench', state: 'OPEN', isDraft: false, url: 'https://github.com/o/r/pull/42', headRefName: 'feat/thread', baseRefName: 'main',
        mergeable: 'MERGEABLE', reviewDecision: null, autoMerge: false,
        checks: [{ name: 'build', workflow: 'CI', state: 'success', url: null }, { name: 'test', workflow: 'CI', state: 'failure', url: 'https://github.com/o/r/actions/runs/2' }, { name: 'lint', workflow: 'CI', state: 'pending', url: null }]
      }))
      let snapshot: Record<string, unknown> | null = null
      let sendCount = 0, manyThreads = false, archivedRestored = false
      ;(globalThis as Record<string, unknown>).missingInputFixture = (missing: boolean) => {
        ;(snapshot!.thread as Record<string, unknown>).status = 'approval'
        snapshot!.events = [{ type: 'message', id: 'recent', role: 'assistant', text: 'Recent history without the older request.' }]
        snapshot!.pendingRequests = missing ? [] : [{ id: 'older-mcp', nativeId: 'older-mcp', nativeMethod: 'mcpServer/elicitation/request', kind: 'elicitation', title: 'Memory confirmation', detail: 'Allow this memory update?', state: 'pending', generation: 1, createdAt: Date.now() }]
        changed()
      }
      ;(globalThis as Record<string, unknown>).longThreadCommandFixture = (enabled: boolean) => {
        const events = snapshot!.events as Array<Record<string, unknown>>
        snapshot!.events = events.filter(event => event.id !== 'overflow-command')
        if (enabled) (snapshot!.events as unknown[]).push({ type: 'tool', id: 'overflow-command', name: 'commandExecution', state: 'running', detail: 'powershell -Command ' + 'very-long-command-'.repeat(80), startedAt: Date.now() })
        changed()
      }
      ;(globalThis as Record<string, unknown>).threadCommandQueries = 0
      const changed = () => { for (const window of BrowserWindow.getAllWindows()) window.webContents.send('thread:changed', { threadId: 'e2e-thread' }) }
      ;(globalThis as Record<string, unknown>).setPartialHistoryFixture = () => { (snapshot!.thread as Record<string, unknown>).cliNotice = 'Showing the recent part of this native session. Its complete history remains available in the provider CLI.'; changed() }
      ;(globalThis as Record<string, unknown>).finishThreadFixture = () => { (snapshot!.thread as Record<string, unknown>).status = 'idle'; changed() }
      ;(globalThis as Record<string, unknown>).silenceThreadFixture = () => {
        const time = Date.now() - 70000
        Object.assign(snapshot!.thread as object, { status: 'running', provider: 'codex', connection: { state: 'connected', attempt: 0, changedAt: time, lastNativeSignalAt: time } })
        snapshot!.turns = [{ id: 'silent-turn', nativeId: 'silent-native-turn', sequence: 1, startedAt: time, status: 'running', configuration: {} }]
        changed()
      }
      for (const channel of ['commands', 'list', 'read', 'create', 'send', 'pin', 'projects', 'models', 'configure', 'command', 'artifact', 'project-diff', 'observe']) ipcMain.removeHandler(`thread:${channel}`)
      ipcMain.handle('thread:observe', () => {
        const observation = { state: 'unknown', observedAt: Date.now(), source: 'unavailable', detail: 'Provider outcome is unconfirmed. No message was resent.' }
        ;(snapshot!.thread as Record<string, unknown>).providerObservation = observation
        changed(); return observation
      })
      ipcMain.removeHandler('git:get-status')
      ipcMain.handle('git:get-status', () => ({ branch: 'feature/thread', upstream: 'origin/feature/thread', ahead: 1, behind: 0, checkedAt: Date.now(), files: [
        { path: 'README.md', staged: false, unstaged: true, untracked: false, conflicted: false, status: '.M' },
        { path: 'docs/new.md', staged: false, unstaged: true, untracked: true, conflicted: false, status: '?' }
      ] }))
      ipcMain.removeHandler('agent-credits:get')
      ipcMain.handle('agent-credits:get', (_event, input: { provider: string }) => ({ provider: input.provider, available: true, installed: true, planLabel: 'Pro', source: 'oauth', observedAtMs: Date.now(), error: null,
        windows: [{ kind: 'session', usedPct: 40, resetsAtMs: Date.now() + 3600000 }, { kind: 'weekly', usedPct: 30, resetsAtMs: Date.now() + 86400000 }], display: { kind: 'weekly', usedPct: 30, resetsAtMs: Date.now() + 86400000 } }))
      ipcMain.removeHandler('copilot:credits')
      ipcMain.handle('copilot:credits', () => ({ installed: false, credits: null, plan: null, error: null }))
      ipcMain.removeHandler('thread:respond-pending')
      ipcMain.handle('thread:respond-pending', (_event, { requestId, response }) => {
        ;(globalThis as Record<string, unknown>).lastThreadAnswer = response
        delete snapshot!.pendingRequests
        const request = (snapshot!.events as Array<Record<string, unknown>>).find(event => event.type === 'request' && event.id === requestId)
        if (request) Object.assign(request.request as object, { state: response.decision === 'cancel' ? 'cancelled' : 'resolved', resolution: response.decision === 'decline' ? 'declined' : response.decision === 'cancel' ? 'cancelled-by-user' : 'answered', resolvedAt: Date.now() })
        ;(snapshot!.thread as Record<string, unknown>).status = 'idle'
        changed()
        return { ok: true }
      })
      const reviewPatch = '--- a/src/App.tsx\n+++ b/src/App.tsx\n@@ -12,5 +12,7 @@\n export function App() {\n-  return <ThreadView />\n+  return <ThreadWorkbench>\n+    <ThreadView />\n+  </ThreadWorkbench>\n }\n'
      ipcMain.handle('thread:artifact', (_event, id, artifactId) => {
        if (id !== 'e2e-thread') throw Error('Invalid evidence scope')
        const content = reviewPatch.replace('export function App() {', 'export function App() { // ' + 'long diff content '.repeat(150))
        return { id: artifactId, content, hash: `hash-${artifactId}`, bytes: content.length, truncated: false, source: 'native-patch' }
      })
      // The workbench turn changed its three files in a worktree; the branch diff below has others.
      for (const channel of ['turn-files', 'turn-file-hunks']) ipcMain.removeHandler(`thread:${channel}`)
      ipcMain.handle('thread:turn-files', (_event, id) => id === 'e2e-thread' ? ['src/App.tsx', 'src/components/Threads/ThreadWorkbench.tsx', 'src/components/Threads/ThreadWorkbench.css'].map((path, index) => ({ path, root: '/work/repo-feat-137525', state: 'pending', preExists: !index, postExists: true })) : [])
      ipcMain.handle('thread:turn-file-hunks', (_event, _id, _turnId, path) => [{ id: `hunk:${path}`, oldStart: 11, newStart: 11, oldLines: ['  return <ThreadView />'], newLines: ['  return <ThreadWorkbench>', '    <ThreadView />', '  </ThreadWorkbench>'] }])
      ipcMain.handle('thread:project-diff', () => ({ files: [{ path: 'src/ExistingWork.ts', additions: 1, deletions: 0, mtime: null, hunks: [{ header: '@@ -0,0 +1 @@', lines: [{ type: 'added', oldLineNo: null, newLineNo: 1, content: 'Earlier project work' }] }] }, { path: 'README.md', additions: 1, deletions: 0, mtime: null, hunks: [{ header: '@@ -0,0 +1 @@', lines: [{ type: 'added', oldLineNo: null, newLineNo: 1, content: '# Thread workbench fixture' }] }] }], base: 'HEAD', includeUncommitted: true, compiledAt: Date.now() }))
      ipcMain.handle('thread:models', () => ({ defaultModel: 'native-model', models: [{ id: 'native-model', label: 'Native model', description: 'Native catalog model', efforts: ['low', 'high'], defaultEffort: 'low' }] }))
      ipcMain.handle('thread:configure', (_event, _id, configuration, revision) => { Object.assign(snapshot!.thread as object, configuration, { configurationRevision: revision + 1 }); changed(); return snapshot })
      ipcMain.handle('thread:command', (_event, _id, text) => {
        if (text.trim() === '/resume archived-fixture') { archivedRestored = true; return { kind: 'navigate', threadId: 'archived-fixture' } }
        return text.trim() === '/usage' ? { kind: 'panel', title: 'Usage limits', usage: { checkedAt: Date.now(), windows: [{ label: 'Codex · Session · 5 hours', usedPercent: 100, resetsAt: Date.now() + 3600000 }, { label: 'Codex · Weekly', usedPercent: 72, resetsAt: Date.now() + 86400000 }] } } : { kind: 'panel', surface: text.trim().slice(1) }
      })
      ipcMain.handle('thread:commands', () => { (globalThis as Record<string, unknown>).threadCommandQueries = Number((globalThis as Record<string, unknown>).threadCommandQueries) + 1; return { commands: [
        { name: 'oxe-plan', description: 'Plan a project change', source: 'claude' },
        { name: 'compact', description: 'Summarize conversation context', source: 'claude' },
        ...Array.from({ length: 45 }, (_, index) => ({ name: `skill-${index}`, description: `Project skill ${index}`, source: 'claude' }))
      ] } })
      ipcMain.handle('thread:projects', () => ({ projects: [], unavailable: [] }))
      const accounts = new Map<string, Record<string, unknown>>()
      let copiedText = ''
      ipcMain.removeHandler('clipboard:write-text')
      ipcMain.removeHandler('clipboard:read-text')
      ipcMain.handle('clipboard:write-text', (_event, value) => { copiedText = String(value); return true })
      ipcMain.handle('clipboard:read-text', () => copiedText)
      for (const name of ['read', 'login', 'cancel', 'code', 'browser']) ipcMain.removeHandler(`agent-account:${name}`)
      const accountChanged = (status: Record<string, unknown>) => { for (const window of BrowserWindow.getAllWindows()) window.webContents.send('agent-account:changed', status) }
      ipcMain.handle('agent-account:read', (_event, context) => {
        const scopeId = context.provider
        const status = accounts.get(scopeId) ?? { scopeId, provider: context.provider, state: 'connected', method: 'subscription', checkedAt: Date.now() }
        accounts.set(scopeId, status); return status
      })
      ipcMain.handle('agent-account:login', (_event, context) => {
        const status = { scopeId: context.provider, provider: context.provider, state: 'awaiting-browser', method: 'unknown', checkedAt: Date.now(), attemptId: `attempt-${context.provider}`, canOpenBrowser: true }
        accounts.set(context.provider, status); accountChanged(status); return status
      })
      ipcMain.handle('agent-account:cancel', (_event, id) => {
        const provider = id.replace('attempt-', '')
        const status = { scopeId: provider, provider, state: 'connected', method: 'subscription', checkedAt: Date.now() }
        accounts.set(provider, status); accountChanged(status)
      })
      ipcMain.handle('agent-account:browser', () => {})
      ipcMain.handle('thread:list', () => snapshot ? [snapshot.thread, ...(manyThreads ? [...Array.from({ length: 70 }, (_, index) => ({ ...(snapshot!.thread as object), id: `history-${index}`, title: `History conversation ${index}`, status: 'idle', updatedAt: Date.now() - (index + 1) * 60000 })), { ...(snapshot!.thread as object), id: 'archived-fixture', title: 'Archived agent work', status: 'idle', archived: !archivedRestored }] : [])] : [])
      ipcMain.handle('thread:read', (_event, id) => id !== 'e2e-thread' && snapshot ? ({
        thread: { ...(snapshot.thread as object), id, title: id.startsWith('history-') ? `History conversation ${id.slice('history-'.length)}` : id === 'archived-fixture' ? 'Archived agent work' : String(id), status: 'idle', ...(id === 'archived-fixture' ? { archived: !archivedRestored } : {}) },
        events: [{ type: 'message', id: `${id}-answer`, role: 'assistant', text: `Independent conversation ${id}` }, { type: 'completed', status: 'completed' }]
      }) : snapshot)
      ipcMain.handle('thread:create', (_event, input) => {
        snapshot = { thread: { id: 'e2e-thread', workspaceId: (globalThis as Record<string, unknown>).e2eWorkspaceId, projectId: 'e2e-project', rootPath: fixtureRoot,
          provider: input.provider, nativeSessionId: null, title: 'New conversation', pinned: false, status: 'idle', createdAt: Date.now(), updatedAt: Date.now() }, events: [] }
        changed(); return snapshot
      })
      ipcMain.handle('thread:send', (_event, _id, text) => {
        const thread = snapshot!.thread as Record<string, unknown>
        if (text === 'Start') return
        if (text === 'Long command fixture') {
          thread.status = 'idle'
          snapshot!.events = [{ type: 'message', id: 'long-command-user', role: 'user', text },
            { type: 'tool', id: 'long-command', name: 'Bash', state: 'unknown', detail: JSON.stringify({ command: `git log ${'very-long-path/'.repeat(95)}`, description: 'Inspect project history' }, null, 2) },
            { type: 'completed', status: 'completed' }]
          changed(); return
        }
        if (text === 'Lost approval fixture') {
          thread.status = 'interrupted'
          snapshot!.events = [{ type: 'request', id: 'lost-approval', request: { id: 'lost-approval', nativeId: 'lost-approval', nativeMethod: 'item/commandExecution/requestApproval', kind: 'approval', title: 'Saved command approval', command: 'npm test -- ' + 'long-path/'.repeat(80), cwd: fixtureRoot, reason: 'Verify changes', generation: 1, createdAt: Date.now(), state: 'cancelled', resolution: 'connection-lost' } }]
          changed(); return
        }
        if (text === 'Historical questions fixture') {
          thread.status = 'idle'
          snapshot!.events = [{ type: 'message', id: 'historical-questions', role: 'assistant', text: '', historicalQuestions: [{ title: 'Which branch?', options: ['Current branch', 'New isolated branch'] }, { title: 'Additional context?', options: null }] }, { type: 'completed', status: 'completed' }]
          changed(); return
        }
        if (text === 'Structured question fixture') {
          thread.status = 'approval'
          snapshot!.events = [{ type: 'message', id: 'choice-user', role: 'user', text },
            { type: 'request', id: 'native-choice', request: { id: 'native-choice', nativeId: 'native-choice', nativeMethod: 'can_use_tool:AskUserQuestion', kind: 'question', title: 'Claude needs your input', generation: 1, createdAt: Date.now(), state: 'pending', questions: [{ id: 'rollout', question: 'Which rollout?', options: [{ label: 'Staged', description: 'Ship to 10% of workspaces first, watch the error rate for a day, then widen the rollout in two more steps.' }, { label: 'Immediate', description: 'Ship to everyone at once; fastest, but a regression reaches every workspace before anyone notices.' }, { label: 'Behind a flag', description: 'Ship dark and turn it on per workspace from the admin console.' }] }, { id: 'validation', question: 'Which validation?', options: [{ label: 'Pilot' }, { label: 'Full rollout' }] }] } }]
          changed(); return
        }
        if (text === 'Prose choices fixture') {
          thread.status = 'idle'
          snapshot!.events = [{ type: 'message', id: 'prose-user', role: 'user', text }, { type: 'message', id: 'prose-answer', role: 'assistant', text: 'As opções:\n- **A (Recomendado):** Staged rollout.\n- **B:** Immediate rollout.' }, { type: 'completed', status: 'completed' }]
          changed(); return
        }
        if (text === 'Approval fixture') {
          const command = '"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -Command \'$path = "docs\\thread-view.md"; $content = Get-Content -LiteralPath $path -Raw; $needle = "First line\\r\\nSecond line"; Set-Content -LiteralPath $path -Value $content\''
          thread.status = 'approval'
          snapshot!.events = [{ type: 'message', id: 'approval-user', role: 'user', text }, { type: 'request', id: 'approval-1', request: { id: 'approval-1', nativeId: '1', nativeMethod: 'item/commandExecution/requestApproval', kind: 'approval', title: 'Approve command', detail: command, command, cwd: fixtureRoot, reason: 'Update the Thread guide', generation: 1, createdAt: Date.now(), state: 'pending' } }]
          changed(); return
        }
        if (text === 'Workbench fixture') {
          thread.status = 'idle'; thread.provider = 'codex'; thread.title = 'Improve the Thread workbench'
          snapshot!.events = [{ type: 'message', id: 'workbench-user', role: 'user', text: 'Show the files updated in this conversation and let me review the changes.' },
            { type: 'tool', id: 'command', name: 'commandExecution', state: 'completed', detail: 'npm run typecheck', output: 'TypeScript checks passed', exitCode: 0 },
            { type: 'plan', id: 'workbench-plan', steps: [{ label: 'Preserve file changes', status: 'completed' }, { label: 'Integrate review alongside the conversation', status: 'completed' }] },
            { type: 'subagent', id: 'agent-audit', action: 'spawnAgent', state: 'completed', senderThreadId: 'native-parent', receiverThreadIds: ['native-child'], agents: [{ threadId: 'native-child', status: 'completed', message: 'Review complete' }], prompt: 'Review the workbench implementation', model: 'native-model', reasoningEffort: 'low' },
            ...['src/App.tsx', 'src/components/Threads/ThreadWorkbench.tsx', 'src/components/Threads/ThreadWorkbench.css'].map((path, index) => ({ type: 'tool', id: `file-${index}`, name: 'fileChange', state: 'completed', detail: path, files: [{ path, kind: index ? 'add' : 'update', state: 'completed', source: 'native-patch', artifactId: `artifact-${index}`, additions: 3, deletions: 1 }] })),
            { type: 'message', id: 'workbench-answer', role: 'assistant', text: 'The conversation now keeps file changes visible and opens their historical diffs alongside your messages.\n\n- Review each file without leaving the conversation.\n- Add a comment on a diff line to your draft.\n- Compare session changes with the current project separately.\n\nTypeScript checks passed.' },
            { type: 'completed', status: 'completed' }]
          changed(); return
        }
        if (text.trim() === '/model') { (snapshot!.events as unknown[]).push({ type: 'model-picker', id: 'model-picker', models: [{ id: 'native-model', label: 'Native model', description: 'Native catalog model', efforts: ['low', 'high'], defaultEffort: 'low' }] }); changed(); return }
        if (/^\/model native-model(?: high)?$/.test(text.trim())) { thread.model = 'native-model'; thread.reasoningEffort = text.trim().endsWith(' high') ? 'high' : undefined; changed(); return }
        if (text.trim() === '/permissions') { (snapshot!.events as unknown[]).push({ type: 'cli-command', id: 'native-permissions', command: text.trim() }); changed(); return }
        thread.title = 'Authentication flow'
        if (text === 'Usage failure fixture') {
          if (thread.provider === 'codex') thread.capabilities = codexCapabilities
          thread.status = 'failed'
          thread.lastTurnStatus = 'failed'
          snapshot!.events = [{ type: 'message', id: 'quota-user', role: 'user', text }, { type: 'completed', status: 'failed', errorCode: 'usage', failure: {
            id: 'quota-failure', occurredAt: Date.now(), code: 'usage', message: 'The provider reported an exhausted usage allowance.', providerCode: 'usageLimitExceeded',
            detail: 'You have hit the session usage limit. Retry when your allowance resets.',
            usage: { checkedAt: Date.now(), windows: [{ label: 'Codex · Session · 5 hours', usedPercent: 100, resetsAt: Date.now() + 3600000 }, { label: 'Codex · Weekly', usedPercent: 60, resetsAt: Date.now() + 86400000 }] }
          } }]
          changed(); return
        }
        if (text === 'Sidebar history fixture') {
          manyThreads = true
          for (const window of BrowserWindow.getAllWindows()) window.webContents.send('thread:changed', { threadId: 'new-sidebar-fixture' })
          return
        }
        if (text === 'Append streaming fixture') {
          thread.status = 'running'
          thread.connection = { state: 'connected', attempt: 0, changedAt: Date.now(), lastNativeSignalAt: Date.now() }
          ;(snapshot!.events as unknown[]).push({ type: 'activity', id: 'streaming-reasoning', phase: 'reasoning', at: Date.now(), summary: 'Checking project files.' })
          ;(snapshot!.events as unknown[]).push({ type: 'message', id: 'streaming-output', role: 'assistant', text: 'New streaming output. '.repeat(100) })
          changed(); return
        }
        if (text === 'Long history fixture') {
          snapshot!.events = Array.from({ length: 3334 }, (_, i) => [
            { type: 'message', id: `u-${i}`, role: 'user', text: `Review message ${i}` },
            { type: 'message', id: `a-${i}`, role: 'assistant', text: 'A detailed response to verify the conversation history. '.repeat(5) },
            { type: 'completed', status: 'completed' }
          ]).flat(); changed(); return
        }
        if (text === 'Imported formatting fixture') {
          thread.status = 'idle'; thread.title = 'Imported conversation'
          snapshot!.events = [
            { type: 'message', id: 'native:metadata', role: 'user', text: '<environment_context><current_date>2026-09-24</current_date><root>private local path</root></environment_context>' },
            { type: 'message', id: 'native:prompt', role: 'user', text: '<image name=[Image #1] path="C:\\private\\capture.png"> </image>\nAjuste a apresentação da conversa. ' + 'Considere a hierarquia visual e a legibilidade. '.repeat(30) },
            { type: 'message', id: 'native:answer', role: 'assistant', text: '## Apresentação da conversa\n\nO histórico mantém **parágrafos legíveis**, listas e código com destaque adequado.\n\n- Metadados técnicos ficam ocultos.\n- Mensagens longas podem ser abertas quando necessário.' },
            { type: 'completed', status: 'completed' }
          ]; changed(); return
        }
        if (++sendCount === 1) {
          thread.status = 'failed'
          thread.lastTurnStatus = 'failed'
          snapshot!.events = [{ type: 'message', id: 'user', role: 'user', text },
            { type: 'completed', status: 'failed', errorCode: 'authentication' }]
          changed(); return
        }
        thread.status = 'idle'
        thread.lastTurnStatus = 'completed'
        snapshot!.events = [{ type: 'message', id: 'user', role: 'user', text },
          { type: 'tool', id: 'tool', name: 'Read', state: 'completed', detail: 'Fixture README' },
          { type: 'message', id: 'answer', role: 'assistant', text: '**Verified fixture response**\n\nThe session is stored in an HttpOnly cookie, keeping credentials outside client scripts.\n\n- Verify the callback before creating a session.\n- Refresh the connection when the native account expires.\n- Keep the conversation draft during reconnection.\n\n| Priority | Improvement | Reason |\n| --- | --- | --- |\n| **High** | Split `App.tsx` | Reduce coupling between navigation and sessions. |\n| Medium | Preserve errors | Make diagnostics readable and actionable. |\n\n> Check the active worktree before making changes.\n\n```ts\nconst session = { id: "fixture" }\n  console.log(session.id)\n```' },
          { type: 'completed', status: 'completed' }]
        changed()
      })
      ipcMain.handle('thread:pin', () => {})
      let cliCommand: string | undefined, cliOutput = 'Claude Code · Native session\r\n\r\n❯ '
      const cliData = (data: string) => { cliOutput += data; for (const window of BrowserWindow.getAllWindows()) window.webContents.send('thread-cli:data', { paneId: 'e2e-thread', data }) }
      for (const name of ['open', 'state', 'write', 'resize', 'attach', 'detach', 'stop', 'insert', 'link']) ipcMain.removeHandler(`thread-cli:${name}`)
      ipcMain.handle('thread-cli:open', (_event, _id, command) => { cliCommand = command; (snapshot!.thread as Record<string, unknown>).cliActive = true; changed(); return { running: true, nativeSessionId: null, pendingCommand: cliCommand } })
      ipcMain.handle('thread-cli:state', () => ({ running: Boolean((snapshot!.thread as Record<string, unknown>).cliActive), nativeSessionId: null, pendingCommand: cliCommand }))
      ipcMain.handle('thread-cli:attach', () => ({ running: true, seq: cliOutput.length, prologue: '', replay: cliOutput, truncated: false, altScreen: false }))
      ipcMain.handle('thread-cli:detach', () => {})
      ipcMain.handle('thread-cli:resize', () => {})
      ipcMain.handle('thread-cli:insert', () => { cliData(cliCommand ?? ''); cliCommand = undefined })
      ipcMain.handle('thread-cli:write', (_event, _id, data) => { cliData(data === '\r' ? '\r\nSelect native permissions\r\n  Read only\r\n  Workspace access\r\n' : data) })
      ipcMain.handle('thread-cli:stop', () => { (snapshot!.thread as Record<string, unknown>).cliActive = false; changed() })
      ipcMain.handle('thread-cli:link', () => {})

    }, { fixtureRoot: repo, codexCapabilities: threadCapabilityManifest('codex') })
    await page.getByTestId('btn-new-workspace').click()
    await page.getByTestId('wizard-dir-input').fill(repo)
    await page.getByTestId('wizard-layout-card-1').click()
    await page.getByTestId('wizard-launch-btn').click()
    const projectWorkspace = await page.evaluate(async () => (await window.oxe.workspace.list())[0])
    await app.evaluate((_context, workspaceId) => { (globalThis as Record<string, unknown>).e2eWorkspaceId = workspaceId }, projectWorkspace.id)
    await app.evaluate(({ ipcMain }, { workspaceId, rootPath }) => {
      ipcMain.removeHandler('thread:projects')
      ipcMain.handle('thread:projects', () => ({ projects: [{ projectId: 'e2e-project', displayName: 'repo', identityLabel: rootPath, contexts: [{ workspaceId, rootPath, label: 'repo' }] }], unavailable: [] }))
    }, { workspaceId: projectWorkspace.id, rootPath: repo })
    const grid = page.locator('[data-testid="workspace-grid"], [data-testid="workspace-split-grid"]').first()
    await expect(grid).toBeVisible()
    const codeInput = page.locator('.terminal-pane .xterm-helper-textarea').first()
    await expect(page.getByTestId('terminal-status-label').first()).toHaveText('running')
    // F34: the former voice shortcut does nothing in the app any more; no voice overlay or button appears.
    await codeInput.focus()
    await page.keyboard.press('Control+Shift+v')
    await expect(page.locator('.oxe-voice-hud')).toHaveCount(0)
    await expect(page.getByRole('button', { name: /voice|dictation|microphone/i })).toHaveCount(0)
    await expect(codeInput).toBeFocused()
    const terminalCount = await page.locator('.xterm').count()
    const nav = page.getByRole('tablist', { name: 'Application view' })
    await expect(page.locator('.workbench-titlebar').getByRole('tablist', { name: 'Application view' })).toBeVisible()
    await expect(nav).toHaveCount(1)
    const canvasTop = await page.locator('.workspace-host:not(.workspace-host-hidden)').evaluate(el => el.getBoundingClientRect().top)
    // The surface draws a 1px frame border, so its content box starts clientTop lower.
    const surfaceTop = await page.locator('.workspace-surface').evaluate(el => el.getBoundingClientRect().top + el.clientTop)
    expect(canvasTop).toBe(surfaceTop)
    await page.getByRole('button', { name: /^Collapse (the )?sidebar/ }).first().click()
    await expect(page.getByRole('navigation', { name: 'Collapsed workspaces' })).toBeVisible()
    await modeButton(page, 'thread').click()
    await modeButton(page, 'code').click()
    await expect(page.getByRole('navigation', { name: 'Collapsed workspaces' })).toBeVisible()
    // Both modes have a rail with this button, and switching modes swaps them. Taking the first in the page waited on
    // a rail no longer shown (run 43130476576); taking the first one on screen still raced, since the rail of the mode
    // being left was on screen when the click began and replaced before it landed (2026-11-12). Each rail says its
    // mode, so this is OxeCode's and no other.
    await page.locator('.nav-rail[data-mode="code"]').getByRole('button', { name: /^Expand (the )?sidebar/ }).click()

    const codeSidebar = page.locator('.sidebar')
    const resize = codeSidebar.getByRole('separator', { name: 'Sidebar width', exact: true })
    for (const [key, presses, width] of [['ArrowLeft', 20, 240], ['ArrowRight', 15, 360], ['ArrowLeft', 10, 280]] as const) {
      // FL-09: each press checked to its exact step; a press that does not land is recorded and pressed again (≤2).
      await pressUntilValueChanges(resize, key, presses, { step: 8, label: `Sidebar width ${key}×${presses}→${width}` })
      await expect(resize).toHaveAttribute('aria-valuenow', String(width))
      await expect.poll(() => page.evaluate(() => Math.round(document.querySelector('.workspace-surface')!.getBoundingClientRect().left - document.querySelector('.sidebar')!.getBoundingClientRect().right))).toBe(0) // edge to edge since the 1.5 shell: the sidebar's own border divides them
      await expect(codeSidebar.getByRole('button', { name: 'Open settings', exact: true })).toBeVisible()
      const bounds = await codeSidebar.evaluate(el => {
        const side = el.getBoundingClientRect()
        return Array.from(el.querySelectorAll('.nav-rail-btn')).every(button => {
          const box = button.getBoundingClientRect()
          return box.left >= side.left && box.right <= side.right && box.bottom <= side.bottom
        })
      })
      expect(bounds).toBe(true)
      await modeButton(page, 'thread').click()
      await expect(page.locator('.thread-navigation')).toHaveCSS('width', `${width}px`)
      await page.getByRole('button', { name: 'Open settings', exact: true }).click()
      await expect(page.locator('.settings-center-nav')).toHaveCSS('width', `${width}px`)
      await page.getByRole('button', { name: 'Close settings', exact: true }).click()
      await modeButton(page, 'code').click()
    }
    await page.mouse.move(800, 400)
    await page.screenshot({ path: 'test-results/code-sidebar-mode.png' })
    const codeFooter = await codeSidebar.locator('.nav-rail-footer').evaluate(el => Array.from(el.querySelectorAll('button')).map(button => { const r = button.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height } }))
    await modeButton(page, 'thread').click()
    await expect(page.locator('.thread-navigation')).toHaveCSS('width', '280px')
    const threadFooter = await page.locator('.thread-navigation .nav-rail-footer').evaluate(el => Array.from(el.querySelectorAll('button')).map(button => { const r = button.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height } }))
    // OxeCode's footer dropped the duplicate Panels and collapse triggers (OXE-254 + OXE-255) and stays aligned on src/ui IconButton heights.
    expect(codeFooter.length).toBeGreaterThanOrEqual(2)
    expect(threadFooter.length).toBeGreaterThanOrEqual(2)
    expect(codeFooter.every(b => b.height === codeFooter[0].height && b.height > 0)).toBe(true)
    expect(threadFooter.every(b => b.height === threadFooter[0].height && b.height > 0)).toBe(true)
    expect(threadFooter[0].height).toBeCloseTo(codeFooter[0].height, 0)
    await expect(page.getByTestId('new-conversation')).toBeVisible()
    await expect(page.getByRole('navigation', { name: 'Chat projects' })).toBeVisible()
    await expect(page.getByRole('navigation', { name: 'Workspaces', exact: true })).toHaveCount(0)
    await expect(page.locator('.thread-navigation [data-ui="sidebar-section"]').getByRole('button', { name: 'Add project' })).toHaveCount(1)
    await expect(page.locator('.thread-navigation [data-ui="sidebar-header"]').getByRole('button', { name: 'New conversation', exact: true })).toHaveCount(1)
    const start = page.getByTestId('new-conversation')
    const openDraft = async (provider: string, text: string, screenshot?: string, submit: 'enter' | 'send' = 'send') => {
      await page.getByRole('button', { name: 'New conversation in repo' }).click(); await expect(start).toBeVisible()
      if (screenshot) await page.screenshot({ path: screenshot })
      await start.getByRole('button', { name: /^(Claude|Codex|Antigravity)$/ }).click(); await page.getByRole('menuitem', { name: provider, exact: true }).click()
      await expect(start.getByRole('button', { name: provider, exact: true })).toBeVisible()
      const opener = start.locator('[data-ui="composer"] textarea'); await opener.fill(text)
      await (submit === 'enter' ? opener.press('Enter') : start.getByRole('button', { name: 'Send', exact: true }).click())
    }
    await openDraft('Codex', 'Start', 'test-results/thread-new-dialog.png', 'enter'); await expect(start).toBeHidden()
    const projectTree = page.locator('.thread-project-group').filter({ has: page.getByRole('button', { name: 'New conversation in repo' }) })
    await expect(projectTree.locator('.thread-project-name')).toHaveText('repo')
    await expect(projectTree.locator('.thread-project-count')).toHaveCount(0)
    await expect(projectTree.locator('.thread-project-rows .thread-navigation-row')).toHaveCount(1)
    await expect(projectTree.locator('.thread-project-rows .thread-session-title')).toHaveText('New conversation')
    // OXE-552 (CR-S1): a new, idle conversation is a calm row: one line, no glyph, Idle in its description and tooltip.
    const newRow = projectTree.locator('.thread-project-rows [data-ui="sidebar-row"]')
    await expect(newRow).toHaveAttribute('data-variant', 'calm'); await expect(newRow).toHaveAttribute('data-status', 'ready')
    await expect(newRow).toHaveAccessibleDescription(/Idle/)
    await expect(projectTree.locator('.thread-session-indicator')).toHaveCount(0)
    await app.evaluate(({BrowserWindow}, url) => BrowserWindow.getAllWindows()[0].webContents.send('mcp-internal:on-web-preview', {
      workspaceId:(globalThis as Record<string, unknown>).e2eWorkspaceId, threadId:'e2e-thread', url, requestedAt:Date.now()
    }), previewUrl)
    await expect(page.locator('.thread-review-panel').getByTestId('browser-preview-native')).toHaveAttribute('data-thread-id','e2e-thread')
    await expect(page.locator('.thread-review-panel').getByTestId('browser-preview-native')).toHaveAttribute('data-workspace-id', await app.evaluate(() => String((globalThis as Record<string, unknown>).e2eWorkspaceId)))
    await page.getByRole('button',{name:'Close workbench panel'}).click()
    const readyIcon = { color: await newRow.locator('small').first().evaluate(el => getComputedStyle(el).color) }
    expect(readyIcon.color).toBe(await page.evaluate(() => { const el = document.createElement('span'); el.style.color = 'var(--tx-muted)'; document.body.append(el); const color = getComputedStyle(el).color; el.remove(); return color }))
    await expect(projectTree.locator('.thread-project-children')).toHaveCSS('border-left-style', 'solid')
    await page.screenshot({ path: 'test-results/thread-project-hierarchy.png' })
    // Color comes from light or dark mode; workspace palettes no longer apply.
    await expect.poll(() => page.evaluate(() => document.documentElement.dataset.mode)).toMatch(/^(light|dark)$/)
    await page.getByRole('button', { name: 'More actions' }).click()
    await page.getByRole('menuitem', { name: /^Text size/ }).hover()
    await expect(page.getByRole('menuitem', { name: 'Larger text' })).toBeVisible()
    await page.getByRole('menuitem', { name: 'Larger text' }).click()
    await expect(page.getByRole('menuitem', { name: 'Larger text' })).toBeVisible()
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('oxe.thread-appearance') || '{}').state?.fontSize)).toBe(16)
    await page.evaluate(() => { const raw = JSON.parse(localStorage.getItem('oxe.thread-appearance') || '{}'); if (raw.state) raw.state.fontSize = 14; localStorage.setItem('oxe.thread-appearance', JSON.stringify(raw)) })
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    // The closed menu hands focus back to its button once its exit animation ends. On a slow machine that is after
    // the composer is focused below, and the button takes focus from it: wait for the hand-back first.
    await expect(page.getByRole('menu')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'More actions' })).toBeFocused()
    await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeEnabled()
    const message = page.getByRole('textbox', { name: 'Message', exact: true })
    await expect.poll(() => app.evaluate(() => Number((globalThis as Record<string, unknown>).threadCommandQueries))).toBe(1)
    await message.focus()
    await message.pressSequentially('/oxe')
    // This step has flaked on Linux CI with the composer holding "/" and focus elsewhere: name where focus went.
    await expect(message).toBeFocused().catch(async error => {
      const holder = await page.evaluate(() => { const el = document.activeElement as HTMLElement | null; return el ? `${el.tagName.toLowerCase()} aria-label="${el.getAttribute('aria-label') ?? ''}" class="${el.className}"` : 'none' })
      throw new Error(`${error.message} · focus is on: ${holder} · composer value: ${JSON.stringify(await message.inputValue())}`)
    })
    await expect(page.getByRole('option', { name: /oxe-plan/ })).toBeVisible()
    await expect(page.getByRole('searchbox', { name: 'Filter conversations' })).toHaveValue('')
    await page.keyboard.press('Tab')
    await expect(message).toHaveValue('/oxe-plan ')
    await expect(page.getByRole('listbox', { name: 'Conversation commands' })).toHaveCount(0)
    // Cleared with keys, as a person does: a programmatic fill('') can leave React's controlled value unchanged,
    // and the next re-render (the caret placed by the command just chosen) puts "/oxe-plan " back.
    await message.press('Control+a')
    await message.press('Delete')
    // When this flakes, say what the composer was doing, so the cause can be read from the CI log.
    const composerState = () => message.evaluate(el => {
      const field = el as HTMLTextAreaElement
      return JSON.stringify({ value: field.value, disabled: field.disabled, focused: document.activeElement === field, selection: [field.selectionStart, field.selectionEnd], popup: Boolean(document.querySelector('.thread-command-popup')) })
    })
    await expect.poll(() => message.inputValue(), { message: 'composer cleared', timeout: 5000 }).toBe('').catch(async error => { throw new Error(`${error.message} · composer: ${await composerState()}`) })
    await page.keyboard.press('Control+/')
    await expect(page.getByRole('listbox', { name: 'Conversation commands' })).toBeVisible()
    await expect(message).toHaveValue('/')
    await expect(page.locator('.slash-overlay')).toHaveCount(0)
    const commandList = page.getByRole('listbox', { name: 'Conversation commands' })
    await commandList.hover(); await page.mouse.wheel(0, 900)
    await expect.poll(() => commandList.evaluate(el => el.scrollTop)).toBeGreaterThan(100)
    for (const width of [1280, 900]) {
      await page.setViewportSize({ width, height: 600 })
      const bounds = await page.locator('.thread-command-popup').boundingBox()
      expect(bounds!.y).toBeGreaterThanOrEqual(48)
      expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width)
      await page.screenshot({ path: `test-results/thread-commands-${width}.png` })
    }
    await message.focus(); await page.keyboard.press('Escape')
    await expect(message).toHaveValue('/')
    await expect(page.getByRole('listbox', { name: 'Conversation commands' })).toHaveCount(0)
    expect(await app.evaluate(() => Number((globalThis as Record<string, unknown>).threadCommandQueries))).toBe(1)
    await message.fill('/usage')
    await page.keyboard.press('Enter')
    await expect(page.getByRole('dialog', { name: 'Usage & rate limits' })).toBeVisible()
    await expect(page.getByTestId('usage-card-claude')).toContainText('40% used')
    await expect(page.getByTestId('usage-card-codex')).toContainText('30% used')
    await page.screenshot({ path: 'test-results/thread-usage-roster.png' })
    await page.keyboard.press('Escape')
    await message.fill('/model')
    await page.getByRole('button', { name: 'Send', exact: true }).click()
    const modelPicker = page.getByRole('dialog', { name: 'Select model', exact: true })
    await expect(modelPicker).toBeVisible()
    await expect(page.getByLabel('Native CLI', { exact: true })).toHaveCount(0)
    await expect(message).toBeVisible()
    await modelPicker.getByRole('button', { name: /Native model Native catalog model/ }).click()
    await message.fill('Keep this draft')
    await page.getByRole('button', { name: /^Effort: / }).click()
    await page.getByRole('button', { name: 'High', exact: true }).click()
    await expect(message).toHaveValue('Keep this draft')
    await page.getByRole('button', { name: /^Effort: / }).click()
    await expect(page.getByRole('button', { name: 'High', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await page.keyboard.press('Escape')
    const threadBounds = await page.locator('.thread-view').boundingBox()
    expect(threadBounds!.height).toBeLessThanOrEqual(600)
    await page.screenshot({ path: 'test-results/thread-model-picker-900.png' })
    await message.fill('/permissions')
    await page.getByRole('button', { name: 'Send', exact: true }).click()
    const native = page.getByLabel('Native CLI', { exact: true })
    await expect(native).toHaveCount(0)
    await expect(message).toBeVisible()
    const permissions = page.getByRole('dialog', { name: 'Permissions', exact: true })
    await expect(permissions).toBeVisible()
    await page.screenshot({ path: 'test-results/thread-permissions-popover.png' })
    await permissions.getByRole('button', { name: /Can edit Allow edits inside this project/ }).click()
    const accessDialog = page.getByRole('dialog', { name: 'Change conversation access?', exact: true })
    await expect(accessDialog.getByRole('button', { name: 'Apply access', exact: true })).toBeInViewport()
    await page.screenshot({ path: 'test-results/thread-access-dialog.png' })
    await accessDialog.getByRole('button', { name: 'Apply access', exact: true }).click()
    await expect(page.getByRole('button', { name: /^Permissions: / })).toContainText('Can edit')
    await expect(page.getByRole('button', { name: /^Permissions: / })).toBeFocused()
    await expect(page.locator('.thread-timeline')).toHaveCount(1)
    await expect(page.locator('.thread-composer textarea')).toHaveCount(1)
    await expect(page.locator('.thread-navigation')).toBeVisible()
    await expect(page.locator('.slash-overlay')).toHaveCount(0)
    await expect(page.getByRole('dialog', { name: 'Advanced CLI tools', exact: true })).toHaveCount(0)
    await expect(native).toHaveCount(0)
    await page.screenshot({ path: 'test-results/thread-integrated-controls-900.png' })
    await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toHaveValue('')
    await message.fill('Usage failure fixture')
    await page.getByRole('button', { name: 'Send', exact: true }).click()
    await expect(page.locator('.thread-heading h1')).toHaveText('Authentication flow')
    await expect(page.locator('.thread-navigation-row').filter({ has: page.locator('.thread-session-title', { hasText: 'Authentication flow' }) }).locator('.thread-session-state')).toHaveText('Failed')
    const failedColor = await page.locator('.thread-session-indicator[data-status="failed"] [data-ui="status-signal"]').first().evaluate(el => getComputedStyle(el).color)
    expect(failedColor).toBe(await page.evaluate(() => { const el = document.createElement('span'); el.style.color = 'var(--intent-danger-solid)'; document.body.append(el); const color = getComputedStyle(el).color; el.remove(); return color }))
    expect(failedColor).not.toBe(readyIcon.color)
    await expect(page.locator('.workbench-titlebar')).not.toContainText('Authentication flow')
    await checkUsageFailureCard(page)
    await expect(native).toHaveCount(0)
    await page.setViewportSize({ width: 1440, height: 900 })
    await openDraft('Claude', 'Investigate authentication')
    const authCard = page.locator('[data-ui="failure-card"]')
    await expect(authCard.getByText('Reconnect your native agent account to continue.', { exact: true })).toBeVisible()
    await page.screenshot({ path: 'test-results/thread-auth-recovery.png' })
    await authCard.getByRole('button', { name: 'Reconnect', exact: true }).click()
    const accountsDialog = page.getByRole('dialog', { name: 'Agent accounts' })
    await expect(accountsDialog).toBeVisible()
    await expect.poll(() => accountsDialog.locator('.thread-account-heading .agent-provider-icon').first().evaluate(el => Math.round(el.getBoundingClientRect().width))).toBe(28)
    await page.screenshot({ path: 'test-results/thread-accounts.png' })
    const claude = accountsDialog.locator('.thread-account-card').filter({ has: page.getByText('Claude Code', { exact: true }) })
    await claude.getByRole('button', { name: 'Reconnect', exact: true }).click()
    await expect(claude.getByText('Complete sign-in in your browser.')).toBeVisible()
    await claude.getByRole('button', { name: 'Cancel sign-in', exact: true }).click()
    await accountsDialog.getByRole('button', { name: 'Close', exact: true }).click()
    await authCard.getByRole('button', { name: 'Try again', exact: true }).click()
    await expect(page.getByText('Verified fixture response', { exact: true })).toBeVisible()
    // OXE-552 (CR-S1): a finished conversation is calm: no glyph and no line 2, Finished in its description.
    const finishedRow = page.locator('.thread-navigation-row').filter({ has: page.locator('.thread-session-title', { hasText: 'Authentication flow' }) }).locator('[data-ui="sidebar-row"]')
    await expect(finishedRow).toHaveAttribute('data-variant', 'calm'); await expect(finishedRow).toHaveAccessibleDescription(/Finished/)
    await expect(finishedRow.locator('.thread-session-indicator')).toHaveCount(0)
    await expect(page.locator('.thread-activity-single')).toHaveCount(1)
    await expect(page.locator('.thread-turn-timing')).toContainText('1 action')
    await expect(page.getByRole('table')).toHaveCount(1)
    await expect(page.getByRole('columnheader', { name: 'Priority', exact: true })).toBeVisible()
    await expect(page.locator('.thread-code-block pre code')).toContainText('const session')
    for (const width of [1440, 1280, 900]) {
      await page.setViewportSize({ width, height: 720 })
      await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeVisible()
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
      const tableBounds = await page.getByRole('region', { name: 'Message table' }).evaluate(el => {
        const rect = el.getBoundingClientRect()
        return { x: rect.x, width: rect.width }
      })
      expect(tableBounds.x + tableBounds.width).toBeLessThanOrEqual(width)
      await page.screenshot({ path: `test-results/thread-${width}.png` })
    }
    await page.evaluate(() => { document.documentElement.dataset.theme = 'one-dark' })
    await page.screenshot({ path: 'test-results/thread-one-dark-900.png' })
    await page.setViewportSize({ width: 1440, height: 900 })
    for (const zoom of [1.25, 1.5]) {
      await app.evaluate(({ BrowserWindow }, factor) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(factor), zoom)
      await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeVisible()
      await page.screenshot({ path: `test-results/thread-scale-${zoom}.png` })
    }
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1))
    await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Imported formatting fixture')
    await page.getByRole('button', { name: 'Send', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Apresentação da conversa' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Show full message' })).toBeVisible()
    expect(await page.getByText('private local path').count()).toBe(0)
    await page.screenshot({ path: 'test-results/thread-imported-formatting.png' })
    await page.getByRole('button', { name: 'Show full message' }).click()
    await expect(page.getByText(/Image #1 attached/)).toBeVisible()
    await page.setViewportSize({ width: 900, height: 600 })
    await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Long history fixture')
    await page.getByRole('button', { name: 'Send', exact: true }).click()
    await expect(page.getByRole('paragraph').filter({ hasText: /^Review message 3333$/ })).toBeAttached()
    const geometry = await page.evaluate(() => Object.fromEntries(['.app-shell', '.workspace-surface', '.thread-view', '.thread-timeline', '.thread-composer'].map(selector => {
      const el = document.querySelector(selector) as HTMLElement
      return [selector, { height: el.clientHeight, scroll: el.scrollHeight, bottom: el.getBoundingClientRect().bottom }]
    })))
    console.log('Thread geometry', JSON.stringify(geometry))
    expect(geometry['.thread-composer'].bottom).toBeLessThanOrEqual(600)
    expect(geometry['.thread-timeline'].scroll).toBeGreaterThan(geometry['.thread-timeline'].height)
    expect(geometry['.app-shell'].height).toBe(600)
    await expect(page.locator('.thread-virtual-space')).toHaveAttribute('data-total-rows', '10002')
    expect(await page.locator('.thread-virtual-row').count()).toBeLessThanOrEqual(80)
    const visibleMessages = () => page.evaluate(() => {
      const viewport = document.querySelector('.thread-timeline')!.getBoundingClientRect()
      return [...document.querySelectorAll('.thread-virtual-row .thread-message')].filter(message => {
        const rect = message.getBoundingClientRect()
        return rect.bottom > viewport.top && rect.top < viewport.bottom
      }).length
    })
    await page.locator('.thread-timeline').hover()
    await page.mouse.wheel(0, -1)
    await page.locator('.thread-timeline').evaluate(el => { el.scrollTop = el.scrollHeight / 2 })
    await expect.poll(visibleMessages).toBeGreaterThan(0)
    await page.locator('.thread-timeline').evaluate(el => { el.scrollTop = el.scrollHeight })
    await expect.poll(visibleMessages).toBeGreaterThan(0)
    // Find reaches rows the virtualizer has not mounted and brings them into view.
    await page.getByRole('textbox', { name: 'Message', exact: true }).focus()
    await page.keyboard.press('Control+f')
    const find = page.getByRole('searchbox', { name: 'Find in conversation' })
    await expect(find).toBeFocused()
    await find.fill('Review message 12')
    await expect(page.getByRole('search', { name: 'Find in conversation' }).getByRole('status')).toHaveText('1 / 111')
    await expect(page.locator('.thread-message-user').filter({ hasText: /^Review message 12$/ })).toBeInViewport()
    await find.press('Enter')
    await expect(page.locator('.thread-message-user').filter({ hasText: /^Review message 120$/ })).toBeInViewport()
    await find.press('Escape')
    await expect(find).toHaveCount(0)
    // Alt+Up and Alt+Down move between prompts from the composer, through rows not yet mounted.
    const promptTop = () => page.locator('.thread-timeline').evaluate(el => el.scrollTop)
    const before = await promptTop()
    await page.getByRole('textbox', { name: 'Message', exact: true }).focus()
    await page.keyboard.press('Alt+ArrowUp')
    await expect.poll(promptTop).toBeLessThan(before)
    const afterUp = await promptTop()
    await page.keyboard.press('Alt+ArrowDown')
    await expect.poll(promptTop).toBeGreaterThan(afterUp)
    await page.locator('.thread-timeline').evaluate(el => { el.scrollTop = el.scrollHeight })
    await expect.poll(visibleMessages).toBeGreaterThan(0)
    await page.locator('.thread-timeline').hover()
    const timeline = page.locator('.thread-timeline')
    const end = await timeline.evaluate(el => el.scrollTop)
    await page.mouse.wheel(0, -1500)
    await expect.poll(() => timeline.evaluate(el => el.scrollTop)).toBeLessThan(end - 500)
    await expect(page.getByRole('button', { name: /Latest messages/ })).toBeVisible()
    await timeline.focus()
    await page.keyboard.press('Home')
    await expect.poll(() => timeline.evaluate(el => el.scrollTop)).toBe(0)
    await page.keyboard.press('End')
    await expect.poll(() => timeline.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThanOrEqual(72)
    await page.keyboard.press('PageUp')
    await expect.poll(() => timeline.evaluate(el => el.scrollTop)).toBeLessThan(end - 100)
    await page.mouse.wheel(0, -1)
    await timeline.evaluate(el => { el.scrollTop = el.scrollHeight / 2 })
    await expect.poll(() => timeline.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeGreaterThan(500)
    await timeline.evaluate(async el => {
      let previous = el.scrollTop, stable = 0
      for (let frame = 0; frame < 120; frame++) {
        await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
        const current = el.scrollTop
        stable = current === previous ? stable + 1 : 0
        previous = current
        if (stable >= 6) return
      }
      throw Error('Keyboard scroll did not settle')
    })
    const readingAnchor = await timeline.evaluate(el => {
      const viewportTop = el.getBoundingClientRect().top
      const row = [...el.querySelectorAll<HTMLElement>('.thread-virtual-row')].find(candidate => candidate.getBoundingClientRect().bottom > viewportTop)
      if (!row) throw Error('No visible timeline anchor')
      return { key: row.dataset.threadRow, offset: Math.round(row.getBoundingClientRect().top - viewportTop) }
    })
    // Both positions are rounded from fractions of a pixel, so the same place can read one pixel apart (it did, once
    // in several runs on Linux: "Expected <= 0, Received 1"). One pixel is that rounding, not a jump.
    const expectReadingAnchor = async (tolerance = 1) => expect.poll(() => timeline.evaluate((el, expected) => {
      const row = [...el.querySelectorAll<HTMLElement>('.thread-virtual-row')].find(candidate => candidate.dataset.threadRow === expected.key)
      return row ? Math.abs(Math.round(row.getBoundingClientRect().top - el.getBoundingClientRect().top) - expected.offset) : Number.NaN
    }, readingAnchor)).toBeLessThanOrEqual(tolerance)
    await page.evaluate(() => window.oxe.thread!.send('e2e-thread', 'Append streaming fixture'))
    await expect(page.getByRole('button', { name: 'Stop turn', exact: true })).toBeVisible()
    const liveActivity = page.locator('.thread-live-activity')
    await expect(liveActivity.getByRole('status')).toHaveText('Analyzing request')
    await expect(liveActivity.locator('time')).toHaveAttribute('title', /Last provider signal|No provider signal yet/) // lane Q: the clock's tooltip
    await app.evaluate(() => (globalThis as unknown as Record<string, (enabled: boolean) => void>).longThreadCommandFixture(true))
    await checkRunningCommand(liveActivity)
    await app.evaluate(() => (globalThis as unknown as Record<string, (enabled: boolean) => void>).longThreadCommandFixture(false))
    const runningDot = page.locator('.thread-session-indicator[data-status="running"]').first()
    await expect(runningDot).toBeVisible()
    const activeRow = page.locator('[data-thread-row]').filter({ has: page.locator('.thread-session-indicator[data-status="running"]') }).first()
    await activeRow.hover()
    await expect(runningDot).toBeVisible()
    await activeRow.locator('button').first().focus()
    await page.mouse.move(0, 0)
    await expect(activeRow.locator(':focus')).toHaveCount(1)
    await expect(runningDot).toBeVisible()
    const runningSignal = runningDot.locator('[data-ui="status-signal"]')
    await expect(runningSignal).toHaveAttribute('data-state', 'working')
    const runningColors = await runningSignal.evaluate(el => ({ dot: getComputedStyle(el).color, accent: (() => { const token = document.createElement('span'); token.style.color = 'var(--accent)'; document.body.append(token); const color = getComputedStyle(token).color; token.remove(); return color })() }))
    expect(runningColors.dot).toBe(runningColors.accent)
    expect(runningColors.dot).not.toBe(readyIcon.color)
    const runningStop = await page.evaluate(() => {
      const shell = document.querySelector('.thread-composer-shell')!.getBoundingClientRect()
      const stop = document.querySelector('.thread-stop')!.getBoundingClientRect()
      return { rightInset: shell.right - stop.right, stopWidth: stop.width, hasSend: Boolean(document.querySelector('.thread-send')) }
    })
    expect(runningStop.rightInset).toBeGreaterThanOrEqual(0)
    expect(runningStop.rightInset).toBeLessThanOrEqual(16)
    expect(runningStop.stopWidth).toBe(28)
    expect(runningStop.hasSend).toBe(false)
    await expect(page.locator('.thread-stop')).toHaveAttribute('aria-label', 'Stop turn')
    await expectReadingAnchor()
    await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Unsent draft')
    const runningSend = await page.evaluate(() => { const stop = document.querySelector('.thread-stop')!.getBoundingClientRect(); const send = document.querySelector('.thread-send')!.getBoundingClientRect(); return { sendWidth: send.width, leftOfStop: send.right <= stop.left } })
    expect(runningSend).toEqual({ sendWidth: 28, leftOfStop: true })
    await modeButton(page, 'code').click()
    await expect(grid).toBeVisible()
    expect(await page.locator('.xterm').count()).toBe(terminalCount)
    await modeButton(page, 'thread').click()
    await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toHaveValue('Unsent draft')
    // Font and virtual-row measurements can settle a few pixels differently
    // after remounting Thread; a large reading-position jump still fails.
    await expectReadingAnchor(4)
    // The provider's summary is a reasoning block in the conversation, not repeated in the live status.
    await expect(liveActivity.locator('details')).toHaveCount(0)
    await page.screenshot({ path: 'test-results/thread-reading.png' })
    await app.evaluate(() => (globalThis as unknown as Record<string, () => void>).silenceThreadFixture())
    await expect(liveActivity).toContainText('Execution outcome is not confirmed. Your message was not resent.')
    await expect(liveActivity.getByRole('status').first()).toHaveText('Waiting for a confirmed provider update')
    await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toHaveValue('Unsent draft')
    await expect(page.getByRole('button', { name: 'Stop turn', exact: true })).toBeVisible()
    await page.getByRole('button', { name: /Latest messages/ }).click()
    await expect.poll(() => timeline.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThanOrEqual(64)
    await page.screenshot({ path: 'test-results/thread-long-900.png' })
    await page.locator('.thread-navigation').getByRole('button', { name: /^Collapse (the )?sidebar/ }).click()
    await expect(page.getByRole('button', { name: /^Expand (the )?sidebar/ }).first()).toBeVisible()
    await page.getByRole('button', { name: /^Expand (the )?sidebar/ }).filter({ visible: true }).first().click()
    await expect(page.getByRole('navigation', { name: 'Chat projects' })).toBeVisible()
    await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toHaveValue('Unsent draft')
    await page.evaluate(() => window.oxe.thread!.send('e2e-thread', 'Sidebar history fixture'))
    await page.getByRole('button', { name: /^Show \d+ more$/ }).click()
    await expect(page.getByRole('button', { name: /^History conversation 69/ })).toBeAttached()
    const projects = page.getByRole('navigation', { name: 'Chat projects' }); const compactList = page.getByRole('button', { name: 'Compact conversation list', exact: true })
    await expect(projects.locator('.thread-project-rows .thread-navigation-row')).toHaveCount(71)
    await page.screenshot({ path: 'test-results/thread-project-history.png' })
    await compactList.click(); await expect(compactList).toHaveAttribute('aria-pressed', 'true')
    expect(await projects.locator('.thread-navigation-item').first().evaluate(el => { const probe = document.createElement('div'); probe.style.height = 'var(--row-2)'; el.parentElement!.append(probe); const row2 = probe.getBoundingClientRect().height; probe.remove(); return el.getBoundingClientRect().height - row2 })).toBeLessThanOrEqual(0.5)
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('oxe.navigation')!).state.threadDensity)).toBe('compact')
    await page.screenshot({ path: 'test-results/thread-project-history-compact.png' })
    await compactList.click()
    await projects.hover()
    await page.mouse.wheel(0, 900)
    await expect.poll(() => projects.evaluate(el => el.scrollTop)).toBeGreaterThan(100)
    await expect(page.getByRole('button', { name: 'Agent accounts', exact: true })).toBeVisible()
    await page.getByRole('searchbox', { name: 'Filter conversations' }).fill('History conversation 69')
    await expect(page.getByRole('button', { name: /^History conversation 69/ })).toBeVisible()
    await expect(projects.locator('.thread-navigation-item')).toHaveCount(1)
    await page.getByRole('searchbox', { name: 'Filter conversations' }).fill('')
    const mainThreadName = await projects.locator('.thread-navigation-item[aria-current] span').first().textContent()
    const mainThreadButton = projects.locator('.thread-navigation-item').filter({ hasText: mainThreadName! }).first()
    await page.getByRole('button', { name: /^History conversation 69/ }).click()
    await expect(page.locator('.thread-timeline').getByText('Independent conversation history-69')).toBeVisible()
    await mainThreadButton.click()
    await expect.poll(() => timeline.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThanOrEqual(64)
    await timeline.hover()
    await page.mouse.wheel(0, -700)
    await expect(page.getByRole('button', { name: /Latest messages/ })).toBeVisible()
    const savedReadingTop = await timeline.evaluate(el => el.scrollTop)
    await page.getByRole('button', { name: /^History conversation 69/ }).click()
    await mainThreadButton.click()
    await expect.poll(() => timeline.evaluate((el, top) => Math.abs(el.scrollTop - top), savedReadingTop)).toBeLessThanOrEqual(64)
    const sessionActions = page.getByRole('button', { name: 'Actions for History conversation 69' })
    const actionBounds = await sessionActions.boundingBox()
    await sessionActions.click()
    const sessionMenu = page.getByRole('menu', { name: 'Actions for History conversation 69' })
    await expect(sessionMenu.getByRole('menuitem', { name: 'Open to the side' })).toBeVisible()
    await expect(sessionMenu.getByRole('menuitem', { name: 'Pin conversation' })).toBeVisible()
    await expect(sessionMenu.getByRole('menuitem', { name: 'Rename conversation…' })).toBeVisible()
    await expect(sessionMenu.getByRole('menuitem', { name: 'Mark as unread' })).toBeVisible()
    await expect(sessionMenu.getByRole('menuitem', { name: 'Archive conversation' })).toBeVisible()
    const menuBounds = await sessionMenu.boundingBox()
    expect(actionBounds).not.toBeNull()
    expect(menuBounds).not.toBeNull()
    expect(menuBounds!.x).toBeGreaterThanOrEqual(actionBounds!.x - 8)
    expect(menuBounds!.x).toBeLessThan(actionBounds!.x + 80)
    expect(menuBounds!.y).toBeLessThanOrEqual(actionBounds!.y + actionBounds!.height)
    expect(menuBounds!.y + menuBounds!.height).toBeLessThanOrEqual(page.viewportSize()!.height - 4)
    await page.screenshot({ path: 'test-results/thread-session-menu.png' })
    await sessionMenu.getByRole('menuitem', { name: 'Mark as unread' }).click()
    await expect(page.getByRole('button', { name: /^Unread conversation History conversation 69/ })).toBeVisible()
    await sessionActions.click()
    await sessionMenu.getByRole('menuitem', { name: 'Open to the side' }).click()
    await expect(page.getByRole('group', { name: 'Side-by-side conversations' })).toBeVisible()
    await expect(page.getByRole('button', { name: /^Unread conversation History conversation 69/ })).toHaveCount(0)
    const cells = page.locator('.thread-cell')
    await expect(cells).toHaveCount(2)
    await cells.nth(1).getByRole('textbox').fill('Independent draft')
    await expect(cells.first().getByRole('textbox')).toHaveValue('Unsent draft')
    await page.getByRole('button', { name: 'Close side-by-side conversation' }).click()
    await expect(page.getByRole('group', { name: 'Side-by-side conversations' })).toHaveCount(0)
    await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toHaveValue('Unsent draft')
    await app.evaluate(() => ((globalThis as Record<string, unknown>).finishThreadFixture as () => void)())
    await expect(page.getByRole('button', { name: 'Stop turn' })).toHaveCount(0)
    await page.setViewportSize({ width: 1640, height: 900 })
    const wideGeometry = await page.evaluate(() => {
      const view = document.querySelector('.thread-view')!.getBoundingClientRect()
      const column = document.querySelector('.thread-reading-column')!
      const reading = column.getBoundingClientRect()
      const padding = getComputedStyle(column)
      const composer = document.querySelector('.thread-composer-column')!.getBoundingClientRect()
      return {
        // The column's content box: what messages, cards and code are laid out in.
        leftOffset: reading.left + parseFloat(padding.paddingLeft) - composer.left,
        rightOffset: reading.right - parseFloat(padding.paddingRight) - composer.right,
        readingWidth: reading.width - parseFloat(padding.paddingLeft) - parseFloat(padding.paddingRight),
        composerWidth: composer.width,
        viewWidth: view.width,
        readingCenterDelta: Math.abs((reading.left + reading.width / 2) - (view.left + view.width / 2)),
        composerCenterDelta: Math.abs((composer.left + composer.width / 2) - (view.left + view.width / 2))
      }
    })
    expect(Math.abs(wideGeometry.leftOffset)).toBeLessThanOrEqual(1)
    expect(Math.abs(wideGeometry.rightOffset)).toBeLessThanOrEqual(1)
    expect(Math.abs(wideGeometry.readingWidth - wideGeometry.composerWidth)).toBeLessThanOrEqual(1)
    expect(Math.abs(wideGeometry.composerWidth - 760)).toBeLessThanOrEqual(1)
    expect(wideGeometry.viewWidth).toBeGreaterThan(wideGeometry.readingWidth)
    // The timeline reserves an 8px scrollbar gutter, so its visual center may
    // differ by half that gutter while remaining aligned with the composer.
    expect(wideGeometry.readingCenterDelta).toBeLessThanOrEqual(5)
    expect(wideGeometry.composerCenterDelta).toBeLessThanOrEqual(5)
    await page.screenshot({ path: 'test-results/thread-wide-layout-1440.png' })
    const inputHeight = (await message.boundingBox())!.height
    await page.getByRole('button', { name: 'Expand message field' }).press('Enter')
    await expect(message).toBeFocused()
    await expect(message).toHaveValue('Unsent draft')
    await expect.poll(async () => (await message.boundingBox())!.height).toBeGreaterThan(inputHeight)
    await page.getByRole('button', { name: 'Collapse message field' }).press('Space')
    await expect(message).toBeFocused()
    await expect(message).toHaveValue('Unsent draft')
    await expect.poll(async () => (await message.boundingBox())!.height).toBe(inputHeight)
    await message.fill('Workbench fixture'); await message.press('Enter')
    await expect(page.locator('.thread-file-activity')).toHaveCount(3)
    await expect(page.getByRole('complementary', { name: 'Chat workbench' })).toHaveCount(0)
    await page.getByRole('button', { name: 'Expand file diff src/App.tsx' }).click()
    await expect(page.locator('.thread-inline-evidence')).toContainText('ThreadWorkbench')
    const inlineDiff = page.locator('.thread-inline-evidence')
    expect(await inlineDiff.evaluate(element => {
      const column = element.closest('.thread-reading-column')!
      return element.getBoundingClientRect().right <= column.getBoundingClientRect().right + 1
    })).toBe(true)
    expect(await inlineDiff.locator('.thread-review-diff').evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true)
    await page.getByRole('button', { name: 'Expand file diff src/App.tsx' }).click()
    await page.locator('[data-ui="chat-header"]').getByRole('button', { name: 'More tools' }).click()
    await page.getByRole('menu', { name: /Panels|More tools/ }).getByRole('menuitemcheckbox', { name: 'Editor', exact: true }).click()
    await expect(page.getByRole('complementary', { name: 'Chat workbench' })).toBeVisible()
    await expect(page.locator('.thread-workbench')).not.toHaveClass(/is-drawer/)
    // The side panel is as wide as it is dragged, but the conversation keeps 360 px; it can take the whole workbench.
    const reviewHost = page.locator('.thread-review-host'), conversation = page.locator('.thread-workbench > .thread-view')
    const reviewSplit = page.getByRole('separator', { name: 'Resize review panel' })
    const widthOf = (locator: typeof reviewHost) => locator.evaluate(el => Math.round(el.getBoundingClientRect().width))
    const reviewBefore = await widthOf(reviewHost)
    const splitBox = (await reviewSplit.boundingBox())!
    await page.mouse.move(splitBox.x + splitBox.width / 2, splitBox.y + 200)
    await page.mouse.down(); await page.mouse.move(splitBox.x - 150, splitBox.y + 200); await page.mouse.move(splitBox.x - 300, splitBox.y + 200); await page.mouse.up()
    await expect.poll(() => widthOf(reviewHost)).toBeGreaterThan(reviewBefore + 250)
    await page.mouse.move(splitBox.x - 150, splitBox.y + 200); await page.mouse.down(); await page.mouse.move(0, splitBox.y + 200); await page.mouse.up()
    await expect.poll(() => widthOf(conversation)).toBeGreaterThanOrEqual(359)
    await reviewSplit.dblclick()
    await expect.poll(() => widthOf(reviewHost)).toBe(420)
    await page.getByRole('button', { name: 'Maximize workbench panel' }).click()
    await expect(conversation).toBeHidden()
    await expect.poll(async () => (await widthOf(reviewHost)) >= (await widthOf(page.locator('.thread-workbench'))) - 2).toBe(true)
    await page.getByRole('button', { name: 'Restore workbench panel' }).focus()
    await page.keyboard.press('Escape')
    await expect(conversation).toBeVisible()
    await expect(reviewHost).toBeVisible()
    await expect(page.getByRole('textbox', { name: 'Message' })).toBeVisible()
    await expect(page.locator('.thread-change-summary')).toContainText('3 files changed (+9 −3)')
    await page.screenshot({ path: 'test-results/thread-change-card.png' })
    // View changes opens exactly what the turn changed, in its worktree, not the branch diff.
    await page.locator('.thread-change-summary').last().getByRole('button', { name: 'View changes', exact: true }).click()
    const turnFiles = page.getByRole('list', { name: 'Files changed in this turn' })
    await expect(turnFiles.getByRole('listitem')).toHaveCount(3)
    await expect(turnFiles).toContainText('src/App.tsx')
    await expect(page.locator('.thread-turn-review-heading')).toContainText('3 files · in repo-feat-137525')
    await expect(page.locator('.thread-turn-review-diff')).toContainText('return <ThreadWorkbench>')
    await expect(page.getByText('src/ExistingWork.ts')).toHaveCount(0)
    await page.screenshot({ path: 'test-results/thread-turn-changes.png' })
    await page.getByRole('button', { name: 'Compare branches' }).click()
    await expect(turnFiles).toHaveCount(0)
    await expect(page.getByTestId('changes-panel')).toBeVisible()
    await page.screenshot({ path: 'test-results/thread-branch-comparison.png' })
    await page.getByRole('button', { name: /^Select workbench panel: / }).click()
    await page.getByRole('menuitemradio', { name: 'Files', exact: true }).click()
    // CI status bar for the branch's pull request: summary, checks list and a ready-made fix prompt.
    const ci = page.getByRole('region', { name: 'Pull request status' })
    await expect(ci).toContainText('#42 Improve the Thread workbench')
    await expect(ci.getByRole('status')).toContainText('CI · 1 failing, 1 running')
    await ci.getByRole('button', { name: /#42/ }).click()
    await expect(ci.getByRole('list', { name: 'Checks' })).toContainText('test')
    await page.screenshot({ path: 'test-results/thread-ci-bar.png' })
    await ci.getByRole('button', { name: 'Fix failing checks' }).click()
    await expect(page.getByRole('textbox', { name: 'Message' })).toHaveValue(/CI is failing on pull request #42 \(branch feat\/thread\)/)
    await page.getByRole('textbox', { name: 'Message' }).fill('')
    await page.screenshot({ path: 'test-results/thread-workbench-1440.png' })
    // Transcript view: Normal folds actions into one-line summaries, Summary hides them, Ctrl+O cycles.
    const inlineRows = page.locator('.thread-file-activity')
    expect(await inlineRows.count()).toBeGreaterThan(0)
    await page.getByRole('button', { name: 'More actions' }).click()
    await page.getByRole('menuitemcheckbox', { name: 'Show every tool call' }).click()
    await expect(inlineRows).toHaveCount(0)
    // A finished turn folds its work under one line that names what it opens ("6 actions"); the turn is closed once,
    // under the answer. Opening the fold shows the one-line action summaries.
    const fold = page.getByTestId('thread-turn-fold').first()
    await expect(fold).toHaveText(/^\d+ actions?/)
    await expect(fold).toHaveAttribute('aria-expanded', 'false')
    await fold.click()
    await expect(fold).toHaveAttribute('aria-expanded', 'true')
    await expect(page.locator('[data-ui="step"][data-kind="run"]').filter({ hasText: 'npm run typecheck' })).toBeVisible()
    await page.screenshot({ path: 'test-results/thread-view-normal.png' })
    // Once a turn's prompt scrolls away while its work is read, it stays at the top edge and leads back.
    const sticky = page.getByTestId('thread-sticky-prompt')
    await page.locator('.thread-timeline').evaluate(el => { el.scrollTop = 0 })
    await expect(sticky).toHaveCount(0)
    await page.locator('.thread-timeline').evaluate(el => { el.scrollTop = 260 })
    await expect(sticky).toContainText('Show the files updated in this conversation')
    // The conversation's provider usage, live in the bottom bar, which sits below the composer instead of over it.
    // Unified Usage control in the status bar (OXE-423 / OXE-470): surfaces the active provider while summarizing all connected providers.
    const usage = page.getByTestId('usage-status')
    // The chip shows the active provider's reading; the accessible name summarizes each provider and the popover shows every window.
    await expect(usage).toContainText('Codex 40%')
    await expect(usage).toHaveAccessibleName(/Codex 40%:.*Claude 40%/)
    // Clicking the reading opens its detail above the bar, inside the window.
    await usage.click()
    const usageDetail = page.getByTestId('usage-popover')
    await expect(usageDetail).toContainText('5-hour window')
    await expect(usageDetail.getByRole('region', { name: 'Claude usage' }).getByRole('meter')).toHaveCount(2)
    const detailBox = (await usageDetail.boundingBox())!, viewport = page.viewportSize()!
    expect(detailBox.x + detailBox.width).toBeLessThanOrEqual(viewport.width)
    expect(detailBox.y + detailBox.height).toBeLessThanOrEqual((await usage.boundingBox())!.y)
    await page.screenshot({ path: 'test-results/usage-popover.png' })
    await page.keyboard.press('Escape')
    await expect(usageDetail).toHaveCount(0)
    expect(await page.evaluate(() => {
      const bar = document.querySelector('.app-statusbar')!.getBoundingClientRect()
      const composer = document.querySelector('.thread-composer-dock')!.getBoundingClientRect()
      return composer.bottom <= bar.top + 1
    })).toBe(true)
    // An opaque strip: the conversation text scrolling under it must not show through.
    expect(await sticky.evaluate(element => getComputedStyle(element).backgroundColor)).toMatch(/^rgb\(/)
    await sticky.click()
    await expect(sticky).toHaveCount(0)
    await page.keyboard.press('Control+o') // normal → verbose
    await expect(inlineRows.first()).toBeVisible()
    await page.keyboard.press('Control+o') // verbose → summary
    await expect(page.locator('.thread-activity-group, .thread-activity-single, [data-ui="explore-group"], [data-ui="step"]')).toHaveCount(0)
    await expect(page.locator('.thread-change-summary')).toContainText('3 files changed (+9 −3)')
    await page.screenshot({ path: 'test-results/thread-view-summary.png' })
    await page.keyboard.press('Control+o') // summary → normal
    await page.keyboard.press('Control+o') // normal → verbose
    await expect(inlineRows.first()).toBeVisible()
    await page.getByRole('button', { name: /^Select workbench panel: / }).click()
    await expect(page.getByRole('menuitemradio', { name: 'Files', exact: true })).toBeVisible()
    await expect(page.getByRole('menuitemradio', { name: 'Search', exact: true })).toBeVisible()
    // The Scripts panel left 1.5.0 (product owner, 2026-11-12).
    await expect(page.getByRole('menuitemradio', { name: 'Scripts', exact: true })).toHaveCount(0)
    await expect(page.getByRole('menuitemradio', { name: 'Android device', exact: true })).toBeVisible()
    await expect(page.getByRole('menuitemradio', { name: 'Browser', exact: true })).toBeVisible()
    for (const removed of ['Session changes', 'Project changes', 'Source control', 'Agents', 'Plan', 'Activity', 'Diagnostics']) await expect(page.getByRole('menuitemradio', { name: removed, exact: true })).toHaveCount(0)
    await page.getByRole('menuitemradio', { name: 'Files', exact: true }).click()
    await expect(page.getByRole('navigation', { name: 'Workspace files' })).toBeVisible()
    await page.getByRole('treeitem', { name: 'README.md', exact: true }).click()
    await expect(page.getByRole('region', { name: 'Editor' })).toContainText('README.md')
    await page.getByRole('button', { name: 'Conversation details' }).click()
    await page.getByRole('button', { name: 'Open background activity' }).click()
    await expect(page.getByRole('navigation', { name: 'Activity source' })).toBeVisible()
    await page.getByRole('navigation', { name: 'Activity source' }).getByRole('button', { name: 'Delegated work' }).click()
    await expect(page.getByText('No delegated work')).toBeVisible()
    await page.getByRole('button', { name: /^Select workbench panel: / }).click()
    await page.getByRole('menuitemradio', { name: 'Files', exact: true }).click()
    await page.setViewportSize({ width: 900, height: 720 })
    await expect(page.locator('.thread-workbench')).toHaveClass(/is-drawer/)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    await page.screenshot({ path: 'test-results/thread-workbench-900.png' })
    await page.getByRole('button', { name: 'Close workbench panel' }).click()
    await expect(page.getByRole('complementary', { name: 'Chat workbench' })).toHaveCount(0)
    await expect(message).toBeFocused()
    await expect(page.locator('.xterm')).toHaveCount(terminalCount)
    const actions = page.getByRole('button', { name: 'More actions' })
    await actions.click()
    const actionsMenu = page.getByRole('menu', { name: 'More actions' })
    await expect(actionsMenu).toBeVisible()
    await expect(actionsMenu.getByRole('menuitem', { name: 'Delegate…' })).toBeVisible()
    await expect(actionsMenu.getByRole('menuitem', { name: 'Fork' })).toBeVisible()
    await expect(actionsMenu.getByRole('menuitem', { name: 'Delete…' })).toHaveAttribute('data-danger', 'true')
    const bounds = await actionsMenu.boundingBox()
    expect(bounds!.width).toBeLessThan(280)
    expect(bounds!.height).toBeLessThan(460)
    await page.screenshot({ path: 'test-results/thread-conversation-actions.png' })
    await page.keyboard.press('Escape')
    await expect(actionsMenu).toHaveCount(0)
    await expect(actions).toBeFocused()
    await page.setViewportSize({ width: 1440, height: 900 })
    await message.fill('Approval fixture'); await message.press('Enter')
    const approval = page.getByRole('region', { name: 'Approve command' })
    await expect(approval).toContainText('This command may modify docs/thread-view.md.')
    await expect(approval).toContainText('Readable preview')
    await expect(approval.locator('.thread-approval-preview pre')).toContainText('First line\nSecond line')
    await page.screenshot({ path: 'test-results/thread-approval-1440.png' })
    await page.evaluate(() => window.oxe.thread!.send('e2e-thread', 'Workbench fixture'))
    await page.evaluate(() => window.oxe.thread!.send('e2e-thread', 'Long history fixture'))
    await expect(page.locator('.thread-virtual-space')).toHaveAttribute('data-total-rows', '10002')
    await page.reload()
    await modeButton(page, 'thread').click()
    await expect(page.locator('.thread-virtual-space')).toHaveAttribute('data-total-rows', '10002')
    await expect(page.getByRole('paragraph').filter({ hasText: /^Review message 3333$/ })).toBeVisible()
    const latestMessage = page.locator('.thread-message-user').filter({ hasText: 'Review message 3333' })
    const latestResponse = page.locator('.thread-message-assistant').filter({ hasText: 'A detailed response to verify the conversation history.' }).last()
    await expect(latestMessage.getByRole('button', { name: 'Copy prompt', exact: true })).toHaveCount(1)
    await expect(latestMessage.getByRole('button')).toHaveCount(1)
    await expect(latestResponse).toHaveClass(/is-final-response/)
    await expect(latestResponse.getByRole('button', { name: 'Copy final response' })).toBeVisible()
    await expect(page.locator('.thread-virtual-turn.is-turn-end').last().locator('.thread-turn-timing')).toContainText('Finished')
    await page.screenshot({ path: 'test-results/thread-message-actions.png' })
    await latestResponse.hover(); await latestResponse.getByRole('button', { name: 'Copy final response' }).click()
    await expect.poll(() => page.evaluate(() => window.oxe.clipboard.readText())).toContain('A detailed response to verify the conversation history.')
    await page.setViewportSize({ width: 900, height: 600 })
    await page.evaluate(() => window.oxe.thread!.send('e2e-thread', 'Long command fixture'))
    const longCommand = page.locator('.thread-activity-single')
    await expect(longCommand).toContainText('Ran command')
    await longCommand.locator(':scope > summary').click()
    await expect(longCommand).toContainText('Result unconfirmed')
    await expect(longCommand.locator('pre')).not.toBeVisible()
    await longCommand.getByText('Technical details').click()
    const commandBounds = await longCommand.locator('pre').evaluate(el => ({ right: el.getBoundingClientRect().right, viewport: document.querySelector('.thread-timeline')!.getBoundingClientRect().right, scroll: el.scrollWidth, width: el.clientWidth }))
    expect(commandBounds.right).toBeLessThanOrEqual(commandBounds.viewport)
    expect(commandBounds.scroll).toBeLessThanOrEqual(commandBounds.width + 1)
    await app.evaluate(() => ((globalThis as Record<string, unknown>).setPartialHistoryFixture as () => void)())
    await expect(page.getByText(/You can continue this conversation here/)).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Recover conversation' })).toHaveCount(0)
    await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeEnabled()
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.evaluate(() => window.oxe.thread!.send('e2e-thread', 'Structured question fixture'))
    await expect(page.getByRole('region', { name: 'Claude needs your input' })).toBeVisible()
    // The question is a card in the timeline since 1.5, not a dock under it: the timeline keeps its share of the view.
    const conversationShare = () => page.evaluate(() => document.querySelector('.thread-timeline')!.getBoundingClientRect().height / document.querySelector('.thread-view')!.getBoundingClientRect().height)
    expect(await conversationShare()).toBeGreaterThanOrEqual(0.4)
    const visibleOptions = () => page.locator('.thread-request-question').evaluate(card => {
      const body = card.querySelector('.thread-question-body')!.getBoundingClientRect()
      return [...card.querySelectorAll('fieldset:not([hidden]) .thread-request-option')].filter(option => { const rect = option.getBoundingClientRect(); return rect.top >= body.top - 1 && rect.bottom <= body.bottom + 1 }).length
    })
    console.log('Whole options visible', await visibleOptions())
    await page.screenshot({ path: 'test-results/thread-question-compact.png' })
    expect(await visibleOptions()).toBeGreaterThanOrEqual(2)
    await page.getByRole('radio', { name: 'Staged' }).check()
    await page.getByRole('region', { name: 'Claude needs your input' }).getByRole('button', { name: 'Next' }).click()
    await page.getByRole('radio', { name: 'Pilot', exact: true }).check()
    await page.screenshot({ path: 'test-results/thread-question-interactive.png' })
    console.log('Question geometry', await page.evaluate(() => Object.fromEntries(['.thread-timeline', '.thread-request-question', '.thread-request-question fieldset:not([hidden])', '.thread-request-question footer'].map(selector => {
      const element = document.querySelector(selector)!, rect = element.getBoundingClientRect()
      return [selector, { top: rect.top, bottom: rect.bottom, height: rect.height, scroll: element.scrollHeight }]
    }))))
    // The status line has its own Answer button, which only brings the card into view: the card's buttons are meant.
    await expect(page.getByRole('region', { name: 'Claude needs your input' }).getByRole('button', { name: 'Answer', exact: true })).toBeInViewport()
    await expect(page.getByRole('region', { name: 'Claude needs your input' }).getByRole('button', { name: 'Decline', exact: true })).toBeInViewport()
    const questionLayout = await page.locator('.thread-request-question').evaluate(card => ({
      bodyBottom: card.querySelector('.thread-question-body')!.getBoundingClientRect().bottom,
      footerTop: card.querySelector('footer')!.getBoundingClientRect().top,
      bodyOverflow: getComputedStyle(card.querySelector('.thread-question-body')!).overflowY
    }))
    expect(questionLayout.bodyBottom).toBeLessThanOrEqual(questionLayout.footerTop + 1)
    expect(questionLayout.bodyOverflow).toBe('auto')
    await page.screenshot({ path: 'test-results/thread-question-interactive.png' })
    await page.getByRole('region', { name: 'Claude needs your input' }).getByRole('button', { name: 'Answer', exact: true }).click()
    await expect.poll(() => app.evaluate(() => (globalThis as Record<string, unknown>).lastThreadAnswer)).toEqual({ answers: { rollout: ['Staged'], validation: ['Pilot'] } })
    await expect(page.getByText('Answer sent to agent')).toBeVisible()
    await page.screenshot({ path: 'test-results/thread-question-answered.png' })
    await page.evaluate(() => window.oxe.thread!.send('e2e-thread', 'Structured question fixture'))
    await page.getByRole('region', { name: 'Claude needs your input' }).getByRole('button', { name: 'Decline', exact: true }).click()
    await expect(page.getByText('Declined by you')).toBeVisible()
    await page.screenshot({ path: 'test-results/thread-question-declined.png' })
    await page.evaluate(() => window.oxe.thread!.send('e2e-thread', 'Lost approval fixture'))
    await expect(page.getByText(/Connection closed; response not confirmed/)).toBeVisible()
    const savedApproval = page.locator('.thread-request-history')
    await savedApproval.locator('summary').click()
    await expect(savedApproval.getByText(/No permission was inferred or resent/)).toBeVisible()
    await expect(savedApproval.locator('button, input')).toHaveCount(0)
    expect(await savedApproval.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
    await page.screenshot({ path: 'test-results/thread-lost-approval.png' })
    await app.evaluate(() => (globalThis as unknown as Record<string, (missing: boolean) => void>).missingInputFixture(true))
    await expect(page.getByRole('button', { name: 'Refresh request', exact: true })).toBeVisible()
    await app.evaluate(() => (globalThis as unknown as Record<string, (missing: boolean) => void>).missingInputFixture(false))
    const requestDock = page.getByRole('region', { name: 'Pending agent requests' })
    await expect(requestDock.getByText('Allow this memory update?')).toBeVisible()
    await page.locator('button[aria-controls="thread-pending-requests-e2e-thread"][aria-expanded="true"]').click()
    await expect(requestDock).toHaveCount(0)
    await page.keyboard.press('Alt+Shift+j')
    await expect(requestDock.locator('section[tabindex="-1"]').first()).toBeFocused()
    await timeline.evaluate(element => { element.scrollTop = 0 })
    // An MCP request with nothing to fill in is a yes or no, with the words of an approval.
    await expect(requestDock.getByRole('button', { name: 'Approve', exact: true })).toBeInViewport()
    await requestDock.getByRole('button', { name: 'Approve', exact: true }).click()
    await expect.poll(() => app.evaluate(() => (globalThis as Record<string, unknown>).lastThreadAnswer)).toEqual({ decision: 'accept', content: {} })
    await expect(requestDock).toHaveCount(0)
    await page.evaluate(() => window.oxe.thread!.send('e2e-thread', 'Historical questions fixture'))
    const historicalQuestions = page.getByRole('complementary', { name: 'Recovered questions' })
    await expect(historicalQuestions).toBeVisible()
    await expect(historicalQuestions).toContainText('Answer not confirmed')
    await expect(historicalQuestions).toContainText('Additional context?')
    await expect(historicalQuestions.getByRole('listitem')).toHaveCount(2)
    await expect(historicalQuestions.locator('button, input')).toHaveCount(0)
    expect(await historicalQuestions.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
    await page.screenshot({ path: 'test-results/thread-historical-questions.png' })
    await page.evaluate(() => window.oxe.thread!.send('e2e-thread', 'Prose choices fixture'))
    const suggestions = page.getByLabel('Suggested replies')
    await expect(suggestions.getByRole('button', { name: 'A (Recomendado)' })).toBeVisible()
    await suggestions.getByRole('button', { name: 'A (Recomendado)' }).click()
    await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toHaveValue('A')
    await page.getByTestId('open-archived-dialog-btn').click()
    const archivedDialog = page.getByRole('dialog', { name: /Archived|Arquivadas/i })
    await expect(archivedDialog.getByRole('button', { name: 'Restore Archived agent work' })).toBeVisible()
    await page.screenshot({ path: 'test-results/thread-archived-sessions.png' })
    await archivedDialog.getByRole('button', { name: 'Restore Archived agent work' }).click()
    await expect(page.locator('.thread-heading h1')).toHaveText('Archived agent work')
    await expect(page.getByTestId('open-archived-dialog-btn')).toHaveCount(0)
    if (process.env.OXESPACE_VISUAL_AUDIT_OUTPUT) {
      await page.setViewportSize({ width: 900, height: 600 })
      await page.getByRole('button', { name: 'Actions for repo', exact: true }).click()
      await page.getByRole('menuitem', { name: 'Project settings' }).click()
      await expect(page.getByRole('dialog')).toBeVisible()
      await page.screenshot({ path: 'test-results/thread-project-settings-audit.png' })
      for (let index = 0; index < 15; index++) {
        await page.keyboard.press('Tab')
        expect(await page.evaluate(() => Boolean(document.activeElement?.closest('[role="dialog"]')))).toBe(true)
      }
      await page.keyboard.press('Escape')
      await expect(page.getByRole('dialog')).toHaveCount(0)
      await expect(page.getByRole('button', { name: 'Actions for repo', exact: true })).toBeFocused()
    }
  } finally {
    await app.close()
    await new Promise<void>(resolve => previewServer.close(() => resolve()))
  }
})
