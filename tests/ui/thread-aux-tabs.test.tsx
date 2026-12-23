import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ThreadSnapshot } from '../../shared/types/thread'
import { ThreadChangesPanel } from '../../src/components/Threads/ThreadChangesPanel'
import { changeLanguage } from '../../src/i18n'

// OXE-559 (QA-Chat, frames j6-dark-004/007/010): at the panel's default width its tab strip was cut mid-word on both
// sides ("Pe", "ões"), the panel picker covered "Pr", and the counters ran into the names ("Plano3/4", "Pedidos1").

const thread: ThreadSnapshot['thread'] = { id: 't-tabs', workspaceId: 'ws', projectId: 'p', rootPath: '/repo', provider: 'claude', nativeSessionId: 'native', title: 'Tabs', pinned: false, status: 'approval', createdAt: 1, updatedAt: 1 }
const snapshot = {
  thread,
  pendingRequests: [{ id: 'req-1', nativeId: 'n1', nativeMethod: 'can_use_tool:Bash', kind: 'approval', title: 'Run lint', toolName: 'Bash', command: 'npx eslint src', generation: 1, createdAt: 5, state: 'pending', availableDecisions: ['accept', 'decline'] }],
  events: [{ type: 'plan', id: 'plan-1', steps: [{ label: 'Compare', status: 'completed' }, { label: 'Write', status: 'completed' }, { label: 'Table', status: 'completed' }, { label: 'Review', status: 'inProgress' }] }]
} as unknown as ThreadSnapshot

/** jsdom lays nothing out: each tab is 90 px wide and the strip has `room` px. */
function layout(room: number) {
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) { return this.dataset.panel ? 90 : 0 })
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) { return this.getAttribute('role') === 'tablist' ? room : 0 })
}

beforeEach(async () => { await changeLanguage('en') })
afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('OXE-559 · the side panel tab strip', () => {
  it('tabs that do not fit move to a more menu instead of being clipped', async () => {
    layout(300)
    render(<ThreadChangesPanel snapshot={snapshot} panel="plan" onClose={() => {}} />)
    const tablist = screen.getByRole('tablist', { name: 'Auxiliary pane views' })
    // The selected tab always stays; the strip keeps whole tabs in order and the rest leave it.
    const shown = within(tablist).getAllByRole('tab').map(tab => tab.getAttribute('data-panel'))
    expect(shown).toEqual(['changes', 'plan', 'preview'])
    expect([...tablist.querySelectorAll('[data-overflow="true"]')].map(tab => tab.getAttribute('data-panel'))).toEqual(['terminal', 'requests'])
    await userEvent.click(screen.getByRole('button', { name: /^Select workbench panel/ }))
    expect(await screen.findByRole('menuitemradio', { name: 'Terminal' })).toBeInTheDocument()
    expect(screen.getByRole('menuitemradio', { name: 'Requests' })).toBeInTheDocument()
  })

  it('the panel picker never covers a tab', () => {
    const css = readFileSync(join(process.cwd(), 'src/components/Threads/ThreadWorkbench.css'), 'utf8')
    const strip = css.match(/\.thread-aux-tabs \{([^}]+)\}/)?.[1] ?? ''
    // The strip takes the room the actions leave and never scrolls under them; a tab that does not fit leaves it.
    expect(strip).toMatch(/flex:\s*1 1 0;/)
    expect(strip).toMatch(/overflow:\s*hidden;/)
    expect(strip).not.toMatch(/overflow-x:\s*auto/)
    expect(css).toMatch(/\.thread-aux-tab\[data-overflow='true'\] \{ position: absolute; visibility: hidden; pointer-events: none; \}/)
    expect(css).toMatch(/\.thread-review-menu-label \{ max-width: 16ch; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; \}/)
  })

  it('counters are separated from the tab name, visually and for screen readers', async () => {
    render(<ThreadChangesPanel snapshot={snapshot} panel="changes" onClose={() => {}} />)
    const plan = screen.getByRole('tab', { name: 'Plan, 3 of 4' })
    expect(plan.textContent).toBe('Plan 3/4')
    expect(screen.getByRole('tab', { name: 'Requests, 1 pending' }).textContent).toBe('Requests 1')
    cleanup()
    await changeLanguage('pt-BR')
    render(<ThreadChangesPanel snapshot={snapshot} panel="changes" onClose={() => {}} />)
    expect(screen.getByRole('tab', { name: 'Plano, 3 de 4' }).textContent).toBe('Plano 3/4')
    expect(screen.getByRole('tab', { name: 'Pedidos, 1 pendente' })).toBeInTheDocument()
  })
})
