import { useMemo, useState, type KeyboardEvent, type ReactElement } from 'react'
import { Shield } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button, Dialog } from '../../ui'
import { useAllowHold } from '../Approvals/useAllowHold'
import { codeBlockRisk, oxeCodeTerminal, sendCodeBlock, threadTerminal, type CodeBlockRunRequest, type CodeBlockRunTarget } from './codeBlockRun'
import styles from './CodeBlockRunConfirm.module.css'

/**
 * OXE-539 · the confirmation before a code block reaches a terminal (loaded on demand). It shows the exact command, its
 * risk and whether it can be undone, and the terminal it goes to: the active OxeCode terminal of the conversation's
 * folder, or a terminal of the conversation. Cancel has the focus. The approval rules of agent commands apply: at
 * critical risk Run waits 2 s and Enter never presses it; a command that changes the files that steer agents
 * (instructions, MCP settings, hooks) is only pasted, for the person to read and run there. Paste never runs anything.
 */
export default function CodeBlockRunConfirm({ request, onClose, onFailed }: { request: CodeBlockRunRequest; onClose: () => void; onFailed: () => void }): ReactElement {
  const { t } = useTranslation('thread')
  const { t: tCommon } = useTranslation('common')
  const risk = useMemo(() => codeBlockRisk(request.command), [request.command])
  const code = useMemo(() => oxeCodeTerminal(request.workingRoot), [request.workingRoot])
  const own = useMemo(() => threadTerminal(request), [request])
  const [choice, setChoice] = useState<'code' | 'thread'>(code ? 'code' : 'thread')
  const [busy, setBusy] = useState(false)
  const critical = risk.risk === 'critical'
  const holdLeft = useAllowHold(critical, `${request.threadId}:${request.command}`)
  const canRun = !risk.guarded
  const target: CodeBlockRunTarget = choice === 'code' && code ? code : own
  const send = async (run: boolean): Promise<void> => {
    if (busy || (run && (!canRun || holdLeft > 0))) return
    setBusy(true)
    try { await sendCodeBlock(request.threadId, target, request.command, run); onClose() } catch { onFailed(); onClose() } finally { setBusy(false) }
  }
  const guardEnter = critical ? (event: KeyboardEvent<HTMLButtonElement>) => { if (event.key === 'Enter') event.preventDefault() } : undefined
  return <Dialog size="md" title={t('markdown.runConfirm.title')} description={t('markdown.runConfirm.description')} onClose={onClose} testId="code-block-run-confirm"
    actions={{
      cancel: { label: t('common.cancel'), onClick: onClose, focus: true, unavailable: busy },
      extra: <span className={styles.actions}>
        <Button variant="secondary" data-action="paste-command" disabled={busy} title={t('markdown.runConfirm.pasteHint')} onClick={() => void send(false)}>{t('markdown.runConfirm.paste')}</Button>
        {canRun && <Button variant={critical ? 'danger' : 'primary'} data-action="run-command" data-risk={risk.risk} disabled={busy || holdLeft > 0} onKeyDown={guardEnter} onClick={() => void send(true)}>{t('markdown.runConfirm.run')}</Button>}
      </span>
    }}>
    <section className={styles.body}>
      <div className={styles.facts} data-ui="run-facts">
        <span data-ui="risk-label" data-risk={risk.risk}>{tCommon('approvals.risk.label', { level: tCommon(`approvals.risk.${risk.risk}`) })}</span>
        <span data-ui="run-undo" data-reversible={risk.reversible ? 'true' : 'false'}>{risk.reversible ? t('f7.facts.canUndo') : t('f7.facts.cannotUndo')}</span>
      </div>
      <pre className={styles.command} data-testid="run-command-text" tabIndex={0}>{request.command}</pre>
      {risk.guarded && <p className={styles.notice} data-testid="run-guarded" role="note"><Shield size={12} aria-hidden="true" />{t('markdown.runConfirm.guarded')}</p>}
      {critical && canRun && <p className={styles.notice} role="status" data-testid="run-hold">{holdLeft > 0 ? t('markdown.runConfirm.holdWaiting', { seconds: Math.ceil(holdLeft / 1000) }) : t('markdown.runConfirm.holdReady')}</p>}
      <fieldset className={styles.targets}>
        <legend>{t('markdown.runConfirm.where')}</legend>
        <label><input type="radio" name="code-block-target" value="code" checked={choice === 'code' && Boolean(code)} disabled={!code || busy} onChange={() => setChoice('code')} />
          <span>{code ? t('markdown.runConfirm.codeTerminal', { workspace: code.workspaceName, terminal: code.paneName || t('markdown.runConfirm.terminalNumber', { number: code.paneNumber }) }) : t('markdown.runConfirm.noCodeTerminal')}</span></label>
        <label><input type="radio" name="code-block-target" value="thread" checked={choice === 'thread' || !code} disabled={busy} onChange={() => setChoice('thread')} />
          <span>{t('markdown.runConfirm.threadTerminal', { number: own.slot })}</span></label>
      </fieldset>
    </section>
  </Dialog>
}
