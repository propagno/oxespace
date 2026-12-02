// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { changeLanguage } from '../../src/i18n'
import { formatStickyPrompt } from '../../src/components/Threads/ThreadPromptNavigator'
import {
  extractLocalPreviewUrl,
  isLocalPreviewUrl,
  isShellLanguage,
  OPEN_THREAD_PREVIEW_EVENT,
  ThreadCodeBlockActionsContext
} from '../../src/components/Threads/threadCodeBlockActions'
import { useThreadWorkbenchStore } from '../../src/store/thread-workbench.store'
import { useUIStore } from '../../src/store/ui.store'

const mermaidInitialize = vi.fn()
const mermaidParse = vi.fn(async (code: string) => /^(graph|flowchart)\b/.test(code.trim()))
const mermaidRender = vi.fn(async (id: string) => ({
  svg: `<svg id="${id}" viewBox="0 0 120 60"><g><text>Flow</text></g></svg>`
}))
vi.mock('mermaid', () => ({
  default: { initialize: mermaidInitialize, parse: mermaidParse, render: mermaidRender }
}))

import { ThreadMarkdown } from '../../src/components/Threads/ThreadMarkdown'
import { clearMermaidSvgCacheForTest, MermaidDiagram } from '../../src/components/Threads/ThreadMermaid'

const markdownCss = readFileSync(join(process.cwd(), 'src/components/Threads/ThreadMarkdown.css'), 'utf8')
const workbenchCss = readFileSync(join(process.cwd(), 'src/components/Threads/ThreadWorkbench.css'), 'utf8')

beforeEach(async () => {
  await changeLanguage('pt-BR')
  clearMermaidSvgCacheForTest()
  useThreadWorkbenchStore.setState({ views: {}, focusedId: null, maximizedId: null })
  useUIStore.setState({ pendingWebPreviewByWorkspace: {} })
})

afterEach(async () => {
  cleanup()
  vi.clearAllMocks()
  await changeLanguage('en')
})

describe('Item 9 · inline $$...$$ rendered via KaTeX inside paragraphs', () => {
  it('renders both $$T(n) = \\sum_{i=1}^{n} t_i$$ and $n = 4$ via KaTeX inside one paragraph', async () => {
    const { container } = render(
      <ThreadMarkdown text={'A soma dos tempos de cada teste, $$T(n) = \\sum_{i=1}^{n} t_i$$ com $n = 4$, custa $10.'} />
    )
    await waitFor(() => expect(screen.getAllByTestId('thread-math')).toHaveLength(2))
    const formulas = screen.getAllByTestId('thread-math')
    expect(formulas.map(node => node.getAttribute('aria-label'))).toEqual(['T(n) = \\sum_{i=1}^{n} t_i', 'n = 4'])
    expect(formulas[0].querySelector('.katex')).not.toBeNull()
    expect(formulas[1].querySelector('.katex')).not.toBeNull()
    expect(container.textContent).toContain('$10')
    expect(container.textContent).not.toContain('$$')
  })
})

describe('Item 16 · sticky prompt formatting and scroll polish', () => {
  it('strips simple Markdown markers before displaying the sticky prompt', () => {
    expect(formatStickyPrompt('# **Refatore** `ThreadMarkdown.tsx` conforme [o plano](https://example.com)'))
      .toBe('Refatore ThreadMarkdown.tsx conforme o plano')
    expect(formatStickyPrompt('Use __strict__ mode em `src/app.ts` com snake_case_var e 2 * 3'))
      .toBe('Use strict mode em src/app.ts com snake_case_var e 2 * 3')
    expect(formatStickyPrompt('> **Título longo aberto sem fechar'))
      .toBe('Título longo aberto sem fechar')
    expect(formatStickyPrompt('```ts\nconst x = 1\n```'))
      .toBe('const x = 1')
  })

  it('uses a taller fade under the sticky prompt bar and gives the scroll-end button clearance', () => {
    expect(workbenchCss).toMatch(/\.thread-sticky-prompt-bar::after\s*\{[^}]*height:\s*var\(--space-5\)/)
    expect(workbenchCss).toMatch(/\.thread-workbench\s+\.thread-composer-column\s+\.thread-scroll-end\s*\{[^}]*bottom:\s*calc\(100%\s*\+\s*var\(--space-4\)\)/)
  })
})

