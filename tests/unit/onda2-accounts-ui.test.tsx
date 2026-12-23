import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { AgentAccountContext, AgentAccountSnapshot, ProviderAccountRecord } from '../../shared/types/agentAuth'
import type { ConversationThread, ThreadSnapshot } from '../../shared/types/thread'
import { changeLanguage, i18n } from '../../src/i18n'
import { useAccountStore, selectAccount } from '../../src/store/account.store'
import { useAgentCreditsStore } from '../../src/store/agentCredits.store'
import { useThreadStore } from '../../src/store/thread.store'
import { AccountRoutingCanvas } from '../../src/components/Threads/AccountRoutingCanvas'
import { ProviderAccountsPanel } from '../../src/components/Threads/ProviderAccountsPanel'
import { ThreadHeader } from '../../src/components/Threads/ThreadHeader'
import { ThreadFailureCard } from '../../src/components/Threads/ThreadFailureCard'

const tt = (key: string, vars?: Record<string, unknown>): string => i18n.t(key, { ns: 'thread', ...vars }) as string

function makeAccount(over: Partial<ProviderAccountRecord> & Pick<ProviderAccountRecord, 'id' | 'provider' | 'label'>): ProviderAccountRecord {
  return {
    email: null,
    planLabel: null,
    isolated: over.id !== `default:${over.provider}`,
    isDefault: over.id === `default:${over.provider}`,
    createdAt: 1,
    updatedAt: 1,
    ...over
  }
}

function makeThread(over: Partial<ConversationThread & { accountId?: string | null }> = {}): ConversationThread & { accountId?: string | null } {
  return {
    id: 'thread-1',
    workspaceId: 'ws-1',
    projectId: 'proj-1',
    rootPath: '/repo',
    provider: 'claude',
    title: 'Multi-account handoff',
    pinned: false,
    status: 'idle',
    nativeSessionId: 'native-1',
    createdAt: 1,
    updatedAt: 1,
    ...over
  }
}

beforeEach(async () => {
  await changeLanguage('en')
  useAccountStore.setState({ scopes: {}, snapshots: {}, accounts: [], accountsLoaded: false })
  useAgentCreditsStore.setState({ byProvider: {}, loading: {} })
  useThreadStore.setState({ threads: [], snapshot: null, selectedId: null, snapshotCache: {}, snapshotCacheOrder: [] } as never)
})

afterEach(async () => {
  cleanup()
  vi.restoreAllMocks()
  await changeLanguage('en')
})

