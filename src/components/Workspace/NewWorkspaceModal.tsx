import { Check, FolderOpen, Minus, Plus, Terminal } from 'lucide-react'
import { useRef, useState, type ReactElement } from 'react'
import type { AgentProfile } from '../../../shared/types/agent'
import type { PaneAgentBinding, ShellProfile, Workspace, WorkspaceLayoutPreset } from '../../../shared/types/workspace'
import { isSameRootPath, normalizeWorkspaceRoot } from '../../../shared/utils/path'
import { AgentProviderIcon } from '../Sidebar/AgentProviderIcon'
import { buildAgentSlots, type AgentCount } from './fleetUtils'
import { LAYOUT_PRESETS } from './workspaceOptions'
import { Button, Dialog, EmptyState, ErrorState, InfoHint } from '../../ui'
import { humanizeError } from '../../utils/humanizeError'
import { useTranslation } from 'react-i18next'
import './NewWorkspaceModal.css'

export interface WizardLaunchInput {
  rootPath: string
  layoutPreset: WorkspaceLayoutPreset
  defaultShellProfileId?: string
  agentSlots: string[]
  agentBindings: PaneAgentBinding[]
}

interface NewWorkspaceModalProps {
  agentProfiles: AgentProfile[]
  shellProfiles: ShellProfile[]
  onLaunch: (input: WizardLaunchInput) => Promise<void>
  existingWorkspaces?: Workspace[]
  activeWorkspaceId?: string | null
  platform?: string
  onOpenExisting?: (workspaceId: string) => Promise<void>
  onPickFolder: () => Promise<string | null>
  returnFocusTo?: HTMLElement | null
  onClose: () => void
}

/** Built-in profiles that launch an agent CLI rather than a plain shell. The
 *  remaining builtin is the neutral shell, whose identity varies by platform
 *  (builtin-powershell on Windows, builtin-bash on Linux/macOS). */
const AGENT_SHELL_PROFILE_IDS = new Set(['builtin-claude', 'builtin-copilot'])

/** Columns × rows of each layout; its name and description come from the catalog. */
const PRESET_GRID: Record<WorkspaceLayoutPreset, { cols: number; rows: number }> = {
  1: { cols: 1, rows: 1 }, 2: { cols: 2, rows: 1 }, 4: { cols: 2, rows: 2 }, 6: { cols: 3, rows: 2 }, 8: { cols: 4, rows: 2 },
  10: { cols: 5, rows: 2 }, 12: { cols: 4, rows: 3 }, 14: { cols: 7, rows: 2 }, 16: { cols: 4, rows: 4 }
}

const COMMON_LAYOUTS: readonly WorkspaceLayoutPreset[] = [1, 2, 4, 6]
const EXTRA_LAYOUTS: readonly WorkspaceLayoutPreset[] = LAYOUT_PRESETS.filter((preset) => !COMMON_LAYOUTS.includes(preset))

