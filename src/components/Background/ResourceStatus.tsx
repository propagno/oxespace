import { Activity } from 'lucide-react'
import { lazy, Suspense, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { Button, Dialog } from '../../ui'
import { cpu, memory, resourceAlert, useResources } from './useResources'
import styles from './Resources.module.css'

const Panel = lazy(() => import('./ResourcePanel').then(m => ({ default: m.ResourcePanel })))

export function ResourceStatus(): ReactElement | null {
  if (!window.oxe?.diagnostics?.resourceUsage) return null
  return <Indicator />
}

function Indicator(): ReactElement | null {
  const state = useResources()
  const { sample } = state
  const alert = resourceAlert(state)
  const [open, setOpen] = useState(false)
  const { t } = useTranslation('code')
  if (!sample && !open) return null
  const title = t('resources.title')
  const metrics = sample ? `${sample.partial ? '≈ ' : ''}${sample.warming ? '…' : cpu(sample)} · ${memory(sample.memoryBytes)} · ${sample.processes} PID` : ''
  const note = alert ? t(alert === 'low' ? 'resources.low' : 'resources.high')
    : sample?.partial ? t('resources.partial') : [title, t('resources.ram')].join(' · ')
  return <>
    <Button size="sm" variant="ghost" type="button" className={styles.indicator} data-alert={alert} aria-label={[title, metrics, alert && note].filter(Boolean).join(' · ')} title={note}
      aria-haspopup="dialog" onClick={() => setOpen(true)}>
      {alert && <strong role="status" aria-label={note}>!</strong>}
      <Activity size={12} aria-hidden="true" />
      {sample && <span>{metrics}</span>}
    </Button>
    {open && <Dialog title={title} size="lg" onClose={() => setOpen(false)} testId="resource-monitor">
      <Suspense fallback={null}><Panel /></Suspense>
    </Dialog>}
  </>
}
