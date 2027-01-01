import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ConversationThread, ThreadApi } from '../../shared/types/thread'
import { modelSourceThread } from '../../src/components/Threads/NewConversationModelPicker'
import { NewConversationScreen } from '../../src/components/Threads/NewConversationScreen'
import { useThreadStore } from '../../src/store/thread.store'
import { changeLanguage } from '../../src/i18n'

/**
 * OXE-538 · a model and effort picker on the new-conversation screen, before the first message. It paints the provider's
 * default at once, reads a catalog only when opened (main's cache, through a conversation of the same agent and folder),
 * and the first message starts with the choice.
 */
const ATLAS = { projectId: 'p', displayName: 'Atlas', identityLabel: '/repo', hidden: false, contexts: [{ rootPath: '/repo', label: 'repo' }] }
const BORA = { projectId: 'q', displayName: 'Bora', identityLabel: '/work/bora', hidden: false, contexts: [{ rootPath: '/work/bora', label: 'bora' }] }
const Screen = NewConversationScreen as (props: { projectId: string; rootPath?: string }) => JSX.Element
const CATALOG = { defaultModel: 'claude-sonnet-4-5', models: [
  { id: 'claude-sonnet-4-5', label: 'Sonnet 4.5', description: '', efforts: ['low', 'high'], defaultEffort: 'low' },
  { id: 'claude-opus-4-1', label: 'Opus 4.1', description: '', efforts: ['low', 'medium', 'high'], defaultEffort: 'medium' }
] }
const existing = (over: Partial<ConversationThread> = {}): ConversationThread => ({
  id: 'old-claude', workspaceId: 'thread:p', projectId: 'p', rootPath: '/repo', provider: 'claude', title: 'Earlier', pinned: false, status: 'idle', nativeSessionId: 'n', createdAt: 1, updatedAt: 5, ...over
}) as ConversationThread

let api: Record<string, ReturnType<typeof vi.fn>>
const calls: string[] = []

function fixture(threads: ConversationThread[] = [existing()]): void {
  calls.length = 0
  const created = { thread: { id: 't-new', workspaceId: 'thread:p', projectId: 'p', rootPath: '/repo', provider: 'claude', title: '', pinned: false, status: 'idle', nativeSessionId: null, createdAt: 1, updatedAt: 1, configurationRevision: 0 }, events: [] }
  api = {
    create: vi.fn(async () => { calls.push('create'); return created }),
    configure: vi.fn(async (_id: string, configuration: Record<string, unknown>) => { calls.push(`configure ${JSON.stringify(configuration)}`); return { ...created, thread: { ...created.thread, ...configuration, configurationRevision: 1 } } }),
    send: vi.fn(async () => { calls.push('send') }),
    models: vi.fn(async () => CATALOG),
    read: vi.fn(async () => created), list: vi.fn(async () => []), projects: vi.fn(async () => ({ projects: [ATLAS, BORA], unavailable: [] })),
    newConversationAccess: vi.fn(async () => 'workspace-write'), onChanged: vi.fn(() => () => {})
  }
  const readiness = vi.fn(async () => ['claude', 'codex', 'antigravity'].map(provider => ({ provider, command: provider, status: 'ready' })))
  Object.defineProperty(window, 'oxe', { configurable: true, value: { thread: api as unknown as ThreadApi, agent: { getReadiness: readiness, discover: readiness } } })
  useThreadStore.setState({ threads, projects: [ATLAS, BORA], unavailableProjects: [], loading: false, listLoaded: true, selectedId: null, secondaryId: null, snapshot: null, drafts: {} } as never)
}

const picker = (): HTMLElement => document.querySelector<HTMLElement>('[data-ui="new-conversation-model"]')!
const message = (): HTMLTextAreaElement => screen.getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement

beforeEach(() => { localStorage.clear() })
afterEach(async () => { cleanup(); vi.restoreAllMocks(); await changeLanguage('en') })

