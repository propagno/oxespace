import type { ConversationThread, ThreadProjectSummary } from '../../../shared/types/thread'
import { displayThreadTitle } from './threadTitle'

interface RecentOptions {
  threads: readonly ConversationThread[]
  projects: readonly ThreadProjectSummary[]
  excludedProjects: readonly string[]
  open: readonly (string | null)[]
  agentName: (thread: ConversationThread) => string | undefined
}

/** Keep pinned and nested conversations in their tree. These shortcuts only
 * reference available sessions and always follow the normal selection path. */
export function recentThreadOptions({ threads, projects, excludedProjects, open, agentName }: RecentOptions) {
  const hidden = new Set(excludedProjects)
  const names = new Map<string, string>()
  for (const project of projects) {
    if (project.hidden) hidden.add(project.projectId)
    else names.set(project.projectId, project.displayName)
  }
  const seen = new Set(open)
  const sessions = threads
    .filter(item => !item.archived && !hidden.has(item.projectId) && !seen.has(item.id))
    .sort((a, b) => b.updatedAt - a.updatedAt)
  const result = []
  for (const item of sessions) {
    if (seen.has(item.id)) continue
    seen.add(item.id)
    const label = displayThreadTitle(item.title)
    const hint = agentName(item) || names.get(item.projectId) || item.rootPath
    result.push({ id: item.id, label, hint })
    if (result.length === 8) break
  }
  return result
}
