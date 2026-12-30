import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown, Puzzle, RefreshCw, Target, Zap } from 'lucide-react'
import { Badge, Button, ConfirmDialog, Dialog, EmptyState, Menu, Meter, Notice, TextArea, TextField } from '../../ui'
import { THREAD_MESSAGE_MAX_CHARS } from '../../../shared/threadLimits'
import { formatLiveDuration } from './liveClock'
import { effortLabel } from './effortLabel'
import type { CodexSection, ThreadPanelState } from './threadCommandPanels'
import styles from './ThreadCommandDialogCodex.module.css'

type CommandProps = { pending: boolean; run: (command: string) => void }
type Confirmation = { title: string; description: string; target?: string; label: string; command: string; danger?: boolean }
type Controls = CommandProps & { confirm: (request: Confirmation) => void }

export function CodexMenu({ pending, run, current }: CommandProps & { current?: CodexSection }) {
  const { t } = useTranslation('thread')
  const sections = [
    ['goal', Target], ['plugins', Puzzle], ['fast', Zap]
  ] as const
  return <Menu label={t('codexui.menu')} trigger={<Button size="sm" disabled={pending}>
    {t('codexui.menu')} <ChevronDown size={14} aria-hidden="true" />
  </Button>} items={sections.map(([id, Icon]) => ({
    label: t(`codexui.${id}`), icon: <Icon size={14} aria-hidden="true" />, shortcut: `/${id}`,
    disabled: id === current, onSelect: () => run(`/${id}`)
  }))} />
}

function CodexWarning({ warning }: { warning: ThreadPanelState }) {
  const { t } = useTranslation('thread')
  const title = warning.title === 'Plugin installed · sign-in required' ? t('codexui.auth')
    : warning.title === 'Plugin reconciliation incomplete' ? t('codexui.partial') : warning.title || t('codexui.warning')
  return <Notice intent="warning" title={title}>
    {warning.text && <div className={styles.message}>{warning.text}</div>}
    {warning.rows?.map((row, index) => <div key={index}>{row.label} {row.detail}</div>)}
  </Notice>
}

export function CodexCommandDialog({ panel, section, error, pending, run, onClose }: CommandProps & {
  panel: ThreadPanelState; section: CodexSection; error: string; onClose: () => void
}) {
  const { t } = useTranslation('thread')
  const [question, confirm] = useState<Confirmation | null>(null)
  const controls = { pending, run, confirm }
  const { codex, codexGoal, codexPlugins, codexFast } = panel
  return <Dialog title={t(`codexui.${section}`)} closeLabel={t('common.close')} size="md"
    onClose={() => { if (question) confirm(null); else onClose() }}
    onEscapeKeyDown={event => {
      // Focus can reach Cancel before Radix registers the nested dismissal layer.
      if (question) { event.preventDefault(); confirm(null) }
    }}>
    <div className={styles.stack}>
      <div className={styles.between}>
        <CodexMenu current={section} pending={pending} run={run} />
        <Button size="sm" variant="ghost" loading={pending} icon={<RefreshCw size={14} aria-hidden="true" />}
          onClick={() => run(`/${section}`)}>{t('codexui.refresh')}</Button>
      </div>
      {error && <Notice intent="danger">{error}</Notice>}
      {codex?.warning && <CodexWarning warning={codex.warning} />}
      {!pending && !error && codex?.updated && <Notice intent="success">{t('codexui.updated')}</Notice>}
      {codex?.refreshError && <Notice intent="danger" title={t('codexui.stale')}>{codex.refreshError}</Notice>}
      {codexGoal !== undefined && <Goal key={codexGoal?.objective} goal={codexGoal} {...controls} />}
      {codexPlugins && <Plugins plugins={codexPlugins} {...controls} />}
      {codexFast && <FastMode fast={codexFast} {...controls} />}
    </div>
    {question && <ConfirmDialog title={question.title} description={question.description} danger={question.danger}
      cancelLabel={t('common.cancel')} confirmLabel={question.label} confirmDisabled={pending}
      onCancel={() => confirm(null)} onConfirm={() => { confirm(null); run(question.command) }}>
      {question.target && <div className={styles.message}>{question.target}</div>}
    </ConfirmDialog>}
  </Dialog>
}

