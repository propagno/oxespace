import type { WorkspaceService } from './workspace.service'
import type { CreateWorkspaceInput } from '../../../shared/types/workspace'
import { checkWorkspaceRoot, normalizeWorkspaceRoot } from './workspace-root'
import { firstPolicyRead, prefetchFirstPolicyRead } from './policy/first-read'

export async function createWorkspace<T>(service: Pick<WorkspaceService, 'create'>, input: T, parse: (value: T) => CreateWorkspaceInput) {
  // A pasted path loses its surrounding spaces and quotes here, so every caller gets the same root.
  const rootPath = typeof (input as { rootPath?: unknown } | null)?.rootPath === 'string' ? normalizeWorkspaceRoot((input as { rootPath: string }).rootPath) : undefined
  // A root that is not an existing folder is refused before the service runs:
  // no row, no panes, and no terminals started in a folder that is not there.
  const root = rootPath === undefined ? undefined : checkWorkspaceRoot(rootPath)
  if (root && !root.ok) return root
  const parsed = parse(rootPath === undefined ? input : { ...input, rootPath })
  await prefetchFirstPolicyRead(parsed.rootPath)
  // The directory can move while Git runs. Validate again before writing.
  const current = checkWorkspaceRoot(parsed.rootPath)
  if (!current.ok) return current
  const created = service.create(parsed)
  // B7.4: the project's policy is read before any pane of it starts (the floor applies; what needs the person asks).
  if (created?.rootPath) firstPolicyRead(created.rootPath)
  return created
}

export function activateWorkspace(service: Pick<WorkspaceService, 'setActive'>, id: string) {
  if (typeof id !== 'string' || !id.trim()) throw new Error('A workspace id is required')
  return service.setActive(id)
}
