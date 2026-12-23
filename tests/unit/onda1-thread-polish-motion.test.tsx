// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ThreadSnapshot } from '../../shared/types/thread'
import { PathScopeContext } from '../../src/components/PathMenu/PathLink'
import { ThreadLiveActivity } from '../../src/components/Threads/ThreadLiveActivity'
import { isPathMention, ThreadMarkdown } from '../../src/components/Threads/ThreadMarkdown'
import { clearMermaidSvgCacheForTest, MermaidDiagram } from '../../src/components/Threads/ThreadMermaid'
import { threadQuickReplies } from '../../src/components/Threads/threadQuickReplies'
import { ThreadTurnFoldRow } from '../../src/components/Threads/ThreadTurnFold'
import { changeLanguage } from '../../src/i18n'
import { useThreadViewModeStore } from '../../src/store/thread-view-mode.store'

const mermaidInitialize = vi.fn()
const mermaidParse = vi.fn(async (code: string) => /^(graph|flowchart)\b/.test(code.trim()) && !code.includes('INCOMPLETE'))
const mermaidRender = vi.fn(async (id: string) => ({
  svg: `<svg id="${id}" viewBox="0 0 120 60"><g><text>Ready</text></g></svg>`
}))
vi.mock('mermaid', () => ({
  default: { initialize: mermaidInitialize, parse: mermaidParse, render: mermaidRender }
}))

const readCss = (rel: string): string => readFileSync(join(process.cwd(), rel), 'utf8').replace(/\r\n/g, '\n')

function baseSnapshot(now: number): ThreadSnapshot {
  return {
    thread: {
      id: 'thread-onda1',
      workspaceId: 'ws',
      projectId: 'proj',
      rootPath: '/repo',
      provider: 'claude',
      nativeSessionId: 'native-1',
      title: 'Polish',
      pinned: false,
      status: 'running',
      createdAt: now - 5_000,
      updatedAt: now - 5_000,
      connection: { state: 'connected', attempt: 0, changedAt: now - 5_000, lastHeartbeatAt: now }
    },
    turns: [{ id: 'turn-1', sequence: 1, status: 'running', startedAt: now - 5_000, configuration: {} }],
    events: [{ type: 'message', id: 'turn-1', role: 'user', text: 'Audit' }]
  }
}

const priorOxe = Object.getOwnPropertyDescriptor(window, 'oxe')

beforeEach(async () => {
  await changeLanguage('pt-BR')
  clearMermaidSvgCacheForTest()
  useThreadViewModeStore.setState({ mode: 'normal' })
  Object.defineProperty(window, 'oxe', { configurable: true, value: { thread: {} } })
})

afterEach(async () => {
  cleanup()
  vi.useRealTimers()
  vi.clearAllMocks()
  if (priorOxe) Object.defineProperty(window, 'oxe', priorOxe)
  else Reflect.deleteProperty(window, 'oxe')
  await changeLanguage('en')
})