describe('Onda 2C · useAccountStore multi-account actions', () => {
  test('loads, creates, renames, sets default, deletes accounts and forwards accountId on refresh/login/logout', async () => {
    const initial: ProviderAccountRecord[] = [
      makeAccount({ id: 'default:claude', provider: 'claude', label: 'Default', isolated: false, isDefault: true }),
      makeAccount({ id: 'default:codex', provider: 'codex', label: 'Default', isolated: false, isDefault: true })
    ]
    let currentAccounts = [...initial]
    const read = vi.fn(async (ctx: AgentAccountContext): Promise<AgentAccountSnapshot> => ({
      provider: ctx.provider,
      scopeId: `scope:${ctx.provider}:${ctx.accountId ?? 'default'}`,
      accountId: ctx.accountId ?? null,
      state: 'connected',
      method: 'subscription',
      checkedAt: 10
    }))
    const login = vi.fn(read)
    const logout = vi.fn(async (ctx: AgentAccountContext): Promise<AgentAccountSnapshot> => ({
      provider: ctx.provider,
      scopeId: `scope:${ctx.provider}:${ctx.accountId ?? 'default'}`,
      accountId: ctx.accountId ?? null,
      state: 'signed-out',
      method: 'unknown',
      checkedAt: 20
    }))
    const listAccounts = vi.fn(async () => [...currentAccounts])
    const createAccount = vi.fn(async (input: { provider: 'claude' | 'codex' | 'antigravity'; label: string }) => {
      const created = makeAccount({ id: 'work-1', provider: input.provider, label: input.label, isolated: true, isDefault: false })
      currentAccounts = [...currentAccounts, created]
      return created
    })
    const renameAccount = vi.fn(async (id: string, label: string) => {
      currentAccounts = currentAccounts.map(acc => acc.id === id ? { ...acc, label } : acc)
      return currentAccounts.find(acc => acc.id === id)!
    })
    const setDefaultAccount = vi.fn(async (id: string) => {
      const target = currentAccounts.find(acc => acc.id === id)!
      currentAccounts = currentAccounts.map(acc => acc.provider === target.provider ? { ...acc, isDefault: acc.id === id } : acc)
      return currentAccounts.find(acc => acc.id === id)!
    })
    const deleteAccount = vi.fn(async (id: string) => {
      currentAccounts = currentAccounts.filter(acc => acc.id !== id)
    })

    Object.defineProperty(window, 'oxe', {
      configurable: true,
      value: {
        agentAccount: { read, login, logout, listAccounts, createAccount, renameAccount, setDefaultAccount, deleteAccount, cancel: vi.fn(), submitCode: vi.fn(), openBrowser: vi.fn(), onChanged: () => () => undefined }
      }
    })

    await useAccountStore.getState().loadAccounts()
    expect(useAccountStore.getState().accountsLoaded).toBe(true)
    expect(useAccountStore.getState().accounts).toHaveLength(2)

    const created = await useAccountStore.getState().createAccount('claude', 'Trabalho')
    expect(created?.id).toBe('work-1')
    expect(useAccountStore.getState().accounts.some(a => a.id === 'work-1')).toBe(true)

    const renamed = await useAccountStore.getState().renameAccount('work-1', 'Studio')
    expect(renamed?.label).toBe('Studio')
    expect(useAccountStore.getState().accounts.find(a => a.id === 'work-1')?.label).toBe('Studio')

    const def = await useAccountStore.getState().setDefaultAccount('work-1')
    expect(def?.isDefault).toBe(true)
    expect(useAccountStore.getState().accounts.find(a => a.id === 'default:claude')?.isDefault).toBe(false)

    const baseCtx: AgentAccountContext = { provider: 'claude', workspaceId: 'ws-1' }
    await useAccountStore.getState().refresh(baseCtx, 'work-1')
    expect(read).toHaveBeenCalledWith({ provider: 'claude', workspaceId: 'ws-1', accountId: 'work-1' })
    expect(selectAccount(baseCtx, 'work-1')(useAccountStore.getState())?.state).toBe('connected')

    await useAccountStore.getState().login(baseCtx, 'work-1')
    expect(login).toHaveBeenCalledWith({ provider: 'claude', workspaceId: 'ws-1', accountId: 'work-1' })

    await useAccountStore.getState().logout(baseCtx, 'work-1')
    expect(logout).toHaveBeenCalledWith({ provider: 'claude', workspaceId: 'ws-1', accountId: 'work-1' })
    expect(selectAccount(baseCtx, 'work-1')(useAccountStore.getState())?.state).toBe('signed-out')

    const deleted = await useAccountStore.getState().deleteAccount('work-1')
    expect(deleted).toBe(true)
    expect(useAccountStore.getState().accounts.some(a => a.id === 'work-1')).toBe(false)
  })
})

