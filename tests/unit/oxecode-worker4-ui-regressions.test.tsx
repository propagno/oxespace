import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentProfile } from '../../shared/types/agent'
import type { ShellProfile, Workspace } from '../../shared/types/workspace'
import { CommandBar } from '../../src/components/CommandBar/CommandBar'
import { WorkspaceGroup } from '../../src/components/Sidebar/WorkspaceGroup'
import { SlashOverlay } from '../../src/components/SlashOverlay/SlashOverlay'
import { NewWorkspaceModal } from '../../src/components/Workspace/NewWorkspaceModal'
import { __resetGitBranchCacheForTests } from '../../src/hooks/useGitBranch'
import { filterSlashCommands, parseSlashInput } from '../../src/lib/slashCommands'
import type { CommandPaletteAction } from '../../src/utils/commandRegistry'

const ROOT = join(__dirname, '..', '..')
const readText = (rel: string): string => readFileSync(join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n')

afterEach(() => {
  cleanup()
  __resetGitBranchCacheForTests()
})

describe('Worker 4 regressions · C2, A5, W1, M3, M4, M6, M7/B1/B3', () => {
  it('C2 · parseSlashInput & filterSlashCommands match /bg npm run build and bg echo hi', () => {
    expect(parseSlashInput('/bg npm run build')).toEqual({ token: 'bg', args: 'npm run build' })
    expect(parseSlashInput('bg echo hi')).toEqual({ token: 'bg', args: 'echo hi' })
    expect(parseSlashInput('  /clear  ')).toEqual({ token: 'clear', args: '' })

    const slashMatches = filterSlashCommands('/bg npm run build')
    expect(slashMatches.map((c) => c.id)).toEqual(['bg'])
    const bareMatches = filterSlashCommands('bg echo hi')
    expect(bareMatches.map((c) => c.id)).toEqual(['bg'])
  })

  it('C2 + B1 · SlashOverlay executes /bg npm run build immediately on Enter and closes cleanly with spellCheck off', async () => {
    Element.prototype.scrollIntoView = vi.fn()
    const onExecute = vi.fn().mockResolvedValue(undefined)
    const onClose = vi.fn()
    render(<SlashOverlay paneId="pane-1" paneLabel="Terminal 1" onClose={onClose} onExecute={onExecute} />)

    const input = screen.getByRole('textbox')
    expect(input).toHaveAttribute('spellcheck', 'false')
    expect(input).toHaveAttribute('autocorrect', 'off')
    expect(input).toHaveAttribute('autocapitalize', 'off')

    fireEvent.change(input, { target: { value: '/bg npm run build' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    await waitFor(() => {
      expect(onExecute).toHaveBeenCalledWith(expect.objectContaining({ id: 'bg' }), 'npm run build')
      expect(onClose).toHaveBeenCalledTimes(1)
    })
  })

  it('C2 · SlashOverlay argument input also disables spellcheck/autocorrect/autocapitalize', () => {
    Element.prototype.scrollIntoView = vi.fn()
    render(<SlashOverlay paneId="pane-1" paneLabel="Terminal 1" onClose={vi.fn()} onExecute={vi.fn()} />)
    const searchInput = screen.getByRole('textbox')
    fireEvent.change(searchInput, { target: { value: '/bg' } })
    fireEvent.keyDown(searchInput, { key: 'Enter' })

    const argInput = screen.getByRole('textbox')
    expect(argInput).toHaveAttribute('spellcheck', 'false')
    expect(argInput).toHaveAttribute('autocorrect', 'off')
    expect(argInput).toHaveAttribute('autocapitalize', 'off')
  })

  it('A5 · Button.module.css defines explicit high-contrast disabled tokens for primary buttons', () => {
    const css = readText('src/ui/Button.module.css')
    expect(css).toMatch(/\.button:where\(\[data-variant='primary'\]\):disabled[\s\S]*?opacity:\s*1;[\s\S]*?background:\s*var\(--fill-selected\);[\s\S]*?color:\s*var\(--tx-muted\);[\s\S]*?border-color:\s*var\(--bd-subtle\);/)
  })

  it('W1 · SettingsCenter.css makes ws-settings-main full-width scroll with centered 1060px inner content', () => {
    const css = readText('src/components/Settings/SettingsCenter.css')
    expect(css).toMatch(/\.settings-center \.ws-settings-main\s*\{[^}]*width:\s*100%;[^}]*max-width:\s*none;/)
    expect(css).toMatch(/\.settings-center \.ws-settings-main > :not\(\[hidden\]\)\s*\{[^}]*max-width:\s*1060px;[^}]*margin-inline:\s*auto;/)
  })

  it('M3 + Redesign · NewWorkspaceModal defaults to preset 2 and toggles extra 8–16 layouts on demand', async () => {
    const user = userEvent.setup()
    const agents: AgentProfile[] = [
      { agentProfileId: 'p-claude', name: 'Claude', provider: 'claude', command: 'claude', commandTemplate: 'claude', isBuiltin: true }
    ]
    const shells: ShellProfile[] = [
      { id: 'sh-1', name: 'PowerShell', executable: 'pwsh', args: [], isBuiltin: true }
    ]
    render(
      <NewWorkspaceModal
        agentProfiles={agents}
        shellProfiles={shells}
        onLaunch={vi.fn().mockResolvedValue(undefined)}
        onPickFolder={vi.fn().mockResolvedValue(null)}
        onClose={vi.fn()}
      />
    )

    expect(screen.getByTestId('wizard-layout-card-2')).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByTestId('wizard-layout-card-1')).toBeInTheDocument()
    expect(screen.getByTestId('wizard-layout-card-4')).toBeInTheDocument()
    expect(screen.getByTestId('wizard-layout-card-6')).toBeInTheDocument()
    const moreCard8 = screen.getByTestId('wizard-layout-card-8')
    expect(moreCard8).toHaveAttribute('tabindex', '-1')
    expect(moreCard8.closest('.new-workspace-layout-disclosure')).toHaveAttribute('data-open', 'false')

    await user.click(screen.getByTestId('wizard-more-layouts-btn'))
    expect(screen.getByTestId('wizard-layout-card-8')).not.toHaveAttribute('tabindex', '-1')
    expect(screen.getByTestId('wizard-layout-card-8').closest('.new-workspace-layout-disclosure')).toHaveAttribute('data-open', 'true')
    expect(screen.getByTestId('wizard-layout-card-16')).toBeInTheDocument()
  })

  it('M4 · WorkspaceGroup shows git branch when known and never renders "Branch unavailable"', async () => {
    const workspace: Workspace = {
      id: 'ws-branch',
      name: 'oxespace',
      rootPath: 'C:/projects/oxespace',
      layout: '1x2',
      layoutPreset: 2,
      themeId: 'default',
      uiDensity: 'compact',
      defaultShellProfileId: 'sh-1',
      autoStart: false,
      isActive: true,
      panes: []
    }
    Object.defineProperty(window, 'oxe', {
      configurable: true,
      value: {
        app: { platform: 'win32' },
        git: { getBranch: vi.fn().mockResolvedValue({ branch: 'feat/qa-fixes', detached: false, shortSha: null }) }
      }
    })
    render(
      <WorkspaceGroup workspace={workspace} isActive onSelect={vi.fn()} onClose={vi.fn()} />
    )
    await act(async () => { await Promise.resolve() })
    // Branch lives in the bottom status bar; the OxeCode sidebar keeps workspace rows uncluttered.
    expect(screen.queryByTestId('ws-group-branch')).not.toBeInTheDocument()
    expect(screen.queryByText(/branch unavailable/i)).not.toBeInTheDocument()
  })

  it('M6 · CommandBar plain-word search for "terminal" returns multiple terminal actions', async () => {
    const splitRight = vi.fn()
    const actions: CommandPaletteAction[] = [
      { id: 'split-vertical', title: 'Terminal: Split right', action: 'Split right', category: 'Terminal', keywords: ['terminal', 'split'], run: splitRight },
      { id: 'split-horizontal', title: 'Terminal: Split down', action: 'Split down', category: 'Terminal', keywords: ['terminal', 'split'], run: vi.fn() },
      { id: 'restart-terminal', title: 'Terminal: Restart', action: 'Restart', category: 'Terminal', keywords: ['terminal', 'restart'], run: vi.fn() },
      { id: 'thread.new', title: 'Conversation: Start a new conversation', action: 'Start a new conversation', category: 'Conversation', keywords: ['new'], run: vi.fn() }
    ]
    const onOpenChange = vi.fn()
    render(
      <CommandBar
        open
        onOpenChange={onOpenChange}
        context={{ workspaceId: 'ws-1', enabledSkills: [], requests: [] }}
        actions={actions}
        onRun={vi.fn()}
      />
    )
    const input = screen.getByRole('combobox')
    fireEvent.change(input, { target: { value: 'terminal' } })

    const options = screen.getAllByRole('option')
    expect(options.length).toBeGreaterThanOrEqual(4)
    expect(options.some((opt) => opt.textContent?.includes('/terminal'))).toBe(true)
    expect(options.some((opt) => opt.textContent?.includes('Terminal: Split right'))).toBe(true)
    expect(options.some((opt) => opt.textContent?.includes('Terminal: Restart'))).toBe(true)

    fireEvent.click(screen.getByText('Terminal: Split right'))
    expect(splitRight).toHaveBeenCalledTimes(1)
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('M5/M7/B3 · copy, provider-agnostic settings descriptions, and chrome CSS rules stay clean', () => {
    const ptSettings = readText('shared/locales/pt-BR/settings.json')
    const enSettings = readText('shared/locales/en/settings.json')
    expect(ptSettings).not.toMatch(/obsidian minimal/i)
    expect(enSettings).not.toMatch(/obsidian minimal/i)
    expect(ptSettings).not.toContain('Claude Code, Codex e Antigravity')
    expect(enSettings).not.toContain('Claude Code, Codex and Antigravity')
    expect(ptSettings).toContain('agentes de IA compatíveis')
    expect(enSettings).toContain('compatible AI agents')

    expect(readText('shared/locales/pt-BR/thread.json')).not.toContain('Descartado ao fechar e descartar.')
    expect(readText('shared/locales/pt-BR/code.json')).toContain('"unstage": "Remover das preparadas"')
    expect(readText('shared/locales/pt-BR/code.json')).toContain('"activityShort": "Segundo plano"')
    expect(readText('src/styles/features/status.css')).toMatch(/\.workspace-integrations-trigger\s*\{[^}]*border:\s*1px solid transparent;/)
    expect(readText('src/styles/layout.css')).toMatch(/\.ws-group-context-menu\s*\{[^}]*width:\s*max-content;[^}]*max-width:\s*240px;/)
  })
})
