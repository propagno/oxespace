import { useLayoutEffect, type RefObject } from 'react'
import { create } from 'zustand'
import type { ThreadRequest } from '../../../shared/types/thread'

// Keep the sidebar bound to the open conversation, not to a virtualized DOM
// node. Scrolling an approval out of the window must never turn Review into Allow.
interface ReviewTarget {
  key: string
  review: () => void
}
const useCards = create<{ targets: ReviewTarget[]; visible: Set<string> }>(() => ({ targets: [], visible: new Set() }))
const cardKey = (threadId: string, requestId: string, generation: number) => JSON.stringify([threadId, requestId, generation])

export function useApprovalReview(threadId: string, requestId: string, generation: number): (() => void) | undefined {
  const key = cardKey(threadId, requestId, generation)
  return useCards(state => state.targets.find(item => item.key === key)?.review)
}

export function useSingleApprovalVisible(
  threadId: string | undefined, pending: readonly ThreadRequest[], orphans: readonly ThreadRequest[], jump: (id: string) => void
): boolean {
  useLayoutEffect(() => {
    if (!threadId || !pending.length) return
    const targets = pending.filter(item => item.kind === 'approval' && !orphans.includes(item)).map(item => ({
      key: cardKey(threadId, item.id, item.generation), review: () => jump(item.id)
    }))
    if (!targets.length) return
    useCards.setState(state => ({ targets: [...state.targets, ...targets] }))
    return () => useCards.setState(state => ({ targets: state.targets.filter(target => !targets.includes(target)) }))
  }, [threadId, pending, orphans, jump])
  const single = threadId && pending.length === 1 && pending[0].kind === 'approval'
    ? cardKey(threadId, pending[0].id, pending[0].generation) : null
  return useCards(state => single !== null && state.visible.has(single))
}

export function useTrackInlineApproval(slot: RefObject<HTMLElement | null>, threadId: string, request: ThreadRequest): void {
  const { id: requestId, generation, kind, state } = request
  useLayoutEffect(() => {
    if (kind !== 'approval' || state !== 'pending') return
    const card = slot.current?.querySelector<HTMLElement>('section.thread-request-approval')
    if (!card || typeof IntersectionObserver === 'undefined') return
    const key = cardKey(threadId, requestId, generation)
    const markVisible = (shown: boolean) => useCards.setState(state => {
      if (state.visible.has(key) === shown) return state
      const visible = new Set(state.visible)
      if (shown) visible.add(key)
      else visible.delete(key)
      return { visible }
    })
    const observer = new IntersectionObserver(entries => {
      const entry = entries[entries.length - 1]
      if (card.isConnected) markVisible(entry.isIntersecting && entry.intersectionRatio >= 0.999)
    }, { threshold: 0.999 })
    observer.observe(card)
    return () => {
      observer.disconnect()
      markVisible(false)
    }
  }, [slot, threadId, requestId, generation, kind, state])
}