describe('Onda 2C · AccountRoutingCanvas Bezier curves, quota meter & localized reassurance', () => {
  test('renders grouped account cards, active/standby Bezier curves, quota meter, and target chip in pt-BR', async () => {
    await changeLanguage('pt-BR')
    const accounts: ProviderAccountRecord[] = [
      makeAccount({ id: 'work-claude', provider: 'claude', label: 'Trabalho', isolated: true, isDefault: true }),
      makeAccount({ id: 'personal-claude', provider: 'claude', label: 'Pessoal', isolated: true, isDefault: false })
    ]
    useAgentCreditsStore.setState({
      byProvider: {
        claude: {
          provider: 'claude',
          available: true,
          installed: true,
          planLabel: 'Max',
          display: { kind: 'weekly', usedPct: 42, resetsAtMs: null },
          windows: [{ kind: 'weekly', usedPct: 42, resetsAtMs: null }],
          error: null
        }
      },
      loading: {}
    })
    const onSelect = vi.fn()
    render(
      <AccountRoutingCanvas
        accounts={accounts}
        workspaceId="ws-1"
        activeThread={makeThread({ accountId: 'work-claude' })}
        onSelectAccount={onSelect}
      />
    )

    const canvas = screen.getByLabelText(tt('accounts.multi.canvasLabel'))
    expect(canvas).toBeVisible()
    expect(within(canvas).getByText('Login nativo em pasta isolada — o OXESpace nunca lê seus tokens.')).toBeVisible()

    const svg = canvas.querySelector('[data-ui="account-routing-svg"]')!
    expect(svg.querySelector('[data-curve-account="work-claude"]')?.getAttribute('data-curve-active')).toBe('true')
    expect(svg.querySelector('[data-curve-account="personal-claude"]')?.getAttribute('data-curve-active')).toBeNull()

    expect(within(canvas).getAllByRole('meter').length).toBeGreaterThanOrEqual(1)
    expect(within(canvas).getAllByText('42%').length).toBeGreaterThanOrEqual(1)

    fireEvent.click(canvas.querySelector('[data-account-id="personal-claude"]')!)
    expect(onSelect).toHaveBeenCalledWith(accounts[1])
  })
})

describe('Onda 2C · ProviderAccountsPanel multi-account management', () => {
  test('creates an isolated account via inline form, supports native sign-in, set default, and remove', async () => {
    let records: ProviderAccountRecord[] = [
      makeAccount({ id: 'default:claude', provider: 'claude', label: 'Default', isolated: false, isDefault: true }),
      makeAccount({ id: 'default:codex', provider: 'codex', label: 'Default', isolated: false, isDefault: true }),
      makeAccount({ id: 'default:antigravity', provider: 'antigravity', label: 'Default', isolated: false, isDefault: true })
    ]
    const login = vi.fn(async (ctx: AgentAccountContext): Promise<AgentAccountSnapshot> => ({
      provider: ctx.provider,
      scopeId: `scope:${ctx.provider}:${ctx.accountId ?? 'default'}`,
      accountId: ctx.accountId ?? null,
      state: 'connected',
      method: 'subscription',
      checkedAt: 50
    }))
    const createAccount = vi.fn(async (input: { provider: 'claude' | 'codex' | 'antigravity'; label: string }) => {
      const next = makeAccount({ id: 'trabalho-1', provider: input.provider, label: input.label, isolated: true, isDefault: false })
      records = [...records, next]
      return next
    })
    const setDefaultAccount = vi.fn(async (id: string) => {
      const target = records.find(r => r.id === id)!
      records = records.map(r => r.provider === target.provider ? { ...r, isDefault: r.id === id } : r)
      return records.find(r => r.id === id)!
    })
    const deleteAccount = vi.fn(async (id: string) => {
      records = records.filter(r => r.id !== id)
    })

    Object.defineProperty(window, 'oxe', {
      configurable: true,
      value: {
        agentAccount: {
          read: vi.fn(async (ctx: AgentAccountContext): Promise<AgentAccountSnapshot> => ({
            provider: ctx.provider,
            scopeId: `scope:${ctx.provider}:${ctx.accountId ?? 'default'}`,
            accountId: ctx.accountId ?? null,
            state: 'signed-out',
            method: 'unknown',
            checkedAt: 1
          })),
          login,
          logout: vi.fn(),
          cancel: vi.fn(),
          openBrowser: vi.fn(),
          submitCode: vi.fn(),
          onChanged: () => () => undefined,
          listAccounts: vi.fn(async () => [...records]),
          createAccount,
          setDefaultAccount,
          deleteAccount
        }
      }
    })

    render(<ProviderAccountsPanel workspaceId="ws-1" onClose={() => undefined} />)

    // Canvas renders once accounts load
    expect(await screen.findByLabelText(tt('accounts.multi.canvasLabel'))).toBeVisible()

    // Open inline "+ Add account" form and create "Trabalho"
    fireEvent.click(screen.getByRole('button', { name: tt('accounts.multi.addAccount') }))
    const form = document.querySelector('[data-ui="add-account-form"]') as HTMLFormElement
    expect(form).not.toBeNull()
    fireEvent.change(within(form).getByLabelText(tt('accounts.multi.labelInput')), { target: { value: 'Trabalho' } })
    fireEvent.click(within(form).getByRole('button', { name: tt('accounts.multi.createAction') }))

    await waitFor(() => expect(createAccount).toHaveBeenCalledWith({ provider: 'claude', label: 'Trabalho' }))

    const isolatedCard = await waitFor(() => {
      const node = document.querySelector('.thread-account-card[data-account-id="trabalho-1"]') as HTMLElement | null
      expect(node).not.toBeNull()
      return node!
    })

    // Immediate native browser sign-in into isolated folder
    fireEvent.click(within(isolatedCard).getByRole('button', { name: tt('accounts.multi.signIn') }))
    await waitFor(() => expect(login).toHaveBeenCalledWith({ provider: 'claude', workspaceId: 'ws-1', accountId: 'trabalho-1' }))

    // Set as default
    fireEvent.click(within(isolatedCard).getByRole('button', { name: tt('accounts.multi.setDefault') }))
    await waitFor(() => expect(setDefaultAccount).toHaveBeenCalledWith('trabalho-1'))

    // Remove isolated account
    fireEvent.click(within(isolatedCard).getByRole('button', { name: tt('accounts.multi.remove') }))
    await waitFor(() => expect(deleteAccount).toHaveBeenCalledWith('trabalho-1'))
  })
})

