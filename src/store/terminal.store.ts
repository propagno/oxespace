import { create } from 'zustand'
import { sanitizeTerminalIntent, sanitizeTerminalPreview, stripTerminalControl } from '../utils/paneDisplay'
import { detectLocalServerUrl } from '../components/Terminal/localPortDetector'
import type { SessionLocation } from '../../shared/types/agent-hooks'
import type { ShellCommandState } from '../../shared/types/ipc/terminal'

export type TerminalPaneStatus = 'idle' | 'starting' | 'running' | 'exited' | 'error'

export interface TerminalStateEntry {
  status: TerminalPaneStatus
  error: string | null
  lastActivityAt: number | null
  lastOutput: string | null
  /** Last full line the user typed in this pane (committed on Enter). */
  lastIntent: string | null
  /** Wall-clock when `lastIntent` was committed, used to derive 'awaiting' state. */
  lastIntentAt: number | null
  isWorking: boolean
  hasUnread: boolean
  /** Last status the agent reported through its own lifecycle hooks. */
  hookState: 'working' | 'waiting' | 'done' | null
  hookAt: number | null
  /** The lifecycle state the main process reads from the agent's hooks and screen (herdr's vocabulary). */
  agentState: import('../../shared/types/agent-state').AgentLifecycleState | null
  /** What main read that state from (the event's `source`: 'hook', 'screen'...), shown as the status's origin. */
  agentSource: string | null
  /** Manifest id of the agent reported in runtime by AgentStateService (e.g. 'claude', 'codex', 'gemini'). */
  agentName: string | null
  /** Where the pane's agent reports working; null until it reports, and again once it ends. */
  location: SessionLocation | null
  /** OXE-272 · Command execution state reported via OSC 633/133; null when the shell never emitted one. */
  shellCommand: ShellCommandState | null
  /** Onda 4 · Latest local dev-server URL detected from terminal output; cleared on restart/exit. */
  detectedUrl?: string | null
  /**
   * The shell is still running in main but no terminal view is rendering it
   * (its workspace fell out of the mounted MRU). The entry is deliberately
   * kept rather than deleted so notifications and sidebar activity still see
   * the pane — deleting it is what used to make a background agent invisible.
   */
  detached: boolean
}

interface TerminalState {
  panes: Record<string, TerminalStateEntry>
  pendingCommands: Record<string, string>
  activePaneId: string | null
  setStatus: (paneId: string, status: TerminalPaneStatus, error?: string | null) => void
  setActivePaneId: (paneId: string | null) => void
  getStatus: (paneId: string) => TerminalStateEntry
  updateActivity: (paneId: string, rawData: string) => void
  updatePreview: (paneId: string, preview: string) => void
  /** Record the user's most recent committed (Enter-terminated) input. */
  setLastIntent: (paneId: string, intent: string) => void
  markRead: (paneId: string) => void
  /** Status reported by the agent's own hooks; `ended` clears it. */
  setHookStatus: (paneId: string, state: 'working' | 'waiting' | 'done' | 'ended', at: number) => void
  setAgentState: (paneId: string, state: import('../../shared/types/agent-state').AgentLifecycleState | null, source?: string | null, agent?: string | null) => void
  /** Directory the pane's agent reports working in. */
  setLocation: (paneId: string, location: SessionLocation | null) => void
  /** OXE-272 · Latest shell command execution state from OSC 633/133. */
  setShellCommand: (paneId: string, command: ShellCommandState | null) => void
  /** Onda 4 · Store or clear the local dev-server URL detected in this pane. */
  setDetectedUrl: (paneId: string, url: string | null) => void
  /** The view unmounted but the shell keeps running (workspace left the MRU). */
  markDetached: (paneId: string) => void
  /** Heartbeat from a session with no attached view — carries no output. */
  noteBackgroundActivity: (paneId: string, at: number) => void
  removePane: (paneId: string) => void
  setPendingCommand: (paneId: string, command: string) => void
  consumePendingCommand: (paneId: string) => string | null
}

