import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { DelegationScopeSettings } from '../../src/components/Delegation/DelegationScopeSettings'
import { SETTINGS_PAGES } from '../../src/components/Workspace/workspaceSettingsPages'
import { WorkspaceSettingsModal } from '../../src/components/Workspace/WorkspaceSettingsModal'
import { SettingsCenter } from '../../src/components/Settings/SettingsCenter'
import { ThreadProjectSettingsDialog } from '../../src/components/Threads/ThreadProjectSettingsDialog'
import { useWorkspaceStore } from '../../src/store/workspace.store'
import { useThreadStore } from '../../src/store/thread.store'
import { changeLanguage } from '../../src/i18n'
import type { DelegationSnapshot } from '../../shared/types/delegation'
import type { Workspace } from '../../shared/types/workspace'
import type { ThreadProjectSummary } from '../../shared/types/thread'

function makeWorkspace(id: string, name: string, rootPath: string): Workspace {
  return {
    id,
    name,
    rootPath,
    themeId: 'midnight',
    uiDensity: 'comfortable',
    layoutPreset: 4,
    defaultShellProfileId: 'sh',
    panes: []
  } as unknown as Workspace
}

function makeProject(projectId: string, displayName: string, rootPath: string, hidden = false): ThreadProjectSummary {
  return {
    projectId,
    displayName,
    identityLabel: rootPath,
    hidden,
    contexts: [{ rootPath, label: displayName }]
  }
}

function mockOxe(initialSnapshot: DelegationSnapshot, overrides?: {
  configureTarget?: ReturnType<typeof vi.fn>
  pickFolder?: ReturnType<typeof vi.fn>
}) {
  let current = initialSnapshot
  const status = vi.fn(async () => current)
  const configure = vi.fn(async (_scopeId: string, enabled: boolean) => {
    current = { ...current, enabled }
  })
  const configureTarget = overrides?.configureTarget ?? vi.fn(async (_scopeId: string, rootPath: string, enabled: boolean, allowEvidence: boolean) => {
    if (enabled) {
      const name = rootPath.split(/[\\/]/).filter(Boolean).pop() ?? rootPath
      current = {
        ...current,
        targets: [
          ...(current.targets ?? []).filter(target => target.rootPath !== rootPath),
          { workspaceId: `target-${name}`, name, rootPath, expiresAt: Date.UTC(2027, 0, 15), allowEvidence }
        ]
      }
    } else {
      current = {
        ...current,
        targets: (current.targets ?? []).filter(target => target.rootPath !== rootPath)
      }
    }
  })
  const pickFolder = overrides?.pickFolder ?? vi.fn(async () => 'C:\\repos\\picked-repo')
  const onChanged = vi.fn(() => () => undefined)

  Object.assign(window, {
    oxe: {
      app: { platform: 'win32' },
      delegation: { status, configure, configureTarget, onChanged },
      workspace: { pickFolder },
      thread: { relinkProject: vi.fn(async () => undefined) }
    }
  })

  return { status, configure, configureTarget, pickFolder, onChanged }
}

beforeEach(() => {
  useWorkspaceStore.setState({ workspaces: [], activeWorkspaceId: null })
  useThreadStore.setState({ projects: [] })
})

afterEach(async () => {
  cleanup()
  localStorage.clear()
  vi.restoreAllMocks()
  await changeLanguage('en')
})