describe('Onda 2C · ThreadHeader account switcher chip visibility & switching', () => {
  const baseHeaderProps = (thread: ConversationThread) => ({
    thread,
    pending: false,
    running: false,
    onTogglePanel: () => undefined,
    onCommand: () => undefined,
    onDelegate: () => undefined,
    onPin: () => undefined
  })

  test('stays hidden for single-account default headers', () => {
    useAccountStore.setState({
      accounts: [makeAccount({ id: 'default:claude', provider: 'claude', label: 'Default', isolated: false, isDefault: true })],
      accountsLoaded: true
    })
    render(<ThreadHeader {...baseHeaderProps(makeThread())} />)
    expect(document.querySelector('[data-ui="thread-account-chip"]')).toBeNull()
  })

  test('renders switcher chip when multiple accounts exist and adopts snapshot on switch', async () => {
    const accounts: ProviderAccountRecord[] = [
      makeAccount({ id: 'default:claude', provider: 'claude', label: 'Default', isolated: false, isDefault: true }),
      makeAccount({ id: 'work-claude', provider: 'claude', label: 'Trabalho', isolated: true, isDefault: false }),
      makeAccount({ id: 'default:codex', provider: 'codex', label: 'Default', isolated: false, isDefault: true })
    ]
    useAccountStore.setState({ accounts, accountsLoaded: true })

    const nextSnapshot: ThreadSnapshot = {
      thread: makeThread({ id: 'thread-continued', title: 'Multi-account handoff', accountId: 'work-claude' }),
      events: []
    }
    const continueThread = vi.fn(async () => nextSnapshot)
    Object.defineProperty(window, 'oxe', {
      configurable: true,
      value: { agentAccount: { continueThread } }
    })

    render(<ThreadHeader {...baseHeaderProps(makeThread())} />)
    const chip = document.querySelector('[data-ui="thread-account-chip"]') as HTMLElement
    expect(chip).not.toBeNull()

    fireEvent.keyDown(chip, { key: 'Enter' })
    const item = await screen.findByRole('menuitemcheckbox', { name: 'Trabalho' })
    fireEvent.click(item)

    await waitFor(() => expect(continueThread).toHaveBeenCalledWith({
      threadId: 'thread-1',
      accountId: 'work-claude',
      provider: 'claude'
    }))
    await waitFor(() => expect(useThreadStore.getState().selectedId).toBe('thread-continued'))
  })
})

