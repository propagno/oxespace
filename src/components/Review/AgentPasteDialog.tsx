import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button, Dialog, Notice, Select } from '../../ui'
import styles from './AgentPasteDialog.module.css'

interface AgentPasteDialogProps {
  prompt: string
  targets: { paneId: string; label: string }[]
  onChoose: (paneId: string) => void
  onCancel: () => void
}

const PREVIEW_LIMIT = 2000

/** The caller revalidates the chosen pane before writing. This dialog never touches the terminal. */
export function AgentPasteDialog({ prompt, targets, onChoose, onCancel }: AgentPasteDialogProps) {
  const { t } = useTranslation('code')
  const [choice, setChoice] = useState<{ paneId: string; label: string; prompt: string }>()
  const [expanded, setExpanded] = useState(false)
  const finished = useRef(false)
  const options = targets.filter(target => target.paneId.trim())
  const selected = choice?.prompt === prompt
    ? options.find(target => target.paneId === choice.paneId && target.label === choice.label)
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
      <Select label={t('agentPaste.destination')} value={selected?.paneId ?? ''} disabled={!options.length}
        onChange={event => {
          const target = options.find(item => item.paneId === event.target.value)
          setChoice(target ? { ...target, prompt } : undefined)
        }}>
        <option value="" disabled>{t('agentPaste.placeholder')}</option>
        {options.map((item, index) => <option key={item.paneId} value={item.paneId}>
          {index + 1} · {item.label.trim() || item.paneId}
          {item.label.trim() && options.some(other => other !== item && other.label.trim() === item.label.trim()) ? ' · ' + item.paneId : ''}
        </option>)}
      </Select>
      {choice && !selected
        ? <Notice intent="warning">{t('agentPaste.changed')}</Notice>
        : !options.length && <Notice intent="info">{t('agentPaste.noTerminal')}</Notice>}
      {selected && <span className={styles.selected}>{selected.label} · <bdi>{selected.paneId}</bdi></span>}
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
