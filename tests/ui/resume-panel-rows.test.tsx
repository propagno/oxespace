import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ConversationThread, ThreadSnapshot } from '../../shared/types/thread'
import type { DelegationTask } from '../../shared/types/delegation'
import type { SessionSummary } from '../../shared/types/session'
import ThreadCommandDialog from '../../src/components/Threads/ThreadCommandDialog'
import { useThreadStore } from '../../src/store/thread.store'
import { changeLanguage } from '../../src/i18n'

/**
 * OXE-578 · /resume draws its native and delegated sessions as the saved conversations are (OXE-533): left-aligned
 * sidebar rows, the provider icon and the title on line 1 with the age on the right, the meta and the session ID on
 * line 2. Before, they were ghost Buttons whose fixed height, centring and nowrap clipped lines 2 and 3 under the next
 * row. The command panels' rows (/delegations, rows that are commands) are list rows too, their height following the text.
 */
const NOW = Date.now()
const DAY = 24 * 60 * 60_000
const SESSION_ID = '0f9c2b7e-4d1a-4c3b-9e8f-1a2b3c4d5e6f'
const read = (rel: string): string => readFileSync(join(process.cwd(), rel), 'utf8')

const current = {
  id: 't-current', workspaceId: 'ws', projectId: 'p', rootPath: '/repos/shop-api', provider: 'claude', title: 'Current conversation', pinned: false,
  status: 'idle', lastTurnStatus: 'completed', nativeSessionId: 'native-current', createdAt: NOW - DAY, updatedAt: NOW
} as ConversationThread

const session = (overrides: Partial<SessionSummary> = {}): SessionSummary => ({
  sessionId: SESSION_ID, provider: 'claude', modelId: 'claude-opus-4-1', requestCount: 7, lastUpdatedMs: NOW - 39 * DAY, sessionStartedAtMs: NOW - 40 * DAY,
  totalTokens: 0, estimatedCostUsd: 0, filePath: null, isFork: false, parentSessionId: null, firstMessagePreview: 'Harden the session cookie', ...overrides
}) as SessionSummary

const task = (overrides: Partial<DelegationTask> = {}): DelegationTask => ({
  id: 'task-1', workspaceId: 'ws', objective: 'Split the billing service', branch: 'oxe/billing-split', state: 'completed', agentProfileId: 'claude-default',
  destinationThreadId: 't-dest', createdAt: NOW - 3 * DAY, updatedAt: NOW - 2 * DAY,
  nativeSession: { provider: 'claude', nativeSessionId: '7a6b5c4d-3e2f-4a1b-8c9d-0e1f2a3b4c5d', canonicalRoot: '/repos/shop-api', generation: 1, observedAt: NOW }, ...overrides
}) as DelegationTask

function renderResume({ sessions = [], tasks = [], runCommand = vi.fn(async () => {}) }: { sessions?: SessionSummary[]; tasks?: DelegationTask[]; runCommand?: (text: string) => Promise<void> } = {}) {
  useThreadStore.setState({ threads: [current] } as never)
  render(<ThreadCommandDialog panel={{ kind: 'panel', surface: 'sessions', title: 'Resume', resume: { tasks, nativeSessions: sessions, nativeLoading: false } }}
    snapshot={{ thread: current, events: [] } as unknown as ThreadSnapshot} pending={false} error="" onClose={vi.fn()} onError={vi.fn()}
    action={async run => { await run() }} runCommand={runCommand} onDelegations={vi.fn()} />)
  return runCommand
}

afterEach(async () => { cleanup(); await changeLanguage('en') })

