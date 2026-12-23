/**
 * F32 · what the pane resume parts show, loaded on first use (PaneResume.tsx): main's message catalog and these
 * components stay out of the renderer's entry chunk.
 */
import { History, RotateCcw, TriangleAlert } from 'lucide-react'
import { useState, type ReactElement } from 'react'
import type { PaneAgentResume, PaneAgentSession, PaneSessionAgent } from '../../../shared/types/ipc/terminal'
import { i18n } from '../../i18n'
import { formatMainMessage } from '../../i18n/mainMessage'
import { useAgentResumeStore, type ResumeAgent } from '../../store/agent-resume.store'
import { Badge, Button, ConfirmDialog, Notice } from '../../ui'
import { copyText } from '../../ui/clipboard'
import paneMenu from '../Grid/PaneMenu.module.css'
import { answerHooksAndSay, AGENT_HOOK_NAME } from './agentHooksAnswer'

const tc = i18n.getFixedT(null, 'code')
const AGENT: Record<PaneSessionAgent, string> = { claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity' }
/** The person chose "Start fresh": not resumed on purpose, so neither a warning nor a notice. */
const STARTED_FRESH = 'agents.resume.startedFresh'
export const startedFresh = (outcome: PaneAgentResume | undefined): boolean => outcome?.outcome === 'notResumed' && outcome.message.code === STARTED_FRESH

/** The pane header's sign of what became of its earlier session; nothing when none was recorded or it was started fresh. */
export function PaneResumeMarker({ paneId, outcome }: { paneId: string; outcome: PaneAgentResume }): ReactElement | null {
  const collapsed = useAgentResumeStore(state => !!state.collapsed[paneId])
  if (outcome.outcome === 'nothingRecorded' || startedFresh(outcome)) return null
  const agent = AGENT[outcome.agent]
  if (outcome.outcome === 'resumed' && outcome.note) {
    // T54 · Resumed, but asking for permission although the session had skipped it: said, with the setting, never hidden.
    const name = `${tc('agentResume.resumedTitle', { agent })}. ${formatMainMessage(outcome.note)}`
    return <Badge intent="warning" icon={<TriangleAlert size={12} />} title={name} ariaLabel={name} data-testid="pane-resume-marker" data-outcome="resumed-asking">
      {tc('agentResume.resumedChip')}
    </Badge>
  }
  if (outcome.outcome === 'resumed') {
    if (collapsed) return null
    const name = tc('agentResume.resumedTitle', { agent })
    // The session id is for the tooltip only: read aloud, it is noise.
    return <Badge icon={<History size={12} />} title={`${name} (${outcome.sessionId})`} ariaLabel={name} data-testid="pane-resume-marker" data-outcome="resumed">
      {tc('agentResume.resumedChip')}
    </Badge>
  }
  const name = tc('agentResume.notResumedTitle', { agent, reason: formatMainMessage(outcome.message) })
  return <Badge intent="warning" icon={<TriangleAlert size={12} />} title={name} ariaLabel={name} data-testid="pane-resume-marker" data-outcome="notResumed">
    {tc('agentResume.notResumedChip')}
  </Badge>
}

/**
 * The status-hooks question inside the pane that started the agent: a notice that never takes the terminal's focus.
 * The same answers as the dialog the pane's menu opens.
 */
export function PaneHooksNotice({ paneId }: { paneId: string }): ReactElement | null {
  const asking = useAgentResumeStore(state => state.askingIn?.kind === 'pane' && state.askingIn.paneId === paneId ? state.asking : null)
  const [busy, setBusy] = useState(false)
  if (!asking) return null
  const name = AGENT_HOOK_NAME[asking]
  const answer = (choice: 'install' | 'notNow' | 'never'): void => {
    setBusy(true)
    void answerHooksAndSay(choice).finally(() => setBusy(false))
  }
  return <Notice intent="info" title={tc('agentResume.hooks.title', { agent: name })} className="pane-hooks-notice"
    actions={<>
      <Button size="sm" variant="primary" loading={busy} onClick={() => answer('install')}>{tc('agentResume.hooks.install')}</Button>
      <Button size="sm" variant="ghost" onClick={() => answer('notNow')}>{tc('agentResume.hooks.notNow')}</Button>
      <Button size="sm" variant="ghost" onClick={() => answer('never')}>{tc('agentResume.hooks.never')}</Button>
    </>}>
    <span data-testid="pane-hooks-notice">{tc('agentResume.hooks.body', { agent: name, folder: asking === 'codex' ? '~/.codex' : '~/.claude' })}</span>
  </Notice>
}

/** "Start fresh" in a resumed pane's menu; the question opens outside the menu (StartFreshConfirm). */
export function StartFreshMenuItem({ paneId, agent, onDone }: { paneId: string; agent: PaneSessionAgent; onDone: (action: () => void) => void }): ReactElement {
  return <Button variant="ghost" role="menuitem" className={paneMenu.item} data-testid="pane-start-fresh"
    onClick={event => { event.stopPropagation(); onDone(() => useAgentResumeStore.getState().askFresh({ paneId, agent })) }}>
    <RotateCcw size={14} aria-hidden="true" />{tc('agentResume.startFresh')}
  </Button>
}

/**
 * "Start this pane fresh?": restarts the agent without its earlier session, and main forgets that session for the
 * pane. It ends what the agent is doing, so it asks first, with Cancel focused.
 */
export function StartFreshConfirm({ paneId, agent }: { paneId: string; agent: PaneSessionAgent }): ReactElement {
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const name = AGENT[agent]
  const close = (): void => useAgentResumeStore.getState().askFresh(null)
  const start = async (): Promise<void> => {
    setBusy(true)
    setFailed(false)
    try {
      await window.oxe.terminal.restart({ paneId, resume: false })
      close()
      await useAgentResumeStore.getState().reload(paneId)
    } catch (cause) {
      // The reason in our words; the raw error is for the console.
      console.warn('[OXESpace] start fresh failed', cause)
      setFailed(true)
      setBusy(false)
    }
  }
  return <ConfirmDialog title={tc('agentResume.startFreshTitle', { agent: name })} description={tc('agentResume.startFreshBody', { agent: name })}
    confirmLabel={tc('agentResume.startFresh')} danger busy={busy} error={failed ? tc('agentResume.startFreshFailed') : undefined} onConfirm={() => void start()} onCancel={close} />
}

/** "Enable resume after a crash…" in the pane's menu, while this agent's status hooks are missing: opens the dialog. */
export function EnableResumeMenuItem({ agent, onDone }: { agent: ResumeAgent; onDone: (action: () => void) => void }): ReactElement | null {
  const missing = useAgentResumeStore(state => state.hooksMissing(agent))
  if (!missing) return null
  return <Button variant="ghost" role="menuitem" className={paneMenu.item} data-testid="pane-enable-resume"
    onClick={event => { event.stopPropagation(); onDone(() => { void useAgentResumeStore.getState().offerHooks(agent, 'dialog') }) }}>
    <History size={14} aria-hidden="true" />{tc('agentResume.enableMenu')}
  </Button>
}

/** A long session id cut in the middle; the whole id is in the title and in what is copied. */
export const middleCut = (id: string): string => id.length > 20 ? `${id.slice(0, 8)}…${id.slice(-8)}` : id

/**
 * Resume outcome row inside Terminal Details (F32 on B17): explains whether the pane resumed its earlier session,
 * started fresh by choice, or could not resume a saved session (with main's localized reason and saved id).
 */
export function PaneResumeOutcome({ resume }: { resume?: PaneAgentResume }): ReactElement | null {
  if (!resume || resume.outcome === 'nothingRecorded') return null
  const missed = resume.outcome === 'notResumed' && !startedFresh(resume) ? resume : null
  if (missed) {
    return (
      <div className="terminal-context-strip" data-testid="pane-agent-session-missed">
        <span className="terminal-context-label">{tc('agentResume.details.state')}</span>
        <span className="terminal-provider-session-meta">
          {tc('agentResume.details.savedNotResumed', { reason: formatMainMessage(missed.message) })}{' '}
          <code title={missed.sessionId}>{middleCut(missed.sessionId)}</code>
        </span>
      </div>
    )
  }
  const state = resume.outcome === 'resumed'
    ? [tc('agentResume.details.resumed'), resume.note ? formatMainMessage(resume.note) : ''].filter(Boolean).join('. ')
    : tc('agentResume.details.startedFresh')
  return (
    <div className="terminal-context-strip" data-testid="pane-agent-session-state">
      <span className="terminal-context-label">{tc('agentResume.details.state')}</span>
      <span className="terminal-provider-session-meta">{state}</span>
    </div>
  )
}

/**
 * "Agent session" in the pane's Details (F32 on B17): the native Claude Code or Codex session the pane is in, where
 * OXESpace learned it, what became of the earlier one at start, and "Copy resume command" with main's own command.
 * Without a session (`notFound`) it says why.
 */
export function AgentSessionDetails({ session, resume }: { session: PaneAgentSession; resume?: PaneAgentResume }): ReactElement {
  // A saved session that was not resumed is said as such (T13), never left to look like a new session: the reason
  // from main, and the saved session's id, which can still be resumed by hand.
  const missed = resume?.outcome === 'notResumed' && !startedFresh(resume) ? resume : null
  const missedRow = missed && <div data-testid="pane-agent-session-missed"><dt>{tc('agentResume.details.state')}</dt>
    <dd>{tc('agentResume.details.savedNotResumed', { reason: formatMainMessage(missed.message) })} <code title={missed.sessionId}>{middleCut(missed.sessionId)}</code></dd></div>
  if (session.source === 'notFound') {
    return <dl className="detail-list pane-agent-session" data-testid="pane-agent-session">
      <div><dt>{tc('agentResume.details.label')}</dt><dd>{formatMainMessage(session.message)}</dd></div>
      {missedRow}
    </dl>
  }
  const state = missed ? null
    : !resume || resume.outcome === 'nothingRecorded' ? null
      : resume.outcome === 'resumed' ? [tc('agentResume.details.resumed'), resume.note ? formatMainMessage(resume.note) : ''].filter(Boolean).join('. ') : tc('agentResume.details.startedFresh')
  return <div className="pane-agent-session terminal-session-hero" data-testid="pane-agent-session">
    <dl className="detail-list">
      <div><dt>{tc('agentResume.details.label')}</dt><dd><code data-testid="pane-agent-session-id" title={session.sessionId}>{middleCut(session.sessionId)}</code> ({AGENT[session.agent]})</dd></div>
      <div><dt>{tc('agentResume.details.source')}</dt><dd>{tc(`agentResume.details.sources.${session.source}`)}</dd></div>
      {state && <div><dt>{tc('agentResume.details.state')}</dt><dd>{state}</dd></div>}
      {missedRow}
    </dl>
    <div className="terminal-resume-command-row">
      <code className="terminal-resume-command" title={session.resumeCommand}>{session.resumeCommand}</code>
      <Button size="sm" variant="primary" onClick={() => void copyText(session.resumeCommand, tc('agentResume.details.command'), tc('agentResume.details.copied'))}>{tc('agentResume.details.copy')}</Button>
    </div>
  </div>
}
