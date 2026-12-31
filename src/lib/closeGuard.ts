import type { CloseAnswer, CloseReason, CloseRequest } from '../../shared/types/app'
import type { Workspace } from '../../shared/types/workspace'
import { useTerminalStore } from '../store/terminal.store'
import { useWorkspaceStore } from '../store/workspace.store'
import { unsavedWork } from './unsavedWork'

/**
 * F26, nothing lost on close. Main holds a close or a quit and asks the window first (app:close-requested). With
 * nothing unsaved and no turn in progress the answer is `proceed`. Otherwise the window answers `hold` (main allows
 * 3 s for the first answer and then closes anyway), and the dialog that says what closing does gives the final answer.
 * A close that became a quit keeps its requestId, so the dialog just reads the reason it was opened with.
 */
let pendingId: string | null = null

/**
 * Work that closing the app stops. With no `kind`, a conversation whose agent is in the middle of a turn: it reopens
 * paused. OXE-368 adds an agent working (or waiting for a decision) in an OxeCode terminal, and a background job
 * that runs; those say which workspace they are in.
 */
export interface RunningTurn { id: string; title: string; kind?: 'agent' | 'job'; workspace?: string }

/** Main's list is asked when the close arrives; this long, and the close goes on as if nothing ran. */
export const RUNNING_TURNS_LOOKUP_MS = 1500

/** Conversations with a turn in progress, working or waiting for the person; main knows every one of them. */
async function conversationTurns(late: Promise<null>): Promise<RunningTurn[]> {
  const thread = window.oxe?.thread
  try {
    if (thread?.runningForClose) return await Promise.race([thread.runningForClose(), late]) ?? []
    // Older bridges only expose the full catalog.
    if (!thread?.list) return []
    const threads = await Promise.race([thread.list(), late])
    return (threads ?? []).filter(thread => thread.status === 'running' || thread.status === 'approval').map(thread => ({ id: thread.id, title: thread.title }))
  } catch {
    return []
  }
}

/** Background jobs still running, asked of main for each workspace. A workspace whose list fails counts as none. */
async function runningJobs(workspaces: Workspace[]): Promise<RunningTurn[]> {
  const list = window.oxe?.background?.list
  if (!list || !workspaces.length) return []
  const perWorkspace = await Promise.all(workspaces.map(async (workspace): Promise<RunningTurn[]> => {
    try {
      const jobs = await list(workspace.id)
      if (!Array.isArray(jobs)) return []
      return jobs.filter(job => job.status === 'running')
        .map(job => ({ id: `job:${job.id}`, title: job.label?.trim() || job.command, kind: 'job' as const, workspace: workspace.name }))
    } catch {
      // The question is a courtesy: a list that fails does not hold the close.
      return []
    }
  }))
  return perWorkspace.flat()
}

/** Terminal agents (from the stores, through the lazily loaded pane rules), never waiting past the deadline. */
async function terminalAgents(late: Promise<null>): Promise<RunningTurn[]> {
  try {
    const module = await Promise.race([import('./runningWork'), late])
    return module ? module.runningAgents() : []
  } catch {
    return []
  }
}

function mayHaveTerminalAgent(workspaces: Workspace[]): boolean {
  const states = useTerminalStore.getState().panes
  // Only these signals can produce thinking/needs-decision in deriveStatusTone.
  // Leave all agent identity, hook expiry and final status decisions to runningWork.
  return workspaces.some(workspace => workspace.panes.some(pane => {
    const state = states[pane.id]
    return pane.type === 'terminal' && state && (state.isWorking || state.hookState ||
      (state.agentState && state.agentState !== 'unknown'))
  }))
}

/**
 * Terminal agents and background jobs (OXE-368). With nothing that could be running, the answer is immediate: no
 * workspace means no terminal and no job, and the pane rules are loaded only when a terminal pane has a state (a pane
 * that never started cannot hold a working agent). Main's job lists wait no longer than `late`.
 */
