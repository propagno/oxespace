interface Session {
  id: string
  parentThreadId?: string | null
  archived?: boolean
  createdAt: number
}

/** Keep session order across sections, but never pull a hidden child into a visible group. */
export function threadBranches<T extends Session>(threads: readonly T[], order: ReadonlyMap<string, readonly string[]>) {
  const children = new Map<string, T[]>()
  for (const item of threads) {
    if (item.archived || !item.parentThreadId) continue
    const group = children.get(item.parentThreadId)
    if (group) group.push(item)
    else children.set(item.parentThreadId, [item])
  }
  for (const [parent, group] of children) {
    const rank = new Map((order.get(parent) ?? []).map((id, index) => [id, index]))
    group.sort((a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity)
      || a.createdAt - b.createdAt || a.id.localeCompare(b.id))
  }

  return function mapRows<R>(list: readonly T[], render: (thread: T, nested: R[]) => R): R[] {
    const visible = new Set(list.map(item => item.id))
    const seen = new Set<string>()
    const roots: R[] = []
    const visit = (item: T, depth: number, into: R[]) => {
      if (!visible.has(item.id) || seen.has(item.id)) return
      seen.add(item.id)
      const nested: R[] = []
      if (depth < 16) {
        for (const child of children.get(item.id) ?? []) visit(child, depth + 1, nested)
      }
      into.push(render(item, nested))
    }
    for (const item of list) {
      if (!item.parentThreadId || !visible.has(item.parentThreadId)) visit(item, 0, roots)
    }
    // Malformed cycles and excessively deep chains must not make sessions disappear.
    for (const item of list) if (!seen.has(item.id)) visit(item, 0, roots)
    return roots
  }
}

/** A pinned parent takes its visible family with it, without changing any stored pin. */
export function pinnedFamilyIds(threads: readonly (Session & { projectId: string; pinned?: boolean })[]) {
  const live = new Map(threads.filter(item => !item.archived).map(item => [item.id, item]))
  const pinned = new Set<string>()
  const descendants = new Map<string, string[]>()
  for (const item of live.values()) {
    if (item.pinned) pinned.add(item.id)
    if (!item.parentThreadId || live.get(item.parentThreadId)?.projectId !== item.projectId) continue
    const group = descendants.get(item.parentThreadId)
    if (group) group.push(item.id)
    else descendants.set(item.parentThreadId, [item.id])
  }
  // Set iteration includes newly added descendants and terminates even for cycles.
  for (const parent of pinned) for (const child of descendants.get(parent) ?? []) pinned.add(child)
  return pinned
}
