import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FileTreeNode } from '../../shared/types/ipc'
import type { GitControlStatus } from '../../shared/types/git'
import type { GitHubWorktree } from '../../shared/types/github'
import type { Workspace, WorkspacePane } from '../../shared/types/workspace'
import { CODE_MENU_PANELS } from '../../src/components/Workbench/panelCatalog'
import { HttpCallsPanel } from '../../src/components/HttpCalls/HttpCallsPanel'
import { GitControlPanel } from '../../src/components/GitHub/GitControlPanel'
import { WorktreePanelBody } from '../../src/components/Worktree/WorktreePanelBody'
import { WorkspaceSurface } from '../../src/components/Workspace/WorkspaceSurface'
import { changeLanguage } from '../../src/i18n'
import { useEditorStore } from '../../src/store/editor.store'
import { useWorktreeStore } from '../../src/store/worktree.store'

const ROOT = process.cwd()
const read = (rel: string): string => readFileSync(join(ROOT, rel), 'utf8')

const mountedMonaco: Array<{ options?: Record<string, unknown>; onChange?: unknown }> = []
vi.mock('@monaco-editor/react', () => ({
  default: function MockEditor({ language, value, options, onChange }: { language: string; value: string; options?: Record<string, unknown>; onChange?: unknown }) {
    mountedMonaco.push({ options, onChange })
    return <textarea aria-label={`monaco-${language}`} value={value} readOnly={Boolean(options?.readOnly)} onChange={() => undefined} />
  }
}))
vi.mock('../../src/lib/monacoSetup', () => ({}))
vi.mock('../../src/components/Grid/WorkspaceGrid', () => ({ WorkspaceGrid: () => <div data-testid="workspace-grid" /> }))
vi.mock('../../src/components/Grid/WorkspaceSplitGrid', () => ({ WorkspaceSplitGrid: () => <div data-testid="workspace-grid" /> }))
vi.mock('../../src/components/Workspace/WorkspaceReviewPanel', () => ({
  WorkspaceReviewPanel: ({ onCollapse }: { onCollapse: () => void }) => (
    <section data-ui="dock-panel" aria-label="Changes">
      <header>
        <h2>Changes</h2>
        <button type="button" aria-label="Collapse panel" onClick={onCollapse}>Close</button>
      </header>
    </section>
  )
}))
vi.mock('../../src/components/Workspace/WorkspaceWebPreviewPanel', () => ({
  WorkspaceWebPreviewPanel: ({ onCollapse }: { onCollapse: () => void }) => (
    <section data-ui="dock-panel" aria-label="Browser">
      <header>
        <h2>Browser</h2>
        <button type="button" aria-label="Collapse panel" onClick={onCollapse}>Close</button>
      </header>
    </section>
  )
}))

beforeEach(() => {
  mountedMonaco.length = 0
  if (typeof window !== 'undefined' && !('ResizeObserver' in window)) {
    Object.assign(window, { ResizeObserver: class { observe(): void {} unobserve(): void {} disconnect(): void {} } })
  }
})

afterEach(async () => {
  cleanup()
  vi.restoreAllMocks()
  await changeLanguage('en')
})

