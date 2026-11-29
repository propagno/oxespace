import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ThreadRequest } from '../../shared/types/thread'
import { KEEP_PLANNING_REASON } from '../../src/components/Threads/ThreadPlanDecision'
import { ThreadRequestCard } from '../../src/components/Threads/ThreadRequestCard'
import { changeLanguage } from '../../src/i18n'

/**
 * OXE-530 · the plan review: the plan is read first as a document, the request's raw JSON folded under "Exact text";
 * the person keeps planning or implements in each mode the provider can run it in; comments ride along with any choice.
 */
const PLAN = '# Plan: harden the session cookie\n\n## 1. Verify state first\nMove the state check above the cookie write.\n\n## 2. Rotate on sign-in\nAdd `rotate()`.'

const planRequest = (over: Partial<ThreadRequest> = {}): ThreadRequest => ({
  id: 'plan-1', nativeId: 'plan-1', nativeMethod: 'can_use_tool:ExitPlanMode', toolName: 'ExitPlanMode', kind: 'approval', title: 'Approve plan',
  detail: JSON.stringify({ plan: PLAN }), generation: 1, createdAt: 10, state: 'pending', availableDecisions: ['accept', 'decline'], ...over
})

function renderCard(request: ThreadRequest) {
  const onRespond = vi.fn(async () => undefined)
  const view = render(<ThreadRequestCard request={request} agent="Claude" conversationId="conv-530" disabled={false} onRespond={onRespond} />)
  return { onRespond, ...view }
}

const footerNames = () => [...document.querySelectorAll('footer button')].map(button => button.textContent?.trim() ?? '')

afterEach(async () => { cleanup(); await changeLanguage('en') })

