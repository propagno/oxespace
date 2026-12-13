// Frozen acceptance test for OXE-448 (163-roadmap/F1, A1-A3). The executor must not edit it after runtime compile.
// CR-S1 (PO, 29/11; OXE-552 "Lista calma"): the product owner released the two-line row and the left status glyph of
// the calm states. Intent kept: one glyph per state (a StatusSignal shape) where the state asks for something, a quiet
// finished row in a canonical token with WCAG AA contrast, actionable states prominent and distinct, and every state
// (finished, idle, stopped) still said, now in the row's tooltip and accessible description (aria-describedby).
// Original contract (OXE-448): the completed (`Finished`) indicator harmonized inside the 12px `.indicator` box with a
// minimal 12px `Check` in a quiet semantic token; the calm list takes that glyph off the row's face altogether.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ConversationThread } from '../../../shared/types/thread'
import { ThreadSidebarRow } from '../../../src/components/Threads/ThreadSidebarRow'
import { contrast } from '../../../src/design/tokens/color'
import { colorRoles } from '../../../src/design/tokens/semantic'
import { changeLanguage, i18n } from '../../../src/i18n'

const ROOT = process.cwd()
const CSS_PATH = join(ROOT, 'src/components/Threads/ThreadSidebar.module.css')
const ROW_PATH = join(ROOT, 'src/components/Threads/ThreadSidebarRow.tsx')
const VARIANT_PATH = join(ROOT, 'src/components/Threads/threadRowVariant.ts')
const TOKENS_CSS_PATH = join(ROOT, 'src/styles/tokens.generated.css')

const makeThread = (overrides: Partial<ConversationThread> = {}): ConversationThread => ({
  id: 'thread-oxe448',
  workspaceId: 'thread:project-1',
  projectId: 'project-1',
  rootPath: '/repos/oxespace',
  provider: 'codex',
  nativeSessionId: null,
  title: 'oi',
  pinned: false,
  status: 'idle',
  lastTurnStatus: 'completed',
  createdAt: 100,
  updatedAt: 200,
  ...overrides
})

const renderRow = (overrides: Partial<ConversationThread> = {}, options: { selected?: boolean; unread?: boolean; child?: boolean } = {}) =>
  render(
    <ThreadSidebarRow
      thread={makeThread(overrides)}
      selected={options.selected ?? false}
      unread={options.unread ?? false}
      child={options.child ?? false}
      time="1m"
      onSelect={vi.fn()}
      onMenu={vi.fn()}
      onOpenRequest={vi.fn()}
    />
  )

/** Extracts the declaration block body for an exact selector in CSS (comments stripped). */
function ruleBody(css: string, selector: string): string {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = new RegExp(`(?:^|[}\\r\\n])\\s*${escaped}\\s*\\{([^}]*)\\}`).exec(clean)
  return match?.[1]?.trim() ?? ''
}

/** Resolves a canonical CSS token name (`--tx-muted`, `--intent-success-fg`, etc.) against `colorRoles(mode)`. */
function resolveRoleHex(token: string, mode: 'light' | 'dark'): string {
  const roles = colorRoles(mode)
  const key = token.startsWith('--tx-') ? `text-${token.slice('--tx-'.length)}` : token.slice(2)
  const value = roles[key]
  if (!value) throw new Error(`Unknown color role for token ${token} (${key}) in ${mode} mode`)
  return value
}

afterEach(async () => {
  cleanup()
  await changeLanguage('en')
})

/** The text the row's aria-describedby points at, and its tooltip. */
function describedState(row: HTMLElement | null): { description: string; tooltip: string } {
  const id = row?.getAttribute('aria-describedby') ?? ''
  const description = id ? document.getElementById(id)?.textContent ?? '' : ''
  return { description, tooltip: row?.closest('[data-thread-row]')?.getAttribute('title') ?? '' }
}

