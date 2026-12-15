import { i18n } from '../i18n'
import { useThreadStore } from '../store/thread.store'
import { useTerminalStore } from '../store/terminal.store'
import { useUIStore } from '../store/ui.store'
import { toast } from '../ui/Toast'
import { threadError } from '../components/Threads/threadError'
import { OPEN_THREAD_EVENT } from './openThread'
import { resumeFromProject } from './resumeConversation'

const opening = new Set<string>()

export async function openPaneInChat(paneId: string, rootPath: string, busy: boolean): Promise<void> {
  if (opening.has(paneId)) return
  opening.add(paneId)
  try {
    if (busy) {
      toast({ title: i18n.t('code:paneMenu.busyAgentSession'), intent: 'warning' })
      return
    }
    let status = await window.oxe.terminal.status(paneId)
    // Discovery runs off the main loop. Wait only for this same terminal instance.
    const pty = status.sessionId
    for (const delay of [250, 750, 1500]) {
      if (!status.running || !pty || status.agentSession?.source !== 'notFound') break
      await new Promise(resolve => setTimeout(resolve, delay))
      status = await window.oxe.terminal.status(paneId)
      if (status.sessionId !== pty) throw Error(i18n.t('code:paneMenu.missingAgentSession'))
    }
    if (useTerminalStore.getState().panes[paneId]?.agentState === 'working') {
      toast({ title: i18n.t('code:paneMenu.busyAgentSession'), intent: 'warning' })
      return
    }
    const session = status.agentSession
    // The terminal's own sessionId identifies its PTY, never a provider conversation.
    if (!session || session.source === 'notFound' || !session.sessionId || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(session.sessionId)) {
      toast({ title: i18n.t('code:paneMenu.missingAgentSession'), intent: 'warning' })
      return
    }
    const api = window.oxe.thread
    if (!api?.command) throw Error(i18n.t('thread:commandDialog.resumeUnavailable'))
    const folder = status.launchDirectory || rootPath
    const project = await api.addProject(folder)
    const snapshot = await resumeFromProject(api, {
      projectId: project.projectId, provider: session.agent, rootPath: folder
    }, session.sessionId)
    const store = useThreadStore.getState()
    store.adopt(snapshot)
    void store.loadProjects()
    useUIStore.getState().closeOxeAgents()
    useUIStore.getState().setThreadSidebarTab('conversations')
    window.dispatchEvent(new CustomEvent(OPEN_THREAD_EVENT, { detail: { threadId: snapshot.thread.id } }))
  } catch (error) {
    toast({ title: i18n.t('thread:commandDialog.resumeUnavailable'), description: threadError(error), intent: 'danger' })
  } finally {
    opening.delete(paneId)
  }
}
