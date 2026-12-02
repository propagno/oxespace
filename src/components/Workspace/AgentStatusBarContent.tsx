import { Sparkles, WifiOff } from 'lucide-react'
import { Suspense, useEffect, useMemo, useState, type ReactElement } from 'react'
import { useOxeAgentsStore } from '../../store/oxe-agents.store'
import { useConnectivity } from '../../hooks/useConnectivity'
import { chunk, lazyFrom } from '../../lib/chunk'
import { USAGE_CHUNK } from './usageChunk'
import { USAGE_PROVIDERS, type UsageProvider } from './usageProviders'
import { cx } from '../../ui'
import styles from './AppStatusBar.module.css'
import { i18n } from '../../i18n'

const tc = i18n.getFixedT(null, 'code')
const UsageStatus = lazyFrom(USAGE_CHUNK, module => module.UsageStatus)
const ThemeEasterEggBadge = lazyFrom(chunk(() => import('../Branding/ThemeEasterEggBadge')), module => module.ThemeEasterEggBadge)

function inferProvider(value: string | null | undefined): UsageProvider | null {
  const normalized = value?.trim().toLowerCase()
  if (!normalized) return null
  if (normalized.includes('claude')) return 'claude'
  if (normalized.includes('codex')) return 'codex'
  if (normalized.includes('antigravity') || /(^|[\s:/\\_-])agy($|[\s:/\\_-])/.test(normalized)) return 'antigravity'
  return null
}

export interface AgentStatusBarContentProps {
  docked?: boolean
  agentLabel?: string
  agentPath?: string
  usageProvider?: UsageProvider | null
}

export function AgentStatusBarContent({ docked, agentLabel, agentPath, usageProvider }: AgentStatusBarContentProps): ReactElement {
  const activePersonalAgent = useOxeAgentsStore(
    state => state.agents.find(agent => agent.id === state.selectedId) ?? state.agents[0] ?? null
  )
  const agentProvider = useMemo(() => {
    const candidate = activePersonalAgent?.provider
    return USAGE_PROVIDERS.find(item => item === candidate) ?? inferProvider(candidate)
  }, [activePersonalAgent?.provider])
  const provider = usageProvider === undefined ? agentProvider : usageProvider
  const [settled, setSettled] = useState(false)
  useEffect(() => {
    const id = window.setTimeout(() => setSettled(true), 250)
    return () => window.clearTimeout(id)
  }, [])
  const offline = useConnectivity() === 'offline'
  const resolvedAgentLabel = agentLabel ?? activePersonalAgent?.name ?? null
  const resolvedAgentPath = agentPath ?? (activePersonalAgent ? `~/.oxespace/agents/${activePersonalAgent.slug}` : null)

  return (
    <footer className={cx('app-statusbar', styles.bar, docked && styles.docked)} data-ui="status-bar" aria-label={tc('workspace.status.bar')}>
      <div className={styles.group}>
        <span
          className={cx(styles.item, styles.strong)}
          title={resolvedAgentPath ?? resolvedAgentLabel ?? 'OxeAgents'}
          data-testid="statusbar-agent"
        >
          <Sparkles size={12} aria-hidden="true" />
          <span className={styles.workspaceName}>{resolvedAgentLabel ?? 'OxeAgents'}</span>
          {resolvedAgentLabel && resolvedAgentPath ? (
            <>
              <span aria-hidden="true">·</span>
              <span className={styles.path}>{resolvedAgentPath}</span>
            </>
          ) : null}
        </span>
      </div>
      <div className={styles.group}>
        <Suspense fallback={null}><ThemeEasterEggBadge /></Suspense>
        {offline ? <span className={cx(styles.item, styles.offline)} role="status" title={i18n.t('ui.offline.message')} data-testid="offline-indicator"><WifiOff size={12} aria-hidden="true" />{i18n.t('ui.offline.title')}</span> : null}
        {settled ? <Suspense fallback={null}><UsageStatus activeProvider={provider} /></Suspense> : null}
      </div>
    </footer>
  )
}