describe('OXE-578 · /resume native and delegated sessions are list rows', () => {
  it('draws native and delegated sessions as list rows with title, meta and foot', () => {
    const runCommand = vi.fn(async () => {})
    renderResume({ sessions: [session()], tasks: [task()], runCommand })
    const native = document.querySelector<HTMLElement>('[data-ui="resume-native-list"] [data-resume-kind="native"]')!
    expect(native).not.toBeNull()
    expect(native.getAttribute('role')).toBe('listitem')
    // The sidebar row, never the centred Button layout: no button holds the title, the row is a SidebarRow.
    const row = native.querySelector<HTMLElement>('[data-ui="sidebar-row"]')!
    expect(row.getAttribute('role')).toBe('button')
    expect(row.getAttribute('data-lines')).toBe('2')
    expect(native.querySelector('button')).toBeNull()
    expect(native.querySelector('[data-ui="row-title"]')?.textContent).toBe('Harden the session cookie')
    expect(native.querySelector('.agent-provider-icon[data-provider="claude"]')).not.toBeNull()
    // The age on the right of line 1, as the saved rows say it; the full date in its tooltip.
    expect(native.querySelector('small')?.textContent).toBe('39d')
    expect(native.querySelector('small')?.getAttribute('title')).toMatch(/^Updated /)
    // Line 2: model, requests and start, then the session ID, all rendered.
    const meta = native.querySelector('[data-ui="row-meta"]')!
    expect(meta.textContent).toContain('claude-opus-4-1')
    expect(meta.textContent).toContain('7 requests')
    expect(meta.textContent).toMatch(/Started /)
    expect(meta.querySelector('[data-ui="session-id"]')?.textContent).toBe(SESSION_ID)
    fireEvent.click(row)
    expect(runCommand).toHaveBeenCalledWith(`/resume ${SESSION_ID}`)

    const delegated = document.querySelector<HTMLElement>('[data-ui="resume-delegated-list"] [data-resume-kind="delegated"]')!
    expect(delegated.querySelector('button')).toBeNull()
    expect(delegated.querySelector('[data-ui="row-title"]')?.textContent).toBe('Split the billing service')
    expect(delegated.querySelector('small')?.textContent).toBe('2d')
    expect(delegated.querySelector('[data-ui="row-meta"]')?.textContent).toContain('oxe/billing-split')
    expect(delegated.querySelector('[data-ui="session-id"]')?.textContent).toBe('7a6b5c4d-3e2f-4a1b-8c9d-0e1f2a3b4c5d')
    // Every /resume row, saved, delegated or native, is in a role=list as a listitem; none is a ghost Button.
    expect(document.querySelectorAll('[data-ui^="resume-"][role="list"] > button')).toHaveLength(0)
  })

  it('a delegated session without a saved conversation cannot be opened, and says it has no native ID yet', () => {
    renderResume({ tasks: [task({ destinationThreadId: undefined, nativeSession: undefined })] })
    const delegated = document.querySelector<HTMLElement>('[data-resume-kind="delegated"]')!
    const row = delegated.querySelector<HTMLElement>('[data-ui="sidebar-row"]')!
    expect(row.getAttribute('aria-disabled')).toBe('true')
    expect(delegated.querySelector('[data-ui="row-meta"]')?.textContent).toContain('No native session ID yet')
    expect(delegated.querySelector('[data-ui="session-id"]')).toBeNull()
  })

  it('a delegated session read without its times draws no age instead of throwing', () => {
    renderResume({ tasks: [task({ updatedAt: undefined, createdAt: undefined } as never)] })
    const delegated = document.querySelector<HTMLElement>('[data-resume-kind="delegated"]')!
    expect(delegated.querySelector('[data-ui="row-title"]')?.textContent).toBe('Split the billing service')
    expect(delegated.querySelector('small')).toBeNull()
  })

  it('keeps the native session id readable and truncated in the middle', () => {
    renderResume({ sessions: [session()] })
    const id = document.querySelector<HTMLElement>('[data-ui="session-id"]')!
    expect(id.tagName).toBe('CODE')
    expect(id.getAttribute('title')).toBe(`Session ${SESSION_ID}`)
    // The head ellipsizes; the last 8 characters always show.
    expect([...id.children].map(part => part.textContent)).toEqual([SESSION_ID.slice(0, -8), SESSION_ID.slice(-8)])
    const css = read('src/components/Threads/ThreadResumeRows.module.css')
    const rule = (name: string) => css.match(new RegExp(`\\.${name} \\{[^}]*\\}`))![0]
    expect(rule('id')).toMatch(/font-family: var\(--font-mono\)/)
    expect(rule('id')).toMatch(/color: var\(--tx-muted\)/)
    expect(rule('idHead')).toMatch(/text-overflow: ellipsis/)
    expect(rule('idTail')).toMatch(/flex: none/)
  })

  it('aligns an empty list with the rows, left and at their inset', () => {
    renderResume()
    const empty = document.querySelector('[data-ui="resume-delegated-list"] > [role="listitem"]')!
    expect(empty.textContent).toBe('No delegated session in this workspace.')
    const css = read('src/components/Threads/ThreadCommandDialog.module.css')
    const rule = css.match(/\.resumeSections \.emptyRow > \* \{[^}]*\}/)![0]
    expect(rule).toMatch(/justify-items: start/)
    expect(rule).toMatch(/text-align: start/)
    expect(rule).toMatch(/padding-inline: var\(--space-1-5\)/)
    expect(css).toMatch(/\.resumeSections \.resumeList \[data-list-item\] \{\s*padding-inline-start: var\(--space-1-5\);/)
  })

  it('the lists scroll with their rows at full height, never in a fixed-height pill', () => {
    const css = read('src/components/Threads/ThreadCommandDialog.module.css')
    const list = css.match(/\.resumeSections \.section \.panelList \{[^}]*\}/)![0]
    expect(list).toMatch(/overflow-y: auto/)
    expect(list).toMatch(/max-height: calc\(5 \* var\(--row-2\)/)
    // No rule of the dialog reaches into its rows as Buttons any more.
    expect(css).not.toMatch(/panelList > button/)
    const global = read('src/components/Threads/ThreadView.css')
    expect(global).not.toMatch(/\.thread-panel-list ?> ?button|\.thread-panel-list button|thread-native-session-list/)
  })
})

