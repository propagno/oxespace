import { useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { Activity, CircleAlert, Columns2, Play } from 'lucide-react'
import type { ConversationThread } from '../../../shared/types/thread'
import { threadProductName } from '../../../shared/threadProviders'
import { Button, Dialog, IconButton, SearchInput } from '../../ui'
import { AgentProviderIcon } from '../Sidebar/AgentProviderIcon'
import { threadNavigationKind } from './threadNavigationStatus'
import { displayThreadTitle } from './threadTitle'
import styles from './ThreadWorkCenter.module.css'

const order = ['attention', 'running', 'failed', 'unconfirmed', 'interrupted', 'completed', 'ready'] as const
const pageSize = 8

function searchText(value: string) {
  return value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim()
}

// Arrow keys follow the main actions only. Tab still reaches the side-by-side action.
function moveFocus(event: KeyboardEvent<HTMLDivElement>) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.nativeEvent.isComposing) return
  const input = event.currentTarget.querySelector('input')
  const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button[data-session]'))
  if (!buttons.length) return
  const index = buttons.findIndex(button => button === event.target)
  if (event.target !== input && index < 0) return
  let target: HTMLElement | null | undefined
  if (event.key === 'ArrowDown') target = buttons[index + 1] ?? input
  else if (event.key === 'ArrowUp') target = index < 0 ? buttons.at(-1) : index === 0 ? input : buttons[index - 1]
  else if (index >= 0 && event.key === 'Home') target = buttons[0]
  else if (index >= 0 && event.key === 'End') target = buttons.at(-1)
  if (!target) return
  event.preventDefault()
  target.focus()
}

export function groupWork(rows: ConversationThread[], projectName: (row: ConversationThread) => string | undefined, hidden: string[], search: string, sort = true) {
  const excluded = new Set(hidden)
  const groups = new Map(order.map(kind => [kind, [] as ConversationThread[]] as const))
  const term = searchText(search)
  // Replayed summaries must not resurrect an archived conversation or duplicate its count.
  const latest = new Map<string, ConversationThread>()
  for (const row of rows) {
    const prev = latest.get(row.id)
    if (!prev || row.updatedAt >= prev.updatedAt) latest.set(row.id, row)
  }
  for (const row of latest.values()) {
    if (row.archived || excluded.has(row.projectId)) continue
    const name = projectName(row)
    if (!name?.trim()) continue
    if (term && ![name, displayThreadTitle(row.title), threadProductName(row.provider)].some(value => searchText(value).includes(term))) continue
    groups.get(threadNavigationKind(row))?.push(row)
  }
  return [...groups].filter(([, items]) => items.length).map(([kind, items]) => ({
    kind, items: sort ? items.sort((a, b) => b.updatedAt - a.updatedAt) : items
  }))
}

interface Props {
  threads: ConversationThread[]
  projects: { projectId: string; displayName: string }[]
  hidden: string[]
  personalName: (row: ConversationThread) => string
  current: string | null | undefined
  canSplit: (id: string) => boolean
  onOpen: (id: string, split: boolean) => void
}

