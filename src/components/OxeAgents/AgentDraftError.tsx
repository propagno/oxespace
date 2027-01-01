import type { ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { useOxeAgentsStore } from '../../store/oxe-agents.store'
import { Button } from '../../ui'

export function AgentDraftError({ message }: { message: string }): ReactElement {
  const { t } = useTranslation('thread')
  const load = useOxeAgentsStore(state => state.load)
  const loading = useOxeAgentsStore(state => state.loading)
  return (
    <div role="alert">
      {message}{' '}
      <Button type="button" size="sm" variant="secondary" disabled={loading} onClick={() => { void load() }}>
        {t('oxeAgents.sidebar.refreshPersonal')}
      </Button>
    </div>
  )
}
