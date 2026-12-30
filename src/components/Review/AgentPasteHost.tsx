import { lazy, Suspense } from 'react'
import { useAgentPastePicker } from '../../lib/agentPastePicker'

const AgentPasteDialog = lazy(() => import('./AgentPasteDialog').then(module => ({ default: module.AgentPasteDialog })))

export function AgentPasteHost() {
  const picker = useAgentPastePicker(state => state.picker)
  if (!picker) return null
  return <Suspense fallback={null}>
    <AgentPasteDialog source={picker.source} prompt={picker.prompt} targets={picker.targets} onChoose={picker.choose} onCancel={() => picker.choose()} />
  </Suspense>
}
