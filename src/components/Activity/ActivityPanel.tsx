import { ArrowUpCircle, Bell, CheckCheck, ChevronRight, Gauge } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { activityGroup, unreadActivityCount, useActivityStore, type ActivityGroup, type ActivityItem } from '../../store/activity.store'
import { Button, EmptyState, StatusSignal, cx } from '../../ui'
import { formatActivityTime } from '../../utils/formatTime'
import { openActivityTarget, type ActivityView } from './openActivityTarget'
import styles from './ActivityCenter.module.css'

const GROUPS: ActivityGroup[] = ['needs-you', 'failed', 'finished', 'updates']

function itemGroup(item: ActivityItem): ActivityGroup {
  if (item.kind === 'needs-you' && item.outcome) return 'finished'
  return activityGroup(item.kind)
}

function signalTone(item: ActivityItem): 'attn' | 'danger' | 'success' | 'warning' | 'neutral' {
  if (item.kind === 'needs-you') return item.outcome ? 'neutral' : 'attn'
  if (item.kind === 'failed') return 'danger'
  if (item.kind === 'finished') return 'success'
  if (item.kind === 'quota') return 'warning'
  return 'neutral'
}

/**
 * The activity center's content: what needs you, what finished and what is new, from the activity store. Loaded when
 * the bell is first pointed at, focused or opened (ActivityCenter.tsx), so the boot bundle carries only the bell.
 * A click goes to the conversation, pane or page; it never approves anything.
 */
export function ActivityPanel({ onClose, onSelectView }: { onClose: () => void; onSelectView: (view: ActivityView) => void }): ReactElement {
  const { t } = useTranslation()
  const items = useActivityStore(state => state.items)
  const markRead = useActivityStore(state => state.markRead)
  const markAllRead = useActivityStore(state => state.markAllRead)
  const [filter, setFilter] = useState<'all' | 'unread'>('all')
  const unread = unreadActivityCount(items)
  const panelRef = useRef<HTMLDivElement>(null)
  const markAllRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    const focusPanel = (): void => {
      if (document.activeElement === markAllRef.current || !panelRef.current?.contains(document.activeElement)) {
        panelRef.current?.focus({ preventScroll: true })
      }
    }
    focusPanel()
    const frame = requestAnimationFrame(focusPanel)
    return () => cancelAnimationFrame(frame)
  }, [])

  const visibleItems = useMemo(
    () => (filter === 'unread' ? items.filter(item => !item.read) : items),
    [filter, items]
  )

  const groups = useMemo(
    () => GROUPS.map(group => ({ group, items: visibleItems.filter(item => itemGroup(item) === group) })).filter(entry => entry.items.length > 0),
    [visibleItems]
  )

  const go = (item: ActivityItem): void => {
    markRead(item.source, item.id)
    onClose()
    openActivityTarget(item.target, onSelectView)
  }

  return <div ref={panelRef} tabIndex={-1} className={styles.panelInner}>
    <div className={styles.header}>
      <div className={styles.headerTitle}>
        <h2 className={styles.heading}>{t('activity.title')}</h2>
        {unread > 0 && <span className={styles.unreadPill}>{unread > 99 ? '99+' : unread}</span>}
      </div>
      <Button
        ref={markAllRef}
        variant="ghost"
        size="sm"
        className={styles.markAllBtn}
        icon={<CheckCheck size={13} aria-hidden="true" />}
        disabled={unread === 0}
        onClick={markAllRead}
      >
        {t('activity.markAll')}
      </Button>
    </div>

    {items.length > 0 && (
      <div className={styles.filterBar} role="tablist" aria-label={t('activity.title')}>
        <Button
          variant="ghost"
          size="sm"
          role="tab"
          aria-selected={filter === 'all'}
          className={styles.filterChip}
          onClick={() => setFilter('all')}
        >
          <span>{t('activity.filter.all')}</span>
          <span className={styles.filterCount}>{items.length}</span>
        </Button>
        <Button
          variant="ghost"
          size="sm"
          role="tab"
          aria-selected={filter === 'unread'}
          className={styles.filterChip}
          onClick={() => setFilter('unread')}
        >
          <span>{t('activity.filter.unread')}</span>
          <span className={styles.filterCount}>{unread}</span>
        </Button>
      </div>
    )}

    <div className={styles.body} data-testid="activity-center">
      {groups.length === 0
        ? filter === 'unread' && items.length > 0
          ? <EmptyState compact icon={<CheckCheck size={16} />} title={t('activity.allCaughtUp')}>
              <Button variant="secondary" size="sm" onClick={() => setFilter('all')}>
                {t('activity.viewAll')}
              </Button>
            </EmptyState>
          : <EmptyState compact icon={<Bell size={16} />} title={t('activityCenter.nothingWaiting')}>{t('activity.emptyHint')}</EmptyState>
        : groups.map(group => (
          <section key={group.group} className={styles.group} aria-label={t(`activity.group.${group.group}`)}>
            <div className={styles.groupHead}>
              <h3 className={styles.groupTitle}>{t(`activity.group.${group.group}`)}</h3>
              <span className={styles.groupCount}>{group.items.length}</span>
            </div>
            <ul className={styles.list}>
              {group.items.map(item => (
                <li key={`${item.source}:${item.id}`}>
                  <ActivityRow item={item} onOpen={go} />
                </li>
              ))}
            </ul>
          </section>
        ))}
    </div>
  </div>
}