describe('OXE-538 · new-conversation model picker', () => {
  it('the picker paints with the provider default and reads no catalog on first paint', async () => {
    fixture()
    render(<Screen projectId="p" />)
    expect(picker()).toHaveTextContent(/^Default$/)
    expect(picker()).toHaveAccessibleName('Model: Provider default')
    expect(picker()).toHaveAttribute('title', 'Provider default')
    // Beside Send, in the composer: outside the four context pickers.
    expect(picker().closest('[data-ui="composer"]')).not.toBeNull()
    expect(picker().closest('[role="group"]')).toBeNull()
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(api.models).not.toHaveBeenCalled()
  })

  it('opening the picker lists the cached catalog of the agent and project', async () => {
    fixture([existing({ id: 'other-folder', rootPath: '/work/bora', updatedAt: 9 }), existing(), existing({ id: 'codex-one', provider: 'codex', updatedAt: 20 })])
    expect(modelSourceThread(useThreadStore.getState().threads, 'claude', '/repo')).toBe('old-claude')
    expect(modelSourceThread(useThreadStore.getState().threads, 'claude', '/elsewhere')).toBe('other-folder')
    expect(modelSourceThread(useThreadStore.getState().threads, 'antigravity', '/repo')).toBeUndefined()
    render(<Screen projectId="p" />)
    await userEvent.click(picker())
    const options = await screen.findByRole('group', { name: 'Model' })
    await waitFor(() => expect(within(options).getByRole('button', { name: 'Opus 4.1' })).toBeInTheDocument())
    expect(api.models).toHaveBeenCalledTimes(1)
    expect(api.models).toHaveBeenCalledWith('old-claude')
    expect(within(options).getAllByRole('button').map(button => button.textContent)).toEqual(['Provider default', 'Sonnet 4.5', 'Opus 4.1', 'Low', 'High'])
  })

  it('with no conversation of that agent yet, only the default is offered and nothing is read', async () => {
    fixture([])
    render(<Screen projectId="p" />)
    await userEvent.click(picker())
    const options = await screen.findByRole('group', { name: 'Model' })
    expect(within(options).getAllByRole('button').map(button => button.textContent)).toEqual(['Provider default'])
    expect(options).toHaveTextContent('The list of models appears after the first conversation with this agent.')
    expect(api.models).not.toHaveBeenCalled()
  })

  it('the first message starts with the chosen model and effort', async () => {
    fixture()
    render(<Screen projectId="p" />)
    await userEvent.click(picker())
    const options = await screen.findByRole('group', { name: 'Model' })
    await userEvent.click(await within(options).findByRole('button', { name: 'Opus 4.1' }))
    await userEvent.click(picker())
    await userEvent.click(within(await screen.findByRole('group', { name: 'Model' })).getByRole('button', { name: 'High' }))
    expect(picker()).toHaveTextContent('Opus 4.1 · High')
    fireEvent.change(message(), { target: { value: 'Explain the auth flow' } })
    fireEvent.keyDown(message(), { key: 'Enter' })
    await waitFor(() => expect(api.send).toHaveBeenCalledWith('t-new', 'Explain the auth flow'))
    expect(calls).toEqual(['create', 'configure {"model":"claude-opus-4-1","reasoningEffort":"high"}', 'send'])
    expect(api.configure).toHaveBeenCalledWith('t-new', { model: 'claude-opus-4-1', reasoningEffort: 'high' }, 0)
  })

  it('without a choice, the first message is sent with no configure, as before', async () => {
    fixture()
    render(<Screen projectId="p" />)
    fireEvent.change(message(), { target: { value: 'Hello' } })
    fireEvent.keyDown(message(), { key: 'Enter' })
    await waitFor(() => expect(api.send).toHaveBeenCalledWith('t-new', 'Hello'))
    expect(api.configure).not.toHaveBeenCalled()
  })

  it('changing the agent resets the chosen model', async () => {
    fixture([existing(), existing({ id: 'old-codex', provider: 'codex' })])
    render(<Screen projectId="p" />)
    await userEvent.click(picker())
    await userEvent.click(await within(await screen.findByRole('group', { name: 'Model' })).findByRole('button', { name: 'Opus 4.1' }))
    expect(picker()).toHaveTextContent('Opus 4.1')
    await userEvent.click(picker())
    const agentRail = await screen.findByRole('group', { name: 'Agent' })
    await userEvent.click(within(agentRail).getByRole('button', { name: /^Codex/ }))
    await waitFor(() => expect(picker()).toHaveAccessibleName('Model: Provider default'))
    expect(picker()).toHaveTextContent(/^Default$/)
  })
})
