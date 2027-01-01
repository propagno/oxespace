import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import type { ConversationThread } from '../../../shared/types/thread'
import { useOxeAgentsStore, type OxePersonalAgentView } from '../../store/oxe-agents.store'
import { useThreadStore } from '../../store/thread.store'
import { runtimeOf } from './RuntimePicker'

export function AgentContext({ agent, thread }: { agent: OxePersonalAgentView; thread?: ConversationThread }) {
  const { t } = useTranslation('thread')
  const memory = useOxeAgentsStore(s => s.memoryByAgent[agent.id])
  const snapshot = useThreadStore(s => s.snapshot?.thread.id === thread?.id ? s.snapshot : null)
  const context = runtimeOf(snapshot?.thread ?? thread)?.context
  useEffect(() => { void useOxeAgentsStore.getState().loadMemory(agent.id) }, [agent.id])
  return <>
    <strong>{thread?.title || agent.name}</strong>
    {context && <p>{t('agentMode.sources', context)} {context.truncated && t('agentMode.partial')}</p>}
    <strong>{t('agentMode.decisions')}</strong>
    {snapshot?.events.filter(e => e.type === 'message' && e.role === 'user').slice(-5).map(e =>
      e.type === 'message' && <details key={e.id}><summary>{e.text.slice(0, 64)}</summary><p>{e.text}</p></details>)}
    <strong>{t('agentMode.memory')}</strong>
    <p>{memory?.summary || agent.role || t('agentMode.none')}</p>
    {memory?.facts?.map((fact, i) => <p key={i}>{fact}</p>)}
    <strong>{t('agentMode.location')}</strong>
    <code>{thread?.rootPath || agent.homePath}</code>
    <p>{t('agentMode.defaults')}</p>
  </>
}
