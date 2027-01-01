import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ChannelView } from '../../../shared/types/channel'
import { Button, Dialog, Notice } from '../../ui'

export function ChannelProposal({ view }: { view: ChannelView }) {
  const { t } = useTranslation('thread')
  const [draft, setDraft] = useState<string | null>(null)
  const [status, setStatus] = useState<'copied' | 'failed'>()
  const title = t('agentMode.propose')
  const copy = async () => {
    if (!draft?.trim()) return
    try { await navigator.clipboard.writeText(draft); setStatus('copied') }
    catch { setStatus('failed') }
  }
  return <>
    <Button size="sm" variant="ghost" onClick={() => { setStatus(undefined); setDraft('#' + view.channel.name + '\n' + view.channel.purpose) }}>{title}</Button>
    {draft !== null && <Dialog size="md" title={title} onClose={() => setDraft(null)}>
      <div className="agent-choices">
        <p>{t('agentMode.proposalHint')}</p>
        <select aria-label={t('agentMode.reference')} value="" onChange={e => {
          const item = view.events.find(row => row.seq === Number(e.target.value))
          if (item) { setDraft(draft + '\n#' + item.seq + ' · ' + item.text); setStatus(undefined) }
        }}>
          <option value="">{t('agentMode.reference')}</option>
          {view.events.filter(item => item.kind === 'result' || item.kind === 'message').map(item =>
            <option key={item.seq} value={item.seq}>#{item.seq} · {item.text.slice(0, 70)}</option>)}
        </select>
        <textarea aria-label={title} value={draft} onChange={e => { setStatus(undefined); setDraft(e.target.value) }}/>
        <Button disabled={!draft.trim()} onClick={copy}>{t('agentMode.copy')}</Button>
        {status && <Notice intent={status === 'failed' ? 'danger' : 'warning'}>{status === 'failed' ? t('channels.failed') : t('agentMode.copied')}</Notice>}
      </div>
    </Dialog>}
  </>
}