describe('OXE-448 · Harmonize completed (Finished) indicator in OxeChat sidebar (CR-S1: calm list)', () => {
  it('A1: a completed row is calm: one line, no status glyph, the age on the right, Finished in its tooltip and description', () => {
    for (const selected of [false, true]) {
      cleanup()
      const { container } = renderRow({ title: 'Revisão rápida ✅' }, { selected })
      const row = container.querySelector<HTMLElement>('[data-ui="sidebar-row"]')
      expect(row).not.toBeNull()
      expect(row).toHaveAttribute('data-lines', '1')
      expect(row).toHaveAttribute('data-variant', 'calm')
      expect(row).toHaveAttribute('data-status', 'completed')
      expect(row?.querySelector('[data-ui="row-title"]')).toHaveTextContent('Revisão rápida ✅')
      expect(row?.querySelector('[data-ui="row-meta"]')).toBeNull()
      expect(row).toHaveTextContent('1m')
      // No glyph on the face of a calm row: no check, no circle-check, no indicator box.
      expect(row?.querySelector('.thread-session-indicator')).toBeNull()
      expect(row?.querySelector('svg.lucide-check, svg.lucide-circle-check, [data-ui="status-signal"]')).toBeNull()
      const { description, tooltip } = describedState(row)
      expect(description).toContain('Finished')
      expect(tooltip).toContain('Finished')
      expect(row).toHaveAccessibleDescription(/Finished/)
    }

    const css = readFileSync(CSS_PATH, 'utf8')
    // The calm variant has one fixed height, the one-line row token.
    expect(ruleBody(css, ".item[data-variant='calm'], .item[data-variant='child']")).toMatch(/height:\s*var\(--row-1\)/)
    // A signalled row's glyph stays block-aligned in its box.
    expect(ruleBody(css, '.glyph svg')).toMatch(/display:\s*block/)
    expect(ruleBody(css, '.glyph svg')).toMatch(/flex-shrink:\s*0/)
  })

  it('A2: working shows one glyph and only attention or failure adds a line; calm states stay quiet and described', async () => {
    const cases: Array<{
      name: string
      overrides: Partial<ConversationThread>
      kind: string
      label: string
      signal: string | null
    }> = [
      { name: 'running', overrides: { status: 'running', lastTurnStatus: undefined }, kind: 'running', label: 'Working', signal: 'working' },
      { name: 'attention', overrides: { status: 'approval', lastTurnStatus: undefined }, kind: 'attention', label: 'Needs you', signal: 'needs-you' },
      { name: 'failed', overrides: { status: 'failed', lastTurnStatus: 'failed' }, kind: 'failed', label: 'Failed', signal: 'failed' },
      { name: 'completed', overrides: { status: 'idle', lastTurnStatus: 'completed' }, kind: 'completed', label: 'Finished', signal: null },
      { name: 'ready', overrides: { status: 'idle', lastTurnStatus: undefined }, kind: 'ready', label: 'Idle', signal: null },
      { name: 'interrupted', overrides: { status: 'interrupted', lastTurnStatus: 'interrupted' }, kind: 'interrupted', label: 'Interrupted', signal: null }
    ]

    for (const item of cases) {
      cleanup()
      const { container } = renderRow(item.overrides)
      const row = container.querySelector<HTMLElement>('[data-ui="sidebar-row"]')
      expect(row, item.name).toHaveAttribute('data-status', item.kind)
      expect(describedState(row).description, item.name).toContain(item.label)
      expect(describedState(row).tooltip, item.name).toContain(item.label)
      const glyphs = row?.querySelectorAll<HTMLElement>('.thread-session-indicator') ?? []
      if (item.signal === null) {
        expect(row, item.name).toHaveAttribute('data-lines', '1')
        expect(glyphs.length, item.name).toBe(0)
        expect(row?.querySelector('[data-ui="row-meta"]'), item.name).toBeNull()
      } else {
        const working = item.kind === 'running'
        expect(row, item.name).toHaveAttribute('data-lines', working ? '1' : '2')
        expect(row, item.name).toHaveAttribute('data-variant', working ? 'calm' : 'signal')
        const meta = row?.querySelector('[data-ui="row-meta"]')
        if (working) expect(meta).toBeNull()
        else expect(meta).toHaveTextContent(item.label)
        // Exactly one glyph, the state's own StatusSignal shape, and decorative (the words say the state).
        expect(glyphs.length, item.name).toBe(1)
        expect(glyphs[0], item.name).toHaveAttribute('data-status', item.kind)
        expect(glyphs[0], item.name).toHaveAttribute('aria-hidden', 'true')
        expect(glyphs[0].querySelectorAll('[data-ui="status-signal"]').length, item.name).toBe(1)
        expect(glyphs[0].querySelector('[data-ui="status-signal"]'), item.name).toHaveAttribute('data-state', item.signal)
      }
    }

    // Actionable words keep their intent colours on line 2; the glyph map is one StatusSignal shape per state.
    const css = readFileSync(CSS_PATH, 'utf8')
    expect(ruleBody(css, ".state[data-status='attention']")).toContain('var(--attn-fg)')
    expect(ruleBody(css, ".state[data-status='failed']")).toContain('var(--intent-danger-fg)')
    const variants = readFileSync(VARIANT_PATH, 'utf8')
    expect(variants).toMatch(/attention:\s*'needs-you'/)
    expect(variants).toMatch(/running:\s*'working'/)
    expect(variants).toMatch(/failed:\s*'failed'/)

    // Edge variants: unread + pinned completed row, parallel child rows, and pt-BR locale.
    cleanup()
    const unreadPinned = renderRow({ pinned: true }, { selected: true, unread: true })
    expect(unreadPinned.container.querySelector('.thread-unread-marker')).not.toBeNull()
    expect(unreadPinned.container.querySelector('[data-ui="sidebar-row"]')).toHaveAttribute('data-lines', '1')
    expect(unreadPinned.container.querySelector('[data-ui="row-pin"]')).not.toBeNull()
    expect(unreadPinned.container.querySelector('.thread-session-indicator')).toBeNull()
    expect(describedState(unreadPinned.container.querySelector('[data-ui="sidebar-row"]')).description).toContain('Finished')

    cleanup()
    const childRow = renderRow({ parentThreadId: 'parent-1' }, { child: true })
    expect(childRow.container.querySelector('[data-ui="sidebar-row"]')).toHaveAttribute('data-lines', '1')
    expect(childRow.container.querySelector('[data-ui="sidebar-row"]')).toHaveAttribute('data-variant', 'child')
    expect(childRow.container.querySelector('.thread-session-indicator')).toBeNull()

    cleanup()
    const runningChild = renderRow({ parentThreadId: 'parent-1', status: 'running', lastTurnStatus: undefined }, { child: true })
    expect(runningChild.container.querySelector('[data-ui="sidebar-row"]')).toHaveAttribute('data-lines', '1')
    expect(runningChild.container.querySelector('.thread-session-indicator [data-ui="status-signal"]')).toHaveAttribute('data-state', 'working')

    cleanup()
    await changeLanguage('pt-BR')
    const ptBr = renderRow()
    expect(ptBr.container.querySelector('[data-ui="sidebar-row"]')).toHaveAttribute('data-lines', '1')
    expect(describedState(ptBr.container.querySelector('[data-ui="sidebar-row"]')).description).toContain(i18n.t('thread:status.completed'))
  })

  it('A3: the calm row\'s age uses a canonical token with WCAG AA contrast in light and dark modes', () => {
    const rowSource = readFileSync(ROW_PATH, 'utf8')
    expect(rowSource).not.toMatch(/\bCircleCheck\b/)

    const css = readFileSync(CSS_PATH, 'utf8')
    const tokensCss = readFileSync(TOKENS_CSS_PATH, 'utf8')
    const timeRule = ruleBody(css, '.time')
    expect(timeRule).not.toBe('')
    expect(timeRule).not.toMatch(/#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|oklch)\(/i)
    expect(timeRule).not.toContain('!important')

    const referencedTokens = [...timeRule.matchAll(/var\(\s*(--[a-z0-9-]+)\s*\)/gi)].map(match => match[1])
    expect(referencedTokens.length).toBeGreaterThanOrEqual(1)
    for (const token of referencedTokens) {
      expect(tokensCss, `${token} must be declared in tokens.generated.css`).toContain(`${token}:`)
    }

    const colorValue = /(?:^|;)\s*color\s*:\s*([^;]+)/.exec(timeRule)?.[1]?.trim() ?? ''
    const directVar = /^var\(\s*(--[a-z0-9-]+)\s*\)$/i.exec(colorValue)
    expect(Boolean(directVar), `the age color must be a canonical token: ${colorValue}`).toBe(true)

    for (const mode of ['light', 'dark'] as const) {
      const roles = colorRoles(mode)
      const resolvedHex = resolveRoleHex(directVar![1], mode)
      expect(resolvedHex, `${mode} the calm age is not a harsh intent colour`).not.toBe(roles['intent-success-solid'])
      expect(contrast(resolvedHex, roles['surface-chrome']), `${mode} contrast on surface-chrome`).toBeGreaterThanOrEqual(4.5)
      expect(contrast(resolvedHex, roles['fill-selected']), `${mode} contrast on fill-selected`).toBeGreaterThanOrEqual(4.5)
    }
  })
})
