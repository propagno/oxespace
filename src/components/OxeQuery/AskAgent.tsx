import { useLayoutEffect, useRef, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { Sparkles } from 'lucide-react'
import { pasteIntoAgentTerminal } from '../../lib/sendToAgent'
import { useWorkspaceStore } from '../../store/workspace.store'
import { Button } from '../../ui/Button'
import { TextField } from '../../ui/Field'
import { Dialog, Menu } from '../../ui/Overlay'
import { buildAgentPrompt, type AskContext, type AskKind } from './agent-prompt'

/**
 * Hands a question about the open query to the workspace's agent. The prompt is pasted into the agent
 * terminal for the person to read and send; it holds the statement, the error or plan and table and
 * column names, never rows. What the agent then reads goes through OxeQuery's gateway and its approvals.
 */
export function AskAgent({ context, hasError, hasPlan }: { context: AskContext; hasError: boolean; hasPlan: boolean }): ReactElement {
  const { t } = useTranslation('oxequery')
  const workspaceId = useWorkspaceStore(state => state.activeWorkspaceId)
  const [writing, setWriting] = useState(false)
  const [request, setRequest] = useState('')
  const [message, setMessage] = useState('')

  const busy = useRef(false)
  const revision = useRef(0)
  const [choosing, setChoosing] = useState(false)
  const contextKey = JSON.stringify([workspaceId, context, writing, request])
  useLayoutEffect(() => () => { revision.current++ }, [contextKey])

  const send = async (kind: AskKind): Promise<void> => {
    if (busy.current) return
    setMessage('')
    if (!workspaceId) { setMessage(t('ask.noWorkspace')); return }
    const version = revision.current
    const current = () => version === revision.current
    const prompt = buildAgentPrompt(kind, { ...context, ...(kind === 'write' ? { request } : {}) })
    busy.current = true
    setChoosing(true)
    try {
      const result = await pasteIntoAgentTerminal(workspaceId, prompt, current, 'querySource')
      if (!current()) return
      setMessage(result.message)
      if (result.ok) { setWriting(false); setRequest('') }
    } finally {
      busy.current = false
      setChoosing(false)
    }
  }
  const hasText = Boolean(context.sql?.trim())
  return <span className="oq-ask">
    <Menu label={t('ask.menu')} trigger={<Button size="sm" className="oq-aux-action" aria-label={t('ask.button')} title={t('ask.title')} icon={<Sparkles size={13} aria-hidden="true" />}><span>{t('ask.button')}</span></Button>}
      items={[
        { label: t(context.engine === 'postgres' ? 'ask.explainStatement' : 'ask.explainQuery'), disabled: !hasText, onSelect: () => void send('explain') },
        { label: t('ask.fix'), disabled: !hasError, onSelect: () => void send('fix') },
        { label: t('ask.plan'), disabled: !hasPlan, onSelect: () => void send('plan') },
        { type: 'separator' },
        { label: t('ask.write'), onSelect: () => { setMessage(''); setWriting(true) } },
        { type: 'separator' },
        { type: 'label', label: t('ask.noRows') }
      ]} />
    {!writing && message && <small className="oq-muted" role="status">{message}</small>}
    {writing && <Dialog title={t('ask.writeTitle')} size="sm" closeLabel={t('common.close')} onClose={() => setWriting(false)}
      description={t('ask.writeDescription')}
      footer={<><Button onClick={() => setWriting(false)}>{t('common.cancel')}</Button>
        <Button variant="primary" disabled={choosing || !request.trim()} onClick={() => void send('write')}>{t('ask.paste')}</Button></>}>
      <form onSubmit={event => { event.preventDefault(); if (request.trim()) void send('write') }}>
        <TextField label={t('ask.request')} autoFocus value={request} onChange={event => setRequest(event.target.value)} placeholder={t('ask.requestPlaceholder')} />
      </form>
      {message && <small className="oq-muted" role="status">{message}</small>}
    </Dialog>}
  </span>
}
