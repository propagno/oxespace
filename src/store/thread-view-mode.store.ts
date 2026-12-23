import { create } from 'zustand'

/**
 * How much of the agent's work the transcript shows.
 * - summary: only messages, requests and the files that changed
 * - normal: tool calls collapsed into one-line summaries (default)
 * - verbose: every action with its own row and details
 * - debug: diagnostic event identifiers and payloads, explicitly selected in the menu
 */
export type ThreadViewMode = 'summary' | 'normal' | 'verbose' | 'debug'
export const THREAD_VIEW_MODES: ThreadViewMode[] = ['summary', 'normal', 'verbose', 'debug']

const KEY = 'oxe.thread.viewMode'

function read(): ThreadViewMode {
  try {
    const value = localStorage.getItem(KEY)
    return THREAD_VIEW_MODES.includes(value as ThreadViewMode) ? value as ThreadViewMode : 'normal'
  } catch { return 'normal' }
}

interface ThreadViewModeState {
  mode: ThreadViewMode
  setMode(mode: ThreadViewMode): void
  /** Ctrl+O cycles reading levels. Diagnostics require an explicit choice. */
  cycle(): void
}

export const useThreadViewModeStore = create<ThreadViewModeState>((set, get) => ({
  mode: read(),
  setMode: mode => {
    try { localStorage.setItem(KEY, mode) } catch { /* private mode */ }
    set({ mode })
  },
  cycle: () => {
    const mode = get().mode
    get().setMode(mode === 'summary' ? 'normal' : mode === 'normal' ? 'verbose' : 'summary')
  }
}))
