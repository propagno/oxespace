import { useRef, useState, type Dispatch, type SetStateAction, type Ref } from 'react'
import { useTranslation } from 'react-i18next'
import { Activity, CircleAlert, ListFilter, MessagesSquare, Search, X, RotateCcw } from 'lucide-react'
import { i18n } from '../../i18n'
import { Button, IconButton, SegmentedControl, SidebarFilter, cx } from '../../ui'
import { useNavigationPrefs, type SidebarStateFilter } from '../../store/navigation-prefs.store'
import type { StateFilter } from './threadGroupSignal'
import styles from './ThreadSidebar.module.css'

/** OXE-133: the state selector under the filter (same three choices as OxeCode). */
const NAV_STATE_FILTERS: readonly SidebarStateFilter[] = ['all', 'needs-you', 'working']
const NAV_STATE_KEYS = { all: 'all', 'needs-you': 'needsYou', working: 'working' } as const

/** Extra filter chips under the filter (Failed, Unread — Needs you and Working already live in the state selector above). */
const STATE_CHIPS: ReadonlyArray<{ filter: StateFilter; labelKey: 'status.failed' | 'sidebar.filterUnread' }> = [
  { filter: 'failed', labelKey: 'status.failed' },
  { filter: 'unread', labelKey: 'sidebar.filterUnread' }
]

export function ThreadSidebarFilters({ search, query, setQuery, stateCounts, navStateFilter, stateFilter, setStateFilter }: {
  search: Ref<HTMLInputElement>
  query: string
  setQuery: (value: string) => void
  stateCounts: Record<SidebarStateFilter, number> & { total: number; shown: number }
  navStateFilter: SidebarStateFilter
  stateFilter: StateFilter | null
  setStateFilter: Dispatch<SetStateAction<StateFilter | null>>
}) {
  const { t } = useTranslation('thread')
  const setNavStateFilter = useNavigationPrefs(s => s.setStateFilter)
  const hasStateFilter = navStateFilter !== 'all' || stateFilter !== null
  const [filtersOpen, setFiltersOpen] = useState(false)
  const filterToggle = useRef<HTMLButtonElement>(null)
  const filterSummary = NAV_STATE_FILTERS.map(key => `${t(`sidebar.stateFilter.${NAV_STATE_KEYS[key]}`)} ${stateCounts[key]}`).join(', ')
  return (
    <div className={styles.searchArea}
      onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFiltersOpen(false)
      }}
      onKeyDown={event => {
        if (event.key !== 'Escape' || event.defaultPrevented || !filtersOpen) return
        event.preventDefault()
        event.stopPropagation()
        setFiltersOpen(false)
        filterToggle.current?.focus()
      }}>
      <SidebarFilter ref={search} className={styles.searchBar} icon={<Search size={14} />} hint={query ? undefined : '/'} aria-label={t('sidebar.filter')} placeholder={t('sidebar.filterPlaceholder')}
          value={query} onChange={event => setQuery(event.target.value)} onClear={() => setQuery('')} clearLabel={i18n.t('common:nav.clearSearch')} autoComplete="off" spellCheck={false}
          // Escape clears the text first (the filter does), then the state selector.
          onKeyDown={event => { if (event.key === 'Escape' && !query && navStateFilter !== 'all') { event.preventDefault(); event.stopPropagation(); setNavStateFilter('thread', 'all') } }}
          onFocus={() => setFiltersOpen(true)}
          trailing={<IconButton ref={filterToggle} size="sm" className={styles.filterToggle}
          label={t('sidebar.filterByState')} aria-expanded={filtersOpen}
          title={filterSummary}
          data-waiting={stateCounts['needs-you'] > 0 || undefined}
          aria-description={filterSummary}
          data-active={hasStateFilter || undefined} onClick={() => setFiltersOpen(open => !open)}
          icon={<ListFilter size={15} aria-hidden="true" />} />} />
      {(query || hasStateFilter) && <span role="status" className={styles.resultCount}>
        {t('sidebar.filterResult', { shown: stateCounts.shown, total: stateCounts.total })}
      </span>}
      {filtersOpen &&
        <SegmentedControl className={cx('sidebar-state-filter', styles.stateFilter)} label={t('sidebar.stateFilter.label')} value={navStateFilter} onChange={value => setNavStateFilter('thread', value)}
          options={NAV_STATE_FILTERS.map(value => {
            const Icon = value === 'needs-you' ? CircleAlert : value === 'working' ? Activity : MessagesSquare
            const count = stateCounts[value]
            return {
              value,
              label: <>
                <span className={styles.stateLabel}>
                  <span className={styles.stateLong}>{t(`sidebar.stateFilter.${NAV_STATE_KEYS[value]}`)}</span>
                  <span className={styles.stateShort} aria-hidden="true">{t(`sidebar.stateFilter.short.${NAV_STATE_KEYS[value]}`)}</span>
                </span>
                <Icon className={styles.stateIcon} size={15} aria-hidden="true" />{' '}
                <span className={cx('sidebar-state-count', styles.stateCount, count === 0 && 'sr-only')}
                  data-attention={value === 'needs-you' && count > 0 ? 'true' : undefined}>{count}</span>
              </>
            }
          })} />
      }
      {(filtersOpen || hasStateFilter) && <div role="group" aria-label={t('sidebar.filterByState')} data-ui="thread-state-chips" className={styles.stateChips}>
        {!filtersOpen && navStateFilter !== 'all' && <Button size="sm" variant="secondary"
          aria-pressed="true" title={t('sidebar.stateFilter.showAll')}
          onClick={() => { setNavStateFilter('thread', 'all'); filterToggle.current?.focus() }}>
          {t(`sidebar.stateFilter.${NAV_STATE_KEYS[navStateFilter]}`)}
          <X size={12} aria-hidden="true" />
        </Button>}
        {STATE_CHIPS.filter(chip => filtersOpen || stateFilter === chip.filter).map(chip => <Button key={chip.filter} size="sm" variant={stateFilter === chip.filter ? 'secondary' : 'ghost'} aria-pressed={stateFilter === chip.filter}
          onClick={() => {
            setStateFilter(value => value === chip.filter ? null : chip.filter)
            if (!filtersOpen) filterToggle.current?.focus()
          }}>{t(chip.labelKey)}</Button>)}
        {hasStateFilter && (filtersOpen || query || (navStateFilter !== 'all' && stateFilter)) && <IconButton size="sm" variant="ghost" className={styles.resetFilters}
          label={t('sidebar.resetViewFilters')} title={t('sidebar.resetViewFilters')} icon={<RotateCcw size={14} aria-hidden="true" />} onClick={() => {
            setQuery('')
            setStateFilter(null)
            setNavStateFilter('thread', 'all')
            setFiltersOpen(false)
            filterToggle.current?.focus()
          }} />}
      </div>}
    </div>
  )
}
