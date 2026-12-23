import { Bell } from 'lucide-react'
import { Suspense, useEffect, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { OPEN_ACTIVITY_CENTER_EVENT } from '../../commands/activity.events'
import { useKeybindings, withShortcut } from '../../keyboard/keybindings'
import { unreadActivityCount, useActivityStore } from '../../store/activity.store'
import { chunk, lazyFrom } from '../../lib/chunk'
import { Badge, Button, cx, LoadingState, Popover } from '../../ui'
import { ErrorBoundary } from '../common/ErrorBoundary'
import type { ActivityView } from './openActivityTarget'
import styles from './ActivityCenter.module.css'

const PANEL = chunk(() => import('./ActivityPanel'))
const ActivityPanel = lazyFrom(PANEL, module => module.ActivityPanel)
const preloadPanel = (): void => { void PANEL.load().catch(() => undefined) }

/**
 * The bell in the title bar: its unread count, its shortcut, and the popover around ActivityPanel, which loads on its
 * own the first time the bell is pointed at, focused or opened.
 */
export function ActivityCenter({ onSelectView }: { onSelectView: (view: ActivityView) => void }): ReactElement {
  const { t } = useTranslation()
  const items = useActivityStore(state => state.items)
  const [open, setOpen] = useState(false)
  const unread = unreadActivityCount(items)

  useKeybindings({ 'activity.open': () => setOpen(value => !value) })
  useEffect(() => {
    const show = (): void => setOpen(true)
    window.addEventListener(OPEN_ACTIVITY_CENTER_EVENT, show)
    return () => window.removeEventListener(OPEN_ACTIVITY_CENTER_EVENT, show)
  }, [])

  const title = t('activity.title')
  const label = unread ? t('activity.unread', { count: unread }) : title
  return <Popover open={open} onOpenChange={setOpen} align="end" label={title} className={styles.panel}
    trigger={<Button variant="ghost" size="sm" square={unread === 0} className={cx(styles.trigger, unread > 0 && styles.triggerHasUnread)} aria-label={label} title={withShortcut(title, 'activity.open')} data-testid="activity-bell" icon={<Bell size={15} aria-hidden="true" />}
      onPointerEnter={preloadPanel} onFocus={preloadPanel}>
      {unread > 0 && <Badge className={styles.count} data-testid="activity-count" aria-hidden="true">{unread > 9 ? '9+' : unread}</Badge>}
    </Button>}>
    {/* A panel that could not load says so here, with Try again; the window stays. */}
    <ErrorBoundary id="title-bar" component="ActivityPanel" compact label={title} onReset={ActivityPanel.retry}>
      <Suspense fallback={<LoadingState />}><ActivityPanel onClose={() => setOpen(false)} onSelectView={onSelectView} /></Suspense>
    </ErrorBoundary>
  </Popover>
}
