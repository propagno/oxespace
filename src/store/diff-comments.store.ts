import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { DiffComment, DiffSide } from '../../shared/types/diff-comments'

import type { ReviewNote } from '../components/Review/reviewNotes'

interface AddCommentInput {
  checkout?: string
  endLine?: number
  review?: DiffComment['review']
  workspaceId: string
  filePath: string
  side: DiffSide
  lineNo: number
  lineContent: string
  body: string
}

interface DiffCommentsState {
  /** All comments across workspaces (filter by workspaceId at the call site). */
  comments: ReviewNote[]
  add: (input: AddCommentInput) => void
  revise: (note: ReviewNote, change: Partial<Pick<ReviewNote, 'body' | 'resolvedAt' | 'lineNo' | 'endLine'>>) => boolean
  remove: (id: string) => void
  /** Puts deleted comments back as they were (same ids, original order by creation); used by Undo. */
  restore: (comments: DiffComment[]) => void
  clear: (workspaceId: string) => void
  /** Marks the comments as sent at `at` (ms); they are kept, no longer pending. */
  markSent: (ids: string[], at: number) => void
  reserveBatch: (originals: DiffComment[], batch: DiffComment[], batchId: string) => DiffComment[]
  settleBatch: (held: DiffComment[], outcome: 'acknowledged' | 'refused') => void
}

export const useDiffCommentsStore = create<DiffCommentsState>()(
  persist(
    (set, get) => ({
      comments: [],

      add: (input) =>
        set((state) => ({
          comments: [
            ...state.comments,
            {
              id: `dc-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
              createdAt: Date.now(),
              ...input
            }
          ]
        })),

      revise: (note, change) => {
        if (note.delivery || note.review || !get().comments.includes(note)) return false
        const revision = (note.revision ?? 0) + 1
        const updated = { ...note, ...change, revision }
        if (change.body !== undefined || change.lineNo !== undefined) delete updated.sentAt
        set(state => ({ comments: state.comments.map(item => item === note ? updated : item) }))
        return true
      },

      remove: (id) => set((state) => ({ comments: state.comments.filter((c) => c.id !== id) })),

      restore: (restored) =>
        set((state) => {
          const known = new Set(state.comments.map((c) => c.id))
          const back = restored.filter((c) => !known.has(c.id))
          return back.length ? { comments: [...state.comments, ...back].sort((a, b) => a.createdAt - b.createdAt) } : state
        }),

      clear: (workspaceId) =>
        set((state) => ({ comments: state.comments.filter((c) => c.workspaceId !== workspaceId) })),

      reserveBatch: (originals, batch, batchId) => {
        const selected = new Map(batch.map(note => [note.id, note]))
        const saved = originals.filter(note => selected.has(note.id))
        const current = new Set(get().comments)
        if (saved.length !== batch.length || saved.some(note => !current.has(note) || note.sentAt != null || note.delivery)) return []
        const revisions = new Map(saved.map(note => [note, {
          ...note, delivery: { batchId, count: batch.length, lineNo: selected.get(note.id)!.lineNo }
        }]))
        set(state => ({ comments: state.comments.map(note => revisions.get(note) ?? note) }))
        return [...revisions.values()]
      },

      settleBatch: (held, outcome) => {
        // An edit, removal or replacement during delivery must not inherit a receipt.
        const selected = new Set(held)
        const at = Date.now()
        set(state => ({ comments: state.comments.map(note => {
          if (!selected.has(note)) return note
          const { delivery: _delivery, ...rest } = note
          return outcome === 'acknowledged' ? { ...note, sentAt: at } : rest
        }) }))
      },

      markSent: (ids, at) =>
        set((state) => {
          const chosen = new Set(ids)
          return { comments: state.comments.map((c) => (chosen.has(c.id) ? { ...c, sentAt: at } : c)) }
        })
    }),
    { name: 'oxe-diff-comments-v1' }
  )
)