const DEFAULT_STATE: TerminalStateEntry = {
  status: 'idle',
  error: null,
  lastActivityAt: null,
  lastOutput: null,
  lastIntent: null,
  lastIntentAt: null,
  isWorking: false,
  hasUnread: false,
  hookState: null,
  agentState: null,
  agentSource: null,
  agentName: null,
  hookAt: null,
  location: null,
  shellCommand: null,
  detectedUrl: null,
  detached: false
}

// Module-level timers so they survive re-renders
const workingTimers = new Map<string, ReturnType<typeof setTimeout>>()
const workingTimerResetAt = new Map<string, number>()
const lastActivitySetTime = new Map<string, number>()
const ACTIVITY_THROTTLE_MS = 250
const ACTIVITY_TAIL_CHARS = 512
// One-shot timers that decay the 'awaiting' tone to 'idle'. deriveStatusTone is
// pure (computed in render), so without a re-render at the window boundary the
// teal "your turn" dot would linger past its 5-minute life. Must match the
// window in paneDisplay.ts deriveStatusTone.
const awaitingTimers = new Map<string, ReturnType<typeof setTimeout>>()
const AWAITING_WINDOW_MS = 5 * 60_000

function clearAwaitingTimer(paneId: string): void {
  const t = awaitingTimers.get(paneId)
  if (t) { clearTimeout(t); awaitingTimers.delete(paneId) }
}

