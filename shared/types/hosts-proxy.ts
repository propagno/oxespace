export interface HostsProxyRow {
  host: string
  port: number
  count: number
  lastSeen: number
  firstSeen: number
  conversationId?: string
  conversationTitle?: string
}

export type HostsProxyStateKind = 'running' | 'stopped' | 'failed'

export interface HostsProxyStatus {
  enabled: boolean
  state: HostsProxyStateKind
  reason?: import('../messages').MainMessage
  hosts: HostsProxyRow[]
}

export interface HostsProxyApi {
  state(): Promise<HostsProxyStatus>
  setEnabled(enabled: boolean): Promise<HostsProxyStatus | void>
  clear(): Promise<HostsProxyStatus | void>
  retry(): Promise<HostsProxyStatus | void>
  onChanged(listener: (status?: HostsProxyStatus) => void): () => void
}