describe('Item 17 & 18 · editorial markdown styling and discoverable shell actions', () => {
  it('keeps secondary code actions visible at rest and softens inline code, checkboxes and alerts', () => {
    expect(markdownCss).toMatch(/\.thread-code-action-secondary\s*\{[^}]*opacity:\s*0\.72/)
    expect(markdownCss).toMatch(/\.thread-markdown\s+:not\(pre\)>code\s*\{[^}]*border:\s*0;[^}]*box-decoration-break:\s*clone/)
    expect(markdownCss).toMatch(/\.thread-markdown\s+\.task-list-item>input\s*\{[^}]*opacity:\s*1/)
    expect(markdownCss).toMatch(/\.thread-alert\s*\{[^}]*background:\s*color-mix\(in srgb,\s*var\(--alert-color\)\s*6%,\s*transparent\)/)
  })

  it('recognizes all shell languages and renders the Run action on bash/shell code blocks', () => {
    for (const lang of ['bash', 'sh', 'shell', 'zsh', 'pwsh', 'powershell', 'console', 'shell-session']) {
      expect(isShellLanguage(lang), lang).toBe(true)
    }
    const onRunInTerminal = vi.fn()
    render(
      <ThreadCodeBlockActionsContext.Provider value={{ onRunInTerminal }}>
        <ThreadMarkdown text={'```bash\nnpm test\n```'} />
      </ThreadCodeBlockActionsContext.Provider>
    )
    const runButton = screen.getByRole('button', { name: 'Executar no terminal' })
    expect(runButton).toBeInTheDocument()
    fireEvent.click(runButton)
    expect(onRunInTerminal).toHaveBeenCalledWith(expect.objectContaining({ command: 'npm test', language: 'bash' }))
  })
})

describe('Item 19 · Mermaid flowchart spacing and Enlarge hidden in Code view', () => {
  it('configures generous flowchart spacing and hides Enlarge while viewing Code', async () => {
    render(<MermaidDiagram code={'flowchart LR\n  A[Start] -->|ok| B[End]'} />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Ampliar' })).toBeInTheDocument())
    expect(mermaidInitialize).toHaveBeenCalledWith(
      expect.objectContaining({
        flowchart: { nodeSpacing: 45, rankSpacing: 55, curve: 'basis', padding: 14 }
      })
    )
    fireEvent.click(screen.getByRole('button', { name: 'Ver o código' }))
    expect(screen.queryByRole('button', { name: 'Ampliar' })).toBeNull()
    expect(document.querySelector('.thread-diagram-code')).not.toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Ver o diagrama' }))
    expect(screen.getByRole('button', { name: 'Ampliar' })).toBeInTheDocument()
  })
})

describe('Item 26 · quick Open in Preview chip for local URLs', () => {
  it('detects localhost, 127.0.0.1 and [::1] URLs and rejects external or unsafe URLs', () => {
    expect(isLocalPreviewUrl('http://localhost:5173')).toBe(true)
    expect(isLocalPreviewUrl('http://127.0.0.1:3000/dashboard')).toBe(true)
    expect(isLocalPreviewUrl('http://[::1]:8080')).toBe(true)
    expect(isLocalPreviewUrl('http://app.localhost:4173')).toBe(true)
    expect(isLocalPreviewUrl('https://example.com')).toBe(false)
    expect(isLocalPreviewUrl('javascript:alert(1)')).toBe(false)
    expect(isLocalPreviewUrl('http://user:pass@localhost:3000')).toBe(false)
    expect(extractLocalPreviewUrl('Local: http://localhost:5173/app.')).toBe('http://localhost:5173/app')
  })

  it('shows Abrir na Prévia for local links, inline code, and code blocks and opens the thread preview', () => {
    const events: CustomEvent[] = []
    const onPreview = (event: Event) => { events.push(event as CustomEvent) }
    window.addEventListener(OPEN_THREAD_PREVIEW_EVENT, onPreview)
    try {
      render(
        <ThreadMarkdown
          threadId="thread-42"
          text={'Acesse [app](http://localhost:5173) ou `http://127.0.0.1:3000/api`.\n\n```text\nLocal: http://localhost:4173/demo\n```'}
        />
      )
      const chips = screen.getAllByRole('button', { name: /Abrir na Prévia/i })
      expect(chips).toHaveLength(3)
      fireEvent.click(chips[0])
      expect(events).toHaveLength(1)
      expect(events[0].detail).toEqual({ url: 'http://localhost:5173', threadId: 'thread-42' })
      expect(useUIStore.getState().pendingWebPreviewByWorkspace['thread:thread-42']).toBe('http://localhost:5173')
      expect(useThreadWorkbenchStore.getState().views['thread-42']?.panel).toBe('preview')
    } finally {
      window.removeEventListener(OPEN_THREAD_PREVIEW_EVENT, onPreview)
    }
  })
})
