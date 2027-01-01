import type { CustomAgentMode } from '../../shared/types/custom-agents'
import { resolveAgentWorkspaceScope, type OxeAgentWorkspaceScope, type OxePersonalAgent } from '../../shared/types/oxe-agents'
import type { ThreadConfiguration, ThreadProjectSummary, ThreadProvider } from '../../shared/types/thread'
import type { Workspace } from '../../shared/types/workspace'
import type { OxePersonalAgentView } from '../store/oxe-agents.store'
import { i18n } from '../i18n'
import { toast } from '../ui/Toast'
import { useThreadStore } from '../store/thread.store'

export type LaunchableOxeAgent = OxePersonalAgent &
  Partial<Pick<OxePersonalAgentView, 'slug' | 'accountId' | 'mode' | 'defaultWorkspaceId' | 'workspaceScope'>>

function resolveProvider(provider?: string): ThreadProvider {
  if (provider === 'codex' || provider === 'antigravity') return provider
  return 'claude'
}

function resolveThreadMode(mode?: CustomAgentMode): ThreadConfiguration['mode'] | undefined {
  if (mode === 'plan' || mode === 'ask') return mode
  if (mode === 'agent') return 'default'
  return undefined
}

function resolveAgentSlug(agent: LaunchableOxeAgent): string {
  if (typeof agent.slug === 'string' && agent.slug.trim()) return agent.slug.trim()
  return agent.id
}

function normalizePath(value?: string): string {
  return (value ?? '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

function resolveLaunchTarget(options: {
  agent: LaunchableOxeAgent
  slug: string
  projects?: ThreadProjectSummary[]
  workspaces?: Workspace[]
  activeProjectId?: string
}): { projectId: string; rootPath?: string } {
  const { agent, slug, projects = [], workspaces = [], activeProjectId } = options
  const visibleProjects = projects.filter(item => !item.hidden && item.contexts.length > 0)
  const scope: OxeAgentWorkspaceScope = resolveAgentWorkspaceScope(agent.workspaceScope, agent.defaultWorkspaceId)

  if (scope === 'fixed' && agent.defaultWorkspaceId) {
    const byProjectId = visibleProjects.find(item => item.projectId === agent.defaultWorkspaceId)
    if (byProjectId) {
      return { projectId: byProjectId.projectId, rootPath: byProjectId.contexts[0]?.rootPath }
    }
    const ws = workspaces.find(item => item.id === agent.defaultWorkspaceId)
    if (ws) {
      const matchingProject = visibleProjects.find(item =>
        item.contexts.some(ctx => normalizePath(ctx.rootPath) === normalizePath(ws.rootPath))
      )
      if (matchingProject) {
        return { projectId: matchingProject.projectId, rootPath: ws.rootPath }
      }
      return { projectId: `ws:${ws.id}`, rootPath: ws.rootPath }
    }
  }

  if (scope === 'active') {
    const activeProject = (activeProjectId
      ? visibleProjects.find(item => item.projectId === activeProjectId)
      : undefined) ?? visibleProjects[0]
    if (activeProject) {
      return { projectId: activeProject.projectId, rootPath: activeProject.contexts[0]?.rootPath }
    }
  }

  return {
    projectId: `oxeagent:${slug}`,
    rootPath: agent.homePath
  }
}

/**
 * Starts a conversation for a personal agent respecting its configured workspaceScope
 * (`'fixed'`, `'active'`, or `'personal'` home `~/.oxespace/agents/<slug>`).
 */
export async function startOxeAgentChat(options: {
  agent: LaunchableOxeAgent
  direct?: boolean
  shouldSelect?: () => boolean
  initialPrompt?: string
  projects?: ThreadProjectSummary[]
  workspaces?: Workspace[]
  activeProjectId?: string
  leaveDraft?: () => void
  openAddProject?: () => void
}): Promise<string | null> {
  const { agent, initialPrompt, leaveDraft, projects, workspaces, activeProjectId } = options
  const api = window.oxe?.thread
  const failed = (): null => {
    toast({ title: i18n.t('thread:oxeAgents.launchFailed'), intent: 'danger' })
    return null
  }
  if (!api?.create || !api.configure) return failed()

  const slug = resolveAgentSlug(agent)
  const provider = resolveProvider(agent.provider)
  const target = options.direct ? { projectId: 'oxeagent:' + slug, rootPath: agent.homePath } : resolveLaunchTarget({ agent, slug, projects, workspaces, activeProjectId })

  const created = await api.create({
    projectId: target.projectId,
    rootPath: target.rootPath,
    provider,
    ...(agent.accountId ? { accountId: agent.accountId } : {})
  })

  const mode = resolveThreadMode(agent.mode)
  const config: ThreadConfiguration = {
    customAgentId: `personal:${slug}`,
    ...(agent.model ? { model: agent.model } : {}),
    ...(mode ? { mode } : {})
  }
  // Keep the original draft and never send as the unconfigured default agent.
  const snapshot = await api.configure(created.thread.id, config, created.thread.configurationRevision ?? 0)
    .catch(() => null)
  if (snapshot?.thread.id !== created.thread.id || snapshot.thread.customAgentId !== config.customAgentId) return failed()

  if (options.shouldSelect && !options.shouldSelect()) {
    void useThreadStore.getState().load()
    return snapshot.thread.id
  }
  leaveDraft?.()
  useThreadStore.getState().adopt(snapshot)
  const trimmedPrompt = initialPrompt?.trim()
  if (trimmedPrompt && api.send) {
    await api.send(snapshot.thread.id, trimmedPrompt)
  }
  return snapshot.thread.id
}

export function openOxeAgentThread(threadId: string, leaveDraft?: () => void): void {
  leaveDraft?.()
  void useThreadStore.getState().select(threadId)
}
