import { afterEach, describe, expect, it } from 'vitest'
import type { ThreadAttachment } from '../../shared/types/thread'
import { useThreadStore } from '../../src/store/thread.store'
import { recoverComposer, validAttachment } from '../../src/components/Threads/composerRecovery'

// OXE-535: a null or id-less answer of thread:attach is never kept, and "Try again" of the conversations' error boundary
// drops the composer state of the open conversations (attachments, chips) while the person's text drafts stay.
const image = (id: string): ThreadAttachment => ({ id, name: `${id}.png`, mimeType: 'image/png', bytes: 48 })
const initial = useThreadStore.getState()
afterEach(() => { useThreadStore.setState(initial, true) })

describe('OXE-535 · attachments the composer cannot draw', () => {
  it('each conversation cell of ThreadGrid has a boundary whose Try again runs recoverComposer', async () => {
    const { readFileSync } = await import('node:fs')
    const grid = readFileSync('src/components/Threads/ThreadGrid.tsx', 'utf8')
    expect(grid.match(/<ErrorBoundary[^>]*onReset=\{recoverComposer\}/g)).toHaveLength(2)
  })

  it('validAttachment accepts an object with an id, nothing else', () => {
    expect(validAttachment(image('a'))).toBe(true)
    for (const value of [null, undefined, 'a', 1, {}, { id: '' }, { id: 3, name: 'x' }, { name: 'x.png', mimeType: 'image/png', bytes: 1 }]) expect(validAttachment(value)).toBe(false)
  })

  it('recoverComposer clears the open conversations, cleans the others and keeps text drafts', () => {
    useThreadStore.setState({
      selectedId: 'open', secondaryId: null, snapshot: null,
      attachments: { open: [image('a')], other: [image('b'), null as unknown as ThreadAttachment] },
      previewElements: { open: [{ id: 'el', selector: '#x' } as never] },
      contextItems: { open: [{ id: 'ctx' } as never], other: [{ id: 'keep' } as never] },
      drafts: { open: 'What is in this screenshot?', other: 'Second draft', broken: { text: 'x' } as unknown as string }
    })
    recoverComposer()
    const state = useThreadStore.getState()
    expect(state.attachments).toEqual({ open: [], other: [image('b')] })
    expect(state.previewElements.open).toEqual([])
    expect(state.contextItems).toEqual({ open: [], other: [{ id: 'keep' }] })
    expect(state.drafts).toEqual({ open: 'What is in this screenshot?', other: 'Second draft' })
  })
})
