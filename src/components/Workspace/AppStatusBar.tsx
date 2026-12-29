import { FolderGit2, GitBranch, Moon, WifiOff } from 'lucide-react'
import { Suspense, useEffect, useMemo, useState, type ReactElement } from 'react'
import type { Workspace } from '../../../shared/types/workspace'
import { useTerminalStore } from '../../store/terminal.store'
import { useAgentStore } from '../../store/agent.store'
import { useGitBranch } from '../../hooks/useGitBranch'
import { chunk, lazyFrom } from '../../lib/chunk'
import { USAGE_CHUNK } from './usageChunk'
import { USAGE_PROVIDERS, type UsageProvider } from './usageProviders'
// Usage reads the provider's quota after first paint; OxeChat's view chunk loads it too (usageChunk.ts).
const UsageStatus = lazyFrom(USAGE_CHUNK, module => module.UsageStatus)
const ResourceStatus = lazyFrom(chunk(() => import('../Background/ResourceStatus')), module => module.ResourceStatus)
const AgentStatusBarContent = lazyFrom(chunk(() => import('./AgentStatusBarContent')), module => module.AgentStatusBarContent)
import { useConnectivity } from '../../hooks/useConnectivity'
import { cx } from '../../ui'
import styles from './AppStatusBar.module.css'
import { i18n } from '../../i18n'

const tc = i18n.getFixedT(null, 'code')

/** Infers a usage-tracked provider from a pane's runtime agent name, bound agentName, or profile id (OXE-470). */
function inferUsageProviderFromName(value: string | null | undefined): UsageProvider | null {
  const normalized = value?.trim().toLowerCase()
  if (!normalized) return null
  if (normalized.includes('claude')) return 'claude'
  if (normalized.includes('codex')) return 'codex'
  if (normalized.includes('antigravity') || /(^|[\s:/\\_-])agy($|[\s:/\\_-])/.test(normalized)) return 'antigravity'
  return null
}

interface AppStatusBarProps {
  workspace: Workspace | null
  activePaneId: string | null
  /** Thread passes its conversation's provider and folder; Code reads them from the active pane. */
  usageProvider?: UsageProvider | null
  rootPath?: string
  /** Personal agent mode (OxeAgents): shows active personal agent identity and folder instead of a Git workspace. */
  agentsMode?: boolean
  agentLabel?: string
  agentPath?: string
  /** Laid out as a row of the surface instead of over its bottom edge. */
  docked?: boolean
  /** Accepted for the callers; the version is in About OXESpace, never in the status bar (BRD-09). */
  appVersion?: string
  /** Clean first-run mode ("Nothing set up yet"). */
  firstRun?: boolean
}