function Goal({ goal, pending, run, confirm }: Controls & { goal: Exclude<ThreadPanelState['codexGoal'], undefined> }) {
  const { t, i18n } = useTranslation('thread')
  const [objective, setObjective] = useState(goal?.objective ?? '')
  const used = goal?.tokensUsed
  const limit = goal?.tokenBudget
  const number = new Intl.NumberFormat(i18n.language)
  const status = goal?.status
  const label = status === 'active' ? t('codexui.active') : status === 'paused' ? t('codexui.paused')
    : status === 'complete' || status === 'completed' ? t('codexui.complete') : status === 'blocked' ? t('codexui.blocked')
    : status === 'budgetLimited' || status === 'budget_limited' ? t('codexui.exhausted') : status || t('codexui.unknown')
  const save = () => {
    const command = `/goal set ${objective.trim()}`
    if (goal) confirm({ title: t('codexui.confirmReplace'), description: t('codexui.replaceHint'), target: objective.trim(),
      label: t('codexui.replace'), command, danger: true })
    else run(command)
  }
  return <>
    {goal ? <div className={styles.card}>
      <div className={styles.between}>
        <Badge intent={status === 'active' ? 'success' : 'neutral'}>{label}</Badge>
        {goal.timeUsedSeconds !== undefined && <span>{t('codexui.time')} · {formatLiveDuration(goal.timeUsedSeconds * 1000)}</span>}
      </div>
      <strong className={styles.message}>{goal.objective}</strong>
      {used !== undefined && limit != null && limit > 0
        ? <Meter label={t('codexui.used')} value={used} max={limit} detail={`${number.format(used)} / ${number.format(limit)}`} />
        : <div className={styles.between}>
          {used !== undefined && <span>{t('codexui.used')} · {number.format(used)}</span>}
          <span>{limit == null ? t('codexui.noLimit') : `${t('codexui.budget')} · ${number.format(limit)}`}</span>
        </div>}
      <div className={styles.actions}>
        {status === 'active' && <Button size="sm" disabled={pending} onClick={() => run('/goal pause')}>{t('codexui.pause')}</Button>}
        {status === 'paused' && <Button size="sm" disabled={pending} onClick={() => run('/goal resume')}>{t('codexui.resume')}</Button>}
        <Button size="sm" disabled={pending} onClick={() => confirm({ title: t('codexui.confirmClear'), description: t('codexui.clearHint'),
          target: goal.objective, label: t('codexui.clear'), command: '/goal clear', danger: true })}>{t('codexui.clear')}</Button>
      </div>
    </div> : <EmptyState compact title={t('codexui.noGoal')} />}
    <div className={styles.field}>
      <TextArea rows={3} maxLength={THREAD_MESSAGE_MAX_CHARS - '/goal set '.length} label={t('codexui.objective')} value={objective} disabled={pending} onChange={event => setObjective(event.target.value)} />
      <Button size="sm" variant={goal ? 'secondary' : 'primary'} disabled={pending || !objective.trim() || objective.trim() === goal?.objective} onClick={save}>
        {goal ? t('codexui.replace') : t('codexui.set')}
      </Button>
    </div>
    {goal && <GoalBudget key={limit ?? 'none'} limit={limit} pending={pending} run={run} confirm={confirm} />}
  </>
}

function GoalBudget({ limit, pending, run, confirm }: Controls & { limit?: number | null }) {
  const { t } = useTranslation('thread')
  const [budget, setBudget] = useState(String(limit ?? ''))
  const valid = /^[1-9]\d{0,14}$/.test(budget)
  return <div className={styles.field}>
    <TextField label={t('codexui.budget')} inputMode="numeric" value={budget} disabled={pending}
      error={budget && !valid ? t('codexui.invalid') : undefined} onChange={event => setBudget(event.target.value)} />
    <div className={styles.actions}>
      <Button size="sm" disabled={pending || !valid || Number(budget) === limit}
        onClick={() => run(`/goal budget ${budget}`)}>{t('codexui.save')}</Button>
      {limit != null && <Button size="sm" disabled={pending} onClick={() => confirm({ title: t('codexui.confirmRemove'),
        description: t('codexui.removeHint'), label: t('codexui.remove'), command: '/goal budget clear', danger: true })}>{t('codexui.remove')}</Button>}
    </div>
  </div>
}

const PLUGIN_ID = /^[a-z0-9][a-z0-9._:/@-]{0,199}$/i
const PAGE_SIZE = 30

