import { cleanup, render, within } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { Workspace } from '../../shared/types/workspace'
import { changeLanguage, i18n } from '../../src/i18n'
import { WorkspaceBackgroundPanel } from '../../src/components/Workspace/WorkspaceBackgroundPanel'
import { WorkspaceIntegrationPanel } from '../../src/components/Workspace/WorkspaceIntegrationPanel'
import { sanitizeTerminalPreview, stripTerminalControl } from '../../src/utils/paneDisplay'

vi.mock('../../src/components/Background/BackgroundJobsPanel', () => ({
  BackgroundJobsPanel: ({ workspaceId }: { workspaceId: string }) => <div data-testid="mock-bg-jobs">{workspaceId}</div>
}))
vi.mock('../../src/components/Integration/IntegrationPanel', () => ({
  IntegrationPanel: ({ workspace }: { workspace: Workspace }) => <div data-testid="mock-integration">{workspace.id}</div>
}))

const workspace = {
  id: 'ws-1',
  name: 'demo',
  rootPath: '/repo',
  defaultShellProfileId: null,
  panes: [],
  githubActiveTab: 'status'
} as unknown as Workspace

const tc = (key: string): string => i18n.t(key, { ns: 'code' }) as string

beforeEach(async () => { await changeLanguage('en') })
afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('Item 12 · OxeCode panels formatting & DockPanel migration', () => {
  test('WorkspaceBackgroundPanel uses DockPanel + IconButton with close last and no legacy header', () => {
    const { container } = render(
      <WorkspaceBackgroundPanel
        workspace={workspace}
        isExpanded={false}
        onCollapse={() => undefined}
        onToggleExpanded={() => undefined}
      />
    )
    const panel = container.querySelector<HTMLElement>('[data-ui="dock-panel"]')
    expect(panel).not.toBeNull()
    expect(panel).toHaveAttribute('data-testid', 'workspace-background-panel')
    const title = tc('panels.background')
    expect(panel).toHaveAttribute('aria-label', title)
    expect(within(panel!).getByRole('heading', { level: 2, name: title })).toBeInTheDocument()
    const header = panel!.querySelector('header')!
    const buttons = [...header.querySelectorAll<HTMLElement>('button')]
    expect(buttons.at(-1)).toHaveAttribute('aria-label', tc('workspace.panel.collapse'))
    expect(container.querySelectorAll('.workspace-editor-header')).toHaveLength(0)
    expect(container.querySelectorAll('.tile-btn')).toHaveLength(0)
    expect(panel!.querySelector('.workspace-editor-content [data-testid="mock-bg-jobs"]')).not.toBeNull()
  })

  test('WorkspaceIntegrationPanel uses DockPanel + IconButton with close last, .workspace-editor-content and no legacy header', () => {
    const { container } = render(
      <WorkspaceIntegrationPanel
        activePaneId={null}
        workspace={workspace}
        workspaces={[workspace]}
        isExpanded={false}
        onCollapse={() => undefined}
        onRunCommand={() => undefined}
        onSelectWorkspace={() => undefined}
        onToggleExpanded={() => undefined}
      />
    )
    const panel = container.querySelector<HTMLElement>('[data-ui="dock-panel"]')
    expect(panel).not.toBeNull()
    expect(panel).toHaveAttribute('data-testid', 'workspace-integration-panel')
    const title = tc('tools.integration.label')
    expect(panel).toHaveAttribute('aria-label', title)
    expect(within(panel!).getByRole('heading', { level: 2, name: title })).toBeInTheDocument()
    const header = panel!.querySelector('header')!
    const buttons = [...header.querySelectorAll<HTMLElement>('button')]
    expect(buttons.at(-1)).toHaveAttribute('aria-label', tc('workspace.panel.collapse'))
    expect(container.querySelectorAll('.workspace-editor-header')).toHaveLength(0)
    expect(panel!.querySelector('.workspace-editor-content [data-testid="mock-integration"]')).not.toBeNull()
  })

  test('base.css, layout.css and background.css resolve density, tab scoping and filter-chip clipping', () => {
    const baseCss = readFileSync(resolve(process.cwd(), 'src/styles/base.css'), 'utf8')
    expect(baseCss).toMatch(/grid-template-rows:\s*var\(--bar-lg\)\s+minmax\(0,\s*1fr\)/)

    const layoutCss = readFileSync(resolve(process.cwd(), 'src/styles/layout.css'), 'utf8')
    expect(layoutCss).toContain('.workspace-panel-stack-tabs button:not([data-ui]):not(.workspace-panel-stack-more)')
    expect(layoutCss).toMatch(/\.workspace-panel-stack-content\s*>\s*\*\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column;/)
    expect(layoutCss).toMatch(/\.workspace-panel-stack-content\s*>\s*\[hidden\]\s*\{\s*display:\s*none;\s*\}/)

    const bgCss = readFileSync(resolve(process.cwd(), 'src/styles/background.css'), 'utf8')
    expect(bgCss).toMatch(/\.bg-jobs-dock-filters\s*\{[^}]*flex-wrap:\s*nowrap/)
    expect(bgCss).toMatch(/\.bg-jobs-dock-filters\s*\{[^}]*overflow-x:\s*auto/)
    expect(bgCss).not.toMatch(/\.workspace-background-panel\s+\.workspace-editor-header/)
  })

  test('paneDisplay preserves ConPTY cursor-forward spaces and filters Claude Code resume/inactive prompts', () => {
    const conptyLine = 'This\x1B[1Cconversation\x1B[1Chas\x1B[1Cbeen\x1B[1Cinactive\x1B[1Cfor\x1B[1C18h\x1B[1C20m'
    expect(stripTerminalControl(conptyLine)).toBe('This conversation has been inactive for 18h 20m')
    expect(sanitizeTerminalPreview(conptyLine)).toBeNull()
    expect(sanitizeTerminalPreview('Resume this conversation?')).toBeNull()
    expect(sanitizeTerminalPreview('1. Resume this conversation')).toBeNull()
    expect(sanitizeTerminalPreview('2. Start a new conversation')).toBeNull()
    expect(sanitizeTerminalPreview('❯ 2. Start a new conversation')).toBeNull()
    expect(sanitizeTerminalPreview('Enter to select · Esc to cancel')).toBeNull()

    // Real text rendered with ConPTY CSI C spaces stays readable with spaces intact.
    expect(sanitizeTerminalPreview('Fixing\x1B[1Cpanel\x1B[1Cpadding\x1B[2;1HResume\x1B[1Cthis\x1B[1Cconversation?')).toBe('Fixing panel padding')
  })
})
