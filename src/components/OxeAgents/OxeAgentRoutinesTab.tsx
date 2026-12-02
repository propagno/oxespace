import { useCallback, useEffect, useState, type FormEvent, type ReactElement } from 'react'
import { Clock, Pencil, Play, Plus, Trash2 } from 'lucide-react'
import type { Schedule, ScheduleInput, ScheduleRule } from '../../../shared/schedule'
import type { ThreadProvider } from '../../../shared/types/thread'
import type { OxePersonalAgentView } from '../../store/oxe-agents.store'
import {
  Badge,
  Button,
  EmptyState,
  IconButton,
  Notice,
  SectionLabel,
  SegmentedControl,
  Switch,
  TextArea,
  TextField
} from '../../ui'
import styles from './OxeAgentsStudio.module.css'

export type RoutineFrequency = 'daily' | 'weekdays' | 'weekly' | 'every6h'

export interface OxeAgentRoutinesTabProps {
  agent: OxePersonalAgentView
  onCountChange?: (count: number) => void
}

const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6] as const
const WEEKDAYS = [1, 2, 3, 4, 5] as const
const HOUR_MS = 3_600_000
const TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/
const DAY_SHORT_PT = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'] as const

const FREQUENCY_OPTIONS: Array<{ value: RoutineFrequency; label: string }> = [
  { value: 'daily', label: 'Diária' },
  { value: 'weekdays', label: 'Dias úteis' },
  { value: 'weekly', label: 'Semanal' },
  { value: 'every6h', label: 'A cada 6h' }
]

function normalizeProvider(value?: string): ThreadProvider {
  if (value === 'codex' || value === 'antigravity') return value
  return 'claude'
}

export function isAgentSchedule(
  schedule: Pick<Schedule, 'projectId' | 'rootPath'>,
  agent: Pick<OxePersonalAgentView, 'slug' | 'homePath'>
): boolean {
  if (schedule.projectId === `oxeagent:${agent.slug}`) return true
  if (agent.homePath && schedule.rootPath === agent.homePath) return true
  return false
}

export function formatRoutineRulePt(rule: ScheduleRule): string {
  if (rule.kind === 'daily') {
    const days = [...new Set(rule.days)].sort((a, b) => a - b)
    if (days.length === 7) return `Todos os dias às ${rule.time}`
    if (days.length === 5 && days.every((day, idx) => day === WEEKDAYS[idx])) {
      return `Seg–Sex às ${rule.time}`
    }
    if (days.length === 1) {
      return `Semanal (${DAY_SHORT_PT[days[0]] ?? 'Seg'}) às ${rule.time}`
    }
    const labels = days.map(day => DAY_SHORT_PT[day] ?? String(day)).join(', ')
    return `${labels} às ${rule.time}`
  }
  if (rule.kind === 'hours') {
    return `A cada ${rule.every}h`
  }
  if (rule.kind === 'once') {
    return 'Execução única'
  }
  if (rule.kind === 'cron') {
    return `Cron: ${rule.expression}`
  }
  return `Evento: ${rule.eventType}`
}

function frequencyFromRule(rule: ScheduleRule): {
  frequency: RoutineFrequency
  time: string
  weeklyDay: number
} {
  if (rule.kind === 'hours') {
    return { frequency: 'every6h', time: '09:00', weeklyDay: 1 }
  }
  if (rule.kind === 'daily') {
    const days = [...new Set(rule.days)].sort((a, b) => a - b)
    if (days.length === 7) return { frequency: 'daily', time: rule.time, weeklyDay: 1 }
    if (days.length === 5 && days.every((day, idx) => day === WEEKDAYS[idx])) {
      return { frequency: 'weekdays', time: rule.time, weeklyDay: 1 }
    }
    if (days.length === 1) {
      return { frequency: 'weekly', time: rule.time, weeklyDay: days[0] }
    }
    return { frequency: 'daily', time: rule.time, weeklyDay: days[0] ?? 1 }
  }
  return { frequency: 'daily', time: '09:00', weeklyDay: 1 }
}

