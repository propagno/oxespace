import { i18n } from '../../i18n'
import { useCallback, useEffect, useMemo, useState, type ReactElement } from 'react'
import type { CommandContext, CommandRequestItem, ParsedCommandLine } from '../../../shared/command-bar'
import type { Workspace, WorkspacePane } from '../../../shared/types/workspace'
import type { AppView } from '../../keyboard/keybindings'
import { useSettingsStore } from '../../store/settings.store'
import { useSkillStore } from '../../store/skill.store'
import { useThreadStore } from '../../store/thread.store'
import { useThreadWorkbenchStore } from '../../store/thread-workbench.store'
import { useUIStore } from '../../store/ui.store'
import { useWorkspaceStore } from '../../store/workspace.store'
import { toast } from '../../ui/Toast'
import { useContributedCommands, type CommandPaletteAction } from '../../utils/commandRegistry'
import { OPEN_APPROVAL_QUEUE_EVENT } from '../Approvals/approvalsBoot'
import { CommandBar, type CommandBarPlace } from './CommandBar'

export interface CommandBarHostProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  applicationView: AppView
  selectMode: (mode: AppView) => void
  activeWorkspace: Workspace | null
  activePane: WorkspacePane | null
  /** What the "New terminal" button does. */
  onNewTerminal: () => void
  /** What "New conversation" does in OxeChat. */
  onNewConversation: () => void
  /** The palette's commands listed after ">"; the registry's when not given. */
  actions?: readonly CommandPaletteAction[]
  /** The workspaces it finds and opens; the workspace store's when not given. */
  workspaces?: readonly Workspace[]
  /** Panes, files and the like it finds with no prefix. */
  places?: readonly CommandBarPlace[]
  placeholder?: string
  initialQuery?: string
  /** How a workspace is opened; the workspace store's when not given. */
  onSelectWorkspace?: (id: string) => void
}

