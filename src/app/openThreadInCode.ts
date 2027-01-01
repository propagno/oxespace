import type { AgentProfile } from '../../shared/types/agent'
import type { ThreadProvider } from '../../shared/types/thread'
import type { Workspace } from '../../shared/types/workspace'
import { isSameRootPath } from '../../shared/utils/path'
import { normalizeOpenThreadInCodeTarget, type OpenThreadInCodeTarget } from '../components/Threads/threadMoreActions'
import { useAgentStore } from '../store/agent.store'
import { usePaneLayoutStore } from '../store/pane-layout.store'
import { useTerminalStore } from '../store/terminal.store'
import { useUIStore } from '../store/ui.store'
import { useWorkspaceStore } from '../store/workspace.store'

const NATIVE_SESSION_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MAX_PANE_TITLE_LENGTH = 60

export interface ThreadCodeLaunch {
  provider: ThreadProvider
  command: string
  sessionId: string | null
}

/** Builds the CLI launch command that reopens a Thread's native session (or fresh provider CLI) inside OxeCode. */
export function buildThreadCodeLaunch(provider?: ThreadProvider, nativeSessionId?: string | null): ThreadCodeLaunch | null {
  if (!provider) return null
  const bin = provider === 'antigravity' ? 'agy' : provider
  const sessionId = typeof nativeSessionId === 'string' && NATIVE_SESSION_UUID.test(nativeSessionId.trim())
    ? nativeSessionId.trim()
    : null
  if (!sessionId) return { provider, command: bin, sessionId: null }
  const args = provider === 'codex'
    ? ['resume', sessionId, '--no-alt-screen']
    : ['--resume', sessionId]
  return { provider, command: [bin, ...args].join(' '), sessionId }
}

function findProviderProfile(profiles: readonly AgentProfile[], provider: ThreadProvider): AgentProfile | null {
  const candidates = profiles.filter((profile) => profile.provider === provider && !profile.parentProvider)
  return candidates.find((profile) => profile.isBuiltin) ?? candidates[0] ?? null
}

function cleanPaneTitle(title: string | null | undefined): string | null {
  const trimmed = title?.trim()
  if (!trimmed) return null
  return trimmed.length > MAX_PANE_TITLE_LENGTH ? `${trimmed.slice(0, MAX_PANE_TITLE_LENGTH - 1).trimEnd()}…` : trimmed
}

export interface OpenThreadInCodeHost {
  setFirstRunExited: (exited: boolean) => void
  setApplicationView: (view: 'code') => void
}

/**
 * Opens a conversation's folder in OxeCode and, when provider/session metadata is present,
 * focuses the existing terminal pane already hosting that native session or launches it in a clean/new pane.
 */
