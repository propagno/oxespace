import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserPreviewEvent } from '../../shared/types/browser-preview'
import type { FileTreeNode } from '../../shared/types/ipc'
import type { Workspace, WorkspacePane } from '../../shared/types/workspace'
import { ThemeEasterEggBadge } from '../../src/components/Branding/ThemeEasterEggBadge'
import { DelegationScopeSettings } from '../../src/components/Delegation/DelegationScopeSettings'
import { buildFilteredFileTree, EditorPane, resetRecursiveFilesCache } from '../../src/components/Editor/EditorPane'
import { AgentBrowserChrome, appendConsoleEntry, filterConsoleRows } from '../../src/components/WebPreview/AgentBrowserChrome'
import { formatPreviewProblemsBanner } from '../../src/components/WebPreview/WebPreviewPanel'
import { applyColorScheme } from '../../src/design/mode'
import { changeLanguage } from '../../src/i18n'
import { useEditorStore } from '../../src/store/editor.store'
import { useTerminalStore } from '../../src/store/terminal.store'
import { useWorkspaceStore } from '../../src/store/workspace.store'
import { useToasts } from '../../src/ui/Toast'

vi.mock('@monaco-editor/react', () => ({
  default: function MockEditor({ language, value }: { language: string; value: string }) {
    return <textarea aria-label={`monaco-${language}`} value={value} readOnly onChange={() => undefined} />
  }
}))
vi.mock('../../src/lib/monacoSetup', () => ({}))
vi.mock('../../src/hooks/useGitBranch', () => ({ useGitBranch: () => ({ branch: 'main', detached: false, shortSha: null, error: null }) }))
vi.mock('../../src/components/Panes/PaneContent', () => ({ PaneContent: () => null }))
vi.mock('../../src/components/Panes/PaneBranchBadge', () => ({ PaneBranchBadge: () => null }))

const read = (rel: string): string => readFileSync(join(process.cwd(), rel), 'utf8')

beforeEach(() => {
  resetRecursiveFilesCache()
  useToasts.setState({ items: [] })
  if (typeof window !== 'undefined' && !('ResizeObserver' in window)) {
    Object.assign(window, { ResizeObserver: class { observe(): void {} unobserve(): void {} disconnect(): void {} } })
  }
})

afterEach(async () => {
  cleanup()
  vi.restoreAllMocks()
  resetRecursiveFilesCache()
  useToasts.setState({ items: [] })
  delete document.documentElement.dataset.scheme
  delete document.documentElement.dataset.themeEasterEgg
  await changeLanguage('en')
})