export const useTerminalStore = create<TerminalState>((set, get) => ({
  panes: {},
  pendingCommands: {},
  activePaneId: null,

  setStatus: (paneId, status, error = null) => {
    // A status change recomputes the tone immediately → cancel any pending
    // awaiting-decay so a stale timer can't bump an unrelated later state.
    clearAwaitingTimer(paneId)
    set((state) => ({
      panes: {
        ...state.panes,
        [paneId]: {
          ...(state.panes[paneId] ?? DEFAULT_STATE),
          status,
          error,
          // Only a mounted view drives a status change, so reaching here means
          // the pane is being rendered again.
          detached: false,
          isWorking: status !== 'running' ? false : (state.panes[paneId]?.isWorking ?? false),
          shellCommand: status === 'starting' || status === 'idle' ? null : (state.panes[paneId]?.shellCommand ?? null),
          detectedUrl: status === 'running' ? (state.panes[paneId]?.detectedUrl ?? null) : null
        }
      }
    }))
  },

  getStatus: (paneId) => get().panes[paneId] ?? DEFAULT_STATE,

  setActivePaneId: (paneId) => {
    // Looking at a pane makes its finished turn "seen" everywhere (sidebar, notifications, MCP).
    if (paneId && get().panes[paneId]?.agentState === 'done') void window.oxe?.agentState?.markSeen(paneId)
    set((state) => {
      if (state.activePaneId === paneId) return state
      const nextPanes = paneId && state.panes[paneId]?.hasUnread
        ? {
            ...state.panes,
            [paneId]: { ...state.panes[paneId], hasUnread: false }
          }
        : state.panes
      return { activePaneId: paneId, panes: nextPanes }
    })
  },

  updateActivity: (paneId, rawData) => {
    // Only inspect a bounded tail of the chunk: during multi-pane streaming
    // (e.g. 8 PTYs × 1 MB/s), chunks reach 32–64 KB, and running global ANSI
    // regexes over the whole buffer stalls the renderer main thread.
    const tail = rawData.length > ACTIVITY_TAIL_CHARS ? rawData.slice(-ACTIVITY_TAIL_CHARS) : rawData
    const stripped = stripTerminalControl(tail)
    const hasOutput = /\S/.test(stripped) // any non-whitespace char (no array alloc)
    if (!hasOutput) return

    const urlTail = rawData.length > 2048 ? rawData.slice(-2048) : rawData
    const detectedUrl = detectLocalServerUrl(urlTail)

    const now = Date.now()
    const lastTime = lastActivitySetTime.get(paneId) ?? 0
    if (now - lastTime >= ACTIVITY_THROTTLE_MS) {
      lastActivitySetTime.set(paneId, now)
      const preview = sanitizeTerminalPreview(tail)
      set(state => ({
        panes: {
          ...state.panes,
          [paneId]: {
            ...(state.panes[paneId] ?? DEFAULT_STATE),
            lastActivityAt: now,
            lastOutput: preview ?? state.panes[paneId]?.lastOutput ?? null,
            isWorking: true,
            hasUnread: state.activePaneId === paneId ? false : true,
            ...(detectedUrl ? { detectedUrl } : {})
          }
        }
      }))
    } else if (detectedUrl && get().panes[paneId]?.detectedUrl !== detectedUrl) {
      set(state => ({
        panes: {
          ...state.panes,
          [paneId]: {
            ...(state.panes[paneId] ?? DEFAULT_STATE),
            detectedUrl
          }
        }
      }))
    }

    // Reset isWorking timer at most once per ACTIVITY_THROTTLE_MS to avoid
    // churning clearTimeout/setTimeout on every streaming chunk.
    const lastReset = workingTimerResetAt.get(paneId) ?? 0
    if (workingTimers.has(paneId) && now - lastReset < ACTIVITY_THROTTLE_MS) return
    workingTimerResetAt.set(paneId, now)
    const existing = workingTimers.get(paneId)
    if (existing) clearTimeout(existing)
    clearAwaitingTimer(paneId)
    workingTimers.set(paneId, setTimeout(() => {
      workingTimers.delete(paneId)
      workingTimerResetAt.delete(paneId)
      set(state => ({
        panes: {
          ...state.panes,
          [paneId]: { ...(state.panes[paneId] ?? DEFAULT_STATE), isWorking: false }
        }
      }))
      // Streaming stopped → the pane is now 'awaiting' (if running + has intent).
      // Schedule a no-op refresh at the window boundary so the tone decays to
      // 'idle' on its own. The fresh entry reference forces a re-render.
      awaitingTimers.set(paneId, setTimeout(() => {
        awaitingTimers.delete(paneId)
        set(state => {
          const entry = state.panes[paneId]
          if (!entry) return state
          return { panes: { ...state.panes, [paneId]: { ...entry } } }
        })
      }, AWAITING_WINDOW_MS))
    }, 1500))
  },

  updatePreview: (paneId, preview) => {
    const sanitized = sanitizeTerminalPreview(preview)
    if (!sanitized) return
    set(state => ({
      panes: {
        ...state.panes,
        [paneId]: { ...(state.panes[paneId] ?? DEFAULT_STATE), lastOutput: sanitized }
      }
    }))
  },

  setLastIntent: (paneId, intent) => {
    const trimmed = sanitizeTerminalIntent(intent)
    if (!trimmed) return
    set(state => ({
      panes: {
        ...state.panes,
        [paneId]: {
          ...(state.panes[paneId] ?? DEFAULT_STATE),
          // Cap at 120 chars so a long prompt doesn't blow up the sidebar/header.
          // The full input still went to the PTY — this is just the display tag.
          lastIntent: trimmed.length > 120 ? trimmed.slice(0, 117) + '…' : trimmed,
          lastIntentAt: Date.now()
        }
      }
    }))
  },

  setHookStatus: (paneId, state, at) => {
    // The report changes the tone immediately, so a pending decay timer from
    // the heuristic must not fire against the new state.
    clearAwaitingTimer(paneId)
    set((current) => {
      const entry = current.panes[paneId] ?? DEFAULT_STATE
      return {
        panes: {
          ...current.panes,
          [paneId]: {
            ...entry,
            hookState: state === 'ended' ? null : state,
            hookAt: state === 'ended' ? null : at,
            // The agent's directory was its own; once it exits the pane is back in its shell's directory.
            location: state === 'ended' ? null : entry.location,
            hasUnread: state === 'done' && current.activePaneId !== paneId ? true : entry.hasUnread
          }
        }
      }
    })
  },

  setAgentState: (paneId, state, source = null, agent = null) => {
    clearAwaitingTimer(paneId)
    set(current => {
      const entry = current.panes[paneId] ?? DEFAULT_STATE
      const agentSource = state ? source : null
      const agentName = state ? (agent ?? entry.agentName) : null
      if (entry.agentState === state && entry.agentSource === agentSource && entry.agentName === agentName) return current
      return { panes: { ...current.panes, [paneId]: { ...entry, agentState: state, agentSource, agentName } } }
    })
  },

  setLocation: (paneId, location) =>
    set(current => ({
      panes: { ...current.panes, [paneId]: { ...(current.panes[paneId] ?? DEFAULT_STATE), location } }
    })),

  setShellCommand: (paneId, command) =>
    set(current => {
      const entry = current.panes[paneId] ?? DEFAULT_STATE
      const prev = entry.shellCommand
      if (prev === command || (prev && command && prev.running === command.running && prev.startedAt === command.startedAt && prev.finishedAt === command.finishedAt && prev.exitCode === command.exitCode)) {
        return current
      }
      return { panes: { ...current.panes, [paneId]: { ...entry, shellCommand: command } } }
    }),

  setDetectedUrl: (paneId, url) =>
    set(current => {
      const entry = current.panes[paneId] ?? DEFAULT_STATE
      const nextUrl = url ?? null
      if ((entry.detectedUrl ?? null) === nextUrl) return current
      return { panes: { ...current.panes, [paneId]: { ...entry, detectedUrl: nextUrl } } }
    }),

  markRead: (paneId) =>
    set(state => ({
      panes: {
        ...state.panes,
        [paneId]: { ...(state.panes[paneId] ?? DEFAULT_STATE), hasUnread: false }
      }
    })),

  markDetached: (paneId) => {
    // Timers belong to a rendering view; the session outlives them.
    const working = workingTimers.get(paneId)
    if (working) clearTimeout(working)
    workingTimers.delete(paneId)
    workingTimerResetAt.delete(paneId)
    set((state) => {
      const entry = state.panes[paneId]
      if (!entry) return state
      return { panes: { ...state.panes, [paneId]: { ...entry, detached: true, isWorking: false } } }
    })
  },

  noteBackgroundActivity: (paneId, at) => {
    set((state) => {
      const entry = state.panes[paneId] ?? DEFAULT_STATE
      // No output is shipped for detached panes, so `lastOutput`/preview stay
      // as they were; only the "something is happening" signals move.
      return {
        panes: { ...state.panes, [paneId]: { ...entry, lastActivityAt: at, hasUnread: true } }
      }
    })
  },

  removePane: (paneId) => {
    const working = workingTimers.get(paneId)
    if (working) clearTimeout(working)
    workingTimers.delete(paneId)
    workingTimerResetAt.delete(paneId)
    clearAwaitingTimer(paneId)
    lastActivitySetTime.delete(paneId)
    set((state) => {
      const { [paneId]: _pane, ...panes } = state.panes
      const { [paneId]: _pending, ...pendingCommands } = state.pendingCommands
      return {
        panes,
        pendingCommands,
        activePaneId: state.activePaneId === paneId ? null : state.activePaneId
      }
    })
  },

  setPendingCommand: (paneId, command) =>
    set((state) => ({
      pendingCommands: { ...state.pendingCommands, [paneId]: command }
    })),

  consumePendingCommand: (paneId) => {
    const cmd = get().pendingCommands[paneId] ?? null
    if (cmd !== null) {
      set((state) => {
        const { [paneId]: _, ...rest } = state.pendingCommands
        return { pendingCommands: rest }
      })
    }
    return cmd
  }
}))