describe('Onda 1 · Group C editorial & PathLink polish', () => {
  it('excludes node:* / http:* / mailto:* from PathLink in both InlineCode and ThreadMarkdown while keeping real files clickable', () => {
    expect(isPathMention('node:assert/strict')).toBe(false)
    expect(isPathMention('node:fs/promises')).toBe(false)
    expect(isPathMention('http:foo/bar')).toBe(false)
    expect(isPathMention('mailto:a/b')).toBe(false)
    expect(isPathMention('src/server.mjs:12')).toBe(true)
    expect(isPathMention('C:/repo/src/server.mjs')).toBe(true)

    const openInOxespace = vi.fn()
    const { container } = render(
      <PathScopeContext.Provider value={{ workspaceId: 'ws', rootPath: '/repo', openInOxespace }}>
        <ThreadMarkdown
          threadId="thread-onda1"
          text={'Use `node:assert/strict`, `node:fs/promises`, `http:foo/bar`, e `src/server.mjs`.'}
        />
      </PathScopeContext.Provider>
    )

    const links = [...container.querySelectorAll('.path-link')]
    expect(links).toHaveLength(1)
    expect(links[0].textContent).toBe('src/server.mjs')
    const plainCodes = [...container.querySelectorAll(':not(.path-link) > code')].map(node => node.textContent)
    expect(plainCodes).toEqual(['node:assert/strict', 'node:fs/promises', 'http:foo/bar'])
  })

  it('suppresses solitary "ok" quick-reply chips on purely informative answers', () => {
    expect(threadQuickReplies('A rota GET `/health` responde "ok" com 200.')).toEqual([])
    expect(threadQuickReplies('Posso prosseguir com o deploy? Responda "ok".')).toEqual([{ label: 'ok', value: 'ok' }])
  })

  it('gives the reading column generous bottom breathing space to clear .thread-scroll-end at 1100x760', () => {
    const viewCss = readCss('src/components/Threads/ThreadView.css')
    const workbenchCss = readCss('src/components/Threads/ThreadWorkbench.css')
    expect(viewCss).toMatch(/\.thread-reading-column\s*\{[^}]*padding:\s*var\(--space-5\)\s+0\s+calc\(var\(--space-12\)\s*\+\s*var\(--space-2\)\)/)
    expect(viewCss).toMatch(/\.thread-timeline\s*\{[^}]*scroll-padding-bottom:\s*var\(--space-12\)/)
    expect(workbenchCss).toMatch(/\.thread-workbench\s+\.thread-composer-column\s+\.thread-scroll-end\s*\{[^}]*bottom:\s*calc\(100%\s*\+\s*var\(--space-4\)\)/)
  })
})

