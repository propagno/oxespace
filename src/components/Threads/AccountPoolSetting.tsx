import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { AccountPoolStrategy } from '../../../shared/types/thread'
import { Notice, Select } from '../../ui'
import { humanizeError } from '../../utils/humanizeError'

const STRATEGIES: readonly AccountPoolStrategy[] = ['off', 'fillFirst', 'spread']

/**
 * B4 · How conversations use a provider's several accounts: off, the accounts in order (fill first) or the least used
 * (spread). A limit on one account then moves the conversation to another account of the same model before any backup
 * model. Hidden in an app without the setting.
 */
export function AccountPoolSetting() {
  const { t } = useTranslation('thread')
  const api = window.oxe?.thread
  const [value, setValue] = useState<AccountPoolStrategy | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!api?.accountPool) return
    let live = true
    api.accountPool().then(next => { if (live) setValue(next) }, () => { if (live) setValue(null) })
    return () => { live = false }
  }, [api])

  if (!api?.setAccountPool || value === null) return null
  const change = async (next: AccountPoolStrategy) => {
    if (saving) return
    const before = value
    setValue(next)
    setError('')
    setSaving(true)
    try { setValue(await api.setAccountPool!(next)) } catch (cause) { setValue(before); setError(humanizeError(cause, t('accounts.pool.failed'))) } finally { setSaving(false) }
  }
  return <div className="thread-account-pool" data-testid="account-pool-setting">
    <Select label={t('accounts.pool.label')} value={value} disabled={saving} onChange={event => void change(event.target.value as AccountPoolStrategy)}
      options={STRATEGIES.map(strategy => ({ value: strategy, label: t(`accounts.pool.${strategy}`) }))} />
    <p className="thread-config-hint">{t(`accounts.pool.${value}Hint`)}</p>
    {error && <Notice intent="danger">{error}</Notice>}
  </div>
}
