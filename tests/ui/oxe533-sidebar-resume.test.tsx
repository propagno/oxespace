import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ConversationThread, ThreadSnapshot } from '../../shared/types/thread'
import ThreadCommandDialog from '../../src/components/Threads/ThreadCommandDialog'
import { ThreadSidebarRow } from '../../src/components/Threads/ThreadSidebarRow'
import { useThreadStore } from '../../src/store/thread.store'
import { changeLanguage } from '../../src/i18n'

/**
 * OXE-533 · pinned rows keep the pin on the title line and leave the hover actions their room; /resume lists saved
 * conversations as left-aligned sidebar rows with time, provider, state and place, focuses the search and keeps one
 * paragraph of help below the lists.
 */
const NOW = Date.now()
const thread = (overrides: Partial<ConversationThread> = {}): ConversationThread => ({
  id: 't-1', workspaceId: 'ws', projectId: 'p', rootPath: '/repos/shop-api', provider: 'claude', title: 'Harden the session cookie', pinned: false,
  status: 'idle', lastTurnStatus: 'completed', nativeSessionId: 'native-1', createdAt: NOW - 3_600_000, updatedAt: NOW - 5 * 60_000, ...overrides
}) as ConversationThread

afterEach(async () => { cleanup(); await changeLanguage('en') })

describe('OXE-533 · pinned rows keep the fixed height of their variant and hover actions never cover the title', () => {
  it('draws the pin on the title line, in the age column, and a calm pinned row stays one line (OXE-552)', () => {
    render(<ThreadSidebarRow thread={thread({ pinned: true })} selected={false} unread={false} time="5m" actionCount={3} onSelect={vi.fn()} onMenu={vi.fn()} onOpenRequest={vi.fn()} actions={<button type="button">a</button>} />)
    const row = document.querySelector<HTMLElement>('[data-thread-row="t-1"]')!
    const pin = row.querySelector('[data-ui="row-pin"]')!
    expect(pin).not.toBeNull()
    expect(pin.getAttribute('aria-label')).toBe('Pinned')
    // In the title line's meta column, beside the age; never in line 2.
    expect(pin.closest('[data-ui="row-meta"]')).toBeNull()
    expect(pin.parentElement?.textContent).toBe('5m')
    // OXE-552 (CR-S1): a finished pinned row is calm, one line like its unpinned neighbours; Finished is its description.
    expect(row.querySelector('[data-ui="sidebar-row"]')).toHaveAttribute('data-lines', '1')
    expect(row.querySelector('[data-ui="row-meta"]')).toBeNull()
    expect(row.querySelector('[data-ui="sidebar-row"]')).toHaveAccessibleDescription(/Finished/)
    // The room the hover actions take: three icon buttons and their gaps, in tokens.
    expect(row.style.getPropertyValue('--row-actions-w')).toBe('calc(3 * var(--control-sm) + 2 * var(--space-0-5))')
  })

  it('keeps that room free on hover and focus, so the title ellipsizes before the actions (tokens only)', () => {
    const css = readFileSync(join(process.cwd(), 'src/components/Threads/ThreadSidebar.module.css'), 'utf8')
    expect(css).toMatch(/\.row:has\(> \.actions\):hover > \.item, \.row:has\(> \.actions\):focus-within > \.item \{ padding-inline-end: calc\(var\(--space-1-5\) \+ var\(--row-actions-w, 0px\) \+ var\(--space-1\)\); \}/)
    expect(css).toMatch(/\.pin \{[^}]*\}/)
    expect(css.match(/\.pin \{[^}]*\}/)![0]).not.toMatch(/#[0-9a-f]{3,8}\b|\d+px/i)
  })

  it('a row with no actions and an unpinned row add nothing', () => {
    render(<ThreadSidebarRow thread={thread()} selected={false} unread={false} time="5m" onSelect={vi.fn()} onMenu={vi.fn()} onOpenRequest={vi.fn()} />)
    const row = document.querySelector<HTMLElement>('[data-thread-row="t-1"]')!
    expect(row.querySelector('[data-ui="row-pin"]')).toBeNull()
    expect(row.getAttribute('style')).toBeNull()
  })
})

