import { create } from 'zustand'
import type { AgentProvider } from '../../shared/types/agent'
import { emptyAgentCredits, type AgentCreditsSnapshot } from '../../shared/types/agentCredits'
import { humanizeError } from '../utils/humanizeError'

/**
 * Global (account-wide, not per-workspace) per-provider quota snapshots — the
 * Claude/Codex counterpart to `useCopilotCreditsStore`. Sourced via IPC
 * (`agent-credits:get`) and refreshed lazily + on focus + on an interval by the
 * chip. Keyed by provider so panes of different agents don't clobber each other.
 */
interface AgentCreditsState {
  byProvider: Partial<Record<AgentProvider, AgentCreditsSnapshot>>
  loading: Partial<Record<AgentProvider, boolean>>
  refresh: (provider: AgentProvider, force?: boolean) => Promise<void>
  setSnapshots: (updates: Partial<Record<AgentProvider, AgentCreditsSnapshot>>) => void
}

/** OXE-516: a `pending` answer (the first reading still on its way in main) is asked again after this, a few times. */
export const CREDITS_PENDING_RETRY_MS = 1_500
const PENDING_RETRIES = 8
const pendingRetries = new Map<AgentProvider, number>()

export const useAgentCreditsStore = create<AgentCreditsState>((set, get) => ({
  byProvider: {},
  loading: {},

  setSnapshots: (updates) => {
    set((s) => ({ byProvider: { ...s.byProvider, ...updates } }))
  },

  refresh: async (provider, force = false) => {
    if (get().loading[provider]) return
    set((s) => ({ loading: { ...s.loading, [provider]: true } }))
    try {
      const snapshot = await window.oxe.agentCredits.get({ provider, force })
      if (snapshot?.pending) {
        // Main did not wait on a slow source: keep what is shown and ask again shortly.
        set((s) => ({ loading: { ...s.loading, [provider]: false } }))
        const tries = (pendingRetries.get(provider) ?? 0) + 1
        pendingRetries.set(provider, tries)
        if (tries <= PENDING_RETRIES) setTimeout(() => { void get().refresh(provider) }, CREDITS_PENDING_RETRY_MS)
        return
      }
      pendingRetries.delete(provider)
      set((s) => ({
        byProvider: { ...s.byProvider, [provider]: snapshot },
        loading: { ...s.loading, [provider]: false }
      }))
    } catch (err) {
      set((s) => ({
        byProvider: {
          ...s.byProvider,
          [provider]: { ...emptyAgentCredits(provider), error: humanizeError(err) }
        },
        loading: { ...s.loading, [provider]: false }
      }))
    }
  }
}))