function ruleFromFrequency(
  frequency: RoutineFrequency,
  time: string,
  weeklyDay: number,
  now: number
): ScheduleRule {
  if (frequency === 'every6h') {
    return { kind: 'hours', every: 6, anchor: now + 6 * HOUR_MS }
  }
  if (frequency === 'weekdays') {
    return { kind: 'daily', time, days: [...WEEKDAYS] }
  }
  if (frequency === 'weekly') {
    return { kind: 'daily', time, days: [weeklyDay] }
  }
  return { kind: 'daily', time, days: [...ALL_DAYS] }
}

function refusalMessagePt(refusal: string): string {
  switch (refusal) {
    case 'name':
      return 'Informe um nome válido para a rotina.'
    case 'prompt':
      return 'Informe a instrução que o agente deve executar.'
    case 'time':
      return 'Informe um horário válido no formato HH:MM (ex.: 09:00).'
    case 'days':
      return 'Selecione ao menos um dia para a rotina.'
    case 'every':
      return 'Intervalo de horas inválido.'
    case 'project':
      return 'Não foi possível vincular a pasta deste agente à rotina.'
    case 'provider':
      return 'Motor de IA do agente não é suportado para rotinas.'
    default:
      return 'Não foi possível concluir a ação na rotina.'
  }
}