export function CommandBarHost({
  open,
  onOpenChange,
  applicationView,
  selectMode,
  activeWorkspace,
  activePane,
  onNewTerminal,
  onNewConversation,
  actions,
  workspaces: givenWorkspaces,
  places,
  placeholder,
  initialQuery,
  onSelectWorkspace
}: CommandBarHostProps): ReactElement {
  const skills = useSkillStore(state => state.skills)
  const storeWorkspaces = useWorkspaceStore(state => state.workspaces)
  const workspaces: readonly Workspace[] = givenWorkspaces ?? storeWorkspaces
  const setActiveWorkspace = useWorkspaceStore(state => state.setActiveWorkspace)
  const threadId = useThreadStore(state => state.snapshot?.thread.id)
  const threadWorkspaceId = useThreadStore(state => state.snapshot?.thread.workspaceId)
  const threadProjectId = useThreadStore(state => state.snapshot?.thread.projectId)
  const threadRootPath = useThreadStore(state => state.snapshot?.thread.rootPath)
  const projects = useThreadStore(state => state.projects)
  const contributed = useContributedCommands()
  const [requests, setRequests] = useState<CommandRequestItem[]>([])

  useEffect(() => {
    if (!open) return
    let alive = true
    window.oxe?.thread?.pendingRequestsAll?.()
      .then(items => {
        if (!alive) return
        setRequests((items ?? []).map(item => ({
          workspaceId: item.workspaceId,
          threadId: item.threadId,
          requestId: item.requestId
        })))
      })
      .catch(() => {
        if (alive) setRequests([])
      })
    return () => { alive = false }
  }, [open])

  const context = useMemo<CommandContext>(() => {
    const workspaceId = applicationView === 'thread'
      ? (threadWorkspaceId ?? activeWorkspace?.id ?? '')
      : (activeWorkspace?.id ?? threadWorkspaceId ?? '')
    const pane = activePane
      ? { id: activePane.id, agent: Boolean(activePane.agentProfileId || activePane.agentName) }
      : undefined
    return {
      workspaceId,
      threadId,
      pane,
      enabledSkills: skills.map(s => s.name),
      requests
    }
  }, [activePane, activeWorkspace?.id, applicationView, requests, skills, threadId, threadWorkspaceId])

  const handleRun = useCallback((parsed: ParsedCommandLine) => {
    if (parsed.kind === 'command') {
      if (parsed.id === 'terminal') {
        // A terminal belongs to a workspace of OxeCode; without one there is nowhere to open it.
        if (!activeWorkspace) { toast({ title: i18n.t('commandBar.hint.noWorkspace'), intent: 'warning' }); return }
        selectMode('code')
        onNewTerminal()
      } else if (parsed.id === 'new') {
        selectMode('thread')
        onNewConversation()
      } else if (parsed.id === 'theme') {
        const wanted = parsed.args.trim().toLowerCase()
        const dark = document.documentElement.dataset.mode === 'dark'
        useSettingsStore.getState().setAppearance(wanted === 'light' || wanted === 'dark' || wanted === 'system' ? wanted : dark ? 'light' : 'dark')
      } else if (parsed.id === 'pending') {
        window.dispatchEvent(new CustomEvent(OPEN_APPROVAL_QUEUE_EVENT))
      }
      return
    }
    if (parsed.kind === 'open') {
      const raw = parsed.query.trim()
      if (raw.startsWith('beside:')) {
        const threadId = raw.slice('beside:'.length).trim()
        if (threadId) {
          selectMode('thread')
          void useThreadStore.getState().openSecondary(threadId)
        }
        return
      }
      if (raw.startsWith('thread:')) {
        const threadId = raw.slice('thread:'.length).trim()
        if (threadId) {
          selectMode('thread')
          void useThreadStore.getState().select(threadId)
        }
        return
      }
      if (raw.startsWith('panel:')) {
        const panel = raw.slice('panel:'.length).trim()
        if (threadId && (panel === 'changes' || panel === 'terminal')) {
          selectMode('thread')
          useThreadWorkbenchStore.getState().setView(threadId, { panel })
        }
        return
      }
      const q = raw.toLowerCase()
      const openDestination = (dest: string): boolean => {
        if (dest === 'oxechat') { selectMode('thread'); return true }
        if (dest === 'oxecode') { selectMode('code'); return true }
        if (dest === 'oxeagents') { selectMode('agents'); return true }
        if (dest === 'oxequery') { selectMode('data'); return true }
        if (dest === 'settings' || dest === i18n.t('commandBar.destinations.settings').toLowerCase()) { useUIStore.getState().openSettingsPage('general'); return true }
        if (dest === 'approvals' || dest === i18n.t('commandBar.destinations.approvals').toLowerCase()) { window.dispatchEvent(new CustomEvent(OPEN_APPROVAL_QUEUE_EVENT)); return true }
        return false
      }
      if (openDestination(q)) return
      const match = workspaces.find(ws => ws.name.toLowerCase() === q)
        ?? workspaces.find(ws => ws.name.toLowerCase().startsWith(q))
        ?? workspaces.find(ws => ws.name.toLowerCase().includes(q))
      if (match) {
        if (onSelectWorkspace) onSelectWorkspace(match.id)
        else void setActiveWorkspace(match.id)
        selectMode('code')
        return
      }
      if (q) {
        const prefixDest = (['oxechat', 'oxecode', 'oxeagents', 'oxequery', 'settings', 'approvals'] as const).find(d => d.startsWith(q))
        if (prefixDest) openDestination(prefixDest)
      }
      return
    }

    if (parsed.kind === 'agent') {
      selectMode('thread')
      const threadApi = window.oxe?.thread
      if (!threadApi) return
      const project = projects.find(p => p.projectId === threadProjectId) ?? projects.find(p => !p.hidden)
      const rootPath = threadRootPath ?? project?.contexts[0]?.rootPath ?? activeWorkspace?.rootPath
      const projectId = project?.projectId ?? activeWorkspace?.id
      if (!projectId || !rootPath) return
      void threadApi.create({ projectId, rootPath, provider: parsed.provider }).then(created => {
        useThreadStore.getState().adopt(created)
        if (parsed.text.trim()) {
          void (threadApi.sendTyped ?? threadApi.send)(created.thread.id, parsed.text.trim())
        }
      })
    }
  }, [activeWorkspace, onNewConversation, onNewTerminal, onSelectWorkspace, projects, selectMode, setActiveWorkspace, threadId, threadProjectId, threadRootPath, workspaces])

  return (
    <CommandBar
      open={open}
      onOpenChange={onOpenChange}
      context={context}
      onRun={handleRun}
      actions={actions ?? contributed}
      workspaces={workspaces}
      places={places}
      placeholder={placeholder}
      initialQuery={initialQuery}
      showZeroQuery
    />
  )
}
