import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { X } from 'lucide-react'
import { Button, FieldError, IconButton } from '../../ui'

interface Props {
  sites: { origin: string; expiresAt: number }[]
  canAdd: boolean
  url: string | null
  change: (origin: string, enabled: boolean) => Promise<void>
}

export function RoutineSiteOptions({ sites, canAdd, url, change }: Props) {
  const { t, i18n } = useTranslation('code')
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [now, setNow] = useState(Date.now)
  const rows = sites.filter(site => site.expiresAt > now)
  const next = Math.min(...rows.map(site => site.expiresAt))
  useEffect(() => {
    if (!Number.isFinite(next)) return
    const timer = setTimeout(() => setNow(Date.now()), Math.max(1, next - Date.now()))
    return () => clearTimeout(timer)
  }, [next, now])
  const page = URL.parse(url ?? '')
  const eligible = canAdd && page && ['http:', 'https:'].includes(page.protocol) &&
    ['localhost', '127.0.0.1', '[::1]'].includes(page.hostname) &&
    !page.username && !page.password && !rows.some(site => site.origin === page.origin)
  const update = async (origin: string, enabled: boolean) => {
    setBusy(true)
    setFailed(false)
    try { await change(origin, enabled) }
    catch { setFailed(true) }
    finally { setBusy(false) }
  }
  if (!eligible && !rows.length && !failed) return null
  return <div className="browser-local-sites" role="group" aria-label={t('agentBrowser.sites')}>
    {eligible && page && rows.length < 8 &&
      <Button size="sm" variant="secondary" disabled={busy} onClick={() => void update(page.origin, true)}>
        {t('agentBrowser.rememberLocal', {origin: page.origin})}
      </Button>}
    {rows.map(({origin, expiresAt}) =>
      <div key={origin}>
        <span>{origin} · {new Date(expiresAt).toLocaleString(i18n.language, {dateStyle:'short', timeStyle:'short'})}</span>
        <IconButton size="sm" icon={<X size={14} />} label={t('agentBrowser.forgetLocal', {origin})}
          disabled={busy} onClick={() => void update(origin, false)} />
      </div>
    )}
    {failed && <FieldError>{t('agentBrowser.siteError')}</FieldError>}
  </div>
}
