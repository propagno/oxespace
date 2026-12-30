import type { ConversationThread, ThreadApi, ThreadCommandResult } from '../../../shared/types/thread'
import type { DelegationTask } from '../../../shared/types/delegation'
import type { SessionSummary } from '../../../shared/types/session'
import { i18n } from '../../i18n'
import { threadError } from './threadError'

/** What the "Resume work" dialog lists, loaded when /resume opens it. */
export interface ThreadResumeData {
  tasks: DelegationTask[]
  notice: string
  nativeSessions: SessionSummary[]
  nativeNotice: string
  /** Initial load of delegated/native session lists is still running. */
  loading?: boolean
  /** The dialog reads the native list itself, showing each partial; set when the app streams them. */
  nativeLoading?: boolean
}

/** A command result shown in the conversation dialog, with resume data when it is the resume surface. */
export type ThreadPanelState = ThreadCommandResult & { resume?: ThreadResumeData; codex?: CodexPanel }

export type CodexSection = 'goal' | 'plugins' | 'fast'
interface CodexPanel {
  owner: string
  section: CodexSection
  warning?: ThreadCommandResult
  updated?: boolean
  refreshError?: string
}

export function codexSection(result: ThreadCommandResult): CodexSection | undefined {
  if (result.codexGoal !== undefined) return 'goal'
  if (result.codexPlugins) return 'plugins'
  if (result.codexFast) return 'fast'
}

/** A mutation can succeed with a warning. A failed read must never invite replaying that mutation. */
export async function codexCommandPanel(command: NonNullable<ThreadApi['command']>, owner: string, text: string, result: ThreadCommandResult, previous: ThreadPanelState | null): Promise<ThreadPanelState> {
  const match = /^\/(goal|plugins?|fast)(\s+.+)?$/is.exec(text.trim())
  if (!match || (result.kind !== 'panel' && result.kind !== 'applied')) return result
  const name = match[1].toLowerCase()
  const section = (name === 'plugin' ? 'plugins' : name) as CodexSection
  const same = previous?.codex?.owner === owner && previous.codex.section === section
  const codex: CodexPanel = { owner, section }
  if (!match[2]) {
    if (codexSection(result) !== section && !same) return result // Older main process with text-only output.
    if (same) codex.warning = previous.codex?.warning
  } else {
    if (result.kind === 'panel') codex.warning = result
    else codex.updated = true
    try {
      result = await command(owner, `/${section}`)
    } catch (cause) {
      return { kind: 'panel', codex: { ...codex, refreshError: threadError(cause) } }
    }
  }
  if (codexSection(result) !== section) {
    codex.refreshError = result.text || result.title || i18n.t('thread:errors.action')
    return { kind: 'panel', codex }
  }
  return { ...result, codex }
}

export const NATIVE_SESSION_ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i

/** The provider's own sessions that /resume can open by ID. */
export function nativeResumeSessions(provider: ConversationThread['provider'], sessions: SessionSummary[]): SessionSummary[] {
  return sessions.filter(session => session.provider === provider && NATIVE_SESSION_ID.test(session.sessionId))
}

export async function loadResumeData(thread: ConversationThread): Promise<ThreadResumeData> {
  const tasks: DelegationTask[] = []
  let notice = '', nativeNotice = ''
  let nativeSessions: SessionSummary[] = []
  let nativeLoading = false
  try {
    let cursor: string | undefined
    let inspected = 0
    do {
      const page = await window.oxe.delegation.status(thread.workspaceId, cursor, 100)
      inspected += page.tasks.length
      tasks.push(...page.tasks.filter(task => task.destinationThreadId || task.nativeSession))
      cursor = page.nextCursor ?? undefined
    } while (cursor && inspected < 1000)
    if (cursor) notice = i18n.t('thread:resumeData.firstThousand')
  } catch { notice = i18n.t('thread:resumeData.delegatedFailed') }
  try {
    if (!window.oxe.session?.list) throw Error('Session discovery is unavailable')
    // With partial events the dialog opens at once and lists the sessions as they are read.
    if (typeof window.oxe.session.onPartial === 'function') nativeLoading = true
    else nativeSessions = nativeResumeSessions(thread.provider, await window.oxe.session.list({ workspaceId: thread.workspaceId, workspaceRootPath: thread.rootPath, provider: thread.provider }))
  } catch { nativeNotice = i18n.t('thread:resumeData.nativeFailed') }
  return { tasks, notice, nativeSessions, nativeNotice, ...(nativeLoading ? { nativeLoading } : {}) }
}

/** /delegations lists the project's delegated work; `/delegations <id>` shows one task. */
export async function loadDelegationPanel(thread: ConversationThread, result: ThreadCommandResult): Promise<ThreadPanelState> {
  const t = i18n.t.bind(i18n)
  const stateLabel = (state: DelegationTask['state']): string =>
    t(`code:delegated.states.${state}`, { defaultValue: state })
  if (result.text) {
    let cursor: string | undefined
    let found: DelegationTask | undefined
    do {
      const page = await window.oxe.delegation.status(thread.workspaceId, cursor, 100)
      found = page.tasks.find(task => task.id === result.text)
      cursor = page.nextCursor ?? undefined
    } while (!found && cursor)
    if (!found) throw Error(t('thread:delegations.notFound', { id: result.text }))
    return { kind: 'panel', title: found.objective, rows: [
      { label: t('thread:delegations.taskId'), detail: found.id }, { label: t('thread:delegations.state'), detail: stateLabel(found.state) },
      { label: t('thread:delegations.branch'), detail: found.branch }, { label: t('thread:delegations.worktree'), detail: found.path },
      { label: t('thread:delegations.baseCommit'), detail: found.baseSha }, { label: t('thread:delegations.provider'), detail: found.nativeSession?.provider ?? found.agentProfileId },
      { label: t('thread:delegations.nativeSession'), detail: found.nativeSession?.nativeSessionId ?? t('thread:delegations.notObserved') },
      { label: t('thread:delegations.handoffRevision'), detail: String(found.knowledgeBundle?.revision ?? 1) }
    ], text: found.context ?? found.handoff }
  }
  const status = await window.oxe.delegation.status(thread.workspaceId, undefined, 100)
  return { ...result, title: t('thread:delegations.title'), rows: status.tasks.map(task => ({
    label: task.objective, detail: [`${task.branch} · ${stateLabel(task.state)}`, t('thread:delegations.task', { id: task.id }), task.path,
      ...(task.nativeSession ? [t('thread:delegations.session', { provider: task.nativeSession.provider, session: task.nativeSession.nativeSessionId, generation: task.nativeSession.generation })] : [])].join('\n'),
    ...(task.destinationThreadId ? { id: task.destinationThreadId } : {})
  })) }
}
