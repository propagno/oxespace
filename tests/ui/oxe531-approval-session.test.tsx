import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ThreadRequest, ThreadSnapshot } from '../../shared/types/thread'
import { ThreadRequestCard } from '../../src/components/Threads/ThreadRequestCard'
import { pendingRequestIds, ThreadRequestSlot } from '../../src/components/Threads/ThreadRequestSlot'
import { changeLanguage } from '../../src/i18n'

/**
 * OXE-531 · approvals: "Allow in this session" in the ▾ menu where the provider offers a session answer, Allow once as the
 * card's primary action with Deny secondary and the focus kept in the card, and "Request 1 of 3" over several pending.
 */
const OFFER = { offered: true as const, rule: { provider: 'claude' as const, text: 'Bash(npm run typecheck:*)', scope: 'project' as const } }

function approval(id: string, command: string, over: Partial<ThreadRequest> = {}, impact: Partial<NonNullable<ThreadRequest['impact']>> = {}): ThreadRequest {
  return {
    id, nativeId: `n-${id}`, nativeMethod: 'can_use_tool:Bash', kind: 'approval', title: 'Run a command', toolName: 'Bash', command,
    generation: 1, createdAt: 10, state: 'pending', availableDecisions: ['accept', 'acceptForSession', 'decline'], alwaysAllow: OFFER,
    impact: { where: 'repo', affects: { count: 1, unit: 'resources' }, reversible: true, undoHow: 'checkpoint', risk: 'low', kind: 'command', text: command, lang: 'shell', ...impact },
    ...over
  }
}

function renderCard(request: ThreadRequest) {
  const onRespond = vi.fn(async () => undefined)
  render(<ThreadRequestCard request={request} agent="Claude" conversationId="conv-1" disabled={false} onRespond={onRespond} />)
  const card = document.querySelector<HTMLElement>('[data-ui="request-card"]')!
  return { onRespond, card }
}

const menuItems = async () => within(await screen.findByRole('menu')).getAllByRole('menuitem').map(item => item.textContent?.trim() ?? '')

afterEach(async () => { cleanup(); document.body.innerHTML = ''; await changeLanguage('en') })

describe('OXE-531 · allow in this session', () => {
  it('allow for this session answers later identical requests without writing a project rule: the card asks main for the session scope', async () => {
    Object.defineProperty(window, 'oxe', { configurable: true, value: { approvals: { alwaysAllow: vi.fn() } } })
    const { onRespond, card } = renderCard(approval('r1', 'npm run typecheck'))
    await userEvent.click(card.querySelector<HTMLElement>('[data-ui="allow-menu"]')!)
    const items = await menuItems()
    expect(items).toHaveLength(3)
    expect(items[0]).toMatch(/^Allow in this session/)
    expect(items[0]).toContain('No project rule is saved.')
    expect(items[1]).toBe('Always allow in this project…')
    expect(items[2]).toBe('See impact')
    await userEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: /Allow in this session/ }))
    expect(onRespond).toHaveBeenCalledTimes(1)
    expect(onRespond).toHaveBeenCalledWith({ decision: 'accept', scope: 'session' })
    // The project rule is a separate, confirmed choice: nothing went through Always allow.
    expect((window as unknown as { oxe: { approvals: { alwaysAllow: ReturnType<typeof vi.fn> } } }).oxe.approvals.alwaysAllow).not.toHaveBeenCalled()
  })

  it('is said in Portuguese as "Permitir nesta sessão"', async () => {
    await changeLanguage('pt-BR')
    const { card } = renderCard(approval('r1', 'npm run typecheck'))
    await userEvent.click(card.querySelector<HTMLElement>('[data-ui="allow-menu"]')!)
    expect((await menuItems())[0]).toMatch(/^Permitir nesta sessão/)
  })

  it('is never offered for a destructive, irreversible, high-risk, guarded or edited command, nor when the provider offers no session answer', async () => {
    const cases: Array<[string, ThreadRequest]> = [
      ['destructive (not offered by Always allow)', approval('d', 'rm -rf ./build', { alwaysAllow: { offered: false, reasonKind: 'destructive' } })],
      ['provider gives no session answer', approval('p', 'npm run typecheck', { availableDecisions: ['accept', 'decline'] })],
      ['guarded', approval('g', 'npm run typecheck', { policy: { decision: 'ask', reasons: ['Agent settings'], guarded: true } })]
    ]
    for (const [label, request] of cases) {
      const { card } = renderCard(request)
      const trigger = card.querySelector<HTMLElement>('[data-ui="allow-menu"]')
      if (trigger) {
        await userEvent.click(trigger)
        expect((await menuItems()).some(item => item.startsWith('Allow in this session')), label).toBe(false)
      }
      cleanup()
    }
    // High risk or irreversible: no menu at all, only Deny and See impact.
    for (const request of [approval('h', 'npm run typecheck', {}, { risk: 'high' }), approval('i', 'npm run typecheck', {}, { reversible: false })]) {
      const { card } = renderCard(request)
      expect(card.querySelector('[data-ui="allow-menu"]')).toBeNull()
      expect(within(card).queryByText('Allow in this session')).toBeNull()
      cleanup()
    }
    // An edited command is approved once.
    const { card } = renderCard(approval('e', 'npm run typecheck'))
    fireEvent.click(within(card).getByRole('button', { name: 'Edit command' }))
    fireEvent.change(within(card).getByTestId('approval-command-editor'), { target: { value: 'npm run typecheck -- --watch' } })
    const trigger = card.querySelector<HTMLElement>('[data-ui="allow-menu"]')
    if (trigger) {
      await userEvent.click(trigger)
      expect((await menuItems()).some(item => item.startsWith('Allow in this session'))).toBe(false)
    }
  })
})

