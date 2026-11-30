import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ThreadApi } from '../../shared/types/thread'
import { NewConversationScreen } from '../../src/components/Threads/NewConversationScreen'
import { AppStatusBar } from '../../src/components/Workspace/AppStatusBar'
import { useNewConversationTarget } from '../../src/store/new-conversation-target.store'
import { useThreadStore } from '../../src/store/thread.store'
import { changeLanguage } from '../../src/i18n'

/**
 * OXE-563 · on the new-conversation screen the status bar shows the folder the project picker shows, from one value
 * (store/new-conversation-target.store.ts), and follows a change of project; App passes that value to the bar.
 */
const ATLAS = { projectId: 'p', displayName: 'Atlas', identityLabel: '/repos/atlas', hidden: false, contexts: [{ rootPath: '/repos/atlas', label: 'atlas' }] }
const BORA = { projectId: 'q', displayName: 'Bora', identityLabel: '/work/bora', hidden: false, contexts: [{ rootPath: '/work/bora', label: 'bora' }] }
const Screen = NewConversationScreen as (props: { projectId: string }) => JSX.Element

/** The bar as App draws it in OxeChat: the new conversation's folder first, else the open conversation's. */
function Bar() {
  const root = useNewConversationTarget(state => state.rootPath)
  return <AppStatusBar docked appVersion="1.6.3" workspace={null} activePaneId={null} rootPath={root ?? undefined} />
}

beforeEach(() => {
  const readiness = vi.fn(async () => ['claude', 'codex', 'antigravity'].map(provider => ({ provider, command: provider, status: 'ready' })))
  const api = { create: vi.fn(), send: vi.fn(), read: vi.fn(), list: vi.fn(async () => []), projects: vi.fn(async () => ({ projects: [ATLAS, BORA], unavailable: [] })), newConversationAccess: vi.fn(async () => 'workspace-write'), onChanged: vi.fn(() => () => {}) }
  Object.defineProperty(window, 'oxe', { configurable: true, value: { thread: api as unknown as ThreadApi, agent: { getReadiness: readiness, discover: readiness }, terminal: { stop: vi.fn() } } })
  useThreadStore.setState({ threads: [], projects: [ATLAS, BORA], unavailableProjects: [], loading: false, listLoaded: true, selectedId: null, secondaryId: null, snapshot: null, drafts: {} } as never)
})
afterEach(async () => { cleanup(); await changeLanguage('en') })

describe('OXE-563 · new conversation status bar', () => {
  it('the status bar follows the project picked on the new conversation screen', async () => {
    render(<><Screen projectId="p" /><Bar /></>)
    // The bar's folder item carries the full path as its title (the picker is a button with the same title).
    await waitFor(() => expect(document.querySelector('span[title="/repos/atlas"]')?.textContent).toContain('atlas'))
    expect(screen.queryByText('No project selected')).toBeNull()
    expect(useNewConversationTarget.getState().rootPath).toBe('/repos/atlas')
    // App reads that same value for the OxeChat status bar.
    const app = readFileSync(join(process.cwd(), 'src/App.tsx'), 'utf8')
    expect(app).toMatch(/rootPath=\{newConversationRoot \?\? appThread\?\.rootPath\}/)
  })

  it('changing the picked project updates the status bar', async () => {
    const view = render(<><Screen projectId="p" /><Bar /></>)
    const picker = document.querySelectorAll<HTMLElement>('[data-ui="context-picker"]')[0]
    await userEvent.click(picker)
    await userEvent.click(await screen.findByRole('button', { name: /Bora/ }))
    await waitFor(() => expect(useNewConversationTarget.getState().rootPath).toBe('/work/bora'))
    await waitFor(() => expect(document.querySelector('span[title="/work/bora"]')?.textContent).toContain('bora'))
    expect(document.querySelector('span[title="/repos/atlas"]')).toBeNull()
    // Leaving the screen gives the bar back to the open conversation.
    view.unmount()
    expect(useNewConversationTarget.getState().rootPath).toBeNull()
  })
})