describe('Delegated Work D2 · Unified Delegation Settings', () => {
  it('restores delegation as the 4th workspace settings page while keeping general at index 0 and no memory page', () => {
    const ids = SETTINGS_PAGES.map(page => page.id)
    expect(ids[0]).toBe('general')
    expect(ids).toEqual(['general', 'projects', 'policy', 'delegation'])
    expect(ids as string[]).not.toContain('memory')
  })

  it('excludes currentRootPath and deduplicates open projects across OxeCode and OxeChat stores', async () => {
    useWorkspaceStore.setState({
      workspaces: [
        makeWorkspace('ws-origin', 'Origin App', 'C:\\Repos\\Origin'),
        makeWorkspace('ws-api', 'Backend API', 'C:\\Repos\\API')
      ]
    })
    useThreadStore.setState({
      projects: [
        makeProject('proj-origin', 'Origin Duplicate', 'c:/repos/origin/'),
        makeProject('proj-api', 'API Duplicate', 'c:/repos/api'),
        makeProject('proj-mobile', 'Mobile App', 'C:\\Repos\\Mobile'),
        makeProject('proj-hidden', 'Hidden Repo', 'C:\\Repos\\Hidden', true)
      ]
    })
    mockOxe({ enabled: true, tasks: [], targets: [] })

    render(<DelegationScopeSettings scopeId="ws-origin" currentRootPath="C:\Repos\Origin\" currentName="Origin App" />)

    const picker = await screen.findByRole('combobox', { name: /Pick an open project/i })
    await waitFor(() => expect(picker).not.toBeDisabled())

    const optionValues = within(picker).getAllByRole('option').map(option => (option as HTMLOptionElement).value)
    expect(optionValues).toEqual(['', 'C:\\Repos\\API', 'C:\\Repos\\Mobile'])

    fireEvent.change(picker, { target: { value: 'C:\\Repos\\Mobile' } })
    const pathInput = screen.getByLabelText(/Destination repository path/i) as HTMLInputElement
    expect(pathInput.value).toBe('C:\\Repos\\Mobile')
  })

  it('supports pickFolder, uses primary button hierarchy, resets form fields including allowEvidence after authorizing, and displays evidence badges', async () => {
    const api = mockOxe({
      enabled: false,
      tasks: [],
      targets: [
        { workspaceId: 't-handoff', name: 'DocsRepo', rootPath: 'C:\\Repos\\Docs', expiresAt: Date.UTC(2027, 2, 1), allowEvidence: false }
      ]
    })

    render(<DelegationScopeSettings scopeId="ws-1" currentRootPath="C:\Repos\Origin" currentName="Origin" />)

    const optIn = await screen.findByRole('checkbox', { name: /Allow agents to delegate tasks/i })
    await waitFor(() => expect(optIn).not.toBeDisabled())
    fireEvent.click(optIn)
    await waitFor(() => expect(api.configure).toHaveBeenCalledWith('ws-1', true))

    // Existing target shows Handoff only neutral badge
    expect(screen.getByText('DocsRepo')).toBeInTheDocument()
    expect(screen.getByText('Handoff only')).toBeInTheDocument()

    // Browse folder populates the path
    const browseButton = screen.getByRole('button', { name: /Browse folder/i })
    fireEvent.click(browseButton)
    await waitFor(() => expect(api.pickFolder).toHaveBeenCalledTimes(1))

    const pathInput = screen.getByLabelText(/Destination repository path/i) as HTMLInputElement
    await waitFor(() => expect(pathInput.value).toBe('C:\\repos\\picked-repo'))

    const evidenceCheckbox = screen.getByRole('checkbox', { name: /committed text files as evidence/i }) as HTMLInputElement
    const consentCheckbox = screen.getByRole('checkbox', { name: /I authorize task handoffs/i }) as HTMLInputElement
    const authorizeButton = screen.getByRole('button', { name: /Authorize local destination/i })

    // QA #23: Authorize button uses primary visual hierarchy
    expect(authorizeButton).toHaveAttribute('data-variant', 'primary')
    expect(authorizeButton).toBeDisabled()

    fireEvent.click(evidenceCheckbox)
    expect(evidenceCheckbox.checked).toBe(true)
    fireEvent.click(consentCheckbox)
    expect(consentCheckbox.checked).toBe(true)
    expect(authorizeButton).not.toBeDisabled()

    fireEvent.click(authorizeButton)

    await waitFor(() => expect(api.configureTarget).toHaveBeenCalledWith('ws-1', 'C:\\repos\\picked-repo', true, true))

    // QA #15: path, allowEvidence, and consent are all reset after authorizing
    await waitFor(() => {
      expect(pathInput.value).toBe('')
      expect(evidenceCheckbox.checked).toBe(false)
      expect(consentCheckbox.checked).toBe(false)
    })

    // QA #15: newly authorized target displays explicit Committed evidence badge
    expect(await screen.findByText('picked-repo')).toBeInTheDocument()
    expect(screen.getByText('Committed evidence')).toBeInTheDocument()

    // Revoke uses ghost button and calls configureTarget(..., false, false)
    const revokeButtons = screen.getAllByRole('button', { name: /Revoke destination/i })
    expect(revokeButtons[0]).toHaveAttribute('data-variant', 'ghost')
    fireEvent.click(revokeButtons[0])
    await waitFor(() => expect(api.configureTarget).toHaveBeenCalledWith('ws-1', 'C:\\Repos\\Docs', false, false))
  })

  it('renders pt-BR labels and evidence badges when language is pt-BR', async () => {
    await changeLanguage('pt-BR')
    mockOxe({
      enabled: true,
      tasks: [],
      targets: [
        { workspaceId: 't-ev', name: 'CoreApi', rootPath: 'C:\\Repos\\CoreApi', expiresAt: Date.UTC(2027, 4, 1), allowEvidence: true },
        { workspaceId: 't-ho', name: 'WebUi', rootPath: 'C:\\Repos\\WebUi', expiresAt: Date.UTC(2027, 4, 1), allowEvidence: false }
      ]
    })

    render(<DelegationScopeSettings scopeId="ws-pt" currentRootPath="C:\Repos\Origin" />)

    expect(await screen.findByText('Evidências commitadas')).toBeInTheDocument()
    expect(screen.getByText('Somente handoff')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Escolher pasta/i })).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: /Escolher projeto aberto/i })).toBeInTheDocument()
  })

  it('displays errors inside Notice intent="danger" (role="alert") using humanizeError', async () => {
    mockOxe(
      { enabled: true, tasks: [], targets: [] },
      {
        configureTarget: vi.fn(async () => {
          throw new Error("Error invoking remote method 'delegation:configure-target': Error: Destination is not a git repository")
        })
      }
    )

    render(<DelegationScopeSettings scopeId="ws-err" currentRootPath="C:\Repos\Origin" />)

    const pathInput = await screen.findByLabelText(/Destination repository path/i)
    await waitFor(() => expect(pathInput).not.toBeDisabled())
    fireEvent.change(pathInput, { target: { value: 'C:\\Temp\\PlainDir' } })
    fireEvent.click(screen.getByRole('checkbox', { name: /I authorize task handoffs/i }))
    fireEvent.click(screen.getByRole('button', { name: /Authorize local destination/i }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveAttribute('data-intent', 'danger')
    expect(alert.textContent).not.toMatch(/Error invoking remote method/)
    expect(alert.textContent).toMatch(/not a git repository/i)
  })

  it('keeps revocation visible and discloses transfer warnings before OxeChat authorization', async () => {
    const api = mockOxe({
      enabled: false, tasks: [],
      targets: [{ workspaceId: 'docs', name: 'Docs', rootPath: 'C:/Docs', expiresAt: Date.UTC(2027, 2, 1), allowEvidence: false }]
    })
    vi.spyOn(useThreadStore.getState(), 'loadProjects').mockResolvedValue(undefined)
    render(<ThreadProjectSettingsDialog project={makeProject('chat', 'Chat', 'C:/Chat')} unavailable={false} onClose={vi.fn()} />)

    expect(await screen.findByText('Docs')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Revoke destination' })).toBeEnabled()
    expect(screen.getByText(/^Revoking access/)).toBeVisible()
    expect(screen.getByText(/separate Claude/)).toBeVisible()
    const add = screen.getByText('Add destination')
    const path = screen.getByLabelText('Destination repository path')
    expect(path).not.toBeVisible()
    add.focus()
    expect(add).toHaveFocus()
    fireEvent.click(add)
    expect(path).toBeVisible()
    expect(screen.getByText(/30 days.*No clone, push or merge/)).toBeVisible()
    expect(screen.getByText(/security sandbox/)).toBeVisible()
    const authorize = screen.getByRole('button', { name: 'Authorize local destination' })
    fireEvent.change(path, { target: { value: 'C:/API' } })
    expect(authorize).toBeDisabled()
    fireEvent.click(screen.getByRole('checkbox', { name: /I authorize task handoffs.*cloud provider/ }))
    expect(authorize).toBeEnabled()
    fireEvent.click(screen.getByRole('checkbox', { name: /committed text files/ }))
    expect(authorize).toBeDisabled()
    const consent = screen.getByRole('checkbox', { name: /selected file content.*cloud provider/ })
    fireEvent.click(consent)
    fireEvent.change(path, { target: { value: 'C:/Web' } })
    expect(consent).not.toBeChecked()
    fireEvent.click(consent)
    authorize.focus()
    fireEvent.click(authorize)
    expect(await screen.findByText('Web')).toBeVisible()
    expect(api.configureTarget).toHaveBeenCalledWith('thread:chat', 'C:/Web', true, true)
    expect(path).not.toBeVisible()
    expect(add).toHaveFocus()
  })

  it('keeps relinking open and delegation disabled for a missing OxeChat directory in pt-BR', async () => {
    await changeLanguage('pt-BR')
    const api = mockOxe({ enabled: true, tasks: [], targets: [] })
    render(<ThreadProjectSettingsDialog project={makeProject('chat', 'Chat', 'C:/Chat')} unavailable onClose={vi.fn()} />)
    expect(screen.getByLabelText('Novo diretório do projeto')).toBeVisible()
    expect(screen.getByRole('checkbox', { name: /deleguem tarefas/ })).toBeDisabled()
    fireEvent.click(screen.getByText('Adicionar destino'))
    expect(screen.getByText(/30 dias.*clone, push ou merge/)).toBeVisible()
    expect(screen.getByRole('button', { name: 'Autorizar o destino local' })).toBeDisabled()
    expect(api.configureTarget).not.toHaveBeenCalled()
  })

  it('wires DelegationScopeSettings into SettingsCenter, WorkspaceSettingsModal, and ThreadProjectSettingsDialog', async () => {
    const ws = makeWorkspace('ws-code', 'CodeRepo', 'C:\\Repos\\CodeRepo')
    const api = mockOxe({ enabled: true, tasks: [], targets: [] })

    // 1. SettingsCenter workspace nav -> Agent delegation
    render(
      <SettingsCenter
        workspaces={[ws]}
        initialWorkspaceId="ws-code"
        shellProfiles={[]}
        onSave={vi.fn(async () => undefined)}
        onClose={vi.fn()}
        agentProfiles={[]}
        agentReadiness={[]}
        isDiscoveringAgents={false}
        onDiscoverAgents={vi.fn()}
        onConfigureAgent={vi.fn()}
        onNewCustomAgent={vi.fn()}
      />
    )
    const nav = screen.getByRole('navigation', { name: 'Settings categories' })
    const delegationBtn = within(nav).getByRole('button', { name: /^Agent delegation/ })
    fireEvent.click(delegationBtn)
    expect(delegationBtn).toHaveAttribute('aria-current', 'page')
    await waitFor(() => expect(document.querySelector('#ws-page-delegation [data-delegation-scope="ws-code"]')).not.toBeNull(), { timeout: 10_000 })
    await waitFor(() => expect(api.status).toHaveBeenCalledWith('ws-code'))
    cleanup()

    // 2. WorkspaceSettingsModal standalone/embedded delegation page
    render(
      <WorkspaceSettingsModal
        workspace={ws}
        selectedPageId="delegation"
        shellProfiles={[]}
        onSave={vi.fn(async () => undefined)}
        onClose={vi.fn()}
      />
    )
    expect(document.querySelector('#ws-page-delegation [data-delegation-scope="ws-code"]')).not.toBeNull()
    cleanup()

    // 3. ThreadProjectSettingsDialog uses shared DelegationScopeSettings with thread: scope
    const project = makeProject('proj-42', 'ChatRepo', 'C:\\Repos\\ChatRepo')
    render(<ThreadProjectSettingsDialog project={project} unavailable={false} onClose={vi.fn()} />)
    expect(document.querySelector('[data-delegation-scope="thread:proj-42"]')).not.toBeNull()
    await waitFor(() => expect(api.status).toHaveBeenCalledWith('thread:proj-42'))
  })
})