export function NewWorkspaceModal({
  agentProfiles,
  shellProfiles,
  onLaunch,
  existingWorkspaces = [],
  activeWorkspaceId = null,
  platform = 'win32',
  onOpenExisting,
  onPickFolder,
  returnFocusTo,
  onClose
}: NewWorkspaceModalProps): ReactElement {
  const { t } = useTranslation('code')
  const [rootPath, setRootPath] = useState('')
  const [layoutPreset, setLayoutPreset] = useState<WorkspaceLayoutPreset>(2)
  const [showMoreLayouts, setShowMoreLayouts] = useState(false)
  const [agentCounts, setAgentCounts] = useState<Record<string, number>>({})
  const [shellCount, setShellCount] = useState(0)
  const [isPickingFolder, setIsPickingFolder] = useState(false)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [selectedExistingId, setSelectedExistingId] = useState<string | null>(null)
  const returnFocusRef = useRef<HTMLElement | null>(document.activeElement instanceof HTMLElement ? document.activeElement : null)
  // A14 (OXE-367): while the workspace is being created, Cancel and Escape do nothing, so no creation is left behind
  // with its dialog gone; a failed submit ends that, and the dialog closes again.
  const closeAndRestoreFocus = (): void => {
    if (isSubmitting) return
    onClose()
  }

  // The neutral shell profile is PowerShell on Windows and Bash on Linux, so
  // the chip is labelled from the profile the main process actually seeded
  // rather than from a hardcoded product name.
  const shellProfile = shellProfiles.find((profile) => !AGENT_SHELL_PROFILE_IDS.has(profile.id)) ?? null
  const shellLabel = shellProfile?.name ?? t('newWorkspace.shell')
  // No neutral shell (every slot an agent): fall back to the first shell profile there is, else none (main picks its default).
  const fallbackShellProfileId = (shellProfile ?? shellProfiles[0])?.id

  const totalSelected = Object.values(agentCounts).reduce((a, b) => a + b, 0) + shellCount
  const remaining = Math.max(0, layoutPreset - totalSelected)
  // A15 (OXE-367): the folder as main stores it (a pasted path's surrounding quotes removed), so it finds the
  // workspace already open on it.
  const folder = normalizeWorkspaceRoot(rootPath)
  const hasFolder = folder.length > 0
  const matchingWorkspaces = hasFolder ? existingWorkspaces.filter((workspace) => isSameRootPath(workspace.rootPath, folder, platform)) : []
  const selectedExisting = matchingWorkspaces.find((workspace) => workspace.id === selectedExistingId)
    ?? matchingWorkspaces.find((workspace) => workspace.id === activeWorkspaceId)
    ?? matchingWorkspaces[0]
  const folderBasename = hasFolder
    ? folder.split(/[\\/]/).filter(Boolean).at(-1) ?? folder
    : null

  const handlePickFolder = async (): Promise<void> => {
    setIsPickingFolder(true)
    try {
      const folder = await onPickFolder()
      if (folder) setRootPath(folder)
    } catch (err) {
      setError(humanizeError(err))
    } finally {
      setIsPickingFolder(false)
    }
  }

  const incrementAgent = (agentProfileId: string): void => {
    if (totalSelected >= layoutPreset) return
    setAgentCounts((prev) => ({ ...prev, [agentProfileId]: (prev[agentProfileId] ?? 0) + 1 }))
  }

  const decrementAgent = (agentProfileId: string): void => {
    setAgentCounts((prev) => {
      const current = prev[agentProfileId] ?? 0
      if (current <= 0) return prev
      return { ...prev, [agentProfileId]: current - 1 }
    })
  }

  // A11 (OXE-367): a smaller layout never keeps more slots than it has panes. Shells go first, then agents from the
  // last one in the list, so what the person picked first stays.
  const chooseLayout = (preset: WorkspaceLayoutPreset): void => {
    setLayoutPreset(preset)
    let excess = totalSelected - preset
    if (excess <= 0) return
    const shellsKept = Math.max(0, shellCount - excess)
    excess -= shellCount - shellsKept
    setShellCount(shellsKept)
    if (excess <= 0) return
    const next = { ...agentCounts }
    for (const agent of [...agentProfiles].reverse()) {
      const current = next[agent.agentProfileId] ?? 0
      const removed = Math.min(current, excess)
      if (removed > 0) next[agent.agentProfileId] = current - removed
      excess -= removed
      if (excess <= 0) break
    }
    setAgentCounts(next)
  }

  const clearAgents = (): void => {
    setAgentCounts({})
    setShellCount(0)
  }

  const handleLaunch = async (): Promise<void> => {
    if (!folder) {
      setError(t('newWorkspace.needFolder'))
      return
    }
    setIsSubmitting(true)
    setError(null)
    try {
      if (selectedExisting && onOpenExisting) {
        await onOpenExisting(selectedExisting.id)
        return
      }
      const defaultShellCount = layoutPreset - Object.values(agentCounts).reduce((a, b) => a + b, 0)
      if (defaultShellCount > 0 && !shellProfile) {
        throw new Error(t('newWorkspace.shellMissing', { name: shellLabel }))
      }
      const counts: AgentCount[] = Object.entries(agentCounts)
        .filter(([, c]) => c > 0)
        .map(([id, count]) => ({
          agentProfileId: id,
          command: agentProfiles.find((p) => p.agentProfileId === id)?.command ?? '',
          count
        }))
      const agentSlots = [
        // Unselected slots are the neutral host shell advertised by the UI.
        // Do not silently fill them with Copilot: on a clean Linux install the
        // CLI may not exist, leaving every initial pane failed instead of Bash.
        ...buildAgentSlots(counts, layoutPreset - shellCount, ''),
        ...Array<string>(shellCount).fill('')
      ]
      const agentBindings = agentSlots.flatMap((cmd, paneIndex) => {
        if (!cmd) return []
        const profile = agentProfiles.find((p) => p.command === cmd)
        if (!profile) return []
        return [{ paneIndex, agentProfileId: profile.agentProfileId, agentName: profile.name }]
      })
      const shellBindings = agentSlots.flatMap((command, paneIndex) => command || !shellProfile
        ? []
        : [{ paneIndex, shellProfileId: shellProfile.id }])
      await onLaunch({
        rootPath: folder,
        layoutPreset,
        defaultShellProfileId: fallbackShellProfileId,
        agentSlots,
        agentBindings: [...agentBindings, ...shellBindings]
      })
    } catch (err) {
      setError(humanizeError(err, t('newWorkspace.failed')))
      setIsSubmitting(false)
    }
  }

  const canLaunch = hasFolder && !isSubmitting
  const extraLayoutsOpen = showMoreLayouts || !COMMON_LAYOUTS.includes(layoutPreset)
  const renderLayoutCard = (preset: WorkspaceLayoutPreset, hidden = false): ReactElement => {
    const meta = { ...PRESET_GRID[preset], label: t('workspace.status.panes', { count: preset }), description: preset === 1 ? t('newWorkspace.oneTerminal') : preset === 2 ? t('newWorkspace.sideBySide') : t('newWorkspace.grid', { rows: PRESET_GRID[preset].rows, cols: PRESET_GRID[preset].cols }) }
    const selected = layoutPreset === preset
    return (
      <button
        key={preset}
        type="button"
        role="radio"
        aria-checked={selected}
        tabIndex={hidden ? -1 : undefined}
        className={`new-workspace-layout-card${selected ? ' selected' : ''}`}
        onClick={() => chooseLayout(preset)}
        data-testid={`wizard-layout-card-${preset}`}
        title={meta.description}
      >
        <LayoutPreview cols={meta.cols} rows={meta.rows} />
        <span className="new-workspace-layout-label">{meta.label}</span>
      </button>
    )
  }

  return (
    <Dialog
      size="lg"
      title={
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <span>{selectedExisting ? t('newWorkspace.openTitle') : t('newWorkspace.createTitle')}</span>
          <InfoHint content={selectedExisting ? t('newWorkspace.openDescription') : t('newWorkspace.createDescription')} />
        </span>
      }
      onClose={closeAndRestoreFocus}
      returnFocusTo={() => {
        const opener = returnFocusTo?.isConnected ? returnFocusTo : returnFocusRef.current
        return opener?.isConnected && opener !== document.body ? opener : document.querySelector<HTMLElement>('[data-testid="btn-new-workspace"]')
      }}
      footer={<>
        <Button variant="secondary" onClick={closeAndRestoreFocus}>{t('github.cancel')}</Button>
        <Button variant="primary" className="new-workspace-launch-btn" onClick={() => void handleLaunch()} disabled={!canLaunch} loading={isSubmitting} data-testid="wizard-launch-btn" title={!hasFolder ? t('newWorkspace.needFolder') : undefined}>
          {selectedExisting ? t('newWorkspace.open') : t('newWorkspace.create')}
        </Button>
      </>}
    >
        <div className="new-workspace-body">
          <section className="new-workspace-section">
            <div className="new-workspace-section-title">
              <span>{t('worktree.create.folder')}</span>
              {folderBasename ? <span className="new-workspace-section-caption">{folderBasename}</span> : null}
            </div>
            <div className={`new-workspace-folder-zone${hasFolder ? ' has-path' : ''}`}>
              <div className="new-workspace-folder-zone-icon" aria-hidden="true">
                {hasFolder ? <Check size={15} /> : <FolderOpen size={15} />}
              </div>
              <input
                type="text"
                className="new-workspace-folder-input"
                placeholder="C:/projects/my-app"
                value={rootPath}
                onChange={(event) => setRootPath(event.currentTarget.value)}
                data-testid="wizard-dir-input"
                spellCheck={false}
                autoCorrect="off"
                autoCapitalize="off"
                autoFocus
                aria-label={t('newWorkspace.path')}
              />
              <Button variant="secondary" size="sm" icon={<FolderOpen size={13} aria-hidden="true" />} onClick={() => void handlePickFolder()} disabled={isPickingFolder}>
                {isPickingFolder ? t('newWorkspace.picking') : t('worktree.create.browse')}
              </Button>
            </div>
          </section>

          {selectedExisting && onOpenExisting ? (
            <section className="new-workspace-section new-workspace-existing" aria-label={t('newWorkspace.existing')}>
              <div className="new-workspace-section-title" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <span>{t('newWorkspace.alreadyOpen')}</span>
                <InfoHint content={t('newWorkspace.alreadyHint', { count: matchingWorkspaces.length })} />
              </div>
              {matchingWorkspaces.length > 1 && <div className="new-workspace-existing-list">
                {matchingWorkspaces.map((workspace, index) => (
                  <button key={workspace.id} type="button" className={`new-workspace-existing-choice${selectedExisting.id === workspace.id ? ' selected' : ''}`}
                    aria-pressed={selectedExisting.id === workspace.id} onClick={() => setSelectedExistingId(workspace.id)}>
                    <span>{workspace.name} #{index + 1}</span>{' '}
                    <span>{t('sidebar.terminals', { count: workspace.panes.filter((pane) => pane.type === 'terminal' && pane.rowIndex >= 0).length })}</span>
                  </button>
                ))}
              </div>}
            </section>
          ) : null}

          {!selectedExisting && <section className="new-workspace-section">
            <div className="new-workspace-section-title">
              <span>{t('workspace.settings.layout')}</span>
              <Button
                variant="ghost"
                size="sm"
                className="new-workspace-more-layouts"
                onClick={() => setShowMoreLayouts((prev) => !prev)}
                aria-expanded={extraLayoutsOpen}
                data-testid="wizard-more-layouts-btn"
              >
                {extraLayoutsOpen ? t('newWorkspace.lessLayouts') : t('newWorkspace.moreLayouts')}
              </Button>
            </div>
            <div className="new-workspace-layout-stack" role="radiogroup" aria-label={t('workspace.settings.layoutPreset')} data-testid="wizard-layout-grid">
              <div className="new-workspace-layout-grid">
                {COMMON_LAYOUTS.map((preset) => renderLayoutCard(preset))}
              </div>
              <div
                className={`new-workspace-layout-disclosure${extraLayoutsOpen ? ' is-open' : ''}`}
                data-open={extraLayoutsOpen ? 'true' : 'false'}
                aria-hidden={!extraLayoutsOpen || undefined}
                inert={!extraLayoutsOpen || undefined}
              >
                <div className="new-workspace-layout-disclosure-inner">
                  <div className="new-workspace-layout-grid is-extra">
                    {EXTRA_LAYOUTS.map((preset) => renderLayoutCard(preset, !extraLayoutsOpen))}
                  </div>
                </div>
              </div>
            </div>
          </section>}

          {!selectedExisting && <section className="new-workspace-section">
            <div className="new-workspace-section-title">
              <span>{t('newWorkspace.agents')}</span>
              <span className="workspace-occupancy" aria-hidden="true">
                {Array.from({ length: layoutPreset }, (_, slot) =>
                  <span key={slot} data-filled={slot < totalSelected} />)}
              </span>
              <span className="new-workspace-fleet-caption" data-testid="wizard-agent-counter">
                <span>{t('newWorkspace.slots', { filled: totalSelected, total: layoutPreset })}</span>
                {remaining > 0 ? (
                  <span> · {t('newWorkspace.defaultShells', { count: remaining })}</span>
                ) : null}
              </span>
            </div>
            <div className="new-workspace-agent-chips" data-testid="wizard-agent-list">
              <AgentChip
                name={shellLabel}
                icon={<Terminal size={12} aria-hidden="true" />}
                count={shellCount}
                totalSelected={totalSelected}
                layoutPreset={layoutPreset}
                onIncrement={() => setShellCount((c) => c + 1)}
                onDecrement={() => setShellCount((c) => Math.max(0, c - 1))}
                testId="wizard-shell-only"
                countTestId="agent-count-shell"
                addLabel={t('newWorkspace.add', { name: shellLabel })}
                removeLabel={t('newWorkspace.removeOne', { name: shellLabel })}
                incLabel={t('newWorkspace.addAnother', { name: shellLabel })}
              />
              {agentProfiles.length === 0 ? (
                <EmptyState compact title={t('newWorkspace.noAgents')} />
              ) : (
                agentProfiles.map((agent) => {
                  const count = agentCounts[agent.agentProfileId] ?? 0
                  return (
                    <AgentChip
                      key={agent.agentProfileId}
                      name={agent.name}
                      icon={<AgentProviderIcon provider={agent.provider} />}
                      count={count}
                      totalSelected={totalSelected}
                      layoutPreset={layoutPreset}
                      onIncrement={() => incrementAgent(agent.agentProfileId)}
                      onDecrement={() => decrementAgent(agent.agentProfileId)}
                      testId={`agent-row-${agent.agentProfileId}`}
                      countTestId={`agent-count-${agent.agentProfileId}`}
                      addLabel={t('newWorkspace.add', { name: agent.name })}
                      removeLabel={t('newWorkspace.removeOne', { name: agent.name })}
                      incLabel={t('newWorkspace.addAnother', { name: agent.name })}
                      decTestId={`agent-dec-${agent.agentProfileId}`}
                      incTestId={`agent-inc-${agent.agentProfileId}`}
                    />
                  )
                })
              )}
            </div>
            {totalSelected > 0 ? (
              <Button variant="link" size="sm" className="new-workspace-clear" onClick={clearAgents}>
                {t('newWorkspace.clear')}
              </Button>
            ) : null}
          </section>}

          {error ? <ErrorState compact title={selectedExisting ? t('newWorkspace.openFailed') : t('newWorkspace.failed')} message={error} /> : null}
        </div>

    </Dialog>
  )
}

