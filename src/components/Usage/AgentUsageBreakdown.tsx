import { useMemo, type CSSProperties, type ReactElement } from 'react'
import { MessageSquare } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useOxeAgentsStore } from '../../store/oxe-agents.store'
import { useThreadStore } from '../../store/thread.store'
import { Badge, EmptyState } from '../../ui'
import { SergipeMascot } from '../OxeAgents/mascots'
import { AgentProviderIcon } from '../Sidebar/AgentProviderIcon'
import styles from './UsageModal.module.css'

function asKnownProvider(value?: string): 'claude' | 'codex' | 'antigravity' | undefined {
  if (value === 'claude' || value === 'codex' || value === 'antigravity') return value
  return undefined
}

interface AgentBreakdownRow {
  id: string
  name: string
  role?: string
  provider?: 'claude' | 'codex' | 'antigravity'
  face?: { shape: string; color: string; eyeStyle: string }
  conversations: number
  activeNow: number
  sharePct: number
  isDirect?: boolean
}

/**
 * Per-agent activity & session share breakdown inside UsageModal (OpenBot-inspired).
 * Computes live stats from OxeAgents + ThreadStore with tabular figures and signature tint bars.
 */
export function AgentUsageBreakdown(): ReactElement {
  const { i18n } = useTranslation()
  const isPt = i18n.language === 'pt-BR'
  const agents = useOxeAgentsStore(state => state.agents)
  const threads = useThreadStore(state => state.threads)

  const { rows, totalConversations } = useMemo(() => {
    const counts = new Map<string, { total: number; active: number }>()
    let directTotal = 0
    let directActive = 0

    for (const thread of threads) {
      const slug = thread.projectId.startsWith('oxeagent:')
        ? thread.projectId.slice('oxeagent:'.length)
        : thread.customAgentId?.startsWith('personal:')
          ? thread.customAgentId.slice('personal:'.length)
          : null
      const active = thread.status === 'running' || thread.status === 'approval' ? 1 : 0
      if (!slug) {
        directTotal += 1
        directActive += active
        continue
      }
      const prev = counts.get(slug) ?? { total: 0, active: 0 }
      counts.set(slug, { total: prev.total + 1, active: prev.active + active })
    }

    const total = Math.max(1, threads.length)
    const built: AgentBreakdownRow[] = agents.map(agent => {
      const stats = counts.get(agent.slug) ?? counts.get(agent.id) ?? { total: 0, active: 0 }
      return {
        id: agent.id,
        name: agent.name,
        role: agent.role || undefined,
        provider: asKnownProvider(agent.provider),
        face: agent.face,
        conversations: stats.total,
        activeNow: stats.active,
        sharePct: threads.length > 0 ? Math.round((stats.total / total) * 100) : 0
      }
    })

    if (directTotal > 0) {
      built.push({
        id: '__direct__',
        name: isPt ? 'Conversas diretas (sem agente)' : 'Direct conversations (no agent)',
        conversations: directTotal,
        activeNow: directActive,
        sharePct: Math.round((directTotal / total) * 100),
        isDirect: true
      })
    }

    built.sort((a, b) => b.conversations - a.conversations || a.name.localeCompare(b.name))
    return { rows: built, totalConversations: threads.length }
  }, [agents, threads, isPt])

  if (rows.length === 0) {
    return (
      <EmptyState
        compact
        title={isPt ? 'Nenhum agente ou conversa registrada ainda' : 'No agents or conversations recorded yet'}
      >
        {isPt
          ? 'Crie um agente em OxeChat › Agentes para acompanhar a participação de cada um aqui.'
          : 'Create an agent in OxeChat › Agents to track each agent’s activity here.'}
      </EmptyState>
    )
  }

  return (
    <div className={styles.agentSection} data-testid="usage-by-agent">
      <div className={styles.agentSummary}>
        <div className={styles.kpiCard}>
          <span className={styles.kpiLabel}>{isPt ? 'Conversas totais' : 'Total conversations'}</span>
          <strong className={styles.kpiValue}>{totalConversations}</strong>
        </div>
        <div className={styles.kpiCard}>
          <span className={styles.kpiLabel}>{isPt ? 'Agentes pessoais' : 'Personal agents'}</span>
          <strong className={styles.kpiValue}>{agents.length}</strong>
        </div>
      </div>

      <div className={styles.agentTable} role="list" aria-label={isPt ? 'Uso por agente' : 'Usage by agent'}>
        {rows.map(row => (
          <div
            key={row.id}
            role="listitem"
            className={styles.agentRow}
            style={row.face?.color ? ({ '--row-tint': row.face.color } as CSSProperties) : undefined}
          >
            <div className={styles.agentRowHead}>
              <div className={styles.agentIdentity}>
                {row.isDirect ? (
                  <span className={styles.directIcon} aria-hidden="true">
                    <MessageSquare size={15} />
                  </span>
                ) : (
                  <SergipeMascot
                    face={row.face as never}
                    size={26}
                    state={row.activeNow > 0 ? 'working' : 'idle'}
                    decorative
                  />
                )}
                <div className={styles.agentCopy}>
                  <strong>{row.name}</strong>
                  {row.role && <span>{row.role}</span>}
                </div>
              </div>
              <div className={styles.agentMetrics}>
                {row.provider && <AgentProviderIcon provider={row.provider} size={13} />}
                {row.activeNow > 0 && (
                  <Badge intent="info">
                    {isPt ? `${row.activeNow} ativo` : `${row.activeNow} active`}
                  </Badge>
                )}
                <span className={styles.agentCount}>
                  {row.conversations} {isPt ? (row.conversations === 1 ? 'conversa' : 'conversas') : (row.conversations === 1 ? 'chat' : 'chats')}
                </span>
                <span className={styles.agentShare}>{row.sharePct}%</span>
              </div>
            </div>
            <div className={styles.shareTrack} aria-hidden="true">
              <span
                className={styles.shareFill}
                style={{ width: `${Math.max(row.conversations > 0 ? 4 : 0, row.sharePct)}%` }}
              />
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