describe('Worker 3 · OxeCode Heavy-User QA P1/P2 Remediation', () => {
  it('P1-1: buildFilteredFileTree builds sorted nested nodes + expanded ancestor paths, and EditorPane finds & opens nested subdirectory files', async () => {
    const built = buildFilteredFileTree(
      ['README.md', 'src/utils/math.ts', 'src/utils/format.ts', 'src/index.ts'],
      'math'
    )
    expect([...built.expandedPaths]).toEqual(['src', 'src/utils'])
    expect(built.nodes).toEqual([
      {
        name: 'src',
        relativePath: 'src',
        type: 'directory',
        size: null,
        children: [
          {
            name: 'utils',
            relativePath: 'src/utils',
            type: 'directory',
            size: null,
            children: [
              { name: 'math.ts', relativePath: 'src/utils/math.ts', type: 'file', size: null }
            ]
          }
        ]
      }
    ])

    const shallowRoot: FileTreeNode[] = [
      { name: 'src', relativePath: 'src', type: 'directory', size: null },
      { name: 'README.md', relativePath: 'README.md', type: 'file', size: 10 }
    ]
    const listFiles = vi.fn(async () => ({
      files: ['README.md', 'src/utils/math.ts', 'src/index.ts'],
      truncated: false
    }))
    const readFile = vi.fn(async ({ relativePath }: { relativePath: string }) => ({
      relativePath,
      content: 'export const add = (a: number, b: number) => a + b',
      size: 50,
      mtimeMs: 1
    }))

    Object.assign(window, {
      oxe: {
        app: { version: '1.5.4', platform: 'win32', openIn: vi.fn(), openInTargets: async () => ({ editors: [], preferred: 'auto' }) },
        fs: {
          listTree: vi.fn(async () => shallowRoot),
          readFile,
          readBinary: vi.fn(async () => undefined),
          watchFile: vi.fn(async () => ({ watchId: 'w-math' })),
          unwatchFile: vi.fn(async () => undefined),
          onFileChanged: vi.fn(() => () => undefined)
        },
        search: {
          listFiles
        }
      }
    })
    useEditorStore.setState({ files: {}, tabs: {}, activePath: {} })

    render(<EditorPane workspaceId="ws-filter" rootPath="C:/repo" />)
    await screen.findByRole('treeitem', { name: 'README.md' })

    const input = screen.getByPlaceholderText(/Filter files/i)
    fireEvent.change(input, { target: { value: 'math' } })

    const mathItem = await screen.findByRole('treeitem', { name: 'math.ts' })
    expect(mathItem).toBeInTheDocument()
    expect(listFiles).toHaveBeenCalledTimes(1)

    await userEvent.click(mathItem)
    await waitFor(() => expect(readFile).toHaveBeenCalledWith(expect.objectContaining({ relativePath: 'src/utils/math.ts' })))
  })

  it('P1-3: AgentBrowserChrome deduplicates console+page-error mirror pairs, filters by level & search, clears logs, and formats natural pt-BR/en pluralization', async () => {
    await changeLanguage('pt-BR')

    // Pure helper checks: console + page-error mirror pair collapses into 1 entry
    let entries = appendConsoleEntry([], {
      eventType: 'console',
      at: 1000,
      row: { level: 'error', message: 'TypeError: cannot read properties of undefined', source: 'app.tsx', line: 12 }
    })
    entries = appendConsoleEntry(entries, {
      eventType: 'page-error',
      at: 1002,
      row: { level: 'error', message: 'TypeError: cannot read properties of undefined', source: 'app.tsx', line: 12 }
    })
    expect(entries).toHaveLength(1)

    // A genuinely repeated error later is still recorded
    entries = appendConsoleEntry(entries, {
      eventType: 'console',
      at: 2500,
      row: { level: 'error', message: 'TypeError: cannot read properties of undefined', source: 'app.tsx', line: 12 }
    })
    expect(entries).toHaveLength(2)

    expect(filterConsoleRows([
      { level: 'error', message: 'TypeError boom', source: 'a.ts', line: 1 },
      { level: 'warning', message: 'Deprecated prop', source: 'b.ts', line: 2 },
      { level: 'info', message: 'Mounted', source: 'c.ts', line: 3 }
    ], 'warning', 'prop')).toHaveLength(1)

    // Natural pt-BR and en banner pluralization (never "1 erro(s)")
    expect(formatPreviewProblemsBanner(1, 'pt-BR')).toBe('Desde a carga da página: 1 erro no console.')
    expect(formatPreviewProblemsBanner(2, 'pt-BR')).toBe('Desde a carga da página: 2 erros no console.')
    expect(formatPreviewProblemsBanner(1, 'en')).toBe('Since the page loaded: 1 error in its console.')
    expect(formatPreviewProblemsBanner(3, 'en')).toBe('Since the page loaded: 3 errors in its console.')

    // Component integration: emit paired console + page-error + warning + info
    const listeners: Array<(event: BrowserPreviewEvent) => void> = []
    Object.assign(window, {
      oxe: {
        browserPreview: {
          onEvent: vi.fn((cb: (event: BrowserPreviewEvent) => void) => {
            listeners.push(cb)
            return () => undefined
          }),
          revokeGrant: vi.fn(async () => undefined)
        }
      }
    })

    const emit = (event: BrowserPreviewEvent): void => {
      act(() => {
        for (const cb of listeners) cb(event)
      })
    }

    render(<AgentBrowserChrome ownerKey="code:ws-1" tabId="tab-1" agentName="Claude" previewUrl="http://localhost:5173" />)
    emit({
      ownerKey: 'code:ws-1',
      tabId: 'tab-1',
      type: 'console',
      at: 5000,
      row: { level: 'error', message: 'TypeError: cannot read properties of null', source: 'src/main.tsx', line: 42 }
    })
    emit({
      ownerKey: 'code:ws-1',
      tabId: 'tab-1',
      type: 'page-error',
      at: 5000,
      row: { level: 'error', message: 'TypeError: cannot read properties of null', source: 'src/main.tsx', line: 42 }
    })
    emit({
      ownerKey: 'code:ws-1',
      tabId: 'tab-1',
      type: 'console',
      at: 5100,
      row: { level: 'warning', message: 'Deprecation notice', source: 'src/warn.tsx', line: 9 }
    })
    emit({
      ownerKey: 'code:ws-1',
      tabId: 'tab-1',
      type: 'console',
      at: 5200,
      row: { level: 'info', message: 'Ready', source: 'src/boot.tsx', line: 3 }
    })

    const consoleChip = screen.getByRole('button', { name: /^Console/ })
    expect(consoleChip.textContent).toContain('1')
    expect(consoleChip.textContent).not.toContain('2')

    await userEvent.click(consoleChip)
    expect(screen.getAllByText('TypeError: cannot read properties of null')).toHaveLength(1)
    expect(screen.getByText('Deprecation notice')).toBeInTheDocument()
    expect(screen.getByText('Ready')).toBeInTheDocument()

    // Filter to Warnings only
    await userEvent.click(screen.getByRole('button', { name: /Avisos/ }))
    expect(screen.getByText('Deprecation notice')).toBeInTheDocument()
    expect(screen.queryByText('TypeError: cannot read properties of null')).toBeNull()

    // Back to Todos + search filter
    await userEvent.click(screen.getByRole('button', { name: 'Todos' }))
    fireEvent.change(screen.getByPlaceholderText('Filtrar console…'), { target: { value: 'boot.tsx' } })
    expect(screen.getByText('Ready')).toBeInTheDocument()
    expect(screen.queryByText('Deprecation notice')).toBeNull()

    // Clear removes all entries
    await userEvent.click(screen.getByRole('button', { name: 'Limpar' }))
    expect(screen.getByText('Nada registrado ainda.')).toBeInTheDocument()
  })

  it('P2-1, P2-2, P2-3, P2-4 & P2-5: CommandBar trigger width, Terminal details hero & dedup path, Diff gutter CSS, Toast replacement, Appearance wrap, Delegation polish', async () => {
    // P2-1: CommandBarTrigger widens at >= 1280px
    const cmdCss = read('src/components/CommandBar/CommandBarTrigger.module.css')
    expect(cmdCss).toMatch(/@media\s*\(min-width:\s*1280px\)\s*\{[\s\S]*?\.trigger\s*\{[^}]*max-width:\s*340px/)

    // P2-2: DetailList.css pads .terminal-resume-command + PaneContainer hides duplicate workspace path & uses captured agent icon
    const detailCss = read('src/components/Navigation/DetailList.css')
    expect(detailCss).toMatch(/\.terminal-resume-command\s*\{[^}]*padding-inline-start:\s*var\(--space-1\)/)

    const { PaneContainer } = await import('../../src/components/Grid/PaneContainer')
    const pane = {
      id: 'pane-p22',
      workspaceId: 'ws-p22',
      type: 'terminal',
      rowIndex: 0,
      columnIndex: 0,
      status: 'running',
      agentProfileId: null,
      agentName: null,
      displayName: null,
      shellProfileId: 'builtin-powershell',
      rootPath: null,
      createdAt: null
    } as WorkspacePane
    const workspace = {
      id: 'ws-p22',
      name: 'oxespace',
      rootPath: 'C:/repo/oxespace',
      defaultShellProfileId: 'builtin-powershell',
      panes: [pane],
      shellProfiles: []
    } as unknown as Workspace
    useWorkspaceStore.setState({ workspaces: [workspace], activeWorkspaceId: workspace.id, shellProfiles: [] })
    useTerminalStore.setState({
      panes: {
        'pane-p22': {
          status: 'running',
          error: null,
          lastActivityAt: Date.now(),
          lastOutput: null,
          lastIntent: null,
          lastIntentAt: null,
          isWorking: false,
          hasUnread: false,
          shellCommand: null
        }
      }
    } as never)
    Object.assign(window, {
      oxe: {
        terminal: {
          status: vi.fn(async () => ({
            running: true,
            seq: 1,
            altScreen: false,
            sessionId: 'pty-1',
            launchDirectory: 'C:/repo/oxespace',
            agentSession: {
              agent: 'claude',
              sessionId: '3f2504e0-4f89-41d3-9a0c-0305e82c3301',
              source: 'hook',
              resumeCommand: 'claude --resume 3f2504e0-4f89-41d3-9a0c-0305e82c3301'
            }
          })),
          onActivity: () => () => undefined
        },
        clipboard: { writeText: vi.fn(async () => true) },
        agentHooks: { status: async () => [] }
      }
    })
    const user = userEvent.setup()
    render(
      <PaneContainer
        pane={pane}
        workspace={workspace}
        agentProfile={null}
        autoStart={false}
        isMaximized={false}
        onToggleMaximize={() => undefined}
      />
    )
    await user.click(screen.getByRole('button', { name: /More pane actions/i }))
    await user.click(await screen.findByRole('menuitem', { name: /^Details$/i }))
    const dialog = await screen.findByRole('dialog', { name: /Terminal details/i })
    await within(dialog).findByTestId('terminal-provider-session-id')
    expect(within(dialog).queryByText('Workspace folder')).toBeNull()
    expect(dialog.querySelector('.terminal-session-hero-identity [data-provider="claude"], .terminal-session-hero-identity svg')).not.toBeNull()
    cleanup()

    // P2-3: review.css separates line numbers from +/- signs
    const reviewCss = read('src/styles/features/review.css')
    expect(reviewCss).toMatch(/\.review-diff-table\s+\.review-diff-ln\s*\{[^}]*border-right:/)
    expect(reviewCss).toMatch(/\.monaco-diff-editor\s+\.margin-view-overlays\s+\.line-numbers\s*\{[^}]*padding-inline-end:\s*var\(--space-2\)/)

    // P2-4 & P2-5: ThemeEasterEggBadge replaces active toast instead of stacking
    applyColorScheme('mandacaru')
    render(<ThemeEasterEggBadge />)
    const eggBtn = screen.getByRole('button', { name: /Mandacaru/i })
    fireEvent.click(eggBtn)
    fireEvent.click(eggBtn)
    fireEvent.click(eggBtn)
    expect(useToasts.getState().items).toHaveLength(1)
    cleanup()

    // AppearanceSettings allows 2-line wrap on signature theme subtitles
    const appearanceCss = read('src/components/Settings/AppearanceSettings.module.css')
    expect(appearanceCss).toMatch(/\.schemeSubtitle\s*\{[^}]*-webkit-line-clamp:\s*2/)

    // DelegationScopeSettings dims destinations card when disabled & does not repeat page title
    await changeLanguage('pt-BR')
    Object.assign(window, {
      oxe: {
        app: { platform: 'win32' },
        delegation: {
          status: vi.fn(async () => ({ enabled: false, tasks: [], targets: [] })),
          configure: vi.fn(async () => undefined),
          configureTarget: vi.fn(async () => undefined),
          onChanged: vi.fn(() => () => undefined)
        },
        workspace: { pickFolder: vi.fn(async () => null) }
      }
    })
    const { container } = render(<DelegationScopeSettings scopeId="ws-del" currentRootPath="C:/repo" />)
    await screen.findByText('Ativação e permissões')
    expect(screen.queryByText('Delegação de agentes')).toBeNull()
    const dimmedCard = container.querySelector('[data-delegation-enabled="false"]')
    expect(dimmedCard).not.toBeNull()
    expect(dimmedCard?.className).toMatch(/cardDimmed/)
  })
})