export function AppStatusBar({
  activePaneId,
  workspace,
  usageProvider,
  rootPath,
  agentsMode,
  agentLabel,
  agentPath,
  docked,
  firstRun
}: AppStatusBarProps): ReactElement {
  const activePane = workspace?.panes.find((pane) => pane.id === activePaneId) ?? null
  const paneAgentName = activePane?.agentName ?? null
  const paneAgentProfileId = activePane?.agentProfileId ?? null
  const profiles = useAgentStore((state) => state.allProfiles)
  const runtimeAgentName = useTerminalStore((state) => (activePaneId ? state.panes[activePaneId]?.agentName ?? null : null))
  const detachedCount = useTerminalStore((state) => {
    let count = 0
    for (const entry of Object.values(state.panes)) {
      if (entry.detached) count += 1
    }
    return count
  })
  // The agent in use: Claude, Codex or Antigravity (profile lookup first, then runtime/pane agent name fallback).
  const paneProvider = useMemo(() => {
    const profile = paneAgentProfileId ? profiles.find((value) => value.agentProfileId === paneAgentProfileId) : undefined
    const providers = [profile?.provider, profile?.parentProvider]
    const fromProfile = USAGE_PROVIDERS.find(candidate => providers.includes(candidate)) ?? null
    if (fromProfile) return fromProfile
    return inferUsageProviderFromName(runtimeAgentName)
      ?? inferUsageProviderFromName(paneAgentName)
      ?? inferUsageProviderFromName(paneAgentProfileId)
  }, [paneAgentName, paneAgentProfileId, profiles, runtimeAgentName])
  const provider = usageProvider === undefined ? paneProvider : usageProvider
  const path = agentsMode ? null : (rootPath ?? workspace?.rootPath ?? null)
  const [settled, setSettled] = useState(false)
  useEffect(() => { if (firstRun || agentsMode) { setSettled(false); return } const id = window.setTimeout(() => setSettled(true), 250); return () => window.clearTimeout(id) }, [firstRun, path, agentsMode])
  const branchStatus = useGitBranch(workspace?.id ?? 'statusbar', path, Boolean(path && !firstRun && !agentsMode && settled))
  const branchLabel = agentsMode ? null : (branchStatus?.branch ?? branchStatus?.shortSha ?? null)

  const stopBackgroundSessions = (): void => {
    const store = useTerminalStore.getState()
    for (const [paneId, entry] of Object.entries(store.panes)) {
      if (!entry.detached) continue
      void window.oxe.terminal.stop({ paneId }).catch(() => undefined)
      store.removePane(paneId)
    }
  }

  const offline = useConnectivity() === 'offline'
  if (firstRun) {
    return (
      <footer className={cx('app-statusbar', styles.bar, styles.docked)} data-ui="status-bar" aria-label={tc('workspace.status.bar')}>
        <div className={styles.group}>
          <span className={styles.item}>{i18n.t('statusBar.nothingSetUpYet')}</span>
        </div>
      </footer>
    )
  }

  if (agentsMode || agentLabel) {
    return (
      <Suspense fallback={null}>
        <AgentStatusBarContent docked={docked} agentLabel={agentLabel} agentPath={agentPath} usageProvider={usageProvider} />
      </Suspense>
    )
  }

  const folderFallback = path ? path.replace(/\\/g, '/').split('/').filter(Boolean).pop() ?? path : tc('workspace.status.noProject')

  return (
    <footer className={cx('app-statusbar', styles.bar, docked && styles.docked)} data-ui="status-bar" aria-label={tc('workspace.status.bar')}>
      <div className={styles.group}>
        {workspace ? (
          <span className={cx(styles.item, styles.strong)} title={workspace.rootPath ?? workspace.name}>
            <FolderGit2 size={12} aria-hidden="true" />
            <span className={styles.workspaceName}>{workspace.name}</span>
          </span>
        ) : (
          <span className={cx(styles.item, styles.strong)} title={path ?? tc('workspace.status.noProject')}>
            <FolderGit2 size={12} aria-hidden="true" />
            <span className={styles.path}>{folderFallback}</span>
          </span>
        )}
        {branchLabel ? (
          <span className={cx(styles.item, styles.strong)} title={path ?? tc('workspace.status.noProject')}>
            <GitBranch size={12} aria-hidden="true" />
            <strong className={styles.branchName}>{branchLabel}</strong>
          </span>
        ) : null}
      </div>
      <div className={styles.group}>
        {settled && <Suspense fallback={null}><ResourceStatus /></Suspense>}
        {offline ? <span className={cx(styles.item, styles.offline)} role="status" title={i18n.t('ui.offline.message')} data-testid="offline-indicator"><WifiOff size={12} aria-hidden="true" />{i18n.t('ui.offline.title')}</span> : null}
        {settled ? <Suspense fallback={null}>
          <UsageStatus activeProvider={provider} />
        </Suspense> : null}
        {detachedCount > 0 ? (
          <button
            type="button"
            className={cx(styles.item, styles.action)}
            onClick={stopBackgroundSessions}
            title={tc('workspace.status.backgroundTitle', { count: detachedCount })}
            data-testid="background-sessions"
          >
            <Moon size={12} aria-hidden="true" />
            {tc('workspace.status.background', { count: detachedCount })}
          </button>
        ) : null}
      </div>
    </footer>
  )
}
