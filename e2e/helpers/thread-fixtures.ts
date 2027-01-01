import { modeButton } from './modes'
import { expect, type ElectronApplication, type Page } from '@playwright/test'

/**
 * Named Thread states for visual tests. The events mirror the shapes already used by
 * e2e/thread-view.spec.ts so the renderer exercises its real code paths; only the main
 * process IPC is replaced. Timestamps are fixed so screenshots do not drift.
 */
export type ThreadStateName =
  | 'empty'
  | 'conversation'
  | 'approval'
  | 'question'
  | 'usage-failure'
  | 'auth-failure'
  | 'running'
  | 'workbench'
  | 'long-command'
  | 'anatomy'

export type ExtendedThreadStateName = ThreadStateName | 'approval-sql'

interface ThreadStateDefinition {
  status: string
  title: string
  provider?: 'claude' | 'codex'
  extra?: Record<string, unknown>
  /** The snapshot's turns and, per turn, the files it left pending (the working-set bar reads them). */
  turns?: Array<{ id: string; sequence: number; status: string }>
  turnFiles?: Record<string, Array<{ path: string; state: string; preExists: boolean; postExists: boolean; additions?: number; deletions?: number }>>
  /** The events, or a function of the fixture root for states that name paths under it. */
  events: unknown[] | ((ctx: { root: string }) => unknown[])
}

const NOW = Date.UTC(2026, 9, 14, 12, 0, 0)
const done = { type: 'completed', status: 'completed' }
const user = (id: string, text: string) => ({ type: 'message', id, role: 'user', text })
const answer = (id: string, text: string) => ({ type: 'message', id, role: 'assistant', text })

/**
 * Irreversible SQL database write fixture (#approve-sql, #task-approval, #queue).
 * Kept outside THREAD_STATES keys so visual snapshot loops over Object.keys(THREAD_STATES) stay aligned.
 */
export const THREAD_SQL_APPROVAL_STATE: ThreadStateDefinition = {
  status: 'approval',
  title: 'Settle overdue staging invoices',
  provider: 'codex',
  events: () => [
    user('u1', 'Settle overdue invoices in billing-staging before running reconciliation.'),
    {
      type: 'request',
      id: 'approval-sql-1',
      request: {
        id: 'approval-sql-1',
        nativeId: 'sql-1',
        nativeMethod: 'item/commandExecution/requestApproval',
        kind: 'approval',
        title: 'Update 1,284 invoices on billing-staging',
        detail: "UPDATE invoices SET status = 'settled', settled_at = NOW() WHERE due_date < '2026-10-01' AND status = 'pending';",
        command: "UPDATE invoices\nSET status = 'settled', settled_at = NOW()\nWHERE due_date < '2026-10-01' AND status = 'pending';",
        cwd: 'C:\\work\\repo',
        reason: 'Settle the 1,284 overdue staging invoices before running the reconciliation suite.',
        generation: 1,
        createdAt: NOW,
        state: 'pending',
        availableDecisions: ['accept', 'decline'],
        impact: {
          why: 'Settle the 1,284 overdue staging invoices before running the reconciliation suite.',
          where: 'billing-staging',
          whereSub: 'PostgreSQL 16 · staging',
          affects: { count: 1284, unit: 'rows' },
          reversible: false,
          risk: 'critical',
          kind: 'db',
          text: "UPDATE invoices\nSET status = 'settled', settled_at = NOW()\nWHERE due_date < '2026-10-01' AND status = 'pending';",
          lang: 'sql'
        },
        alwaysAllow: {
          offered: false,
          reasonKind: 'destructive'
        }
      }
    }
  ]
}