export function ThreadWorkCenter({ threads, projects, hidden, personalName, current, canSplit, onOpen }: Props) {
  const { t, i18n } = useTranslation('thread')
  const trigger = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [attentionOnly, setAttentionOnly] = useState(false)
  const [limit, setLimit] = useState(pageSize)
  const projectName = useMemo(() => {
    const names = new Map(projects.map(p => [p.projectId, p.displayName]))
    return (row: ConversationThread) => row.projectId.startsWith('oxeagent:') ? personalName(row) : names.get(row.projectId)
  }, [projects, personalName])
  const groups = useMemo(() => groupWork(threads, projectName, hidden, '', open), [threads, projectName, hidden, open])
  const results = useMemo(() => query.trim() ? groupWork(threads, projectName, hidden, query) : groups,
    [threads, projectName, hidden, query, groups])
  const visible = attentionOnly ? results.filter(group => group.kind === 'attention') : results
  const attention = groups.find(group => group.kind === 'attention')?.items.length ?? 0
  const total = groups.reduce((sum, group) => sum + group.items.length, 0)
  const date = useMemo(() => open ? new Intl.DateTimeFormat(i18n.language, { dateStyle: 'short', timeStyle: 'short' }) : null, [open, i18n.language])
  const filter = (value: string) => { setQuery(value); setLimit(pageSize) }
  const close = () => { setOpen(false); setAttentionOnly(false); filter('') }
  const choose = (id: string, split: boolean) => { close(); onOpen(id, split) }
  return <>
    <Button ref={trigger} className={styles.trigger} data-testid="work-center-open" aria-haspopup="dialog" variant="ghost" size="sm"
      onClick={() => setOpen(true)} icon={<Activity size={15} aria-hidden="true" />}>
      <span className={styles.label}>{t('workCenter.title')}</span>
      <span className={styles.counts}>
        {groups.filter(g => g.kind === 'attention' || g.kind === 'running').map(g =>
          <span key={g.kind} data-state={g.kind} title={t(`workCenter.groups.${g.kind}`)}>
            {g.kind === 'attention' ? <CircleAlert size={13} aria-hidden="true" /> : <Play size={12} aria-hidden="true" />}
            <span className="sr-only">{t(`workCenter.groups.${g.kind}`)} </span>{g.items.length}
          </span>)}
      </span>
    </Button>
    {open && <Dialog title={t('workCenter.title')} size="lg" expandable testId="work-center" onClose={close} returnFocusTo={() => trigger.current}
      onEscapeKeyDown={event => {
        if (query && event.target instanceof HTMLInputElement && !event.isComposing) {
          event.preventDefault()
          filter('')
        }
      }}>
      <div className={styles.body} onKeyDown={moveFocus}>
        <SearchInput autoFocus aria-label={t('workCenter.search')} placeholder={t('workCenter.search')} value={query} onChange={filter} />
        <div className={styles.scope}>
          <span>{t('workCenter.scope', { total })}</span>
          <Button variant={attentionOnly ? 'secondary' : 'ghost'} size="sm" aria-pressed={attentionOnly}
            icon={<CircleAlert size={14} aria-hidden="true" />}
            onClick={() => { setAttentionOnly(value => !value); setLimit(pageSize) }}>
            {t('workCenter.filter')} · {attention}
          </Button>
        </div>
        {visible.length === 0 && <p role="status">{t(attentionOnly && !attention ? 'workCenter.clear' : 'workCenter.empty')}</p>}
        {visible.map(({ kind, items }) => <section key={kind} data-state={kind} aria-label={t(`workCenter.groups.${kind}`)}>
          <h3>{t(`workCenter.groups.${kind}`)} <span>{items.length}</span></h3>
          {items.slice(0, limit).map(item => {
            const title = displayThreadTitle(item.title)
            return <div key={item.id} className={styles.row}>
              <Button variant="ghost" className={styles.open} data-session="" aria-current={current === item.id ? 'true' : undefined} onClick={() => choose(item.id, false)}>
                <AgentProviderIcon provider={item.provider} size={16} />
                <span><strong>{title}</strong><small>{threadProductName(item.provider)} · {projectName(item)}</small></span>
                <time>{date?.format(item.updatedAt)}</time>
              </Button>
              {canSplit(item.id) && <IconButton size="sm" label={t('workCenter.side', { title })} icon={<Columns2 size={15} aria-hidden="true" />} onClick={() => choose(item.id, true)} />}
            </div>
          })}
        </section>)}
        {visible.some(g => g.items.length > limit) && <Button variant="ghost" onClick={() => setLimit(n => n + pageSize)}>{t('workCenter.more')}</Button>}
      </div>
    </Dialog>}
  </>
}