function renderResume(threads: ConversationThread[], runCommand = vi.fn(async () => {})) {
  const current = thread({ id: 't-current', title: 'Current conversation', updatedAt: NOW })
  useThreadStore.setState({ threads: [current, ...threads] } as never)
  render(<ThreadCommandDialog panel={{ kind: 'panel', surface: 'sessions', title: 'Resume', resume: { tasks: [], nativeSessions: [], nativeLoading: false } }}
    snapshot={{ thread: current, events: [] } as unknown as ThreadSnapshot} pending={false} error="" onClose={vi.fn()} onError={vi.fn()}
    action={async run => { await run() }} runCommand={runCommand} onDelegations={vi.fn()} />)
  return runCommand
}

describe('OXE-533 · resume lists saved conversations with time, provider and state', () => {
  it('draws 20 saved conversations as left-aligned rows, newest first, each with its age, provider, state and folder', () => {
    const saved = Array.from({ length: 20 }, (_, index) => thread({
      id: `t-${index}`, title: `Conversation ${index}`, provider: 'claude', status: index === 3 ? 'failed' : 'idle',
      updatedAt: NOW - (index + 1) * 60 * 60_000, model: index === 0 ? 'claude-opus-4-1' : undefined
    }))
    const runCommand = renderResume(saved)
    const list = document.querySelector<HTMLElement>('[data-ui="resume-saved-list"]')!
    const rows = [...list.querySelectorAll<HTMLElement>('[data-resume-row]')]
    expect(rows).toHaveLength(20)
    expect(rows.map(row => row.querySelector('[data-ui="row-title"]')?.textContent)).toEqual(saved.map(item => item.title))
    // Not the sidebar's rows of those conversations: no second [data-thread-row] for them in the page.
    expect(list.querySelector('[data-thread-row]')).toBeNull()
    const first = rows[0]
    expect(first.querySelector('.agent-provider-icon, [data-provider]')).not.toBeNull()
    expect(within(first).getByText('1h')).toBeInTheDocument()
    expect(first.querySelector('[data-ui="row-meta"]')?.textContent).toContain('Finished')
    expect(first.querySelector('[data-ui="row-meta"]')?.textContent).toContain('shop-api')
    expect(rows[3].querySelector('[data-ui="row-meta"]')?.textContent).toMatch(/Failed|failed/)
    // Left-aligned rows, not centred buttons: no button holds the title.
    expect(first.querySelector('[data-ui="row-title"]')?.closest('button')).toBeNull()
    fireEvent.click(first.querySelector('[data-list-item]')!)
    expect(runCommand).toHaveBeenCalledWith('/resume t-0')
  })

  it('filters by the model and the folder as well as the title', () => {
    renderResume([thread({ id: 'a', title: 'Alpha', model: 'claude-opus-4-1', ownedWorktree: { path: '/worktrees/billing-fix', branch: 'billing-fix' } as never }), thread({ id: 'b', title: 'Beta' })])
    const search = screen.getByRole('searchbox', { name: 'Find a session' })
    fireEvent.change(search, { target: { value: 'billing' } })
    expect([...document.querySelectorAll('[data-resume-row]')].map(row => row.getAttribute('data-resume-row'))).toEqual(['a'])
    fireEvent.change(search, { target: { value: 'opus' } })
    expect([...document.querySelectorAll('[data-resume-row]')].map(row => row.getAttribute('data-resume-row'))).toEqual(['a'])
  })
})

describe('OXE-533 · resume focuses the search and keeps the help below the list', () => {
  it('gives the search the focus and has one help paragraph after the lists, none above them', () => {
    // The paragraph ends with the exact-session hint the frozen OXE-449 A3 test reads.
    renderResume([thread({ id: 'a', title: 'Alpha' })])
    expect(document.activeElement).toBe(screen.getByRole('searchbox', { name: 'Find a session' }))
    const help = document.querySelector('[data-ui="resume-help"]')!
    expect(help.tagName).toBe('P')
    const list = document.querySelector('[data-ui="resume-saved-list"]')!
    expect(Boolean(list.compareDocumentPosition(help) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true)
    // The help that sat above the lists is now in that one paragraph.
    expect(help.contains(screen.getByText('The current conversation is already open. Send a message to continue its native session.'))).toBe(true)
    expect(screen.queryByText(/Terminal PTY, pane and workspace IDs are not provider conversation IDs/)).toBeNull()
    expect(screen.queryByText('Choose a saved conversation or provider session in this project.')).toBeNull()
  })
})