function Plugins({ plugins, pending, confirm }: Controls & { plugins: NonNullable<ThreadPanelState['codexPlugins']> }) {
  const { t } = useTranslation('thread')
  const [query, setQuery] = useState('')
  const [count, setCount] = useState(PAGE_SIZE)
  const matches = plugins.filter(plugin => [plugin.name, plugin.marketplace, plugin.id].some(value =>
    value.toLowerCase().includes(query.trim().toLowerCase())))
  return <>
    <div className={styles.between}>
      <TextField type="search" label={t('codexui.search')} value={query} onChange={event => { setQuery(event.target.value); setCount(PAGE_SIZE) }} />
      <Button size="sm" disabled={pending} onClick={() => confirm({ title: t('codexui.confirmReconcile'), description: t('codexui.reconcileHint'),
        label: t('codexui.reconcile'), command: '/plugins reconcile' })}>{t('codexui.reconcile')}</Button>
    </div>
    {matches.length === 0 ? <EmptyState compact title={plugins.length ? t('codexui.noMatch') : t('codexui.empty')} />
      : <ul className={styles.list}>{matches.slice(0, count).map((plugin, index) => {
        const { installed, marketplace, id, name, version } = plugin
        const allowed = installed ? PLUGIN_ID.test(id) : plugin.canInstall && PLUGIN_ID.test(name)
        const reason = plugin.reason === 'Check provider requirements' ? t('codexui.requirements')
          : plugin.reason === 'Select a marketplace in the CLI' ? t('codexui.ambiguous') : plugin.reason
        const label = installed ? t('codexui.uninstall') : t('codexui.install')
        const target = [name, marketplace, id].filter(Boolean).join(' · ')
        return <li key={`${marketplace}:${id}:${index}`} className={styles.plugin}>
          <div className={styles.info}>
            <strong>{name}</strong>
            <span>{[marketplace, version, name === id ? '' : id].filter(Boolean).join(' · ')}</span>
            <Badge intent={installed && plugin.enabled ? 'success' : 'neutral'}>
              {installed ? plugin.enabled ? t('codexui.installed') : t('codexui.disabled') : allowed ? t('codexui.available') : t('codexui.unavailable')}
            </Badge>
            {(reason || !allowed) && <span>{reason || t('codexui.requirements')}</span>}
          </div>
          <Button size="sm" disabled={pending || !allowed} aria-label={`${label} ${target}`} onClick={() => confirm({
            title: installed ? t('codexui.confirmUninstall') : t('codexui.confirmInstall'),
            description: installed ? t('codexui.uninstallHint') : t('codexui.installHint'), target, label, danger: true,
            command: installed ? `/plugins uninstall ${id}` : `/plugins install ${name}`
          })}>{label}</Button>
        </li>
      })}</ul>}
    {matches.length > count && <Button onClick={() => setCount(count + PAGE_SIZE)}>{t('codexui.more')}</Button>}
  </>
}

function FastMode({ fast, pending, confirm, run }: Controls & { fast: NonNullable<ThreadPanelState['codexFast']> }) {
  const { t } = useTranslation('thread')
  const active = fast.tier === 'priority'
  return <>
    <div className={styles.card}>
      <div className={styles.between}>
        <Badge icon={<Zap size={14} />} intent={active ? 'accent' : 'neutral'}>{active ? t('codexui.on') : t('codexui.off')}</Badge>
        {active ? <Button size="sm" disabled={pending} onClick={() => run('/fast off')}>{t('codexui.disable')}</Button>
          : <Button size="sm" variant="primary" disabled={pending || !fast.offered} onClick={() => confirm({
            title: t('codexui.confirmFast'), description: t('codexui.cost'), label: t('codexui.enable'), command: '/fast on'
          })}>{t('codexui.enable')}</Button>}
      </div>
      <span>{t('codexui.cost')} {t('codexui.restore')}</span>
      {!fast.offered && !active && <Notice intent="warning">{t('codexui.notOffered')}</Notice>}
    </div>
    <div className={styles.card}>
      <div className={styles.between}>
        <strong>{t('codexui.effort')}</strong>
        <Badge>{fast.effort ? effortLabel(t, fast.effort) : t('config.automatic')}</Badge>
      </div>
      <span>{t('codexui.independent')}</span>
    </div>
  </>
}