export async function openThreadInCode(target: OpenThreadInCodeTarget, host: OpenThreadInCodeHost): Promise<void> {
  const request = normalizeOpenThreadInCodeTarget(target)
  if (!request) return

  const wsStore = useWorkspaceStore.getState()
  const platform = window.oxe.app.platform
  const existingList = await window.oxe.workspace.list()
  const existing = existingList.find((workspace) => isSameRootPath(workspace.rootPath, request.path, platform))

  let workspace: Workspace
  let createdWorkspace = false
  if (existing) {
    if (!wsStore.workspaces.some((item) => item.id === existing.id)) {
      await wsStore.bootstrap()
    }
    await useWorkspaceStore.getState().setActiveWorkspace(existing.id)
    workspace = useWorkspaceStore.getState().workspaces.find((item) => item.id === existing.id) ?? existing
  } else {
    workspace = await wsStore.createWorkspace({ rootPath: request.path, layoutPreset: 1, autoStart: true })
    createdWorkspace = true
  }

  const launch = buildThreadCodeLaunch(request.provider, request.nativeSessionId)
  if (!launch) {
    host.setFirstRunExited(true)
    host.setApplicationView('code')
    return
  }

  if (useAgentStore.getState().allProfiles.length === 0) {
    await useAgentStore.getState().loadProfiles().catch(() => undefined)
  }

  const terminalPanes = workspace.panes.filter((pane) => pane.type === 'terminal' && pane.rowIndex >= 0 && pane.columnIndex >= 0)
  const statuses = await Promise.all(
    terminalPanes.map(async (pane) => {
      try {
        const status = await window.oxe.terminal.status?.(pane.id)
        return [pane.id, status ?? null] as const
      } catch {
        return [pane.id, null] as const
      }
    })
  )
  const statusByPane = new Map(statuses)

  if (launch.sessionId) {
    const existingSessionPane = terminalPanes.find((pane) => {
      const session = statusByPane.get(pane.id)?.agentSession
      return Boolean(session && session.source !== 'notFound' && session.sessionId.toLowerCase() === launch.sessionId!.toLowerCase())
    })
    if (existingSessionPane) {
      const paneStatus = statusByPane.get(existingSessionPane.id)
      const terminalStore = useTerminalStore.getState()
      if (!paneStatus?.running) {
        terminalStore.setStatus(existingSessionPane.id, 'idle')
        terminalStore.setPendingCommand(existingSessionPane.id, launch.command)
      }
      useUIStore.getState().setActivePane(existingSessionPane.id)
      terminalStore.setActivePaneId(existingSessionPane.id)
      host.setFirstRunExited(true)
      host.setApplicationView('code')
      return
    }
  }

  let targetPaneId: string | null
  if (createdWorkspace) {
    targetPaneId = terminalPanes[0]?.id ?? workspace.panes[0]?.id ?? null
  } else {
    const cleanIdlePane = terminalPanes.find((pane) => {
      if (pane.agentProfileId || pane.originPaneId) return false
      const status = statusByPane.get(pane.id)
      if (status?.running) return false
      if (status?.agentSession && status.agentSession.source !== 'notFound') return false
      const localStatus = useTerminalStore.getState().getStatus(pane.id).status
      return localStatus !== 'running' && localStatus !== 'starting'
    })
    if (cleanIdlePane) {
      targetPaneId = cleanIdlePane.id
    } else {
      const activePaneId = useUIStore.getState().activePaneId
      const anchorId = (activePaneId && terminalPanes.some((pane) => pane.id === activePaneId) ? activePaneId : terminalPanes[0]?.id) ?? null
      if (anchorId) usePaneLayoutStore.getState().reserveSplit(workspace.id, anchorId, 'vertical')
      try {
        targetPaneId = await useWorkspaceStore.getState().createPane(workspace.id, anchorId ?? undefined)
      } catch (error) {
        if (anchorId) usePaneLayoutStore.getState().cancelReservedSplit(workspace.id, anchorId, 'vertical')
        throw error
      }
    }
  }

  if (!targetPaneId) {
    host.setFirstRunExited(true)
    host.setApplicationView('code')
    return
  }

  const terminalStore = useTerminalStore.getState()
  terminalStore.setStatus(targetPaneId, 'idle')
  terminalStore.setPendingCommand(targetPaneId, launch.command)
  useUIStore.getState().setActivePane(targetPaneId)
  terminalStore.setActivePaneId(targetPaneId)
  host.setFirstRunExited(true)
  host.setApplicationView('code')

  const profile = findProviderProfile(useAgentStore.getState().allProfiles, launch.provider)
  const paneTitle = cleanPaneTitle(request.title)
  const metaUpdates: Promise<unknown>[] = []
  if (profile) {
    metaUpdates.push(useWorkspaceStore.getState().setPaneAgent(targetPaneId, profile.agentProfileId, { preserveSession: true }))
  }
  if (paneTitle) {
    metaUpdates.push(useWorkspaceStore.getState().updatePaneName(targetPaneId, paneTitle))
  }
  if (metaUpdates.length > 0) {
    await Promise.allSettled(metaUpdates)
  }
}