describe('Onda 1 · Group B thinking & streaming motion choreography', () => {
  it('shows calm preparing/analyzing phases without anxious waiting copy or redundant "Trabalhando · " prefix', () => {
    vi.useFakeTimers()
    vi.setSystemTime(10_000)

    const early = baseSnapshot(10_000)
    early.turns![0].startedAt = 8_900 // 1.1s elapsed
    const { container, rerender } = render(<ThreadLiveActivity snapshot={early} />)
    const card = container.querySelector<HTMLElement>('[data-ui="live-activity"]')!
    expect(card).toHaveAttribute('data-phase', 'preparing')
    const status = screen.getByRole('status')
    expect(status.textContent).toContain('Preparando o contexto do projeto')
    expect(status.textContent).not.toContain('Aguardando a próxima atualização')
    expect(status.textContent).not.toContain('Trabalhando ·')

    // 6s elapsed -> analyzing phase
    act(() => { vi.advanceTimersByTime(4_900) })
    rerender(<ThreadLiveActivity snapshot={{ ...early }} />)
    expect(container.querySelector('[data-ui="live-activity"]')).toHaveAttribute('data-phase', 'thinking')
    expect(screen.getByRole('status').textContent).toContain('Analisando o pedido')
    expect(screen.getByRole('status').textContent).not.toContain('Trabalhando ·')
  })

  it('keeps the primary turn timer continuous without jumping backward to 0s when a tool starts', () => {
    vi.useFakeTimers()
    vi.setSystemTime(15_000)

    const snapshot = baseSnapshot(15_000)
    snapshot.turns![0].startedAt = 10_000 // 5s turn elapsed
    const { rerender } = render(<ThreadLiveActivity snapshot={snapshot} />)
    expect(screen.getByRole('status')).not.toHaveTextContent('5 s')
    expect(document.querySelector('.thread-live-activity-tool')).toHaveTextContent('5 s')

    // Tool starts right at 15_000 (0s tool elapsed), turn continues to 16_000 (6s turn elapsed)
    const withTool: ThreadSnapshot = {
      ...snapshot,
      events: [
        ...snapshot.events,
        { type: 'tool', id: 'tool-1', name: 'Write', state: 'running', detail: JSON.stringify({ file_path: '/repo/server.mjs' }), startedAt: 15_000 }
      ]
    }
    act(() => { vi.advanceTimersByTime(1_000) })
    rerender(<ThreadLiveActivity snapshot={withTool} />)
    const text = screen.getByRole('status').textContent ?? ''
    expect(text).toContain('Editando arquivos · server.mjs')
    expect(text).not.toContain('6 s')
    expect(document.querySelector('.thread-live-activity-tool')).toHaveTextContent('6 s')
    expect(text).not.toContain('Trabalhando ·')
  })

  it('suppresses the duplicate live-activity line when an inline streaming reasoning block is active at the tail', () => {
    vi.useFakeTimers()
    vi.setSystemTime(15_000)

    const snapshot = baseSnapshot(15_000)
    snapshot.events.push({ type: 'reasoning', id: 'r1', text: '**Verificando servidor**\nLendo rotas…', startedAt: 11_000 })
    const { container } = render(<ThreadLiveActivity snapshot={snapshot} />)
    expect(container.querySelector('[data-ui="live-activity"]')).toBeNull()
  })

  it('renders a calm reserved-height placeholder while Mermaid is streaming and crossfades to SVG once ready', async () => {
    const { container, rerender } = render(<MermaidDiagram code={'flowchart LR\n  A --> INCOMPLETE'} streaming />)
    const block = container.querySelector<HTMLElement>('[data-testid="thread-diagram"]')!
    expect(block).toHaveAttribute('data-state', 'building')
    expect(block.querySelector('[data-ui="diagram-placeholder"]')).not.toBeNull()

    rerender(<MermaidDiagram code={'flowchart LR\n  A[Start] --> B[End]'} streaming={false} />)
    await waitFor(() => expect(container.querySelector('.thread-diagram svg')).not.toBeNull())
    expect(container.querySelector('[data-testid="thread-diagram"]')).toHaveAttribute('data-state', 'ready')
    expect(container.querySelector('[data-ui="diagram-placeholder"]')).toBeNull()

    const mdCss = readCss('src/components/Threads/ThreadMarkdown.css')
    expect(mdCss).toMatch(/\.thread-diagram-placeholder\s*\{[^}]*min-height:\s*12rem[^}]*border:\s*1px dashed var\(--bd-default\)/)
    expect(mdCss).toMatch(/\.thread-diagram\s*\{[^}]*transition:\s*opacity var\(--duration-base\) var\(--ease-out\)/)
  })

  it('renders already-closed $$...$$ math blocks cleanly during streaming passes without raw \\frac flash', async () => {
    render(<ThreadMarkdown streaming text={'Intro.\n\n$$\n\\frac{a}{b} = c\n$$\n\nContinua…'} />)
    const mathBlock = await screen.findByTestId('thread-math-block')
    expect(mathBlock.getAttribute('aria-label')).toBe('\\frac{a}{b} = c')
    expect(mathBlock.querySelector('.katex')).not.toBeNull()
  })

  it('marks ThreadTurnFold state and defines smooth reveal CSS transitions', () => {
    const { rerender } = render(<ThreadTurnFoldRow fold={{ type: 'turn-fold', id: 'f1', steps: 2, expanded: false }} onToggle={vi.fn()} />)
    expect(screen.getByTestId('thread-turn-fold')).toHaveAttribute('data-state', 'closed')
    rerender(<ThreadTurnFoldRow fold={{ type: 'turn-fold', id: 'f1', steps: 2, expanded: true }} onToggle={vi.fn()} />)
    expect(screen.getByTestId('thread-turn-fold')).toHaveAttribute('data-state', 'open')

    const workbenchCss = readCss('src/components/Threads/ThreadWorkbench.css')
    expect(workbenchCss).toMatch(/\.thread-virtual-turn\[data-work-reveal='true'\][\s\S]*transition:\s*opacity var\(--duration-base\) var\(--ease-out\)/)
  })
})