async function terminalWork(late: Promise<null>): Promise<RunningTurn[]> {
  const { workspaces } = useWorkspaceStore.getState()
  if (!workspaces.length) return []
  const [agents, jobs] = await Promise.all([
    mayHaveTerminalAgent(workspaces) ? terminalAgents(late) : Promise.resolve([]),
    Promise.race([runningJobs(workspaces), late])
  ])
  return [...agents, ...(jobs ?? [])]
}

/**
 * What is in progress and closing would stop: conversations with a turn in progress, agents working or waiting for a
 * decision in a terminal of any workspace, and background jobs that run. All of it inside one deadline. A list that
 * fails or is late counts as nothing running: the question is a courtesy, and the app must stay closable.
 */
export async function runningTurns(): Promise<RunningTurn[]> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), RUNNING_TURNS_LOOKUP_MS) })
  try {
    const [turns, work] = await Promise.all([conversationTurns(late), terminalWork(late)])
    return [...turns, ...work]
  } catch {
    return []
  } finally {
    if (timer) clearTimeout(timer)
  }
}

async function answer(requestId: string, value: CloseAnswer): Promise<void> {
  try { await window.oxe?.app?.answerClose?.({ requestId, answer: value }) } catch { /* Main closes on its own after the deadline. */ }
}

export async function handleCloseRequest(request: CloseRequest): Promise<void> {
  // One dialog at a time; main reuses the pending request instead of sending another.
  if (pendingId === request.requestId) return
  pendingId = request.requestId
  // Unsaved work is known at once: hold before anything that takes time.
  const unsaved = unsavedWork().length > 0
  if (unsaved) await answer(request.requestId, 'hold')
  // Even with an idle Main, only this window knows about drafts and CLI agents.
  const idle = request.mainIdle === true && !unsaved && !mayHaveTerminalAgent(useWorkspaceStore.getState().workspaces)
  const running = idle ? [] : await runningTurns()
  if (!unsaved && !running.length) { pendingId = null; await answer(request.requestId, 'proceed'); return }
  if (!unsaved) await answer(request.requestId, 'hold')
  let decision: CloseAnswer
  try {
    const { askAboutUnsavedWork } = await import('../components/CloseGuard/UnsavedWorkDialog')
    decision = await askAboutUnsavedWork(request.reason, running)
  } catch {
    // The dialog could not load: keep the window open rather than lose the work.
    decision = 'cancel'
  }
  pendingId = null
  await answer(request.requestId, decision)
}

let confirming: Promise<boolean> | null = null

/**
 * The same question for a close the window starts itself (File › Exit). Electron closes a window at once when its
 * own page calls window.close(): main's close event never happens, so main never asks. Measured in the app on
 * 2026-11-12: the window's X asked, File › Exit closed with a turn running (FUNC-3). Resolves true when the window
 * may close: nothing to lose, or the person chose to go on. A second call while one is asked shares its answer.
 */
export function confirmClose(reason: CloseReason = 'quit'): Promise<boolean> {
  confirming ??= (async () => {
    try {
      const unsaved = unsavedWork().length > 0
      const running = await runningTurns()
      if (!unsaved && !running.length) return true
      const { askAboutUnsavedWork } = await import('../components/CloseGuard/UnsavedWorkDialog')
      return (await askAboutUnsavedWork(reason, running)) === 'proceed'
    } catch {
      // The dialog could not load: keep the window open rather than lose the work.
      return false
    } finally {
      confirming = null
    }
  })()
  return confirming
}

/** Subscribes once, at start: a window that has not subscribed gets main's 3 s deadline and a forced close. */
export function installCloseGuard(): () => void {
  const unsubscribe = window.oxe?.app?.onCloseRequested?.(request => { void handleCloseRequest(request) })
  return () => { unsubscribe?.(); pendingId = null }
}