function AgentChip({
  name,
  icon,
  count,
  totalSelected,
  layoutPreset,
  onIncrement,
  onDecrement,
  testId,
  countTestId,
  addLabel,
  removeLabel,
  incLabel,
  decTestId,
  incTestId
}: {
  name: string
  icon: ReactElement
  count: number
  totalSelected: number
  layoutPreset: number
  onIncrement: () => void
  onDecrement: () => void
  testId: string
  countTestId: string
  addLabel: string
  removeLabel: string
  incLabel: string
  decTestId?: string
  incTestId?: string
}): ReactElement {
  const selected = count > 0
  const slotsFull = totalSelected >= layoutPreset
  return (
    <div
      className={`new-workspace-agent-chip${selected ? ' selected' : ''}`}
      data-testid={testId}
    >
      <button
        type="button"
        className="new-workspace-agent-chip-body"
        onClick={onIncrement}
        disabled={!selected && slotsFull}
        aria-label={addLabel}
      >
        {icon}
        <span className="new-workspace-agent-chip-name">{name}</span>
      </button>
      <span className="new-workspace-agent-chip-count" aria-live="polite">
        <button
          type="button"
          className="new-workspace-agent-chip-step"
          onClick={onDecrement}
          disabled={count <= 0}
          aria-label={removeLabel}
          data-testid={decTestId}
        >
          <Minus size={12} aria-hidden="true" />
        </button>
        <span data-testid={countTestId}>{count}</span>
        <button
          type="button"
          className="new-workspace-agent-chip-step"
          onClick={onIncrement}
          disabled={slotsFull}
          aria-label={incLabel}
          data-testid={incTestId}
        >
          <Plus size={12} aria-hidden="true" />
        </button>
      </span>
    </div>
  )
}

function LayoutPreview({ rows, cols }: { rows: number; cols: number }): ReactElement {
  const cells: ReactElement[] = []
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      cells.push(<span key={`${r}:${c}`} className="new-workspace-layout-cell" />)
    }
  }
  return (
    <div
      className="new-workspace-layout-preview"
      style={{ gridTemplateColumns: `repeat(${cols}, 1fr)`, gridTemplateRows: `repeat(${rows}, 1fr)` }}
      aria-hidden="true"
    >
      {cells}
    </div>
  )
}
