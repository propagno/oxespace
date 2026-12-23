import { sendStop, useStopStates } from './threadStopState'
import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button, ConfirmDialog, FieldError } from '../../ui'

/** Freeze the exact targets shown to the user. New tasks must never join a pending confirmation. */
export function ThreadBackgroundStop({ threadId, ids, occurrences }: { threadId: string; ids: string[]; occurrences?: ReadonlyMap<string, string> }) {
  const { t } = useTranslation('thread')
  const trigger = useRef<HTMLButtonElement>(null)
  const [targets, setTargets] = useState<{ id: string; key: string }[]>([])
  const [busy, setBusy] = useState(false)
  const keyOf = (id: string) => JSON.stringify([threadId, occurrences?.get(id), id])
  const keys = ids.map(keyOf)
  const states = useStopStates(keys)
  const available = ids.filter((_, index) => !states[index] || states[index] === 'failed')
  const errors = ids.filter((_, index) => states[index] === 'failed')
  const pending = targets.length > 0
  const changed = targets.some(({ id, key }) => !available.includes(id) || keyOf(id) !== key)
  const confirm = async () => {
    const stop = window.oxe.thread?.stopTask
    if (changed || busy || !stop) return
    setBusy(true)
    await Promise.all(targets.map(({ key, id }) => sendStop(key, () => stop(threadId, id))))
    setTargets([])
    setBusy(false)
  }
  return <>
    {states.some(state => state === 'sending' || state === 'requested') && <span role="status">{t('live.stopRequested')}</span>}
    <Button ref={trigger} variant="ghost" size="sm" disabled={busy || !available.length}
      onClick={() => setTargets(available.map(id => ({ id, key: keyOf(id) })))}>{t('live.stopTasks', { count: available.length || ids.length })}</Button>
    {errors.length > 0 && <FieldError className="thread-background-error">
      {t('live.stopFailed', { count: errors.length })} <bdi>{errors.join(', ')}</bdi>
    </FieldError>}
    {pending && <ConfirmDialog danger title={t('live.stopTitle', { count: targets.length })}
      description={t('live.stopDescription')} busy={busy} confirmDisabled={changed}
      error={changed && !busy ? t('live.targetsChanged') : undefined}
      confirmLabel={t('live.stopTasks', { count: targets.length })}
      cancelLabel={t('common.cancel')} onCancel={() => setTargets([])}
      returnFocusTo={() => trigger.current} onConfirm={() => void confirm()}>
      <ul className="thread-background-targets">{targets.map(({ key, id }) => <li key={key}><bdi>{id}</bdi></li>)}</ul>
    </ConfirmDialog>}
  </>
}
