import { useMemo } from 'react'
import type { Workspace } from '../../../shared/types/workspace'

/** Index the filtered groups and keep the first workspace color for each root. */
export function useThreadProjectIndexes<T extends { id: string; name: string }>(
  groups: readonly T[],
  workspaces: readonly Workspace[]
) {
  const groupIndex = useMemo(() => {
    const counts = new Map<string, number>()
    for (const group of groups) counts.set(group.name, (counts.get(group.name) ?? 0) + 1)
    return { counts, byId: new Map(groups.map(group => [group.id, group])) }
  }, [groups])
  const colorByPath = useMemo(() => {
    const colors = new Map<string, Workspace['color']>()
    for (const ws of workspaces) if (!colors.has(ws.rootPath)) colors.set(ws.rootPath, ws.color)
    return colors
  }, [workspaces])
  return { groupIndex, colorByPath }
}