describe('Onda 2C · ThreadFailureCard quota-limit failover CTA', () => {
  const quotaEvent = {
    type: 'completed' as const,
    status: 'failed' as const,
    failure: { id: 'f-quota', occurredAt: Date.now(), code: 'usage' as const, message: 'Usage exhausted' }
  }

  test('offers a 1-click button when 1 alternate account exists and invokes continueThread + adopts snapshot', async () => {
    await changeLanguage('pt-BR')
    useAccountStore.setState({
      accounts: [
        makeAccount({ id: 'default:claude', provider: 'claude', label: 'Default', isolated: false, isDefault: true }),
        makeAccount({ id: 'personal-claude', provider: 'claude', label: 'Pessoal', isolated: true, isDefault: false })
      ],
      accountsLoaded: true
    })
    const continued: ThreadSnapshot = {
      thread: makeThread({ id: 'thread-failover-1', accountId: 'personal-claude' }),
      events: []
    }
    const continueThread = vi.fn(async () => continued)
    Object.defineProperty(window, 'oxe', {
      configurable: true,
      value: { agentAccount: { continueThread } }
    })

    render(<ThreadFailureCard event={quotaEvent} latest current threadId="thread-1" provider="claude" />)
    const btn = screen.getByRole('button', { name: 'Continuar em Pessoal' })
    expect(btn).toBeVisible()
    fireEvent.click(btn)

    await waitFor(() => expect(continueThread).toHaveBeenCalledWith({
      threadId: 'thread-1',
      accountId: 'personal-claude',
      provider: 'claude'
    }))
    await waitFor(() => expect(useThreadStore.getState().selectedId).toBe('thread-failover-1'))
  })

  test('offers a compact Menu when multiple alternate accounts exist and hides CTA for non-quota failures', async () => {
    await changeLanguage('pt-BR')
    useAccountStore.setState({
      accounts: [
        makeAccount({ id: 'default:claude', provider: 'claude', label: 'Default', isolated: false, isDefault: true }),
        makeAccount({ id: 'work-claude', provider: 'claude', label: 'Trabalho', isolated: true, isDefault: false }),
        makeAccount({ id: 'default:codex', provider: 'codex', label: 'Default', isolated: false, isDefault: true })
      ],
      accountsLoaded: true
    })
    const continued: ThreadSnapshot = {
      thread: makeThread({ id: 'thread-failover-2', provider: 'codex', accountId: 'default:codex' }),
      events: []
    }
    const continueThread = vi.fn(async () => continued)
    Object.defineProperty(window, 'oxe', {
      configurable: true,
      value: { agentAccount: { continueThread } }
    })

    const { rerender } = render(<ThreadFailureCard event={quotaEvent} latest current threadId="thread-1" provider="claude" />)
    const trigger = screen.getByRole('button', { name: 'Continuar em outra conta' })
    expect(trigger).toBeVisible()
    fireEvent.keyDown(trigger, { key: 'Enter' })

    const codexItem = await screen.findByRole('menuitem', { name: 'Codex · Padrão' })
    fireEvent.click(codexItem)
    await waitFor(() => expect(continueThread).toHaveBeenCalledWith({
      threadId: 'thread-1',
      accountId: 'default:codex',
      provider: 'codex'
    }))
    await waitFor(() => expect(useThreadStore.getState().selectedId).toBe('thread-failover-2'))

    // Non-quota failure hides the failover CTA
    rerender(
      <ThreadFailureCard
        event={{ type: 'completed', status: 'failed', failure: { id: 'f-net', occurredAt: Date.now(), code: 'network', message: 'Offline' } }}
        latest
        current
        threadId="thread-1"
        provider="claude"
      />
    )
    expect(document.querySelector('[data-ui="quota-failover-cta"]')).toBeNull()
  })
})
