import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ConversationThread, ThreadCapability, ThreadProvider } from '../../shared/types/thread'
import { CapabilityCenter } from '../../src/components/Settings/CapabilityCenter'
import { featureKeys } from '../../src/components/Settings/capabilityCenterModel'
import { SettingsContent } from '../../src/components/Settings/SettingsModal'
import { changeLanguage, i18n } from '../../src/i18n'
import { useAccountStore } from '../../src/store/account.store'
import { useThreadStore } from '../../src/store/thread.store'
import { formatDateTime } from '../../src/utils/formatTime'

const now = Date.UTC(2026, 11, 29, 13, 40)
const base: ThreadCapability = {
  availability: 'supported', implemented: true, authorized: true, enabled: true, verified: 'fixture', reason: 'PRIVATE'
}
function thread(provider: ThreadProvider, id: string, updatedAt = now): ConversationThread {
  return {
    id, provider, updatedAt, createdAt: now, workspaceId: 'ws', projectId: 'project',
    title: 'PRIVATE', rootPath: '/PRIVATE', nativeSessionId: 'PRIVATE', pinned: false, status: 'idle',
    capabilities: {
      provider, authentication: 'subscription', platform: 'win32', protocolVersion: '2', providerVersion: 'v1.0.0 PRIVATE',
      features: {
        conversation: { ...base, verified: 'native' }, localQueue: base,
        hooks: { ...base, authorized: false, enabled: false },
        appsAndPlugins: { ...base, availability: 'experimental' },
        steering: { ...base, availability: 'unavailable', enabled: false, implemented: false, authorized: false },
        resume: { ...base, verified: 'none' }, branch: { ...base, verified: 'pilot' }
      }
    }
  }
}
function bridge() {
  const forbidden = vi.fn()
  const api = {
    models: vi.fn(async () => ({ models: [{ id: 'sonnet', description: 'PRIVATE' }] })),
    commands: vi.fn(async () => ({ warning: '', commands: [
      { name: 'plan', source: 'claude', description: 'PRIVATE' },
      { name: 'settings', source: 'oxe', execution: 'desktop' },
      { name: 'other-provider', source: 'codex' },
      { name: 'retired', source: 'claude', execution: 'unavailable' }
    ] })),
    providerModels: vi.fn(async () => ({ models: [{ id: 'gemini-pro' }] })),
    create: forbidden, send: forbidden, command: forbidden, read: forbidden, observe: forbidden
  }
  vi.stubGlobal('oxe', { thread: api, agentAccount: { read: forbidden, login: forbidden, logout: forbidden } })
  return { api, forbidden }
}
function mount() {
  render(<CapabilityCenter readiness={[]} lastHealthCheckAt={null} />)
}
const refresh = () => screen.getByRole('button', { name: 'Refresh catalogs' })
const select = (provider: ThreadProvider) => fireEvent.change(screen.getByRole('combobox'), { target: { value: provider } })

beforeAll(async () => {
  for (const language of ['pt-BR', 'en'] as const) {
    await changeLanguage(language)
    for (const key of featureKeys) expect(i18n.getResource(language, 'settings', `capcenter.feature.${key}`)).toBeTruthy()
  }
})
beforeEach(() => {
  useThreadStore.setState({ threads: [thread('claude', 'a')], selectedId: 'a', snapshot: null, hiddenProjects: [] })
  useAccountStore.setState({ scopes: {}, snapshots: {}, accounts: [] })
})
afterEach(async () => {
  cleanup()
  vi.unstubAllGlobals()
  document.documentElement.removeAttribute('data-mode')
  await changeLanguage('en')
})