export function OxeAgentRoutinesTab({
  agent,
  onCountChange
}: OxeAgentRoutinesTabProps): ReactElement {
  const schedulesApi = window.oxe?.schedules

  const [schedules, setSchedules] = useState<Schedule[]>([])
  const [loading, setLoading] = useState<boolean>(Boolean(schedulesApi))
  const [formOpen, setFormOpen] = useState(false)
  const [editingId, setEditingId] = useState<string | undefined>(undefined)
  const [editingEnabled, setEditingEnabled] = useState(true)
  const [name, setName] = useState('')
  const [frequency, setFrequency] = useState<RoutineFrequency>('daily')
  const [time, setTime] = useState('09:00')
  const [weeklyDay, setWeeklyDay] = useState(1)
  const [prompt, setPrompt] = useState('')
  const [saving, setSaving] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [runFeedback, setRunFeedback] = useState<string | null>(null)

  const refresh = useCallback(async (): Promise<void> => {
    const api = window.oxe?.schedules
    if (!api) {
      setSchedules([])
      setLoading(false)
      onCountChange?.(0)
      return
    }
    try {
      const state = await api.state()
      const filtered = (state?.schedules ?? []).filter(item => isAgentSchedule(item, agent))
      setSchedules(filtered)
      onCountChange?.(filtered.length)
    } catch {
      setSchedules([])
      onCountChange?.(0)
    } finally {
      setLoading(false)
    }
  }, [agent, onCountChange])

  useEffect(() => {
    setFormOpen(false)
    setEditingId(undefined)
    setErrorMessage(null)
    setRunFeedback(null)
    setLoading(Boolean(window.oxe?.schedules))
    void refresh()
    const unsubscribe = window.oxe?.schedules?.onChanged?.(() => {
      void refresh()
    })
    return () => {
      unsubscribe?.()
    }
  }, [agent.id, refresh])

  const openNewForm = (): void => {
    setEditingId(undefined)
    setEditingEnabled(true)
    setName('')
    setFrequency('daily')
    setTime('09:00')
    setWeeklyDay(1)
    setPrompt(agent.brief.trim())
    setErrorMessage(null)
    setRunFeedback(null)
    setFormOpen(true)
  }

  const openEditForm = (schedule: Schedule): void => {
    const parsed = frequencyFromRule(schedule.rule)
    setEditingId(schedule.id)
    setEditingEnabled(schedule.enabled)
    setName(schedule.name)
    setFrequency(parsed.frequency)
    setTime(parsed.time)
    setWeeklyDay(parsed.weeklyDay)
    setPrompt(schedule.prompt)
    setErrorMessage(null)
    setRunFeedback(null)
    setFormOpen(true)
  }

  const closeForm = (): void => {
    setFormOpen(false)
    setEditingId(undefined)
    setErrorMessage(null)
  }

  const needsTime = frequency !== 'every6h'
  const trimmedTime = time.trim()
  const timeInvalid = needsTime && trimmedTime.length > 0 && !TIME_PATTERN.test(trimmedTime)
  const canSave = Boolean(
    schedulesApi &&
      name.trim() &&
      prompt.trim() &&
      (!needsTime || TIME_PATTERN.test(trimmedTime))
  )

  const handleSave = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    if (!schedulesApi || !canSave || saving) return
    setSaving(true)
    setErrorMessage(null)
    setRunFeedback(null)
    try {
      const input: ScheduleInput = {
        ...(editingId ? { id: editingId } : {}),
        name: name.trim(),
        projectId: `oxeagent:${agent.slug}`,
        rootPath: agent.homePath ?? `~/.oxespace/agents/${agent.slug}`,
        provider: normalizeProvider(agent.provider),
        model: agent.model ?? null,
        access: 'read-only',
        prompt: prompt.trim(),
        rule: ruleFromFrequency(frequency, trimmedTime, weeklyDay, Date.now()),
        enabled: editingId ? editingEnabled : true,
        catchUp: false
      }
      const answer = await schedulesApi.save(input)
      if (!answer.ok) {
        setErrorMessage(refusalMessagePt(answer.refusal))
        return
      }
      setFormOpen(false)
      setEditingId(undefined)
      await refresh()
    } catch {
      setErrorMessage('Não foi possível salvar a rotina.')
    } finally {
      setSaving(false)
    }
  }

  const handleToggle = async (schedule: Schedule, enabled: boolean): Promise<void> => {
    if (!schedulesApi || busyId === schedule.id) return
    setBusyId(schedule.id)
    setErrorMessage(null)
    try {
      const answer = await schedulesApi.setEnabled({ id: schedule.id, enabled })
      if (!answer.ok) {
        setErrorMessage(refusalMessagePt(answer.refusal))
        return
      }
      await refresh()
    } catch {
      setErrorMessage('Não foi possível atualizar o estado da rotina.')
    } finally {
      setBusyId(null)
    }
  }

  const handleRunNow = async (schedule: Schedule): Promise<void> => {
    if (!schedulesApi || busyId === schedule.id) return
    setBusyId(schedule.id)
    setErrorMessage(null)
    setRunFeedback(null)
    try {
      const answer = await schedulesApi.runNow(schedule.id)
      if (!answer.ok) {
        setErrorMessage(refusalMessagePt(answer.refusal))
        return
      }
      setRunFeedback(`Rotina "${schedule.name}" executada agora.`)
      await refresh()
    } catch {
      setErrorMessage('Não foi possível executar a rotina agora.')
    } finally {
      setBusyId(null)
    }
  }

  const handleRemove = async (schedule: Schedule): Promise<void> => {
    if (!schedulesApi || busyId === schedule.id) return
    setBusyId(schedule.id)
    setErrorMessage(null)
    setRunFeedback(null)
    try {
      await schedulesApi.remove(schedule.id)
      await refresh()
    } catch {
      setErrorMessage('Não foi possível remover a rotina.')
    } finally {
      setBusyId(null)
    }
  }

  return (
    <div className={styles.configPanel} data-testid="oxe-agent-routines-tab">
      <div className={styles.skillsHeader}>
        <p className={styles.skillsHint}>
          Coloque este agente em uma rotina automática. Ele executa no horário marcado e você revisa o resultado.
        </p>
        <Button
          variant="secondary"
          size="sm"
          icon={<Plus size={14} />}
          disabled={!schedulesApi}
          onClick={openNewForm}
        >
          Nova rotina
        </Button>
      </div>

      {errorMessage && <Notice intent="danger">{errorMessage}</Notice>}
      {runFeedback && <Notice intent="info">{runFeedback}</Notice>}

      {formOpen && (
        <form
          className={styles.skillFormCard}
          data-testid="oxe-agent-routine-form"
          onSubmit={event => { void handleSave(event) }}
        >
          <SectionLabel as="h4">{editingId ? 'Editar rotina' : 'Nova rotina'}</SectionLabel>
          <TextField
            label="Nome da rotina"
            value={name}
            onChange={event => setName(event.currentTarget.value)}
            placeholder="Ex.: Resumo matinal"
          />
          <div className={styles.sectionBlock}>
            <SectionLabel as="span">Frequência</SectionLabel>
            <SegmentedControl
              label="Frequência"
              value={frequency}
              options={FREQUENCY_OPTIONS}
              onChange={setFrequency}
            />
          </div>
          {needsTime && (
            <TextField
              label="Horário"
              mono
              value={time}
              onChange={event => setTime(event.currentTarget.value)}
              placeholder="09:00"
              error={timeInvalid ? 'Use o formato HH:MM (ex.: 09:00).' : undefined}
            />
          )}
          <TextArea
            label="Instrução da rotina"
            rows={4}
            value={prompt}
            onChange={event => setPrompt(event.currentTarget.value)}
            placeholder="O que o agente deve fazer a cada execução…"
          />
          <div className={styles.configFooter}>
            <Button variant="ghost" size="sm" onClick={closeForm}>
              Cancelar
            </Button>
            <Button type="submit" variant="primary" size="sm" loading={saving} disabled={!canSave}>
              Salvar rotina
            </Button>
          </div>
        </form>
      )}

      {!loading && schedules.length === 0 && !formOpen ? (
        <EmptyState compact title="Nenhuma rotina automática">
          {schedulesApi
            ? 'Agende tarefas recorrentes para este agente rodar no horário definido.'
            : 'O agendador de rotinas não está disponível neste ambiente.'}
        </EmptyState>
      ) : (
        <div className={styles.skillCardList}>
          {schedules.map(schedule => {
            const isBusy = busyId === schedule.id
            return (
              <article
                key={schedule.id}
                className={styles.skillCard}
                data-testid={`routine-card-${schedule.id}`}
              >
                <div className={styles.skillCardMain}>
                  <div className={styles.skillCardTop}>
                    <span className={styles.skillName}>{schedule.name}</span>
                    <Badge intent={schedule.enabled ? 'success' : 'neutral'}>
                      {schedule.enabled ? 'Ativa' : 'Pausada'}
                    </Badge>
                  </div>
                  <span className={styles.routineScheduleMeta}>
                    <Clock size={12} aria-hidden="true" />
                    <span>{formatRoutineRulePt(schedule.rule)}</span>
                  </span>
                  {schedule.prompt && (
                    <p className={styles.routinePromptPreview}>{schedule.prompt}</p>
                  )}
                </div>
                <div className={styles.routineActions}>
                  <Switch
                    checked={schedule.enabled}
                    disabled={isBusy}
                    ariaLabel={
                      schedule.enabled
                        ? `Pausar rotina ${schedule.name}`
                        : `Ativar rotina ${schedule.name}`
                    }
                    onChange={next => { void handleToggle(schedule, next) }}
                  />
                  <IconButton
                    size="sm"
                    disabled={isBusy}
                    label={`Executar agora ${schedule.name}`}
                    icon={<Play size={14} />}
                    onClick={() => { void handleRunNow(schedule) }}
                  />
                  <IconButton
                    size="sm"
                    disabled={isBusy}
                    label={`Editar rotina ${schedule.name}`}
                    icon={<Pencil size={14} />}
                    onClick={() => openEditForm(schedule)}
                  />
                  <IconButton
                    size="sm"
                    disabled={isBusy}
                    label={`Remover rotina ${schedule.name}`}
                    icon={<Trash2 size={14} />}
                    onClick={() => { void handleRemove(schedule) }}
                  />
                </div>
              </article>
            )
          })}
        </div>
      )}
    </div>
  )
}
