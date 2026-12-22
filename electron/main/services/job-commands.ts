import type { BackgroundManager } from './background.service'

/** Common launch boundary. Only the caller's trusted approval adapter supplies confirmation. */
export function startJob(manager: Pick<BackgroundManager, 'start'>, input: unknown, reviewed?: { root: string; cwd: string }) {
  if (!input || typeof input !== 'object') throw new Error('Invalid input')
  const { workspaceId, workspaceRootPath, command, label, paneRootPath, confirmed, allowQueue } = input as {
    workspaceId?: unknown; workspaceRootPath?: unknown; command?: unknown; label?: unknown; paneRootPath?: unknown; confirmed?: unknown; allowQueue?: unknown
  }
  if (typeof workspaceId !== 'string' || !workspaceId) throw new Error('workspaceId is required')
  if (!workspaceId.startsWith('thread:') && (typeof workspaceRootPath !== 'string' || !workspaceRootPath)) {
    throw new Error('workspaceRootPath is required')
  }
  if (typeof command !== 'string' || !command.trim()) throw new Error('command is required')
  const job = {
    workspaceId,
    workspaceRootPath: typeof workspaceRootPath === 'string' ? workspaceRootPath : '',
    command: command.trim(),
    label: typeof label === 'string' && label.trim() ? label.trim() : undefined,
    paneRootPath: typeof paneRootPath === 'string' && paneRootPath ? paneRootPath : null,
    confirmed: confirmed === true,
    ...(!reviewed && allowQueue === true ? { allowQueue: true } : {})
  }
  return reviewed ? manager.start(job, reviewed) : manager.start(job)
}

export function stopJob(manager: Pick<BackgroundManager, 'stop'>, jobId: unknown) {
  if (typeof jobId !== 'string' || !jobId) throw new Error('jobId is required')
  manager.stop(jobId)
}
