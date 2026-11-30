import { Suspense, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import type { ThreadProvider } from '../../../shared/types/thread'
import { LoadingState, SegmentedControl } from '../../ui'
import { useThreadWorkbenchStore, type ThreadChangesCompare as CompareChoice } from '../../store/thread-workbench.store'
import { lazyFrom } from '../../lib/chunk'
import { SHARED_PANEL_CHUNKS } from '../../lib/panelChunks'
import { PlacesChanges, type PlacesSend } from './PlacesChanges'
import './ThreadChangesCompare.css'

const ChangesPanel = lazyFrom(SHARED_PANEL_CHUNKS.changes, module => module.ChangesPanel)

/**
 * OXE-579: the conversation's Changes tab, with the comparison to show. "Onde a tarefa começou" (the default) is the
 * places view (PlacesChanges); "Comparar branches" is OxeCode's ChangesPanel, with its own picker (mode, base ⇄ head),
 * line comments sent in a batch to the conversation and the review by another agent. The choice is kept per
 * conversation (thread-workbench store, persisted); the pair of refs is ChangesPanel's own, kept per checkout.
 */
export function ThreadChangesCompare({ threadId, workspaceId, rootPath, currentProvider, onSend, onByTurn }: {
  threadId: string
  workspaceId: string
  rootPath: string
  currentProvider?: ThreadProvider
  onSend?: PlacesSend
  onByTurn?: () => void
}): ReactElement {
  const { t } = useTranslation('thread')
  const compare: CompareChoice = useThreadWorkbenchStore(state => state.views[threadId]?.compare) ?? 'task'
  const choose = (value: CompareChoice): void => { useThreadWorkbenchStore.getState().setView(threadId, { compare: value }) }
  return <div className="thread-changes-compare" data-compare={compare}>
    <div className="thread-changes-compare-bar">
      <SegmentedControl<CompareChoice> label={t('workbench.compare.label')} value={compare} onChange={choose} options={[
        { value: 'task', label: t('workbench.compare.task') },
        { value: 'branches', label: t('workbench.compare.branches') }
      ]} />
    </div>
    {compare === 'branches'
      ? <Suspense fallback={<LoadingState label={t('workbench.loadingChanges')} />}><ChangesPanel workspaceId={workspaceId} rootPath={rootPath} threadId={threadId} currentProvider={currentProvider} onSendComments={onSend ? async text => (await onSend(text)) !== false : undefined} /></Suspense>
      : <PlacesChanges threadId={threadId} workspaceId={workspaceId} onSend={onSend} onByTurn={onByTurn} />}
  </div>
}
