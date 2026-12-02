import { Suspense, useEffect, useState, type ReactElement } from 'react'
import type { DelegationCreateDraft } from '../../shared/types/delegation'
import { chunk, lazyFrom } from '../lib/chunk'
import { useOxeAgentsStore } from '../store/oxe-agents.store'
import { useUIStore } from '../store/ui.store'
import { useWorkspaceStore } from '../store/workspace.store'

const DelegationCreateDialog = lazyFrom(
  chunk(() => import('../components/Delegation/DelegationCreateDialog')),
  m => m.DelegationCreateDialog
)

interface DraftEntry {
  id: number
  draft: DelegationCreateDraft
}

/**
 * Lazy-mounted listener host for MCP-driven UI launches (`oxespace_delegation_open`
 * and `oxespace_oxeagent_open`). Kept out of the renderer entry chunk so `App.tsx`
 * stays under its bundle and line budgets.
 */
export function McpUiLaunchHost(): ReactElement | null {
  const activeWorkspaceId = useWorkspaceStore(state => state.activeWorkspaceId)
  const [draftEntry, setDraftEntry] = useState<DraftEntry | null>(null)

  useEffect(() => {
    const offDelegation = window.oxe?.delegation?.onOpenCreateDialog?.(draft => {
      setDraftEntry(current => ({ id: (current?.id ?? 0) + 1, draft }))
    })
    const offOxeAgent = window.oxe?.oxeAgents?.onOpenAgent?.(request => {
      useOxeAgentsStore.getState().setPendingLaunch(request)
      useUIStore.getState().openOxeAgents()
    })
    return () => {
      offDelegation?.()
      offOxeAgent?.()
    }
  }, [])

  if (!draftEntry) return null

  return (
    <Suspense fallback={null}>
      <DelegationCreateDialog
        key={draftEntry.id}
        workspaceId={draftEntry.draft.workspaceId ?? activeWorkspaceId ?? ''}
        origin={draftEntry.draft.origin}
        initialDraft={draftEntry.draft}
        onClose={() => setDraftEntry(null)}
      />
    </Suspense>
  )
}
