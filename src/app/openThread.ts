import { agentModeEnabled } from './agentMode'
import { useUIStore } from '../store/ui.store'
import { rememberSelection } from '../components/Agent/agentNavigation'
import { useEffect } from 'react'
import { useThreadStore } from '../store/thread.store'

/** The window event that takes the app to OxeChat on one conversation (OXE-332), as 'oxe:open-pane' does to OxeCode. */
export const OPEN_THREAD_EVENT = 'oxe:open-thread'

/** Listens to 'oxe:open-thread' while mounted: selects the 'thread' view and that conversation. App calls it. */
type Navigate = (view: 'thread' | 'agent') => void

export function openConversation(threadId: string, selectMode: Navigate) {
  const thread = useThreadStore.getState().threads?.find(item => item.id === threadId)
  const direct = agentModeEnabled && thread?.projectId?.startsWith('oxeagent:')
  if (direct) {
    rememberSelection(null, threadId)
    useUIStore.getState().setThreadSidebarTab('conversations')
    window.dispatchEvent(new Event('oxe:open-agent-direct'))
  }
  void useThreadStore.getState().select(threadId)
  selectMode(direct ? 'agent' : 'thread')
}

export function useOpenThreadListener(selectMode: Navigate): void {
  useEffect(() => {
    const open = (event: Event): void => {
      const threadId = (event as CustomEvent<{ threadId?: string }>).detail?.threadId
      if (typeof threadId !== 'string' || threadId.length === 0) return
      openConversation(threadId, selectMode)
    }
    window.addEventListener(OPEN_THREAD_EVENT, open)
    return () => window.removeEventListener(OPEN_THREAD_EVENT, open)
  }, [selectMode])
}
