import { useEffect, useState } from 'react'
import type { DelegationTaskDetails } from '../../../shared/types/delegation'
import { Button, ErrorState } from '../../ui'
import { useCopy } from './labels'

export function FactoryTask({ workspaceId, taskId, revision, close }: {
  workspaceId: string; taskId: string; revision: number; close(): void
}) {
  const { t, date } = useCopy()
  const [details, set] = useState<DelegationTaskDetails | null>()
  const [retry, refresh] = useState(0)
  const api = window.oxe?.delegation
  useEffect(() => {
    if (!api?.details) return
    let active = true
    void api.details(workspaceId,taskId).then(result => {
      if (!active) return
      const task = result.task
      set(task.id === taskId && (task.originWorkspaceId ?? task.workspaceId) === workspaceId ? result : null)
    }).catch(() => { if (active) set(null) })
    return () => { active = false }
  }, [workspaceId,taskId,api,revision,retry])
  if (!api?.details) return <p>{t('factory.delegatedWorkUnavailable')}</p>
  if (details === undefined) return <p>{t('factory.loadingTask')}</p>
  if (!details) return <ErrorState compact title={t('factory.taskUnavailable')} onRetry={() => refresh(n => n + 1)}/>
  const { task, diffSummary, events } = details
  return <>
    <p>{task.branch} · {date(new Date(task.updatedAt).toISOString())}</p>
    {task.error && <p>{task.error}</p>}
    {task.lastReport && <p>{task.lastReport}</p>}
    {diffSummary && <details>
      <summary>{t('factory.viewChanges')} · {diffSummary.filesChanged} (+{diffSummary.insertions} −{diffSummary.deletions})</summary>
      <p>{diffSummary.summary}</p>
    </details>}
    {events.length > 0 && <details>
      <summary>{t('factory.viewLog')}</summary>
      {events.filter(e => e.taskId === taskId).map(e => <p key={e.cursor}>
        <small>{date(new Date(e.createdAt).toISOString())} · {e.kind}</small><br/>{e.text}
      </p>)}
    </details>}
    <Button size="sm" onClick={() => {
      close()
      window.dispatchEvent(new CustomEvent('oxe:open-delegations',{ detail:{workspaceId,taskId} }))
    }}>{t('factory.openDelegatedTask')}</Button>
  </>
}
