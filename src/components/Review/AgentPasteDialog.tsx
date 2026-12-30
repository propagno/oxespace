import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button, Dialog, Notice, Select } from '../../ui'
import type { PasteSource, PasteTarget } from '../../lib/agentPastePicker'
import { ArrowRight, Terminal } from 'lucide-react'
import styles from './AgentPasteDialog.module.css'

interface AgentPasteDialogProps {
  source?: PasteSource
  prompt: string
  targets: PasteTarget[]
  onChoose: (paneId: string) => void
  onCancel: () => void
}

const PREVIEW_LIMIT = 2000

/** The caller revalidates the chosen pane before writing. This dialog never touches the terminal. */
export function AgentPasteDialog({ source = 'reviewSource', prompt, targets, onChoose, onCancel }: AgentPasteDialogProps) {
  const { t } = useTranslation('code')
  const [choice, setChoice] = useState<PasteTarget & { prompt: string }>()
  const [expanded, setExpanded] = useState(false)
  const finished = useRef(false)
  const ids = new Set(targets.map(item => item.paneId))
  const options = ids.size === targets.length ? targets.filter(target => target.paneId.trim()) : []
  const duplicate = (item: PasteTarget) => options.some(other =>
    other.paneId !== item.paneId && other.label.trim() === item.label.trim())
  const paneTag = (id: string) => {
    const prefix = id.slice(0, 8)
    return options.some(item => item.paneId !== id && item.paneId.startsWith(prefix)) ? id : prefix
  }
  const selected = choice?.prompt === prompt
    ? options.find(target => target.paneId === choice.paneId && target.label === choice.label && target.path === choice.path)
    : undefined
  const close = (paneId?: string) => {
    if (finished.current) return
    finished.current = true
    if (paneId) onChoose(paneId)
    else onCancel()
  }
  const preview = prompt.slice(0, PREVIEW_LIMIT).replace(/[\uD800-\uDBFF]$/, '')
  return <Dialog size="md" title={t('agentPaste.title')} description={t('agentPaste.hint')}
    onClose={() => close()}
    actions={{
      primary: {
        label: t('agentPaste.paste'),
        disabled: !selected || !prompt.trim(),
        onClick: () => { if (selected && prompt.trim()) close(selected.paneId) }
      }
    }}>
    <div className={styles.body}>
      <div className={styles.route}>
        <span>{t('agentPaste.origin')}</span>
        <strong>{t(`agentPaste.${source}`)}</strong>
        <ArrowRight size={14} aria-hidden="true" />
        <Terminal size={15} aria-hidden="true" />
        <strong>{t('panels.terminal')}</strong>
      </div>
      <Select label={t('agentPaste.destination')} value={selected?.paneId ?? ''} disabled={!options.length}
        onChange={event => {
          const target = options.find(item => item.paneId === event.target.value)
          setChoice(target ? { ...target, prompt } : undefined)
        }}>
        <option value="" disabled>{t('agentPaste.placeholder')}</option>
        {options.map((item, index) => <option key={item.paneId} value={item.paneId}>
          {options.length > 1 ? (index + 1) + ' · ' : ''}{item.label.trim() || item.paneId}
          {item.label.trim() && duplicate(item) ? ' · ' + paneTag(item.paneId) : ''}
        </option>)}
      </Select>
      {choice && !selected
        ? <Notice intent="warning">{t('agentPaste.changed')}</Notice>
        : !options.length && <Notice intent="info">{t('agentPaste.noTerminal')}</Notice>}
      {selected && (selected.path || duplicate(selected)) && <span role="status" title={selected.paneId} className={styles.selected}>
        {selected.path ? <bdi dir="ltr">{selected.path}</bdi> : <bdi>{selected.paneId}</bdi>}
        {selected.path && duplicate(selected) && <span className="sr-only"> · {selected.paneId}</span>}
      </span>}
      <Button size="sm" variant="ghost" className={styles.toggle} aria-expanded={expanded}
        onClick={() => setExpanded(value => !value)}>
        {expanded ? t('agentPaste.hidePreview') : t('agentPaste.preview')}
      </Button>
      {expanded && <>
        <pre tabIndex={0} className={styles.preview} aria-label={t('agentPaste.preview')}>{preview}</pre>
        {preview.length < prompt.length && <span className={styles.selected}>{t('agentPaste.truncated')}</span>}
      </>}
    </div>
  </Dialog>
}
