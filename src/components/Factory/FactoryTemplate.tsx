import { useRef, useState } from 'react'
import type { FactoryApi, FactorySnapshot } from '../../../shared/types/factory'
import { Button, TextField } from '../../ui'
import { useCopy } from './labels'

export function FactoryTemplate({ run, api, dirty }: { run:FactorySnapshot; api:FactoryApi; dirty:boolean }) {
  const { t } = useCopy()
  const [name, setName] = useState('')
  const [status, set] = useState<'ready'|'busy'|'saved'|'error'|'conflict'>('ready')
  const lock = useRef(false)
  const save = api.saveTemplate
  if (!save) return null
  const valid = /^[a-zA-Z0-9_:.@-]{1,128}$/.test(name)
  const submit = async () => {
    if (lock.current || dirty || !valid) return
    lock.current = true
    set('busy')
    try {
      const result = await save({ workspaceId:run.workspaceId, runId:run.runId, name,
        expectedRevision:run.revision, planRevision:run.planRevision })
      set(result.saved && result.name === name ? 'saved' : 'error')
    } catch (error) {
      set(error instanceof Error && error.message.includes('TEMPLATE_NAME_CONFLICT') ? 'conflict' : 'error')
    } finally { lock.current = false }
  }
  return <details>
    <summary>{t('factory.savePlanAsTemplate')}</summary>
    <p>{t('factory.savesThisValidatedVersionInThis')}</p>
    <TextField label={t('factory.templateName')} value={name} maxLength={128} disabled={status === 'busy'}
      hint={t('factory.lettersDigitsAnd')}
      onChange={event => { setName(event.target.value); set('ready') }}/>
    <Button size="sm" disabled={dirty || !valid || status === 'saved' || status === 'busy'} onClick={() => void submit()}>
      {t('factory.saveTemplate')}
    </Button>
    <span role="status">{status === 'saved' ? t('factory.templateSaved') :
      status === 'conflict' ? t('factory.nameAlreadyUsedChooseAnother') :
      status === 'error' ? t('factory.saveFailedCheckTheVersion') : ''}</span>
  </details>
}
