import { create } from 'zustand'
import type { AgentFaceConfig, OxePersonalAgent } from '../../../shared/types/oxe-agents'

type IdentityDraft = { name: string; role: string; face: AgentFaceConfig; brief: string }
type SkillDraft = { editingSlug?: string; name: string; description: string; body: string }

type Revision = { agentId: string; updatedAt: string }
type Entry<T> = { value: T; revision: Revision; error?: string }

// Session only. The canvas unmounts when the user opens Conversations.
function createDrafts<T>() {
  const useDrafts = create<{ entries: Map<string, Entry<T>> }>(() => ({ entries: new Map() }))

  function set(id: string, value?: Entry<T>): void {
    const entries = new Map(useDrafts.getState().entries)
    if (value === undefined) entries.delete(id)
    else entries.set(id, value)
    useDrafts.setState({ entries })
  }

  function useDraft({ id, updatedAt }: Pick<OxePersonalAgent, 'id' | 'updatedAt'>) {
    const entry = useDrafts(state => state.entries.get(id))
    // Refreshing the catalog must not silently rebase a local edit.
    const expectedRevision = entry?.revision ?? { agentId: id, updatedAt }
    return {
      draft: entry?.value,
      expectedRevision,
      saveError: entry?.error,
      edit: (value: T) => set(id, { value, revision: expectedRevision, error: entry?.error }),
      fail: (error: string) => {
        const current = useDrafts.getState().entries.get(id)
        if (current && current.revision === expectedRevision) set(id, { ...current, error })
      },
      // A late save must never discard an edit made while the request was in flight.
      clear: () => {
        if (useDrafts.getState().entries.get(id) !== entry) return false
        set(id)
        return true
      }
    }
  }
  return { useDraft, remove: (id: string) => set(id) }
}

const identities = createDrafts<Partial<IdentityDraft>>()
const skills = createDrafts<SkillDraft>()
export const useIdentityDraft = identities.useDraft
export const useSkillDraft = skills.useDraft

export function discardAgentDrafts(id: string): void {
  identities.remove(id)
  skills.remove(id)
}