describe('OXE-530 · the plan review shows the rendered plan first and the exact JSON folded', () => {
  it('renders the plan as headings, never the JSON with \\n, and folds the exact text closed by default', () => {
    renderCard(planRequest())
    const heading = screen.getByRole('heading', { name: 'Plan: harden the session cookie' })
    expect(heading).toBeVisible()
    const exact = screen.getByTestId('approval-exact')
    expect(exact.tagName).toBe('DETAILS')
    expect(exact).not.toHaveAttribute('open')
    expect(within(exact).getByText('Exact text')).toBeVisible()
    expect(screen.getByText(JSON.stringify({ plan: PLAN }))).not.toBeVisible()
    // The plan comes before the folded exact text.
    expect(Boolean(heading.compareDocumentPosition(exact) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true)
    // Outside the folded exact text, nothing is read as raw Markdown marks or escaped line breaks.
    const shown = document.querySelector('[data-ui="plan-review"]')?.textContent ?? ''
    expect(shown).toContain('Verify state first')
    expect(shown).not.toContain('\\n')
    expect(shown).not.toContain('## ')
  })
})

describe('OXE-530 · plan review offers implement, implement accepting edits and keep planning', () => {
  it('with workspace access: Keep planning (1), Implement approving each edit (2, primary), Implement and accept edits (3)', async () => {
    const { onRespond } = renderCard(planRequest({ planModes: ['default', 'acceptEdits'] }))
    expect(footerNames()).toEqual(['Keep planning', 'Implement (approve each edit)', 'Implement and accept edits'])
    const keys = [...document.querySelectorAll('footer button')].map(button => button.getAttribute('aria-keyshortcuts'))
    expect(keys).toEqual(['1', '2', '3'])
    const manual = screen.getByRole('button', { name: 'Implement (approve each edit)' })
    const edits = screen.getByRole('button', { name: 'Implement and accept edits' })
    expect(manual).toHaveAttribute('data-variant', 'primary')
    expect(edits).toHaveAttribute('data-variant', 'secondary')
    await userEvent.click(edits)
    expect(onRespond).toHaveBeenLastCalledWith({ decision: 'accept', planMode: 'acceptEdits' })
    cleanup()
    const second = renderCard(planRequest({ planModes: ['default', 'acceptEdits'] }))
    await userEvent.click(screen.getByRole('button', { name: 'Implement (approve each edit)' }))
    expect(second.onRespond).toHaveBeenLastCalledWith({ decision: 'accept', planMode: 'default' })
    cleanup()
    const third = renderCard(planRequest({ planModes: ['default', 'acceptEdits'] }))
    await userEvent.click(screen.getByRole('button', { name: 'Keep planning' }))
    expect(third.onRespond).toHaveBeenLastCalledWith({ decision: 'decline', reason: KEEP_PLANNING_REASON })
  })

  it('answers the number keys on the card, never while typing', () => {
    const { onRespond } = renderCard(planRequest({ planModes: ['default', 'acceptEdits'] }))
    const card = screen.getByRole('region', { name: 'Review plan' })
    fireEvent.keyDown(card, { key: '3' })
    expect(onRespond).toHaveBeenLastCalledWith({ decision: 'accept', planMode: 'acceptEdits' })
  })

  it('hides what the provider cannot do: full access implements once, read-only or another provider offers a plain Implement', () => {
    renderCard(planRequest({ planModes: ['bypassPermissions'] }))
    expect(footerNames()).toEqual(['Keep planning', 'Implement (full access)'])
    expect(screen.queryByRole('button', { name: 'Implement and accept edits' })).toBeNull()
    cleanup()
    for (const planModes of [[], undefined]) {
      renderCard(planRequest(planModes ? { planModes } : {}))
      expect(footerNames()).toEqual(['Keep planning', 'Implement'])
      cleanup()
    }
  })

  it('reads in Portuguese as Continuar planejando, Implementar (aprovar cada edição) and Implementar e aceitar edições', async () => {
    await changeLanguage('pt-BR')
    renderCard(planRequest({ planModes: ['default', 'acceptEdits'] }))
    expect(footerNames()).toEqual(['Continuar planejando', 'Implementar (aprovar cada edição)', 'Implementar e aceitar edições'])
  })
})

describe('OXE-530 · plan comments ride along with the chosen action', () => {
  async function comment(text: string) {
    const section = document.querySelectorAll<HTMLElement>('[data-ui="plan-section"]')[1]
    await userEvent.click(within(section).getByRole('button', { name: /Comment on/ }))
    await userEvent.type(screen.getByTestId('plan-comment-input'), text)
    await userEvent.click(screen.getByRole('button', { name: 'Save comment' }))
  }

  it('implement hands the plan back with the comments; the decided record says how many followed', async () => {
    const request = planRequest({ planModes: ['default', 'acceptEdits'] })
    const { onRespond, rerender } = renderCard(request)
    await comment('Verify the state with a constant-time compare')
    await userEvent.click(screen.getByRole('button', { name: 'Implement (approve each edit)' }))
    expect(onRespond).toHaveBeenCalledTimes(1)
    const response = (onRespond.mock.calls[0] as unknown as [{ decision: string; planMode: string; updatedInput: { plan: string } }])[0]
    expect(response).toMatchObject({ decision: 'accept', planMode: 'default' })
    expect(response.updatedInput.plan.startsWith(PLAN)).toBe(true)
    expect(response.updatedInput.plan).toContain('Plan review feedback:')
    expect(response.updatedInput.plan).toContain('Verify the state with a constant-time compare')
    rerender(<ThreadRequestCard request={{ ...request, state: 'resolved', resolution: 'approved' }} agent="Claude" conversationId="conv-530" disabled={false} onRespond={onRespond} />)
    expect(document.querySelector('[data-ui="request-decided"] > span:last-child')?.textContent).toBe('Plan approved · Followed with 1 comment')
  })

  it('keep planning sends the comments as the reason and stays in Plan', async () => {
    const { onRespond } = renderCard(planRequest({ planModes: ['default', 'acceptEdits'] }))
    await comment('Split this into two PRs')
    await userEvent.click(screen.getByRole('button', { name: 'Keep planning (1 comment)' }))
    const response = (onRespond.mock.calls[0] as unknown as [{ decision: string; reason: string; planMode?: string }])[0]
    expect(response.decision).toBe('decline')
    expect(response.reason).toContain('Split this into two PRs')
    expect(response.planMode).toBeUndefined()
  })
})
