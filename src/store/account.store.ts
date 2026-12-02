import { create } from 'zustand'
import type { AgentAccountContext, AgentAccountSnapshot, ProviderAccountRecord } from '../../shared/types/agentAuth'
import type { ThreadProvider } from '../../shared/types/thread'

function withAccountId(context: AgentAccountContext, accountId?: string | null): AgentAccountContext {
  const resolved = accountId !== undefined ? accountId : context.accountId
  if (!resolved) {
    if (context.accountId === undefined) return context
    const { accountId: _omit, ...rest } = context
    return rest
  }
  return { ...context, accountId: resolved }
}

const key = (context: AgentAccountContext) => JSON.stringify(context)
const pending = new Map<string, Promise<void>>()
let eventVersion = 0
const scopeVersions = new Map<string, number>()

function response(state: AccountState, contextKey: string, status: AgentAccountSnapshot, started: number) {
  return {
    scopes: { ...state.scopes, [contextKey]: status.scopeId },
    snapshots: {
      ...state.snapshots,
      [status.scopeId]: (scopeVersions.get(status.scopeId) ?? 0) > started ? state.snapshots[status.scopeId] : status
    }
  }
}

interface AccountState {
  scopes: Record<string, string>
  snapshots: Record<string, AgentAccountSnapshot>
  accounts: ProviderAccountRecord[]
  accountsLoaded: boolean
  loadAccounts(): Promise<void>
  createAccount(provider: ThreadProvider, label: string): Promise<ProviderAccountRecord | null>
  renameAccount(id: string, label: string): Promise<ProviderAccountRecord | null>
  deleteAccount(id: string): Promise<boolean>
  setDefaultAccount(id: string): Promise<ProviderAccountRecord | null>
  read(context: AgentAccountContext, accountId?: string | null): Promise<void>
  refresh(context: AgentAccountContext, accountId?: string | null): Promise<void>
  login(context: AgentAccountContext, accountId?: string | null): Promise<void>
  logout(context: AgentAccountContext, accountId?: string | null): Promise<void>
  changed(snapshot: AgentAccountSnapshot): void
}

export const useAccountStore = create<AccountState>((set, get) => ({
  scopes: {},
  snapshots: {},
  accounts: [],
  accountsLoaded: false,
  changed: snapshot => {
    scopeVersions.set(snapshot.scopeId, ++eventVersion)
    set(state => ({ snapshots: { ...state.snapshots, [snapshot.scopeId]: snapshot } }))
  },
  loadAccounts: async () => {
    const listAccounts = window.oxe?.agentAccount?.listAccounts
    if (typeof listAccounts !== 'function') return
    try {
      const accounts = await listAccounts()
      set({ accounts: Array.isArray(accounts) ? accounts : [], accountsLoaded: true })
    } catch {
      // Keep previous list if listing fails transiently.
    }
  },
  createAccount: async (provider, label) => {
    const api = window.oxe?.agentAccount
    if (typeof api?.createAccount !== 'function') return null
    const created = await api.createAccount({ provider, label })
    if (typeof api.listAccounts === 'function') {
      try {
        const accounts = await api.listAccounts()
        set({ accounts: Array.isArray(accounts) ? accounts : [...get().accounts.filter(item => item.id !== created.id), created], accountsLoaded: true })
        return created
      } catch {
        // Fall through to optimistic state update.
      }
    }
    set(state => ({
      accounts: [...state.accounts.filter(item => item.id !== created.id), created],
      accountsLoaded: true
    }))
    return created
  },
  renameAccount: async (id, label) => {
    const api = window.oxe?.agentAccount
    if (typeof api?.renameAccount !== 'function') return null
    const updated = await api.renameAccount(id, label)
    if (typeof api.listAccounts === 'function') {
      try {
        const accounts = await api.listAccounts()
        set({ accounts: Array.isArray(accounts) ? accounts : get().accounts.map(item => item.id === updated.id ? updated : item), accountsLoaded: true })
        return updated
      } catch {
        // Fall through to local patch.
      }
    }
    set(state => ({
      accounts: state.accounts.map(item => item.id === updated.id ? updated : item),
      accountsLoaded: true
    }))
    return updated
  },
  deleteAccount: async id => {
    const api = window.oxe?.agentAccount
    if (typeof api?.deleteAccount !== 'function') return false
    await api.deleteAccount(id)
    if (typeof api.listAccounts === 'function') {
      try {
        const accounts = await api.listAccounts()
        set({ accounts: Array.isArray(accounts) ? accounts : get().accounts.filter(item => item.id !== id), accountsLoaded: true })
        return true
      } catch {
        // Fall through to local removal.
      }
    }
    set(state => ({
      accounts: state.accounts.filter(item => item.id !== id),
      accountsLoaded: true
    }))
    return true
  },
  setDefaultAccount: async id => {
    const api = window.oxe?.agentAccount
    if (typeof api?.setDefaultAccount !== 'function') return null
    const updated = await api.setDefaultAccount(id)
    if (typeof api.listAccounts === 'function') {
      try {
        const accounts = await api.listAccounts()
        set({ accounts: Array.isArray(accounts) ? accounts : get().accounts.map(item => item.provider === updated.provider ? { ...item, isDefault: item.id === updated.id } : item), accountsLoaded: true })
        return updated
      } catch {
        // Fall through to local default toggle.
      }
    }
    set(state => ({
      accounts: state.accounts.map(item =>
        item.provider === updated.provider
          ? { ...(item.id === updated.id ? updated : item), isDefault: item.id === updated.id }
          : item
      ),
      accountsLoaded: true
    }))
    return updated
  },
  read: async (context, accountId) => {
    const resolvedContext = withAccountId(context, accountId)
    const contextKey = key(resolvedContext)
    if (pending.has(contextKey)) return pending.get(contextKey)
    const started = eventVersion
    const run = async () => {
      try {
        const api = window.oxe?.agentAccount
        if (!api) throw Error('Unavailable')
        const status = await api.read(resolvedContext)
        set(state => response(state, contextKey, status, started))
      } catch {
        const status: AgentAccountSnapshot = {
          provider: resolvedContext.provider,
          scopeId: contextKey,
          ...(resolvedContext.accountId ? { accountId: resolvedContext.accountId } : {}),
          state: 'error',
          method: 'unknown',
          checkedAt: Date.now(),
          errorCode: 'connection'
        }
        set(state => ({ scopes: { ...state.scopes, [contextKey]: contextKey }, snapshots: { ...state.snapshots, [contextKey]: status } }))
      }
    }
    const promise = run().finally(() => pending.delete(contextKey))
    pending.set(contextKey, promise)
    await promise
  },
  refresh: async (context, accountId) => get().read(context, accountId),
  login: async (context, accountId) => {
    const resolvedContext = withAccountId(context, accountId)
    const started = eventVersion
    const status = await window.oxe!.agentAccount!.login(resolvedContext)
    set(state => response(state, key(resolvedContext), status, started))
  },
  logout: async (context, accountId) => {
    const resolvedContext = withAccountId(context, accountId)
    const started = eventVersion
    const status = await window.oxe!.agentAccount!.logout(resolvedContext)
    set(state => response(state, key(resolvedContext), status, started))
  }
}))

export function selectAccount(context: AgentAccountContext, accountId?: string | null) {
  const contextKey = key(withAccountId(context, accountId))
  return (state: AccountState) => state.snapshots[state.scopes[contextKey]]
}
