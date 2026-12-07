import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { ThreadMessageRow } from '../src/components/Threads/ThreadMessageRow'
import type { MessageAuthor } from '../shared/types/thread'

afterEach(cleanup)

const row = (author?: MessageAuthor) => {
  const props = { event: { type: 'message' as const, id: 'm1', role: 'user' as const, text: 'Please review the parser', ...(author ? { author } : {}) }, turnEvents: [], snapshot: null, onCopy: () => {}, onQuickReply: () => {}, onQuote: () => {} }
  render(<ThreadMessageRow {...(props as unknown as Parameters<typeof ThreadMessageRow>[0])} />)
}

describe('who wrote a prompt', () => {
  it("names the agent that sent a teammate's message", () => {
    row({ kind: 'agent', label: 'Reviewer', threadId: 't1', provider: 'codex' })
    expect(screen.getByText('From agent Reviewer, not you')).toHaveAttribute('data-author', 'agent')
  })

  it('marks the prompts OXESpace wrote for a delegated task', () => {
    row({ kind: 'system', source: 'delegation' })
    expect(screen.getByText('Written by OXESpace for a delegated task')).toHaveAttribute('data-author', 'system')
  })

  it("shows nothing extra on the person's own message", () => {
    row()
    expect(document.querySelector('[data-author]')).toBeNull()
  })
})