export const THREAD_STATES: Record<ThreadStateName, ThreadStateDefinition> = {
  empty: { status: 'idle', title: 'New conversation', events: () => [] },
  conversation: {
    status: 'idle',
    title: 'Authentication flow',
    events: () => [
      user('u1', 'How should sessions be stored?'),
      { type: 'tool', id: 't1', name: 'Read', state: 'completed', detail: 'README.md' },
      answer('a1', '**Use an HttpOnly cookie.**\n\nThe session stays outside client scripts.\n\n- Verify the callback before creating the session.\n- Rotate the identifier on sign-in.\n\n```ts\nres.cookie("sid", id, { httpOnly: true, sameSite: "lax" })\n```'),
      done
    ]
  },
  approval: {
    status: 'approval',
    title: 'Update the Thread guide',
    // A fixed cwd: the real temp root is random and would change every run.
    events: () => [
      user('u1', 'Update the Thread guide'),
      { type: 'request', id: 'approval-1', request: {
        id: 'approval-1', nativeId: '1', nativeMethod: 'item/commandExecution/requestApproval', kind: 'approval',
        title: 'Approve command', detail: 'npm run typecheck', command: 'npm run typecheck', cwd: 'C:\\work\\repo',
        reason: 'Verify the change compiles', generation: 1, createdAt: NOW, state: 'pending',
        availableDecisions: ['accept', 'decline'],
        impact: {
          why: 'Verify the change compiles before updating the Thread guide.',
          where: 'repo',
          whereSub: 'main',
          affects: { count: 1, unit: 'resources' },
          reversible: true,
          undoHow: 'checkpoint',
          risk: 'low',
          kind: 'command',
          text: 'npm run typecheck',
          lang: 'shell'
        },
        alwaysAllow: {
          offered: true,
          rule: { provider: 'claude', text: 'Bash(npm run typecheck)', scope: 'project' },
          runsProjectCode: true,
          definedIn: 'package.json'
        }
      } }
    ]
  },
  question: {
    status: 'approval',
    title: 'Rollout plan',
    events: () => [
      user('u1', 'Plan the rollout'),
      { type: 'request', id: 'native-choice', request: {
        id: 'native-choice', nativeId: 'native-choice', nativeMethod: 'can_use_tool:AskUserQuestion', kind: 'question',
        title: 'Claude needs your input', generation: 1, createdAt: NOW, state: 'pending',
        questions: [
          { id: 'rollout', question: 'Which rollout?', options: [{ label: 'Staged' }, { label: 'Immediate' }] },
          { id: 'validation', question: 'Which validation?', options: [{ label: 'Pilot' }, { label: 'Full rollout' }] }
        ]
      } }
    ]
  },
  'usage-failure': {
    status: 'failed',
    title: 'Usage limit reached',
    provider: 'codex',
    extra: { lastTurnStatus: 'failed' },
    events: () => [
      user('u1', 'Keep going'),
      { type: 'completed', status: 'failed', errorCode: 'usage', failure: {
        id: 'quota-failure', occurredAt: NOW, code: 'usage',
        message: 'The provider reported an exhausted usage allowance.', providerCode: 'usageLimitExceeded',
        detail: 'You have hit the session usage limit. Retry when your allowance resets.',
        usage: { checkedAt: NOW, windows: [
          { label: 'Codex · Session · 5 hours', usedPercent: 100, resetsAt: NOW + 3_600_000 },
          { label: 'Codex · Weekly', usedPercent: 60, resetsAt: NOW + 86_400_000 }
        ] }
      } }
    ]
  },
  'auth-failure': {
    provider: 'codex',
    status: 'failed',
    title: 'Sign-in required',
    extra: { lastTurnStatus: 'failed' },
    events: () => [user('u1', 'Hello'), { type: 'completed', status: 'failed', errorCode: 'authentication' }]
  },
  running: {
    provider: 'codex',
    status: 'running',
    title: 'Checking project files',
    extra: { connection: { state: 'connected', attempt: 0, changedAt: NOW, lastNativeSignalAt: NOW } },
    events: () => [
      user('u1', 'Audit the project'),
      { type: 'activity', id: 'reasoning', phase: 'reasoning', at: NOW, summary: 'Checking project files.' },
      answer('a1', 'Reading the configuration and the entry points first.')
    ]
  },
  workbench: {
    status: 'idle',
    title: 'Improve the Thread workbench',
    provider: 'codex',
    events: () => [
      user('u1', 'Show the files updated in this conversation.'),
      { type: 'tool', id: 'cmd', name: 'commandExecution', state: 'completed', detail: 'npm run typecheck', output: 'TypeScript checks passed', exitCode: 0 },
      { type: 'plan', id: 'plan', steps: [
        { label: 'Preserve file changes', status: 'completed' },
        { label: 'Integrate review alongside the conversation', status: 'completed' }
      ] },
      ...['src/App.tsx', 'src/components/Threads/ThreadWorkbench.tsx'].map((path, index) => ({
        type: 'tool', id: `file-${index}`, name: 'fileChange', state: 'completed', detail: path,
        files: [{ path, kind: index ? 'add' : 'update', state: 'completed', source: 'native-patch', artifactId: `artifact-${index}`, additions: 3, deletions: 1 }]
      })),
      answer('a1', 'File changes stay visible next to your messages.\n\n- Review each file without leaving the conversation.\n- Compare session changes with the project.'),
      done
    ]
  },
  /**
   * BRD-25 (OXE-167, OXE-172): one conversation with the AG-11 situations the chat-anatomy scene measures: a finished
   * thought (1.2), a run of reads and searches (2.1), edits with their files (2.3, 6.1), a command that passed (2.4b) and
   * one that failed with its output (2.4c), a ts block (3.2), a table with numbers (3.3), the four alerts (3.4), a plan
   * (5.1), a compaction and a failed turn (6.2). Left out of the visual loops (no baseline is shot for it).
   */
  anatomy: {
    status: 'failed',
    title: 'Harden the session cookie',
    extra: { lastTurnStatus: 'failed' },
    turns: [{ id: 'anatomy-t1', sequence: 1, status: 'completed' }, { id: 'anatomy-t2', sequence: 2, status: 'failed' }],
    turnFiles: { 'anatomy-t2': ['src/auth/callback.ts', 'src/auth/session.ts', 'tests/auth.test.ts'].map((path, index) => ({ path, state: 'pending', preExists: index < 2, postExists: true, additions: 6 + index, deletions: index ? 0 : 2 })) },
    events: [
      user('u0', 'Where is the session cookie set?'),
      answer('anatomy-a0', 'In the auth callback, src/auth/callback.ts.'),
      { type: 'completed', status: 'completed' },
      user('u1', 'Find where the session cookie is set and harden it.'),
      { type: 'reasoning', id: 'anatomy-reasoning', text: 'The cookie is set in the auth callback. Read the session helpers before changing it.', startedAt: NOW - 60_000, completedAt: NOW - 48_000 },
      ...([['Read', 'README.md'], ['Grep', 'res.cookie'], ['Glob', 'src/auth/**/*.ts'], ['Read', 'src/auth/callback.ts'], ['Read', 'src/auth/session.ts']] as const).map(([name, detail], index) => ({
        type: 'tool', id: `anatomy-explore-${index}`, name, state: 'completed', detail, startedAt: NOW - 47_000 + index * 1_000, completedAt: NOW - 46_500 + index * 1_000
      })),
      { type: 'plan', id: 'anatomy-plan', steps: [
        { label: 'Set HttpOnly and SameSite on the session cookie', status: 'completed' },
        { label: 'Rotate the session id on sign-in', status: 'completed' },
        { label: 'Run the auth tests', status: 'inProgress' }
      ] },
      ...['src/auth/callback.ts', 'src/auth/session.ts', 'tests/auth.test.ts'].map((path, index) => ({
        type: 'tool', id: `anatomy-file-${index}`, name: 'fileChange', state: 'completed', detail: path,
        files: [{ path, kind: index === 2 ? 'add' : 'update', state: 'completed', source: 'native-patch', artifactId: `anatomy-artifact-${index}`, additions: 6 + index, deletions: index ? 0 : 2 }]
      })),
      { type: 'tool', id: 'anatomy-run-ok', name: 'Bash', state: 'completed', detail: 'npm run typecheck', output: 'TypeScript checks passed', exitCode: 0, startedAt: NOW - 30_000, completedAt: NOW - 22_000 },
      { type: 'tool', id: 'anatomy-run-failed', name: 'Bash', state: 'failed', detail: 'npm test -- auth', output: 'FAIL tests/auth.test.ts\n  rotates the session id on sign-in\n    expected a new id, received the old one\nTests: 1 failed, 11 passed, 12 total', exitCode: 1, startedAt: NOW - 20_000, completedAt: NOW - 12_000 },
      answer('anatomy-a1', [
        'The cookie is now **HttpOnly** and **SameSite=Lax**, and sign-in rotates its id.',
        '',
        '```ts\nres.cookie("sid", rotate(id), { httpOnly: true, sameSite: "lax", secure: true })\n```',
        '',
        '| File | Added | Removed |',
        '| --- | ---: | ---: |',
        '| src/auth/callback.ts | 6 | 2 |',
        '| src/auth/session.ts | 7 | 0 |',
        '| tests/auth.test.ts | 8 | 0 |',
        '',
        '> [!NOTE]\n> The cookie keeps its name, so open sessions survive the deploy.',
        '',
        '> [!IMPORTANT]\n> Secure needs HTTPS; local runs use the dev proxy.',
        '',
        '> [!WARNING]\n> One auth test still fails: the rotation keeps the old id.',
        '',
        '> [!CAUTION]\n> Do not ship until the rotation test passes.'
      ].join('\n')),
      done,
      user('u2', 'Compact the context and fix the failing test.'),
      { type: 'tool', id: 'anatomy-compaction', name: 'contextCompaction', state: 'completed', detail: 'Context compacted' },
      { type: 'completed', status: 'failed', error: 'The provider stopped the turn before it finished.' }
    ]
  },
  'long-command': {
    provider: 'codex',
    status: 'idle',
    title: 'Inspect project history',
    events: () => [
      user('u1', 'Long command fixture'),
      { type: 'tool', id: 'long', name: 'Bash', state: 'unknown',
        detail: JSON.stringify({ command: `git log ${'very-long-path/'.repeat(95)}`, description: 'Inspect project history' }, null, 2) },
      done
    ]
  }
}

