import { useCallback, useMemo, useSyncExternalStore } from 'react'
import type { ThreadPanel } from '../../store/thread-workbench.store'

// Only layout preferences belong here. A saved layout never opens a tool or
// selects a conversation. The actual tool lifetime belongs to the workbench.
export const TOOL_ORDER: readonly ThreadPanel[] = ['changes', 'plan', 'preview', 'terminal', 'requests']
export interface ToolLayout {
  version: 1
  left: boolean
  order: readonly ThreadPanel[]
  panelRatio?: number
  browserRatio?: number
}

const DEFAULT: ToolLayout = { version: 1, left: false, order: TOOL_ORDER }
const EVENT = 'oxe:project-tool-layout'
const ratio = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value > 0 && value < 1 ? value : undefined

export function parseToolLayout(raw: string | null): ToolLayout {
  if (!raw || raw.length > 1024) return DEFAULT
  try {
    const input = JSON.parse(raw)
    if (input?.version !== 1 || !Array.isArray(input.order) || input.order.length !== TOOL_ORDER.length ||
      !TOOL_ORDER.every(id => input.order.includes(id))) return DEFAULT
    return {
      version: 1, left: input.left === true, order: input.order,
      panelRatio: ratio(input.panelRatio), browserRatio: ratio(input.browserRatio)
    }
  } catch { return DEFAULT }
}

export function moveTool(order: readonly ThreadPanel[], source: ThreadPanel, target: ThreadPanel): readonly ThreadPanel[] {
  const from = order.indexOf(source)
  const to = order.indexOf(target)
  if (from < 0 || to < 0 || from === to) return order
  const next = order.slice()
  next.splice(from, 1)
  next.splice(to, 0, source)
  return next
}

export function toolLayoutKey(project: string, host: string): string | null {
  if (!project || !host) return null
  return 'oxe.tools.v1.' + JSON.stringify([host, project])
}

function subscribe(listener: () => void) {
  window.addEventListener(EVENT, listener)
  window.addEventListener('storage', listener)
  return () => {
    window.removeEventListener(EVENT, listener)
    window.removeEventListener('storage', listener)
  }
}

export function useToolLayout(project: string) {
  // Conversation projects currently have a local-only identity. Remote sessions
  // must supply their own verified host namespace before opting into layouts.
  const key = toolLayoutKey(project, 'local')
  const raw = useSyncExternalStore(subscribe, () => {
    try { return key ? localStorage.getItem(key) : null } catch { return null }
  }, () => null)
  const layout = useMemo(() => parseToolLayout(raw), [raw])
  const update = useCallback((patch: Partial<ToolLayout> | null) => {
    if (!key) return false
    try {
      if (patch) {
        const next = parseToolLayout(JSON.stringify({ ...layout, ...patch }))
        localStorage.setItem(key, JSON.stringify(next))
      } else localStorage.removeItem(key)
      window.dispatchEvent(new Event(EVENT))
      return true
    } catch { return false }
  }, [key, layout])
  return { layout, update, enabled: Boolean(key) }
}