describe('OxeCode Worker 3 panel regressions (C1, A1, M1, M5, M7, B3)', () => {
  it('C1: DockPanel.module.css defines minmax(0, 1fr) grid column and header overflow guards; ChangesPanel.css prevents horizontal overflow', () => {
    const dockCss = read('src/ui/DockPanel.module.css')
    expect(dockCss).toMatch(/\.panel\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/)
    expect(dockCss).toMatch(/\.panel\s*\{[^}]*width:\s*100%/)
    expect(dockCss).toMatch(/\.header\s*\{[^}]*min-width:\s*0/)
    expect(dockCss).toMatch(/\.header\s*\{[^}]*overflow:\s*hidden/)

    const changesCss = read('src/components/Changes/ChangesPanel.css')
    expect(changesCss).toMatch(/\.changes-panel\s*\{[^}]*min-width:\s*0[^}]*overflow:\s*hidden/)
    expect(changesCss).toMatch(/\.changes-body\s*\{[^}]*min-width:\s*0[^}]*overflow:\s*hidden/)
    expect(changesCss).toMatch(/\.changes-editor\s*\{[^}]*min-width:\s*0[^}]*overflow:\s*hidden/)
    expect(changesCss).toMatch(/\.changes-sides\s*\{[^}]*flex-wrap:\s*wrap/)
    expect(changesCss).toMatch(/\.changes-file-header\s*\{[^}]*flex-wrap:\s*wrap/)
  })

  it('A1: .editor-browser-node stacks vertically and EditorPane passes localized readOnlyMessage to Monaco', async () => {
    const chromeCss = read('src/components/Workspace/CodeChrome.css')
    expect(chromeCss).toMatch(/\.editor-browser-node\s*\{[^}]*flex-direction:\s*column[^}]*align-items:\s*stretch/)

    await changeLanguage('pt-BR')
    const tree: FileTreeNode[] = [{ name: 'index.ts', relativePath: 'src/index.ts', type: 'file', size: 12 }]
    Object.assign(window, {
      oxe: {
        app: { version: '1.5.2', platform: 'win32', openIn: vi.fn(), openInTargets: async () => ({ editors: [], preferred: 'auto' }) },
        fs: {
          listTree: vi.fn(async () => tree),
          readFile: vi.fn(async () => ({ relativePath: 'src/index.ts', content: 'export const x = 1', size: 18, mtimeMs: 1 })),
          readBinary: vi.fn(async () => undefined),
          watchFile: vi.fn(async () => ({ watchId: 'w-1' })),
          unwatchFile: vi.fn(async () => undefined),
          onFileChanged: vi.fn(() => () => undefined)
        }
      }
    })
    useEditorStore.setState({ files: {}, tabs: {}, activePath: {} })
    const { EditorPane } = await import('../../src/components/Editor/EditorPane')
    render(<EditorPane workspaceId="ws-a1" rootPath="C:/repo" />)
    await userEvent.click(await screen.findByRole('treeitem', { name: /index\.ts/ }))
    await screen.findByLabelText('monaco-typescript')

    expect(mountedMonaco.length).toBeGreaterThan(0)
    const last = mountedMonaco.at(-1)!
    expect(last.onChange).toBeUndefined()
    expect(last.options?.readOnly).toBe(true)
    expect(last.options?.readOnlyMessage).toEqual({ value: 'Somente leitura · edite no seu editor' })
  })

  it('M1: stacked panels mark data-stacked="true", expose per-tab close buttons, and keep DockPanel h2 + Collapse panel in DOM', async () => {
    const onUpdateReviewState = vi.fn()
    const onCloseWebPreview = vi.fn()
    const workspace = {
      id: 'ws-m1', name: 'repo', rootPath: 'C:/repo', layout: '1x1', layoutPreset: 1, themeId: 'midnight', uiDensity: 'compact',
      defaultShellProfileId: null, autoStart: false, isActive: true,
      editorVisible: false, editorExpanded: false, reviewPanelVisible: true, reviewPanelExpanded: false,
      githubPanelVisible: false, githubPanelExpanded: false, backgroundPanelVisible: false, backgroundPanelExpanded: false,
      worktreePanelVisible: false, worktreePanelExpanded: false,
      panes: [{ id: 'p1', workspaceId: 'ws-m1', type: 'terminal', rowIndex: 0, columnIndex: 0, rootPath: null }]
    } as unknown as Workspace

    Object.assign(window, {
      oxe: {
        app: { platform: 'win32' },
        git: { getBranch: vi.fn(async () => ({ branch: 'main', detached: false, shortSha: null })) }
      }
    })

    const { container } = render(
      <WorkspaceSurface
        workspace={workspace}
        isActive
        maximizedPaneId={null}
        onToggleMaximize={vi.fn()}
        webPreviewVisible
        integrationVisible={false}
        searchVisible={false}
        onCloseWebPreview={onCloseWebPreview}
        onCloseIntegration={vi.fn()}
        onCloseSearch={vi.fn()}
        onRunCommand={vi.fn()}
        onUpdateEditorState={vi.fn()}
        onUpdateReviewState={onUpdateReviewState}
        onUpdateGitHubState={vi.fn()}
        onUpdateBackgroundState={vi.fn()}
        onUpdateWorktreeState={vi.fn()}
        onSelectWorkspace={vi.fn()}
        workspaces={[workspace]}
        activePaneId="p1"
        panels={[{ id: 'changes', active: true, onToggle: vi.fn() }, { id: 'browser', active: true, onToggle: vi.fn() }]}
      />
    )

    const stack = container.querySelector('.workspace-panel-stack')
    expect(stack).toHaveAttribute('data-stacked', 'true')
    await waitFor(() => {
      expect(container.querySelector('[data-ui="dock-panel"][aria-label="Changes"] header h2')?.textContent).toBe('Changes')
    })

    const closeReviewTab = screen.getByTestId('panel-tab-close-review')
    await userEvent.click(closeReviewTab)
    expect(onUpdateReviewState).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: 'ws-m1', reviewPanelVisible: false }))

    const closeBrowserTab = screen.getByTestId('panel-tab-close-web-preview')
    await userEvent.click(closeBrowserTab)
    expect(onCloseWebPreview).toHaveBeenCalledTimes(1)

    const chromeCss = read('src/components/Workspace/CodeChrome.css')
    expect(chromeCss).toMatch(/\.workspace-panel-stack\[data-stacked='true'\]\s+\[data-ui='dock-panel'\]\s*>\s*header\s+h2/)
  })

  it('M5: CODE_MENU_PANELS includes background, McpPanel uses PlugZap, HttpCallsPanel has filter icon, background chips stay single-row', async () => {
    expect(CODE_MENU_PANELS).toContain('background')

    const mcpSrc = read('src/components/MCP/McpPanel.tsx')
    expect(mcpSrc).not.toMatch(/<Activity\b/)
    expect(mcpSrc).toMatch(/className="mcp-panel-title"[\s\S]*?<PlugZap\b/)

    Object.assign(window, {
      oxe: { httpAudit: { list: vi.fn(async () => ({ rows: [], cursor: null, hosts: [] })) } }
    })
    const { container } = render(<HttpCallsPanel workspaceId="ws-m5" />)
    expect(container.querySelector('.http-calls-filter-box .http-calls-filter-icon')).not.toBeNull()
    expect(container.querySelector('.http-calls-filter-box .http-calls-filter-input')).not.toBeNull()

    const bgCss = read('src/styles/background.css')
    expect(bgCss).toMatch(/\.bg-jobs-dock-filters\s*\{[^}]*flex-wrap:\s*nowrap/)
    expect(bgCss).toMatch(/@container\s*\(max-width:\s*440px\)/)
  })

  it('M7: WorktreePanelBody keeps pane label non-shrinking and GitControlPanel shows commit form with unstaged files', async () => {
    const anything: ProxyHandler<object> = { get: (_t, k) => k === 'then' ? undefined : new Proxy(() => Promise.resolve(null), anything), apply: () => Promise.resolve(null) }
    window.oxe = new Proxy({}, anything) as unknown as typeof window.oxe
    useWorktreeStore.setState({
      byRoot: { 'C:/repo': [{ path: 'C:/repo', branch: 'main', head: 'abc', isMain: true, locked: false, prunable: false } as unknown as GitHubWorktree] },
      loading: {},
      error: {},
      refresh: vi.fn(async () => undefined),
      status: vi.fn(async () => null)
    })
    const pane = { id: 'p1', rowIndex: 0, columnIndex: 0, rootPath: null, displayName: 'Terminal 1' } as unknown as WorkspacePane
    const { container: wtContainer } = render(<WorktreePanelBody activePane={pane} workspaceId="ws-wt" workspaceRootPath="C:/repo" />)
    expect(wtContainer.querySelector('.worktree-panel-active-head strong')?.textContent).toBe('Terminal 1')
    expect(wtContainer.querySelector('.worktree-panel-active-actions')).not.toBeNull()
    const wtCss = read('src/styles/worktree.css')
    expect(wtCss).toMatch(/\.worktree-panel-active-row\s*\{[^}]*flex-wrap:\s*wrap/)
    expect(wtCss).toMatch(/\.worktree-panel-active-row strong\s*\{[^}]*flex-shrink:\s*0/)

    cleanup()
    const status: GitControlStatus = {
      branch: 'main',
      ahead: 0,
      behind: 0,
      files: [{ path: 'src/app.ts', staged: false, unstaged: true, untracked: false, conflicted: false, status: '.M' }],
      checkedAt: Date.now()
    }
    window.oxe = { git: { getStatus: vi.fn().mockResolvedValue(status) } } as unknown as typeof window.oxe
    render(<GitControlPanel workspaceId="ws-git" rootPath="C:/repo-m7" />)
    expect(await screen.findByRole('textbox', { name: 'Commit message' })).toBeVisible()
    const commitBtn = screen.getByRole('button', { name: 'Commit 0 staged' })
    expect(commitBtn).toBeDisabled()
    expect(commitBtn).toHaveAttribute('title', 'Stage all')
  })

  it('B3: search.css highlights .search-hit with crisp accent color-mix token', () => {
    const searchCss = read('src/styles/search.css')
    expect(searchCss).toMatch(/\.search-hit\s*\{[^}]*color-mix\(in srgb,\s*var\(--accent\)\s*28%,\s*transparent\)/)
    expect(searchCss).toMatch(/\.search-hit\s*\{[^}]*font-weight:\s*var\(--weight-medium\)/)
  })
})