/**
 * Replaces the Thread IPC in the main process with a snapshot-backed fake. Call before
 * the workspace is opened, then `openThreadWithState` once the workspace exists.
 */
export async function installThreadFixtures(app: ElectronApplication, root: string, comparison?: string): Promise<void> {
  // A packaged firstWindow can precede service registration. Never replace
  // thread:list while main is still about to install its real handler.
  if (process.env.OXESPACE_PACKAGED_EXECUTABLE) {
    const page = await app.firstWindow()
    await page.waitForFunction(() => typeof window.oxe?.app?.startupFailure === 'function')
    expect(await page.evaluate(() => window.oxe.app.startupFailure!())).toBeNull()
  }
  await app.evaluate(({ ipcMain, BrowserWindow }, { fixtureRoot, now, comparison }) => {
    const g = globalThis as Record<string, unknown>
    let snapshot: Record<string, unknown> | null = null
    const changed = () => {
      for (const w of BrowserWindow.getAllWindows()) {
        w.webContents.send('thread:changed', { threadId: 'e2e-thread' })
        w.webContents.send('thread:tool-tabs-changed', { threadId: 'e2e-thread' })
      }
    }
    g.applyThreadState = (state: { status: string; title: string; provider?: string; extra?: Record<string, unknown>; events: unknown[]; turns?: unknown[]; deliveries?: Record<string, unknown>; turnFiles?: Record<string, unknown[]> }) => {
      const thread = snapshot!.thread as Record<string, unknown>
      // This update is newer than the parallel chat created at now + 1. A cold open
      // must select the conversation whose events the fixture serves on thread:read.
      Object.assign(thread, { updatedAt: now + 2, status: state.status, title: state.title, ...(state.provider ? { provider: state.provider } : {}), ...(state.extra ?? {}) })
      snapshot!.events = state.events
      ;(snapshot as Record<string, unknown>).turns = state.turns
      ;(snapshot as Record<string, unknown>).deliveries = state.deliveries
      g.e2eTurnFiles = state.turnFiles ?? {}
      changed()
    }
    for (const channel of ['commands', 'list', 'read', 'create', 'send', 'pin', 'projects', 'models', 'configure', 'command', 'artifact', 'project-diff', 'observe', 'respond', 'respond-pending', 'turn-files', 'turns-files', 'timeline', 'tool-tabs', 'background', 'pending-requests-all']) {
      ipcMain.removeHandler(`thread:${channel}`)
    }
    ipcMain.handle('thread:turn-files', (_event, _threadId: string, turnId: string) => (g.e2eTurnFiles as Record<string, unknown[]> | undefined)?.[turnId] ?? [])
    ipcMain.handle('thread:turns-files', (_event, _threadId: string, turnIds: string[]) => {
      const map = (g.e2eTurnFiles as Record<string, unknown[]> | undefined) ?? {}
      return Object.fromEntries(turnIds.map(id => [id, map[id] ?? []]))
    })
    ipcMain.handle('thread:create', (_event, input) => {
      snapshot = { thread: { id: 'e2e-thread', workspaceId: g.e2eWorkspaceId, projectId: 'e2e-project', rootPath: fixtureRoot, provider: input.provider, nativeSessionId: null, title: 'New conversation', pinned: false, status: 'idle', createdAt: now, updatedAt: now }, events: [] }
      changed()
      // The parallel chat is new to the window: a change for a conversation it does not list makes it read the list again.
      for (const w of BrowserWindow.getAllWindows()) w.webContents.send('thread:changed', { threadId: 'e2e-thread-chat' })
      return snapshot
    })
    // OXC-5 (OXE-170): the conversation has one parallel chat, so the sidebar draws a one-line child row under it (the
    // brand scene measures BRD-02.row1.height on it). It shares the session's project and folder and never owns a worktree.
    const parallelChat = () => {
      const parent = snapshot!.thread as Record<string, unknown>
      return { id: 'e2e-thread-chat', parentThreadId: parent.id, workspaceId: parent.workspaceId, projectId: parent.projectId, rootPath: parent.rootPath, provider: 'codex', nativeSessionId: null, title: 'Try another approach', pinned: false, status: 'idle', createdAt: now + 1, updatedAt: now + 1 }
    }
    // OXE-552: a spec may list more conversations beside the fixture's (the brand scene's row variants).
    ipcMain.handle('thread:list', () => snapshot ? [snapshot.thread, parallelChat(), ...((g.e2eExtraThreads as unknown[] | undefined) ?? [])] : [])
    ipcMain.handle('thread:read', (_event, id) => comparison && snapshot && id === 'e2e-thread-chat' ? {
      thread: parallelChat(),
      events: [
        { type: 'message', id: 'p0-q', role: 'user', text: 'Where does the session live?' },
        { type: 'message', id: 'p0-a', role: 'assistant', text: 'Session data stays on the server.', phase: 'final' },
        { type: 'completed', status: 'completed' },
        { type: 'message', id: 'p1', role: 'user', text: 'How should sessions be stored?' },
        { type: 'message', id: 'p2', role: 'assistant', text: 'internal step', phase: 'intermediate' },
        { type: 'message', id: 'p3', role: 'assistant', text: comparison, phase: 'final' },
        { type: 'completed', status: 'completed' },
        { type: 'message', id: 'p4', role: 'user', text: 'Retry' },
        { type: 'message', id: 'p5', role: 'assistant', text: 'Incomplete answer' },
        { type: 'completed', status: 'interrupted' }
      ]
    } : snapshot)
    const sent: string[] = []
    g.e2eThreadSends = sent
    ipcMain.handle('thread:send', (_event, _threadId: string, text: string) => { sent.push(text) })
    ipcMain.handle('thread:pin', () => {})
    ipcMain.handle('thread:observe', () => {})
    ipcMain.handle('thread:respond', () => {})
    ipcMain.handle('thread:respond-pending', () => ({ ok: true }))
    ipcMain.handle('thread:configure', (_event, _id, configuration, revision) => { Object.assign(snapshot!.thread as object, configuration, { configurationRevision: revision + 1 }); changed(); return snapshot })
    ipcMain.handle('thread:command', () => ({ kind: 'none' }))
    ipcMain.handle('thread:commands', () => ({ commands: [] }))
    ipcMain.handle('thread:artifact', () => null)
    ipcMain.handle('thread:project-diff', () => ({ files: [], base: 'HEAD', includeUncommitted: true, compiledAt: now }))
    ipcMain.handle('thread:models', () => ({ defaultModel: 'native-model', models: [{ id: 'native-model', label: 'Native model', description: 'Native catalog model', efforts: ['low', 'high'], defaultEffort: 'low' }] }))
    ipcMain.handle('thread:background', () => [])
    ipcMain.handle('thread:pending-requests-all', () => {
      if (!snapshot) return []
      const thread = snapshot.thread as Record<string, unknown>
      const events = (snapshot.events as Array<Record<string, unknown>>) ?? []
      return events
        .filter(ev => ev.type === 'request' && (ev.request as Record<string, unknown>)?.state === 'pending')
        .map(ev => {
          const req = ev.request as Record<string, unknown>
          return {
            threadId: thread.id,
            workspaceId: thread.workspaceId ?? '',
            threadTitle: thread.title ?? 'Conversation',
            requestId: req.id,
            kind: req.kind,
            title: req.title,
            createdAt: req.createdAt ?? now,
            generation: req.generation ?? 1,
            ...(typeof req.command === 'string' && req.command ? { command: req.command } : {}),
            ...(req.impact ? { impact: req.impact } : {}),
            ...(req.policy ? { policy: req.policy } : {})
          }
        })
    })
    ipcMain.handle('thread:tool-tabs', () => {
      const tabs: Array<{ tab: string; count: number | null }> = [{ tab: 'conversation', count: null }]
      const events = (snapshot?.events as Array<Record<string, unknown>> | undefined) ?? []
      const cmdCount = events.filter(ev => ev.type === 'tool' && (ev.name === 'commandExecution' || ev.name === 'Bash')).length
      const fileCount = events.filter(ev => ev.type === 'tool' && ev.name === 'fileChange').length
      if (cmdCount > 0) tabs.push({ tab: 'terminal', count: cmdCount })
      if (fileCount > 0) tabs.push({ tab: 'changes', count: fileCount })
      return tabs
    })
    for (const name of ['github:get-pull-request-status', 'agent-credits:get', 'copilot:credits', 'git:get-status', 'approvals:preview', 'approvals:always-allow']) {
      ipcMain.removeHandler(name)
    }
    ipcMain.handle('github:get-pull-request-status', () => null)
    ipcMain.handle('copilot:credits', () => ({ installed: false, credits: null, plan: null, error: null }))
    ipcMain.handle('agent-credits:get', (_event, input: { provider: string }) => ({ provider: input.provider, available: true, installed: true, planLabel: 'Pro', source: 'oauth', observedAtMs: now, error: null, windows: [] }))
    ipcMain.handle('git:get-status', () => ({ branch: 'main', ahead: 0, behind: 0, checkedAt: now, files: [] }))
    ipcMain.handle('approvals:preview', () => ({
      status: 'ok',
      count: 1284,
      sample: {
        cols: ['invoice_id', 'customer', 'status', 'settled_at'],
        rows: [
          ['INV-1042', 'Acme Studio', { old: 'pending', new: 'settled' }, { old: null, new: '2026-10-14T12:00:00Z' }],
          ['INV-1048', 'Northwind Labs', { old: 'pending', new: 'settled' }, { old: null, new: '2026-10-14T12:00:00Z' }],
          ['INV-1051', 'Solaria Cloud', { old: 'pending', new: 'settled' }, { old: null, new: '2026-10-14T12:00:00Z' }]
        ]
      }
    }))
    ipcMain.handle('approvals:always-allow', () => ({ ok: true, rule: { provider: 'claude', text: 'Bash(npm run typecheck)', scope: 'project' } }))
  }, { fixtureRoot: root, now: NOW - 5 * 60_000, comparison })
}