describe('OXE-578 · command panel rows follow their text', () => {
  it('generic panel rows and delegations use the same row', () => {
    useThreadStore.setState({ threads: [current] } as never)
    render(<ThreadCommandDialog panel={{ kind: 'panel', surface: 'delegations', title: 'Delegations', rows: [{ id: 't-dest', label: 'Split the billing service', detail: 'oxe/billing-split · completed\nReport: 3 files changed' }] }}
      snapshot={{ thread: current, events: [] } as unknown as ThreadSnapshot} pending={false} error="" onClose={vi.fn()} onError={vi.fn()}
      action={async run => { await run() }} runCommand={vi.fn(async () => {})} />)
    const row = screen.getByRole('button', { name: /Split the billing service/ })
    expect(row.getAttribute('data-ui')).toBe('panel-row')
    expect(row.getAttribute('data-variant')).toBe('ghost')
    expect(row.querySelector('[data-ui="panel-row-title"]')?.textContent).toBe('Split the billing service')
    expect(row.querySelector('[data-ui="panel-row-detail"]')?.textContent).toBe('oxe/billing-split · completed\nReport: 3 files changed')
  })

  it('a panel whose rows are commands draws them as panel rows', async () => {
    useThreadStore.setState({ threads: [current] } as never)
    const runCommand = vi.fn(async () => {})
    render(<ThreadCommandDialog panel={{ kind: 'panel', title: 'Commands', text: 'Pick one.', rows: [{ id: '/compact', label: 'Compact', detail: 'Summarize the conversation so far' }] }}
      snapshot={{ thread: current, events: [] } as unknown as ThreadSnapshot} pending={false} error="" onClose={vi.fn()} onError={vi.fn()}
      action={async run => { await run() }} runCommand={runCommand} />)
    const row = screen.getByRole('button', { name: /Compact/ })
    expect(row.getAttribute('data-ui')).toBe('panel-row')
    fireEvent.click(row)
    await vi.waitFor(() => expect(runCommand).toHaveBeenCalledWith('/compact'))
  })

  it('the row style lets the height follow the content and keeps the focus ring', () => {
    const css = read('src/components/Threads/ThreadResumeRows.module.css')
    const rule = css.match(/\.panelRow\[data-ui='panel-row'\] \{[^}]*\}/)![0]
    // (0,2,0) over the Button's (0,1,0) control box: no fixed height, no centring, no nowrap; no !important.
    for (const decl of [/height: auto/, /white-space: normal/, /text-align: start/, /justify-content: stretch/, /align-items: start/]) expect(rule).toMatch(decl)
    expect(css).not.toMatch(/!important/)
    // The focus ring stays the Button's: the row never sets outline.
    expect(css).not.toMatch(/outline/)
    expect(read('src/ui/Button.module.css')).toMatch(/\.button:focus-visible \{ outline: 2px solid var\(--focus-ring\)/)
    const title = css.match(/\.panelTitle \{[^}]*\}/)![0]
    expect(title).toMatch(/text-overflow: ellipsis/)
    expect(css.match(/\.panelDetail \{[^}]*\}/)![0]).toMatch(/white-space: pre-line/)
  })

  it('the row style uses tokens only', () => {
    const css = read('src/components/Threads/ThreadResumeRows.module.css')
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|\b\d+px\b/i)
  })
})
