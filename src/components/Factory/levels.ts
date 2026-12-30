/** Longest path, retaining plan order within each rank. Reject malformed graphs. */
export function levels<T extends { id: string; dependsOn: readonly string[] }>(nodes: readonly T[]): T[][] {
  const ranks = new Map<string, number>()
  const pending = new Map<string, number>()
  const children = new Map<string, string[]>()
  const ready: string[] = []
  for (const node of nodes) {
    if (pending.has(node.id)) return []
    pending.set(node.id, node.dependsOn.length)
    if (!node.dependsOn.length) ready.push(node.id)
    for (const parent of node.dependsOn) {
      const list = children.get(parent) ?? []
      list.push(node.id)
      children.set(parent, list)
    }
  }
  for (const id of ready) {
    for (const child of children.get(id) ?? []) {
      ranks.set(child, Math.max(ranks.get(child) ?? 0, (ranks.get(id) ?? 0) + 1))
      const left = pending.get(child)! - 1
      pending.set(child, left)
      if (!left) ready.push(child)
    }
  }
  if (ready.length !== nodes.length) return []
  const result: T[][] = []
  for (const node of nodes) (result[ranks.get(node.id) ?? 0] ??= []).push(node)
  return result
}