/** Registers the project so Thread lists it, after the workspace has been created. */
export async function registerThreadProject(app: ElectronApplication, page: Page, root: string): Promise<void> {
  const workspace = await page.evaluate(async () => (await window.oxe.workspace.list())[0])
  await app.evaluate((_context, workspaceId) => { (globalThis as Record<string, unknown>).e2eWorkspaceId = workspaceId }, workspace.id)
  await app.evaluate(({ ipcMain }, { workspaceId, rootPath }) => {
    ipcMain.removeHandler('thread:projects')
    ipcMain.handle('thread:projects', () => ({ projects: [{ projectId: 'e2e-project', displayName: 'repo', identityLabel: rootPath, contexts: [{ workspaceId, rootPath, label: 'repo' }] }], unavailable: [] }))
  }, { workspaceId: workspace.id, rootPath: root })
}

/** Opens Thread mode, starts the fake thread on the new conversation screen (OXC-3: its first message creates it) and applies a named state. */
export async function openThreadWithState(app: ElectronApplication, page: Page, root: string, state: ExtendedThreadStateName): Promise<void> {
  await modeButton(page, 'thread').click()
  const language = await page.locator('html').getAttribute('lang')
  await page.getByRole('button', { name: language === 'pt-BR' ? 'Nova conversa em repo' : 'New conversation in repo' }).click()
  await sendOpeningMessage(app, page)
  await page.locator('.thread-timeline').waitFor()
  await setThreadState(app, root, state)
}