describe('Settings › Agents › Capability center', () => {
  it('uses the selected snapshot, CLI readiness and scoped auth, without a probe on open', async () => {
    const { api, forbidden } = bridge()
    const selected = { ...thread('codex', 'a'), accountId: 'PRIVATE' }
    const context = { provider: 'codex', workspaceId: 'ws', threadId: 'a', accountId: 'PRIVATE' }
    useAccountStore.setState({
      scopes: { [JSON.stringify(context)]: 'scope' },
      snapshots: { scope: {
        provider: 'codex', accountId: 'PRIVATE', scopeId: 'scope', state: 'connected', method: 'api',
        checkedAt: now, accountLabel: 'PRIVATE', planLabel: 'PRIVATE'
      } }
    })
    useThreadStore.setState({
      threads: [{ ...selected, capabilities: undefined }, thread('codex', 'newer', now + 1)],
      snapshot: { thread: selected, events: [] }
    })
    render(<SettingsContent section="providers" agentProfiles={[]} isDiscoveringAgents={false} onDiscoverAgents={forbidden}
      agentReadiness={[{ provider: 'codex', status: 'ready', command: 'codex', version: 'codex-cli 1.2.3 PRIVATE' }]}
      onClose={vi.fn()} onConfigureAgent={vi.fn()} onNewCustomAgent={vi.fn()} />)
    const region = screen.getByRole('region', { name: 'Capability center' })
    const panel = within(region)
    expect(panel.getByRole('combobox')).toHaveValue('codex')
    expect(panel.getByText('1.2.3')).toBeVisible()
    expect(panel.getByText('Signed in · API')).toBeVisible()
    expect(panel.getAllByText(formatDateTime(now))).toHaveLength(2)
    fireEvent.click(panel.getByText(/Capabilities and evidence/))
    for (const [label, state] of [
      ['Conversation', 'Native / verified'], ['Local queue', 'Implemented in the app'],
      ['Hooks', 'Requires configuration'], ['Apps and plugins', 'Experimental'],
      ['Guide an active turn', 'Unavailable'], ['Resume conversation', 'Not verified'], ['Branch conversation', 'Pilot validation']
    ]) expect(panel.getByText(label).closest('li')).toHaveTextContent(state)
    expect(region).toHaveTextContent('CLI version reported by the session · 1.0.0')
    expect(region).not.toHaveTextContent('PRIVATE')
    expect(api.models).not.toHaveBeenCalled()
    expect(api.commands).not.toHaveBeenCalled()
    expect(api.providerModels).not.toHaveBeenCalled()
    expect(forbidden).not.toHaveBeenCalled()
    fireEvent.click(panel.getByRole('button', { name: 'Refresh catalogs' }))
    await panel.findByText('Catalogs updated')
    expect(api.models).toHaveBeenCalledWith('a', true)
    expect(forbidden).not.toHaveBeenCalled()
  })

  it('refreshes only the newest visible conversation for that provider and filters foreign commands', async () => {
    const { api, forbidden } = bridge()
    useThreadStore.setState({ selectedId: 'c', hiddenProjects: ['hidden'], threads: [
      thread('codex', 'c'), thread('claude', 'old', now - 1), thread('claude', 'a'),
      { ...thread('claude', 'hidden', now + 1), projectId: 'hidden' },
      { ...thread('claude', 'internal', now + 2), projectId: 'oxeagent:1' },
      { ...thread('claude', 'archived', now + 3), archived: true }
    ] })
    mount()
    select('claude')
    expect(api.commands).not.toHaveBeenCalled()
    fireEvent.click(refresh())
    await screen.findByText('Catalogs updated')
    expect(api.models).toHaveBeenCalledWith('a', true)
    expect(api.commands).toHaveBeenCalledWith('a', true)
    fireEvent.click(screen.getByText('Models · 1'))
    fireEvent.click(screen.getByText('Commands · 3'))
    expect(screen.getByText('sonnet')).toBeVisible()
    expect(screen.getByText('/plan')).toBeVisible()
    expect(screen.getByText('/settings').closest('li')).toHaveTextContent('OXESpace')
    expect(screen.getByText('/retired').closest('li')).toHaveTextContent('Unavailable')
    expect(document.body).not.toHaveTextContent(/PRIVATE|other-provider/)
    select('codex')
    expect(screen.queryByText('sonnet')).toBeNull()
    expect(screen.queryByText('/plan')).toBeNull()
    expect(forbidden).not.toHaveBeenCalled()
  })

  it('consults only providerModels without a thread and never creates one', async () => {
    const { api, forbidden } = bridge()
    mount()
    select('antigravity')
    expect(screen.getByText('No visible conversation')).toBeVisible()
    fireEvent.click(refresh())
    await screen.findByText('Models · 1')
    expect(api.providerModels).toHaveBeenCalledWith('antigravity', undefined, true)
    expect(screen.getByText('Commands · Unavailable')).toBeVisible()
    expect(api.commands).not.toHaveBeenCalled()
    expect(api.models).not.toHaveBeenCalled()
    expect(forbidden).not.toHaveBeenCalled()
  })

  it('isolates pending catalogs across account changes and blocks repeat refreshes', async () => {
    const { api } = bridge()
    let resolve!: (value: { models: { id: string; description: string }[] }) => void
    api.models.mockImplementationOnce(() => new Promise(done => { resolve = done }))
    mount()
    fireEvent.click(refresh())
    const busy = screen.getByRole('button', { name: 'Checking catalogs…' })
    expect(busy).toHaveAttribute('aria-busy', 'true')
    fireEvent.click(busy)
    expect(api.models).toHaveBeenCalledTimes(1)
    act(() => useThreadStore.setState({ threads: [{ ...thread('claude', 'a'), accountId: 'changed' }] }))
    fireEvent.click(refresh())
    await screen.findByText('Catalogs updated')
    await act(async () => resolve({ models: [{ id: 'late', description: '' }] }))
    expect(screen.queryByText('late')).toBeNull()
    expect(screen.getByText('sonnet')).toBeInTheDocument()
  })

  it('retains successful results from a partial read, handles warnings and retries without disclosing errors', async () => {
    const { api } = bridge()
    api.models.mockRejectedValueOnce(Error('PRIVATE'))
    api.commands.mockResolvedValueOnce({ commands: [{ name: 'plan', source: 'claude', description: 'PRIVATE' }], warning: 'PRIVATE' })
    mount()
    fireEvent.click(refresh())
    await screen.findByText('Could not read all catalogs. Try again.')
    expect(screen.getByText('Models · Check failed')).toBeVisible()
    expect(screen.getByText('/plan')).toBeInTheDocument()
    expect(screen.getByText(/Only part of the command/)).toBeInTheDocument()
    expect(document.body).not.toHaveTextContent('PRIVATE')
    api.commands.mockRejectedValueOnce(Error('PRIVATE'))
    fireEvent.click(refresh())
    await screen.findByText('Commands · Check failed')
    expect(screen.getByText('Models · 1')).toBeVisible()
    expect(screen.queryByText('/plan')).toBeNull()
    expect(document.body).not.toHaveTextContent('PRIVATE')
    fireEvent.click(refresh())
    await screen.findByText('Catalogs updated')
    expect(api.providerModels).not.toHaveBeenCalled()
  })

  it('ignores mismatched reports and account snapshots, and degrades with an older bridge', () => {
    vi.stubGlobal('oxe', {})
    useThreadStore.setState({ threads: [{ ...thread('claude', 'a'), capabilities: thread('codex', 'c').capabilities }] })
    useAccountStore.setState({
      scopes: { [JSON.stringify({ provider: 'claude', workspaceId: 'ws', threadId: 'a' })]: 'bad' },
      snapshots: { bad: { provider: 'claude', scopeId: 'bad', state: 'connected', method: 'api', accountId: 'PRIVATE', checkedAt: now } }
    })
    mount()
    expect(refresh()).toBeDisabled()
    expect(screen.queryByText(/Signed in/)).toBeNull()
    expect(screen.getByText('No capability report for this conversation.')).toBeInTheDocument()
  })

  it('matches the default account for an implicit session and discards data when that default changes', async () => {
    const { forbidden } = bridge()
    const context = { provider: 'claude', workspaceId: 'ws', threadId: 'a' }
    useAccountStore.setState({
      scopes: { [JSON.stringify(context)]: 'scope' },
      snapshots: { scope: {
        provider: 'claude', scopeId: 'scope', state: 'connected', method: 'subscription', accountId: 'default:claude', checkedAt: now
      } }
    })
    mount()
    expect(screen.getByText('Signed in · Subscription')).toBeVisible()
    fireEvent.click(refresh())
    await screen.findByText('Catalogs updated')
    act(() => useAccountStore.setState({ accounts: [{
      id: 'changed', provider: 'claude', label: 'PRIVATE', isDefault: true, isolated: true, createdAt: now, updatedAt: now
    }] }))
    expect(screen.queryByText(/Signed in/)).toBeNull()
    expect(screen.queryByText('sonnet')).toBeNull()
    expect(document.body).not.toHaveTextContent('PRIVATE')
    expect(forbidden).not.toHaveBeenCalled()
  })

  it('does not query a missing CLI and reports empty catalogs after it appears', async () => {
    const { api, forbidden } = bridge()
    const panel = render(<CapabilityCenter readiness={[{ provider: 'claude', command: 'claude', status: 'missing' }]} lastHealthCheckAt={now} />)
    expect(screen.getByText('CLI not found')).toBeVisible()
    expect(refresh()).toBeDisabled()
    fireEvent.click(refresh())
    expect(api.models).not.toHaveBeenCalled()
    expect(api.commands).not.toHaveBeenCalled()
    panel.rerender(<CapabilityCenter readiness={[{ provider: 'claude', command: 'claude', status: 'ready' }]} lastHealthCheckAt={now} />)
    api.models.mockResolvedValueOnce({ models: [] })
    api.commands.mockResolvedValueOnce({ commands: [], warning: '' })
    fireEvent.click(refresh())
    await screen.findByText('Catalogs updated')
    fireEvent.click(screen.getByText('Models · 0'))
    fireEvent.click(screen.getByText('Commands · 0'))
    for (const message of screen.getAllByText('No entries returned.')) expect(message).toBeVisible()
    expect(forbidden).not.toHaveBeenCalled()
  })

  it.each(['light', 'dark'])('supports keyboard activation and Portuguese labels with the %s theme', async theme => {
    await changeLanguage('pt-BR')
    document.documentElement.dataset.mode = theme
    const { api } = bridge()
    const user = userEvent.setup()
    mount()
    await user.tab()
    expect(screen.getByRole('combobox', { name: 'Provedor do OxeChat' })).toHaveFocus()
    await user.tab()
    expect(screen.getByText(/Capacidades e evidências/)).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(screen.getByText('Implementado no app')).toBeVisible()
    await user.tab()
    expect(screen.getByRole('button', { name: 'Atualizar catálogos' })).toHaveFocus()
    await user.keyboard('{Enter}')
    await screen.findByText('Catálogos atualizados')
    expect(api.models).toHaveBeenCalledTimes(1)
    expect(screen.getByText('Modelos · 1')).toBeVisible()
    expect(document.body).not.toHaveTextContent('capcenter.')
  })
})
