import type { ThreadProvider, ThreadSnapshot } from './thread'

export interface ProviderAccountRecord {
  id: string
  provider: ThreadProvider
  label: string
  email?: string | null
  planLabel?: string | null
  isolated: boolean
  isDefault: boolean
  createdAt: number
  updatedAt: number
}

export interface AgentAccountContext {
  provider: ThreadProvider
  workspaceId: string
  paneId?: string
  threadId?: string
  accountId?: string | null
}
export type AccountState = 'checking' | 'missing-cli' | 'signed-out' | 'connecting' | 'awaiting-browser' | 'awaiting-code' | 'connected' | 'expired' | 'unsupported' | 'error'
export interface AgentAccountSnapshot {
  provider: ThreadProvider
  scopeId: string
  accountId?: string | null
  state: AccountState
  method: 'subscription' | 'api' | 'other' | 'unknown'
  accountLabel?: string
  planLabel?: string
  checkedAt: number
  attemptId?: string
  canOpenBrowser?: boolean
  errorCode?: 'installation' | 'connection' | 'configuration' | 'timeout' | 'cancelled' | 'active-turn'
}
export interface AgentAccountApi {
  read(context: AgentAccountContext): Promise<AgentAccountSnapshot>
  login(context: AgentAccountContext): Promise<AgentAccountSnapshot>
  logout(context: AgentAccountContext): Promise<AgentAccountSnapshot>
  cancel(attemptId: string): Promise<void>
  submitCode(attemptId: string, code: string): Promise<void>
  openBrowser(attemptId: string): Promise<void>
  onChanged(listener: (snapshot: AgentAccountSnapshot) => void): () => void
  listAccounts?(provider?: ThreadProvider): Promise<ProviderAccountRecord[]>
  createAccount?(input: { provider: ThreadProvider; label: string }): Promise<ProviderAccountRecord>
  renameAccount?(id: string, label: string): Promise<ProviderAccountRecord>
  deleteAccount?(id: string): Promise<void>
  setDefaultAccount?(id: string): Promise<ProviderAccountRecord>
  continueThread?(input: { threadId: string; accountId: string }): Promise<ThreadSnapshot>
}