describe('OXE-531 · allow once is the primary action and deny the secondary', () => {
  it('draws Allow once with the primary variant and Deny with the secondary one, and keeps the focus in the card', () => {
    const composer = document.createElement('button'); document.body.append(composer); composer.focus()
    const { card } = renderCard(approval('r1', 'npm run typecheck'))
    const allow = within(card).getByRole('button', { name: 'Allow once' })
    const deny = within(card).getByRole('button', { name: 'Deny' })
    expect(allow).toHaveAttribute('data-variant', 'primary')
    expect(allow.className).toMatch(/allowPrimary/)
    expect(deny).toHaveAttribute('data-variant', 'secondary')
    // Focus lands on Deny inside the card (Enter there never approves), not in the composer.
    expect(card.contains(document.activeElement)).toBe(true)
    expect(document.activeElement).toBe(deny)
  })

  it('the primary fill outranks the footer\'s secondary paint (selector specificity), using tokens only', () => {
    const css = readFileSync(join(process.cwd(), 'src/components/Threads/ThreadRequestCard.module.css'), 'utf8')
    const rule = css.match(/\.root > footer button\.allowPrimary \{([^}]*)\}/)
    expect(rule, 'the footer prefix that beats `.root > footer button`').not.toBeNull()
    expect(rule![1]).toContain('background: var(--accent)')
    expect(rule![1]).toContain('color: var(--tx-on-accent)')
    expect(rule![1]).not.toMatch(/#[0-9a-f]{3,8}\b|rgb\(/i)
  })
})

describe('OXE-531 · several pending requests show a counter and collapse once decided', () => {
  const snapshot = (requests: ThreadRequest[]): ThreadSnapshot => ({
    thread: { id: 'conv-1', workspaceId: 'w', projectId: 'p', rootPath: '/repo', provider: 'claude', title: 'T', status: 'approval', createdAt: 1, updatedAt: 2, nativeSessionId: null, pinned: false },
    events: requests.map(request => ({ type: 'request', id: request.id, request })), turns: []
  } as unknown as ThreadSnapshot)

  function renderSlots(requests: ThreadRequest[]) {
    const snap = snapshot(requests)
    render(<>{requests.map(request => <ThreadRequestSlot key={request.id} snapshot={snap} request={request}>
      <ThreadRequestCard request={request} agent="Claude" conversationId="conv-1" disabled={false} onRespond={vi.fn(async () => undefined)} />
    </ThreadRequestSlot>)}</>)
  }

  it('says "Request N of 3" over each pending card and moves between them with Alt+↑/↓ and the buttons', async () => {
    const requests = [approval('m1', 'npm run typecheck'), approval('m2', 'npm test -- auth'), approval('m3', 'git push origin feat/session', {}, { risk: 'high', reversible: false })]
    renderSlots(requests)
    expect(pendingRequestIds(snapshot(requests).events)).toEqual(['m1', 'm2', 'm3'])
    const counters = [...document.querySelectorAll('[data-ui="request-position-counter"]')].map(node => node.textContent)
    expect(counters).toEqual(['Request 1 of 3', 'Request 2 of 3', 'Request 3 of 3'])
    const slot = (id: string) => document.querySelector<HTMLElement>(`[data-request-id="${id}"]`)!
    const cardOf = (id: string) => slot(id).querySelector<HTMLElement>('section')!
    cardOf('m1').focus()
    await act(async () => { fireEvent.keyDown(cardOf('m1'), { key: 'ArrowDown', altKey: true }) })
    expect(document.activeElement).toBe(cardOf('m2'))
    await act(async () => { fireEvent.keyDown(cardOf('m2'), { key: 'ArrowUp', altKey: true }) })
    expect(document.activeElement).toBe(cardOf('m1'))
    fireEvent.click(within(slot('m2')).getByRole('button', { name: 'Next request' }))
    expect(document.activeElement).toBe(cardOf('m3'))
    expect(within(slot('m1')).getByRole('button', { name: 'Previous request' })).toBeDisabled()
    expect(within(slot('m3')).getByRole('button', { name: 'Next request' })).toBeDisabled()
  })

  it('shows nothing extra for one pending request, and a decided one shrinks to its one-line record', () => {
    const decided = approval('m1', 'npm run typecheck', { state: 'resolved', resolution: 'approved' })
    renderSlots([decided, approval('m2', 'npm test -- auth')])
    expect(document.querySelector('[data-ui="request-position"]')).toBeNull()
    const record = document.querySelector('[data-request-id="m1"] [data-ui="request-decided"]')
    expect(record?.textContent).toContain('Allowed once')
    expect(document.querySelector('[data-request-id="m1"] footer')).toBeNull()
  })
})