/** Creates the conversation from the open new conversation screen, by sending its first message. */
export async function sendOpeningMessage(app: ElectronApplication, page: Page): Promise<void> {
  // The new conversation is a screen in place (OXC-3): nothing exists until its first message is sent.
  await page.locator('[data-ui="new-conversation-title"]').waitFor()
  // The opening message is sent for real to the fixture's thread:send, which records it; a send that never arrives fails
  // here. A spec that installs its own thread:send does so after this returns.
  const recordedSends = () => app.evaluate(() => [...((globalThis as Record<string, unknown>).e2eThreadSends as string[])])
  const sentBefore = await recordedSends()
  const message = page.locator('[data-ui="composer"] textarea')
  await message.fill('Start')
  await message.press('Enter')
  await expect.poll(recordedSends, { message: 'the opening message reaches thread:send', timeout: 10_000 }).toEqual([...sentBefore, 'Start'])
}

export async function setThreadState(app: ElectronApplication, root: string, state: ExtendedThreadStateName): Promise<void> {
  const definition = state === 'approval-sql' ? THREAD_SQL_APPROVAL_STATE : THREAD_STATES[state]
  await app.evaluate((_context, payload) => {
    ;(globalThis as unknown as Record<string, (s: unknown) => void>).applyThreadState(payload)
  }, { status: definition.status, title: definition.title, provider: definition.provider, extra: definition.extra, turns: definition.turns, turnFiles: definition.turnFiles, events: typeof definition.events === 'function' ? definition.events({ root }) : definition.events })
  // thread:changed is applied on a 100 ms timer and then the snapshot is read: the opening of an empty conversation is
  // what the brand scene chat-new-session measures (BRD-05), so this returns once it is on screen and fails if it never is.
  if (state === 'empty') for (const window of app.windows()) await window.getByTestId('thread-empty').waitFor({ timeout: 5_000 })
}

export const publishBuildFailure = (app: ElectronApplication, done: boolean) => app.evaluate((_context, payload) => {
  ;(globalThis as unknown as Record<string, (s: unknown) => void>).applyThreadState(payload)
}, {
  status: done ? 'idle' : 'running', title: 'Timeline', provider: 'codex',
  events: [
    { type: 'message', id: 'ask-build', role: 'user', text: 'Check the build' },
    { type: 'tool', id: 'build-error', name: 'commandExecution', state: 'failed', exitCode: 1,
      detail: 'npm run build', output: 'Fixture build failed', startedAt: NOW - 2000, completedAt: NOW - 1000 },
    ...(done ? [{ type: 'message', role: 'assistant', id: 'report', text: 'Build needs a correction.' },
      { type: 'completed', status: 'completed' }] : [])
  ]
})
