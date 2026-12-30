// Regression test for 1.5.2 Polimento 2 (OXE-271, PX-06·12) updated for 1.6.1 OXE-422:
// DelegationCreateDialog migrated completely onto src/ui primitives (Select, TextField, TextArea, Checkbox,
// SegmentedControl) without broad legacy CSS overrides. Contract preserved: no text-transform: capitalize in either
// dialog stylesheet; .delegation-section-heading h3 uses var(--weight-semibold); single-line controls stay on
// var(--control-lg) with no 36px literal; interactive focus rings use var(--focus-ring); every delegated.* line comes
// from the catalog with no defaultValue in DelegatedWorkDialog.tsx.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import userEvent from '@testing-library/user-event'
import { act, cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { DelegatedWorkDialog } from '../../../src/components/Delegation/DelegatedWorkDialog'
import { changeLanguage } from '../../../src/i18n'

const ROOT = process.cwd()
const source = (rel: string): string => readFileSync(join(ROOT, rel), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const WORK_CSS = 'src/components/Delegation/DelegatedWorkDialog.css'
const CREATE_CSS = 'src/components/Delegation/DelegationCreateDialog.css'
const CREATE_TSX = 'src/components/Delegation/DelegationCreateDialog.tsx'
/** Rules of a stylesheet: selector and body, comments dropped. */
const rules = (css: string): Array<{ selector: string; body: string }> => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(m => ({ selector: m[1].trim(), body: m[2] }))
const decl = (body: string, property: string): string | undefined => body.match(new RegExp(`(?:^|;)\\s*${property}\\s*:\\s*([^;]+)`))?.[1].trim()

type Dependency = { id: string; objective: string; state: string }
const task = (id: string, objective: string, dependencies: Dependency[], extra: Record<string, unknown> = {}) => ({
  id, workspaceId: 'ws-1', objective, branch: `oxe/${id}`, state: 'accepted', agentProfileId: 'claude', surface: 'terminal',
  updatedAt: Date.UTC(2026, 9, 14), path: '/wt', baseSha: 'abc', cwd: '/repo', dependencies, ...extra
})

afterEach(async () => { cleanup(); vi.restoreAllMocks(); await changeLanguage('en') })

describe('OXE-271 · PX-06·12 the delegation dialogs on the brand scale, in pt-BR', () => {
  test('[css] delegation dialogs omit text-transform capitalize, use --weight-semibold, src/ui primitives and --control-lg', () => {
    for (const file of [WORK_CSS, CREATE_CSS]) expect(source(file), `${file} has no capitalize`).not.toMatch(/text-transform\s*:\s*capitalize/)
    const createCss = source(CREATE_CSS)
    const create = rules(createCss)
    const heading = create.filter(rule => /\.delegation-section-heading\s+h3$/.test(rule.selector))
    expect(heading.length).toBeGreaterThan(0)
    for (const rule of heading) expect(decl(rule.body, 'font-weight'), rule.selector).toBe('var(--weight-semibold)')

    const control = create.filter(rule => /^\.delegation-control$/.test(rule.selector))
    expect(control.length, 'single-line controls height rule').toBeGreaterThan(0)
    for (const rule of control) expect(decl(rule.body, 'height'), `${rule.selector} height`).toBe('var(--control-lg)')
    expect(createCss, 'no 36px control height left').not.toMatch(/(?:min-)?height\s*:\s*36px/)

    // OXE-422: no broad legacy overrides on raw controls and no raw HTML controls in TSX.
    const rawControlOverrides = create.filter(rule => /\.delegation-form-body\s+(?:label|input|textarea|select)\b/.test(rule.selector))
    expect(rawControlOverrides.map(rule => rule.selector)).toEqual([])
    const tsx = source(CREATE_TSX)
    expect(tsx).not.toMatch(/<(?:textarea|input|select|fieldset)\b/)
    expect(tsx).toMatch(/<SegmentedControl\b/)
    expect(tsx).toMatch(/<TextArea\b/)
    expect(tsx).toMatch(/<Checkbox\b/)
  })

  test('[css] DelegationCreateDialog interactive focus-visible outlines use 2 px var(--focus-ring)', () => {
    const focus = rules(source(CREATE_CSS)).filter(rule => /:focus-visible/.test(rule.selector))
    expect(focus.length, 'disclosure focus-visible rule').toBeGreaterThan(0)
    for (const rule of focus) expect(decl(rule.body, 'outline'), rule.selector).toBe('2px solid var(--focus-ring)')
  })

  test('in pt-BR DelegatedWorkDialog renders states and dependency lines from code:delegated.* with no English fallbacks', async () => {
    const tsx = source('src/components/Delegation/DelegatedWorkDialog.tsx')
    expect(tsx, 'no defaultValue on a delegated.* key').not.toMatch(/t\(\s*[`'"]delegated\.[^)]*defaultValue/)
    expect(tsx).not.toMatch(/Blocked: |Waits for: /)
    await changeLanguage('pt-BR')
    const tasks = [
      task('d-1', 'Build the API', []),
      task('d-2', 'Ship the client', [{ id: 'd-1', objective: 'Build the API', state: 'failed' }]),
      task('d-3', 'Write the docs', [{ id: 'd-1', objective: 'Build the API', state: 'accepted' }]),
      task('d-4', 'Release', [{ id: 'd-1', objective: 'Build the API', state: 'accepted' }, { id: 'd-3', objective: 'Write the docs', state: 'review' }], { state: 'review' })
    ]
    Object.assign(window, { oxe: { delegation: {
      status: vi.fn(async () => ({ enabled: true, tasks })), onChanged: vi.fn(() => () => undefined),
      control: vi.fn(async () => undefined), adopt: vi.fn(async () => undefined)
    } } })
    render(<DelegatedWorkDialog workspaces={[{ id: 'ws-1', name: 'repo' } as never]} workspaceId="ws-1" onClose={() => undefined} onOpen={async () => true} />)
    expect(await screen.findByText('Bloqueada: Build the API falhou')).toBeInTheDocument()
    expect(screen.getByText('Aguarda: Build the API')).toBeInTheDocument()
    expect(screen.getByText('Aguarda: Build the API e mais 1')).toBeInTheDocument()
    expect(screen.getAllByText('aceita').length).toBeGreaterThan(0)
    expect(screen.getAllByText('em revisão').length).toBeGreaterThan(0)
    expect(document.body.textContent).not.toMatch(/Blocked: |Waits for: |\baccepted\b|\breview\b/)
  })
})

describe('A03 A07 B04 · observable prerequisites and confirmed admission', () => {
  const review = { id: 'a', objective: 'API', state: 'review' }
  const waiting = { version: 1, revision: 2, phase: 'waiting', reason: 'dependency', pendingCount: 1 }
  function display(tasks: ReturnType<typeof task>[], kind: 'thread' | 'pane' = 'thread') {
    let changed = () => {}
    const adopt = vi.fn(async () => undefined)
    const control = vi.fn(async () => undefined)
    const status = vi.fn(async () => ({ enabled: true, tasks }))
    Object.assign(window, { oxe: { delegation: {
      status, control, adopt, onChanged: (fn: (event: { workspaceId: string }) => void) => {
        changed = () => fn({ workspaceId: 'ws-1' })
        return () => undefined
      }
    } } })
    render(<DelegatedWorkDialog workspaces={[{ id: 'ws-1', name: 'repo' } as never]} workspaceId="ws-1"
      origin={{ kind, id: 'origin' }} onClose={() => undefined} onOpen={async () => true} />)
    return { control, adopt, refresh: () => act(async () => changed()) }
  }

  test('legacy requirements remain distinct from execution and expand from keyboard without disclosing ids', async () => {
    const user = userEvent.setup()
    const long = 'Schema'.repeat(60)
    display([
      task('b', 'Client', [review, { id: 'c', objective: long, state: 'accepted' }]),
      task('d', 'Docs', [{ ...review, state: 'cancelled' }]),
      task('e', 'Docs v2', [{ ...review, state: 'interrupted' }]),
      task('f', 'Notes', [], { dependsOn: ['private-id'] }),
      task('g', 'No requirements', [])
    ])
    const group = await screen.findByRole('group', { name: 'Declared prerequisites · scheduling unverified' })
    const card = group.closest('article')!
    expect(group).toHaveTextContent('Waits for: API and 1 more')
    expect(card.querySelector('[data-state="accepted"]')).toBeVisible()
    const summary = within(card).getByText('Dependencies · 0 of 2 approved').closest('button')!
    summary.focus()
    await user.keyboard('{Enter}')
    expect(summary).toHaveFocus()
    expect(summary).toHaveAttribute('aria-expanded', 'true')
    expect(within(card).getByText(long)).toBeVisible()
    expect(screen.getByText('Dependency · API · cancelled')).toBeVisible()
    expect(screen.getByText('Dependency · API · interrupted')).toBeVisible()
    expect(screen.queryByText(/Blocked:|private-id/)).toBeNull()
    expect(screen.getByText('Dependency status unavailable')).toBeVisible()
    expect(screen.getByText('No requirements').closest('article')!.querySelector('.delegated-dependencies')).toBeNull()
  })

  test('confirmed admission exposes only the permitted action, rejects stale projections and keeps terminal state', async () => {
    const tasks = [task('b', 'Client', [review], { state: 'preparing', admission: waiting, recoveryActions: ['resume', 'cancel'] })]
    const { control, refresh } = display(tasks)
    const card = (await screen.findByText('Client')).closest('article')!
    expect(card).toHaveTextContent('Waiting for approval of “API”')
    expect(card).not.toHaveTextContent('Waits for:')
    expect(within(card).getAllByRole('button').filter(button => !button.hasAttribute('aria-expanded'))).toHaveLength(1)
    expect(card.querySelector('[data-action="cancel"]')).toBeVisible()
    tasks[0] = task('b', 'Client', [review], { state: 'preparing', admission: { ...waiting, revision: 1, phase: 'eligible' } })
    await refresh()
    expect(card).toHaveTextContent('Waiting for approval')
    tasks[0] = task('b', 'Client', [], { state: 'cancelled' })
    await refresh()
    tasks[0] = task('b', 'Client', [review], { state: 'preparing', admission: waiting })
    await refresh()
    expect(card.querySelector('[data-state="cancelled"]')).toBeVisible()
    expect(card).not.toHaveTextContent('Waiting for approval')
    expect(control).not.toHaveBeenCalled()
  })

  test('queued cancellation requires confirmation, restores focus on dismissal and sends once', async () => {
    const user = userEvent.setup()
    const { control } = display([task('b', 'Client', [review], { state: 'preparing', admission: waiting, recoveryActions: ['cancel'] })])
    const card = (await screen.findByText('Client')).closest('article')!
    const cancel = card.querySelector<HTMLButtonElement>('[data-action="cancel"]')!
    await user.click(cancel)
    await user.click(await screen.findByText('Keep task'))
    expect(control).not.toHaveBeenCalled()
    expect(cancel).toHaveFocus()
    await user.click(cancel)
    const modal = (await screen.findByText('Remove this task from the queue?')).closest('[role="alertdialog"],[role="dialog"]')!
    await user.dblClick(within(modal as HTMLElement).getByRole('button', { name: cancel.textContent! }))
    expect(control).toHaveBeenCalledTimes(1)
  })

  test.each(['thread', 'pane'] as const)('only the owner can explicitly reconnect a held task from the same %s', async kind => {
    const user = userEvent.setup()
    const originPaneId = kind === 'thread' ? 'thread:origin' : 'origin'
    const held = { state: 'preparing', originPaneId, admission: { ...waiting, phase: 'held', reason: 'authorization' } }
    const { adopt } = display([
      task('b', 'Client', [], held),
      task('c', 'Other scope', [], { ...held, originWorkspaceId: 'other' }),
      task('d', 'Waiting', [], { ...held, admission: waiting }),
      task('e', 'Future', [], { ...held, admission: { ...held.admission, version: 2 } }),
      task('f', 'Legacy', [], { originPaneId }),
      task('g', 'Executor', [], { ...held, destinationThreadId: 'origin', paneId: 'origin' })
    ], kind)
    const button = await screen.findByRole('button', { name: /Reconnect current/ })
    expect(adopt).not.toHaveBeenCalled()
    await user.dblClick(button)
    expect(adopt).toHaveBeenCalledTimes(1)
    expect(adopt).toHaveBeenCalledWith('ws-1', 'b', originPaneId)
  })

  test('compact Portuguese reasons and attempt, no invented actions', async () => {
    await changeLanguage('pt-BR')
    display(['capacity', 'outcome_unknown', 'authorization', 'unavailable', 'revision'].map((reason, i) =>
      task(String(i), reason, [], { state: 'preparing', admission: { ...waiting, phase: i ? 'held' : 'waiting', reason, attempt: 2 } })
    ))
    expect(await screen.findByText(/Aguarda uma vaga para iniciar/)).toHaveTextContent('Tentativa 2')
    for (const text of [/Resultado incerto/, /autorização necessária/, /requisito indisponível/, /revise as alterações/]) {
      expect(screen.getByText(text)).toBeVisible()
    }
    const reconnect = screen.getByText('authorization').closest('article')!
    expect(within(reconnect).getAllByRole('button')).toHaveLength(1)
    for (const card of screen.getAllByRole('article')) {
      if (card !== reconnect) expect(within(card).queryByRole('button')).toBeNull()
    }
  })
})
