import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { X } from 'lucide-react'
import { MAX_SAVED_SITES, siteOrigin } from '../../../shared/browser-sites'
import type { SavedSiteInput } from '../../../shared/types/browser-preview'
import { Button, FieldError, IconButton } from '../../ui'

interface Props {
  origins: string[]
  url: string | null
  canOpen: (origin: string) => boolean
  change: (operation: SavedSiteInput['operation'], origin: string) => Promise<void>
}

export function SavedSites({origins, url, canOpen, change}: Props) {
  const { t } = useTranslation('code')
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const current = siteOrigin(url)
  if (!current && !origins.length && !failed) return null

  const update: Props['change'] = async (operation, origin) => {
    setBusy(true)
    setFailed(false)
    try { await change(operation, origin) }
    catch { setFailed(true) }
    finally { setBusy(false) }
  }
  return <div className="browser-local-sites browser-saved-sites" role="group" aria-label={t('agentBrowser.savedSites')}>
    <span>{t('agentBrowser.savedSitesHint')}</span>
    {current && !origins.includes(current) && (origins.length >= MAX_SAVED_SITES
      ? <span>{t('agentBrowser.savedSitesFull')}</span>
      : <Button size="sm" variant="secondary" disabled={busy} onClick={() => void update('save', current)}>
          {t('agentBrowser.saveSite', {origin: current})}
        </Button>)}
    {origins.map(origin => <div key={origin}>
      <Button size="sm" variant="secondary" disabled={busy || !canOpen(origin)}
        onClick={() => void update('reopen', origin)}>{t('agentBrowser.reopenSite', {origin})}</Button>
      <IconButton size="sm" disabled={busy} icon={<X size={14} />} label={t('agentBrowser.removeSite', {origin})}
        onClick={() => void update('forget', origin)} />
    </div>)}
    {origins.some(origin => !canOpen(origin)) && <span>{t('agentBrowser.externalSiteHint')}</span>}
    {failed && <FieldError>{t('agentBrowser.savedSiteError')}</FieldError>}
  </div>
}
