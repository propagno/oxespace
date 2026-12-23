import type { ThreadApi, ThreadSnapshot } from '../../shared/types/thread'
import { i18n } from '../i18n'
import { useThreadStore } from '../store/thread.store'

export async function resumeConversation(api: ThreadApi, sourceId: string, target: string): Promise<ThreadSnapshot> {
  const result = await api.command?.(sourceId, '/resume ' + target)
  if (result?.kind !== 'navigate' || !result.threadId) throw Error(i18n.t('thread:commandDialog.resumeUnavailable'))
  const snapshot = await api.read(result.threadId)
  if (snapshot.thread.id !== result.threadId || (snapshot.thread.id !== target && snapshot.thread.nativeSessionId?.toLowerCase() !== target.toLowerCase())) {
    throw Error(i18n.t('thread:commandDialog.resumeUnavailable'))
  }
  return snapshot
}

// /resume needs a project-scoped conversation. Never select its temporary host as a fallback.
export async function resumeFromProject(api: ThreadApi, input: Parameters<ThreadApi['create']>[0], target: string): Promise<ThreadSnapshot> {
  if (!api.command) throw Error(i18n.t('thread:commandDialog.resumeUnavailable'))
  const source = await api.create(input)
  let destination: ThreadSnapshot | undefined
  try {
    destination = await resumeConversation(api, source.thread.id, target)
    return destination
  } finally {
    if (destination?.thread.id !== source.thread.id) {
      const current = await api.read(source.thread.id).catch(() => undefined)
      if (current?.thread.id === source.thread.id && current.thread.status === 'idle' && !current.thread.nativeSessionId && !current.events.length) {
        await api.command(source.thread.id, '/delete confirm').catch(() => undefined)
      }
      void useThreadStore.getState().load().catch(() => undefined)
    }
  }
}
