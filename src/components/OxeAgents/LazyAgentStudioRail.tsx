import { Suspense } from 'react'
import { useTranslation } from 'react-i18next'
import { chunk, lazyFrom } from '../../lib/chunk'
import type { AgentStudioRailProps } from './AgentStudioRail'

const Rail = lazyFrom(chunk(() => import('./AgentStudioRail')), module => module.AgentStudioRail)

export function LazyAgentStudioRail(props: AgentStudioRailProps) {
  const { t } = useTranslation('common')
  return <Suspense fallback={<span role="status">{t('ui.loadingEllipsis')}</span>}><Rail {...props} /></Suspense>
}
