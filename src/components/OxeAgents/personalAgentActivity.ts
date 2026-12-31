import type { MascotState } from '../../../shared/types/oxe-agents'
import type { ConversationThread } from '../../../shared/types/thread'
import type { OxePersonalAgentView } from '../../store/oxe-agents.store'

// One pass per thread snapshot, even when all 50 personal profiles are visible.
// A thread may identify a personal agent by either field. Approval always wins.
export function personalAgentActivity(threads: readonly Pick<ConversationThread, 'archived' | 'status' | 'customAgentId' | 'projectId'>[]) {
  const activity = new Map<string, MascotState>()
  function mark(slug: string, approval: boolean) {
    if (approval || !activity.has(slug)) activity.set(slug, approval ? 'needs-you' : 'working')
  }
  for (const thread of threads) {
    if (thread.archived || (thread.status !== 'approval' && thread.status !== 'running')) continue
    const approval = thread.status === 'approval'
    if (thread.customAgentId?.startsWith('personal:')) mark(thread.customAgentId.slice(9), approval)
    if (thread.projectId?.startsWith('oxeagent:')) mark(thread.projectId.slice(9), approval)
  }
  return (agent: Pick<OxePersonalAgentView, 'slug' | 'state'>): MascotState =>
    activity.get(agent.slug) ?? agent.state ?? 'idle'
}