function ActivitySignal({ item }: { item: ActivityItem }): ReactElement {
  const { t } = useTranslation()
  const tone = signalTone(item)
  return (
    <span className={styles.iconBadge} data-tone={tone} aria-hidden="true">
      {item.kind === 'needs-you'
        ? item.outcome
          ? <StatusSignal state="waiting" label={t(`activity.outcome.${item.outcome}`)} size={13} />
          : <StatusSignal state="needs-you" label={t('activity.kind.needs-you')} size={13} />
        : item.kind === 'failed'
          ? <StatusSignal state="failed" label={t('activity.kind.failed')} size={13} />
          : item.kind === 'finished'
            ? <StatusSignal state="done" label={t('activity.kind.finished')} size={13} />
            : item.kind === 'quota'
              ? <Gauge size={14} />
              : <ArrowUpCircle size={14} />}
    </span>
  )
}

function ActivityRow({ item, onOpen }: { item: ActivityItem; onOpen: (item: ActivityItem) => void }): ReactElement {
  const { t } = useTranslation()
  const modeName = item.place?.mode === 'chat' ? 'OxeChat' : item.place?.mode === 'query' ? 'OxeQuery' : 'OxeCode'
  const place = item.place?.project ? `${item.place.project} · ${modeName}` : null
  const tone = signalTone(item)
  return (
    <Button
      variant="ghost"
      size="sm"
      className={cx(styles.item, !item.read && styles.unread)}
      data-tone={tone}
      onClick={() => onOpen(item)}
      data-testid="activity-item"
      aria-label={t(item.read ? 'activity.itemLabel' : 'activity.itemLabelUnread', {
        kind: t(`activity.kind.${item.kind}`),
        title: item.detail ? `${item.title}. ${item.detail}` : item.title
      })}
    >
      <ActivitySignal item={item} />
      <span className={styles.content}>
        <span className={styles.rowTop}>
          <span className={styles.titleWrap}>
            {!item.read && <span className={styles.unreadDot} data-tone={tone} aria-hidden="true" />}
            <span className={styles.title}>{item.title}</span>
          </span>
          <time className={styles.time} dateTime={new Date(item.at).toISOString()}>{formatActivityTime(item.at)}</time>
        </span>
        {item.detail && <span className={styles.detail}>{item.detail}</span>}
        {(place || item.outcome) && (
          <span className={styles.metaRow}>
            {place && <span className={styles.place} data-ui="activity-place">{place}</span>}
            {item.outcome && <span className={styles.outcome}>{t(`activity.outcome.${item.outcome}`)}</span>}
          </span>
        )}
      </span>
      <ChevronRight size={13} className={styles.rowChevron} aria-hidden="true" />
    </Button>
  )
}
