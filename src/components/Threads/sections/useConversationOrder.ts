import { useCallback, useState } from 'react'
import type { ConversationThread } from '../../../../shared/types/thread'

const key = (project: string) => 'oxe-thread-order:' + project

function readOrder(project: string): string[] {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(key(project)) ?? '[]')
    return Array.isArray(ids) ? ids.filter(id => typeof id === 'string') : []
  } catch { return [] }
}

export type PlaceConversation = (source: string, target: string, after: boolean) => void

/** Local sidebar preference. Move only visible siblings, retaining the slots of filtered and other-section rows. */
export function useConversationOrder() {
  const [orders, setOrders] = useState(() => new Map<string, string[]>())
  const arrange = useCallback((project: string, rows: ConversationThread[]) => {
    const rank = new Map((orders.get(project) ?? readOrder(project)).map((id, i) => [id, i]))
    // Newly created conversations precede the manual order. Streaming activity never changes it.
    return rows.sort((a, b) => (rank.get(a.id) ?? -1) - (rank.get(b.id) ?? -1)
      || b.createdAt - a.createdAt || a.id.localeCompare(b.id))
  }, [orders])

  const place = (project: string, all: readonly ConversationThread[], siblings: string[]): PlaceConversation =>
    (source, target, after) => {
      if (source === target || !siblings.includes(source) || !siblings.includes(target)) return
      const next = siblings.filter(id => id !== source)
      next.splice(next.indexOf(target) + Number(after), 0, source)
      const visible = new Set(siblings)
      let index = 0
      const ids = all.map(row => visible.has(row.id) ? next[index++] : row.id)
      setOrders(previous => new Map(previous).set(project, ids))
      try { localStorage.setItem(key(project), JSON.stringify(ids)) } catch { /* session only */ }
    }
  return { arrange, place }
}
