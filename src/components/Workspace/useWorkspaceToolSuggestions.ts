import { useEffect, useState } from 'react'
import { listFilesCached } from '../../lib/fileListCache'
import type { WorkbenchPanelId } from '../Workbench/panelCatalog'

/** Detects workspace stack markers (Dockerfile, Android Gradle) and pending Review Queue items for OxeCode's topbar. */
export function useWorkspaceToolSuggestions(workspaceId: string, rootPath: string | undefined, isActive: boolean): {
  suggestedNicheTools: WorkbenchPanelId[]
  reviewPendingCount: number
} {
  const [suggestedNicheTools, setSuggestedNicheTools] = useState<WorkbenchPanelId[]>([])
  const [reviewPendingCount, setReviewPendingCount] = useState(0)

  useEffect(() => {
    if (!isActive || !rootPath) return
    let alive = true
    void listFilesCached({ workspaceId, rootPath }).then(files => {
      if (!alive || !files) return
      const detected: WorkbenchPanelId[] = []
      const hasDocker = files.some(f => /(^|[\\/])(dockerfile|docker-compose\.ya?ml|compose\.ya?ml)$/i.test(f))
      const hasAndroid = files.some(f => /(^|[\\/])(android[\\/]|build\.gradle(\.kts)?$|settings\.gradle(\.kts)?$)/i.test(f))
      if (hasDocker) detected.push('containers')
      if (hasAndroid) detected.push('android')
      setSuggestedNicheTools(detected)
    }).catch(() => undefined)
    return () => { alive = false }
  }, [isActive, workspaceId, rootPath])

  useEffect(() => {
    if (!isActive) return
    const api = window.oxe?.schedules
    if (typeof api?.reviewQueue !== 'function') return
    let alive = true
    const refresh = () => {
      void Promise.resolve(api.reviewQueue?.()).then(summary => {
        if (alive && typeof summary?.count === 'number') setReviewPendingCount(summary.count)
      }).catch(() => undefined)
    }
    refresh()
    const off = typeof api.onChanged === 'function' ? api.onChanged(event => {
      if (typeof event?.reviewPendingCount === 'number') setReviewPendingCount(event.reviewPendingCount)
      else refresh()
    }) : undefined
    return () => { alive = false; if (typeof off === 'function') off() }
  }, [isActive])

  return { suggestedNicheTools, reviewPendingCount }
}
