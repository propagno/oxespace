import type {
  SplitPaneInput,
  UpdateWorkspaceBackgroundStateInput,
  UpdateWorkspaceEditorStateInput,
  UpdateWorkspaceGitHubStateInput,
  UpdateWorkspaceReviewStateInput,
  UpdateWorkspaceSettingsInput,
  UpdateWorkspaceWorktreeStateInput,
  UpdatePaneTypeInput,
  UpdatePaneNameInput,
  TerminalResizeInput,
  TerminalAttachInput,
  TerminalDetachInput,
  TerminalStartInput,
  TerminalStopInput,
  TerminalWriteInput
} from '../../../shared/types/ipc'
import { isWorkspaceColor } from '../../../shared/workspace-color'
import { isWorkspaceAccessLevel, type WorkspaceAccessLevel } from '../../../shared/access-ceiling'
import type { GitCompareMode, GitDiffInput, GitFileAtRefInput, GitFileOriginalInput } from '../../../shared/types/git'
import type { LinearIssueScope, LinearListIssuesInput, LinearWorktreeFromIssueInput } from '../../../shared/types/linear'
import type {
  GitHubCheckoutBranchInput,
  GitHubCommitDetailsInput,
  GitHubCommitInput,
  GitHubConnectRepositoryInput,
  GitHubCreateBranchInput,
  GitHubCreateCheckpointInput,
  GitHubCreatePullRequestInput,
  GitHubCreateReleaseInput,
  GitHubDeleteCheckpointInput,
  GitHubFileInput,
  GitHubPanelTab,
  GitHubPullRequestListInput,
  GitHubRestoreCheckpointInput,
  GitHubWorkflowRunInput,
  GitHubWorkspaceInput
} from '../../../shared/types/github'
import {
  ALL_PROVIDERS,
  type AgentProvider,
  type CreateAgentProfileInput,
  type UpdateAgentProfileInput
} from '../../../shared/types/agent'
import type {
  CreateTaskInput,
  ReorderTasksInput,
  RunTaskInput,
  TaskColumn,
  TaskRunStatus,
  UpdateTaskInput,
  VerifyTaskInput
} from '../../../shared/types/task'
import type { CreateWorkspaceInput, PaneType, WorkspaceDensity, WorkspaceLayout, WorkspaceLayoutPreset, WorkspaceThemeId } from '../../../shared/types/workspace'

const LAYOUTS = new Set<WorkspaceLayout>(['1x1', '1x2', '2x1', '2x2', '2x3', '2x4', '2x5', '2x7', '3x4', '4x4'])
const LAYOUT_PRESETS = new Set<WorkspaceLayoutPreset>([1, 2, 4, 6, 8, 10, 12, 14, 16])
const THEMES = new Set<WorkspaceThemeId>(['midnight', 'nord', 'dracula', 'ocean', 'monokai', 'amber', 'rose-pine', 'gruvbox', 'one-dark', 'synthwave84', 'github-dark'])
const DENSITIES = new Set<WorkspaceDensity>(['default', 'compact', 'comfortable'])
const TASK_COLUMNS = new Set<TaskColumn>(['backlog', 'ready', 'running', 'review', 'done'])
const TASK_STATUSES = new Set<TaskRunStatus>(['idle', 'running', 'verifying', 'passed', 'failed'])
const PANE_TYPES = new Set<PaneType>(['terminal', 'tasks', 'editor', 'review'])
const GITHUB_TABS = new Set<GitHubPanelTab>(['status', 'checkpoints', 'repos', 'branches', 'prs', 'commits', 'releases', 'actions', 'settings'])
const PR_STATES = new Set<GitHubPullRequestListInput['state']>(['open', 'closed', 'all'])
const AGENT_PROVIDERS = new Set<AgentProvider>(ALL_PROVIDERS)

export function parseWorkspaceCreateInput(value: unknown): CreateWorkspaceInput {
  const input = expectRecord(value, 'workspace:create input')
  const rootPath = expectNonEmptyString(input.rootPath, 'rootPath')
  const layout = input.layout === undefined ? undefined : expectLayout(input.layout)
  const layoutPreset = input.layoutPreset === undefined ? undefined : expectLayoutPreset(input.layoutPreset)
  const defaultShellProfileId =
    input.defaultShellProfileId === undefined ? undefined : expectNonEmptyString(input.defaultShellProfileId, 'defaultShellProfileId')
  const name = input.name === undefined ? undefined : expectNonEmptyString(input.name, 'name')

  const agentBindings = Array.isArray(input.agentBindings)
    ? (input.agentBindings as unknown[]).flatMap((b) => {
        if (typeof b !== 'object' || b === null) return []
        const binding = b as Record<string, unknown>
        if (typeof binding.paneIndex !== 'number') return []
        const agentProfileId = typeof binding.agentProfileId === 'string' && binding.agentProfileId
          ? binding.agentProfileId
          : undefined
        const agentName = typeof binding.agentName === 'string' && binding.agentName
          ? binding.agentName
          : undefined
        const hasAgent = Boolean(agentProfileId && agentName)
        const shellProfileId = typeof binding.shellProfileId === 'string' && binding.shellProfileId
          ? binding.shellProfileId
          : undefined
        if (!hasAgent && !shellProfileId) return []
        return [{
          paneIndex: binding.paneIndex,
          agentProfileId: hasAgent ? agentProfileId : undefined,
          agentName: hasAgent ? agentName : undefined,
          shellProfileId
        }]
      })
    : undefined

  return {
    rootPath,
    layout,
    layoutPreset,
    defaultShellProfileId,
    name,
    themeId: input.themeId === undefined ? undefined : expectTheme(input.themeId),
    uiDensity: input.uiDensity === undefined ? undefined : expectDensity(input.uiDensity),
    autoStart: input.autoStart === true,
    agentBindings
  }
}

export function parseId(value: unknown, label = 'id'): string {
  return expectNonEmptyString(value, label)
}

/** Text as sent (not trimmed): a string of at most `max` characters, without NUL. */
export function parseText(value: unknown, label: string, max: number): string {
  const text = expectString(value, label)
  if (text.length > max || text.includes('\0')) throw new Error(`${label} is too long or malformed`)
  return text
}

/** An id or key with a length limit. */
export function parseBoundedId(value: unknown, label: string, max = 512): string {
  return expectNonEmptyString(parseText(value, label, max), label)
}

export function parseTerminalStartInput(value: unknown): TerminalStartInput {
  const input = expectRecord(value, 'terminal:start input')
  return {
    paneId: expectNonEmptyString(input.paneId, 'paneId'),
    workspaceId: expectNonEmptyString(input.workspaceId, 'workspaceId'),
    agentCommand: input.agentCommand === undefined ? undefined : expectNonEmptyString(input.agentCommand, 'agentCommand'),
    agentArgs: Array.isArray(input.agentArgs) ? (input.agentArgs as unknown[]).filter((a): a is string => typeof a === 'string') : undefined,
    initialPrompt: input.initialPrompt === undefined ? undefined : expectNonEmptyString(input.initialPrompt, 'initialPrompt'),
    resumeAgent: input.resumeAgent === true ? true : undefined,
    cols: parseOptionalDimension(input.cols),
    rows: parseOptionalDimension(input.rows)
  }
}

/** Geometry is advisory: a bad value falls back to the default, never throws. */
function parseOptionalDimension(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 1) return undefined
  return Math.floor(value)
}

export function parseTerminalAttachInput(value: unknown): TerminalAttachInput {
  const input = expectRecord(value, 'terminal:attach input')
  const sinceSeq = input.sinceSeq
  return {
    paneId: expectNonEmptyString(input.paneId, 'paneId'),
    sinceSeq: typeof sinceSeq === 'number' && Number.isFinite(sinceSeq) && sinceSeq >= 0 ? sinceSeq : undefined
  }
}

export function parseTerminalWriteInput(value: unknown): TerminalWriteInput {
  const input = expectRecord(value, 'terminal:write input')
  if (input.pasteTarget !== undefined) {
    const target = expectRecord(input.pasteTarget, 'pasteTarget')
    const data = expectString(input.data, 'data')
    if (data.length > 65548 || !data.startsWith('\x1b[200~') || !data.endsWith('\x1b[201~') ||
      data.length <= 12 || /[\p{Cc}]/u.test(data.slice(6, -6).replace(/[\n\t]/g, ''))) {
      throw Error('Invalid terminal paste')
    }
    return { paneId: expectNonEmptyString(input.paneId, 'paneId'), data, pasteTarget: {
      workspaceId: expectNonEmptyString(target.workspaceId, 'workspaceId'),
      sessionId: expectNonEmptyString(target.sessionId, 'sessionId')
    } }
  }
  return {
    paneId: expectNonEmptyString(input.paneId, 'paneId'),
    data: expectString(input.data, 'data')
  }
}

export function parseTerminalResizeInput(value: unknown): TerminalResizeInput {
  const input = expectRecord(value, 'terminal:resize input')
  return {
    paneId: expectNonEmptyString(input.paneId, 'paneId'),
    cols: expectPositiveInteger(input.cols, 'cols'),
    rows: expectPositiveInteger(input.rows, 'rows')
  }
}

export function parseTerminalStopInput(value: unknown): TerminalStopInput {
  const input = expectRecord(value, 'terminal stop input')
  return {
    paneId: expectNonEmptyString(input.paneId, 'paneId')
  }
}

/** terminal:detach · `parked` is true or absent (OXE-411). */
export function parseTerminalDetachInput(value: unknown): TerminalDetachInput {
  const input = expectRecord(value, 'terminal:detach input')
  return { paneId: expectNonEmptyString(input.paneId, 'paneId'), ...(input.parked === true ? { parked: true } : {}) }
}

/** terminal:ack · flow-control character count acknowledgement from renderer xterm (OXE-483). */
export function parseTerminalAckInput(paneId: unknown, chars: unknown): { paneId: string; chars: number } {
  return {
    paneId: expectNonEmptyString(paneId, 'paneId'),
    chars: expectPositiveInteger(chars, 'chars')
  }
}

/** terminal:restart · `resume` is absent or the literal `false` (start fresh); anything else is refused. */
export function parseTerminalRestartInput(value: unknown): TerminalStopInput {
  const input = expectRecord(value, 'terminal:restart input')
  const paneId = expectNonEmptyString(input.paneId, 'paneId')
  if (input.resume === undefined) return { paneId }
  if (input.resume !== false) throw new Error('resume must be false when given')
  return { paneId, resume: false }
}

export function parseSplitPaneInput(value: unknown): SplitPaneInput {
  const input = expectRecord(value, 'workspace:split-pane input')
  return {
    paneId: expectNonEmptyString(input.paneId, 'paneId'),
    direction: expectDirection(input.direction)
  }
}

export function parseUpdatePaneTypeInput(value: unknown): UpdatePaneTypeInput {
  const input = expectRecord(value, 'workspace:update-pane-type input')
  return {
    paneId: expectNonEmptyString(input.paneId, 'paneId'),
    type: expectPaneType(input.type)
  }
}

export function parseUpdatePaneNameInput(value: unknown): UpdatePaneNameInput {
  const input = expectRecord(value, 'workspace:update-pane-name input')
  return {
    paneId: expectNonEmptyString(input.paneId, 'paneId'),
    displayName: input.displayName === null || input.displayName === undefined
      ? null
      : expectNonEmptyString(input.displayName, 'displayName')
  }
}

export function parseSetPaneAgentInput(value: unknown): { paneId: string; agentProfileId: string | null; preserveSession: boolean } {
  const input = expectRecord(value, 'workspace:set-pane-agent input')
  return {
    paneId: expectNonEmptyString(input.paneId, 'paneId'),
    agentProfileId: input.agentProfileId === null || input.agentProfileId === undefined
      ? null
      : expectNonEmptyString(input.agentProfileId, 'agentProfileId'),
    preserveSession: input.preserveSession === undefined ? false : expectBoolean(input.preserveSession, 'preserveSession')
  }
}

export function parseSetPaneRootPathInput(value: unknown): { paneId: string; rootPath: string | null } {
  const input = expectRecord(value, 'workspace:set-pane-root-path input')
  return {
    paneId: expectNonEmptyString(input.paneId, 'paneId'),
    rootPath: input.rootPath === null || input.rootPath === undefined
      ? null
      : expectNonEmptyString(input.rootPath, 'rootPath')
  }
}

export function parseUpdateWorkspaceEditorStateInput(value: unknown): UpdateWorkspaceEditorStateInput {
  const input = expectRecord(value, 'workspace:update-editor-state input')
  return {
    workspaceId: expectNonEmptyString(input.workspaceId, 'workspaceId'),
    editorVisible: input.editorVisible === undefined ? undefined : expectBoolean(input.editorVisible, 'editorVisible'),
    editorExpanded: input.editorExpanded === undefined ? undefined : expectBoolean(input.editorExpanded, 'editorExpanded'),
    editorWidthPercent: input.editorWidthPercent === undefined ? undefined : expectEditorWidth(input.editorWidthPercent)
  }
}


export function parseUpdateWorkspaceReviewStateInput(value: unknown): UpdateWorkspaceReviewStateInput {
  const input = expectRecord(value, 'workspace:update-review-state input')
  return {
    workspaceId: expectNonEmptyString(input.workspaceId, 'workspaceId'),
    reviewPanelVisible: input.reviewPanelVisible === undefined ? undefined : expectBoolean(input.reviewPanelVisible, 'reviewPanelVisible'),
    reviewPanelExpanded: input.reviewPanelExpanded === undefined ? undefined : expectBoolean(input.reviewPanelExpanded, 'reviewPanelExpanded'),
    reviewPanelWidthPercent: input.reviewPanelWidthPercent === undefined ? undefined : expectPanelWidth(input.reviewPanelWidthPercent)
  }
}

export function parseUpdateWorkspaceGitHubStateInput(value: unknown): UpdateWorkspaceGitHubStateInput {
  const input = expectRecord(value, 'workspace:update-github-state input')
  return {
    workspaceId: expectNonEmptyString(input.workspaceId, 'workspaceId'),
    githubPanelVisible: input.githubPanelVisible === undefined ? undefined : expectBoolean(input.githubPanelVisible, 'githubPanelVisible'),
    githubPanelExpanded: input.githubPanelExpanded === undefined ? undefined : expectBoolean(input.githubPanelExpanded, 'githubPanelExpanded'),
    githubPanelWidthPercent: input.githubPanelWidthPercent === undefined ? undefined : expectPanelWidth(input.githubPanelWidthPercent),
    githubActiveTab: input.githubActiveTab === undefined ? undefined : expectGitHubTab(input.githubActiveTab)
  }
}

export function parseUpdateWorkspaceBackgroundStateInput(value: unknown): UpdateWorkspaceBackgroundStateInput {
  const input = expectRecord(value, 'workspace:update-background-state input')
  return {
    workspaceId: expectNonEmptyString(input.workspaceId, 'workspaceId'),
    backgroundPanelVisible: input.backgroundPanelVisible === undefined ? undefined : expectBoolean(input.backgroundPanelVisible, 'backgroundPanelVisible'),
    backgroundPanelExpanded: input.backgroundPanelExpanded === undefined ? undefined : expectBoolean(input.backgroundPanelExpanded, 'backgroundPanelExpanded'),
    backgroundPanelWidthPercent: input.backgroundPanelWidthPercent === undefined ? undefined : expectPanelWidth(input.backgroundPanelWidthPercent)
  }
}

export function parseUpdateWorkspaceWorktreeStateInput(value: unknown): UpdateWorkspaceWorktreeStateInput {
  const input = expectRecord(value, 'workspace:update-worktree-state input')
  return {
    workspaceId: expectNonEmptyString(input.workspaceId, 'workspaceId'),
    worktreePanelVisible: input.worktreePanelVisible === undefined ? undefined : expectBoolean(input.worktreePanelVisible, 'worktreePanelVisible'),
    worktreePanelExpanded: input.worktreePanelExpanded === undefined ? undefined : expectBoolean(input.worktreePanelExpanded, 'worktreePanelExpanded'),
    worktreePanelWidthPercent: input.worktreePanelWidthPercent === undefined ? undefined : expectPanelWidth(input.worktreePanelWidthPercent)
  }
}

export function parseUpdateWorkspaceSettingsInput(value: unknown): UpdateWorkspaceSettingsInput {
  const input = expectRecord(value, 'workspace:update-settings input')
  return {
    workspaceId: expectNonEmptyString(input.workspaceId, 'workspaceId'),
    name: input.name === undefined ? undefined : expectNonEmptyString(input.name, 'name'),
    themeId: input.themeId === undefined ? undefined : expectTheme(input.themeId),
    uiDensity: input.uiDensity === undefined ? undefined : expectDensity(input.uiDensity),
    defaultShellProfileId: input.defaultShellProfileId === undefined ? undefined : expectNonEmptyString(input.defaultShellProfileId, 'defaultShellProfileId'),
    layoutPreset: input.layoutPreset === undefined ? undefined : expectLayoutPreset(input.layoutPreset),
    applyShellToIdlePanes: input.applyShellToIdlePanes === undefined ? undefined : expectBoolean(input.applyShellToIdlePanes, 'applyShellToIdlePanes'),
    color: input.color === undefined ? undefined : expectWorkspaceColor(input.color),
    accessCeiling: input.accessCeiling === undefined ? undefined : expectWorkspaceAccessCeiling(input.accessCeiling)
  }
}

/** A workspace access ceiling caps effective agent access as min(workspaceCeiling, sessionAccess). */
function expectWorkspaceAccessCeiling(value: unknown): WorkspaceAccessLevel {
  if (!isWorkspaceAccessLevel(value)) {
    throw new Error("accessCeiling must be 'read-only', 'workspace-write', or 'full-access'")
  }
  return value
}

/** A workspace color is a slot 1–8 (shared/workspace-color.ts) or null to clear it. */
function expectWorkspaceColor(value: unknown): number | null {
  if (value === null) return null
  if (!isWorkspaceColor(value)) {
    throw new Error('color must be an integer from 1 to 8, or null')
  }
  return value
}

export function parseTaskCreateInput(value: unknown): CreateTaskInput {
  const input = expectRecord(value, 'tasks:create input')
  return {
    workspaceId: expectNonEmptyString(input.workspaceId, 'workspaceId'),
    title: expectNonEmptyString(input.title, 'title'),
    description: input.description === undefined ? undefined : expectString(input.description, 'description'),
    context: input.context === undefined ? undefined : expectString(input.context, 'context'),
    acceptanceCriteria: input.acceptanceCriteria === undefined ? undefined : expectString(input.acceptanceCriteria, 'acceptanceCriteria'),
    verifyCommand: input.verifyCommand === undefined ? undefined : expectString(input.verifyCommand, 'verifyCommand'),
    allowedFiles: input.allowedFiles === undefined ? undefined : expectStringArray(input.allowedFiles, 'allowedFiles'),
    column: input.column === undefined ? undefined : expectTaskColumn(input.column)
  }
}

export function parseTaskUpdateInput(value: unknown): UpdateTaskInput {
  const input = expectRecord(value, 'tasks:update input')
  return {
    title: input.title === undefined ? undefined : expectNonEmptyString(input.title, 'title'),
    description: input.description === undefined ? undefined : expectString(input.description, 'description'),
    context: input.context === undefined ? undefined : expectString(input.context, 'context'),
    acceptanceCriteria: input.acceptanceCriteria === undefined ? undefined : expectString(input.acceptanceCriteria, 'acceptanceCriteria'),
    verifyCommand: input.verifyCommand === undefined ? undefined : expectString(input.verifyCommand, 'verifyCommand'),
    allowedFiles: input.allowedFiles === undefined ? undefined : expectStringArray(input.allowedFiles, 'allowedFiles'),
    column: input.column === undefined ? undefined : expectTaskColumn(input.column),
    runStatus: input.runStatus === undefined ? undefined : expectTaskStatus(input.runStatus)
  }
}

export function parseTaskReorderInput(value: unknown): ReorderTasksInput {
  const input = expectRecord(value, 'tasks:reorder input')
  return {
    workspaceId: expectNonEmptyString(input.workspaceId, 'workspaceId'),
    column: expectTaskColumn(input.column),
    orderedIds: expectStringArray(input.orderedIds, 'orderedIds')
  }
}

export function parseTaskRunInput(value: unknown): RunTaskInput {
  const input = expectRecord(value, 'tasks:run input')
  return {
    taskId: expectNonEmptyString(input.taskId, 'taskId'),
    agentProfileId: input.agentProfileId === undefined ? undefined : expectNonEmptyString(input.agentProfileId, 'agentProfileId'),
    paneId: input.paneId === undefined ? undefined : expectNonEmptyString(input.paneId, 'paneId')
  }
}

export function parseTaskVerifyInput(value: unknown): VerifyTaskInput {
  const input = expectRecord(value, 'tasks:verify input')
  return {
    taskId: expectNonEmptyString(input.taskId, 'taskId')
  }
}

export function parseFileSystemListTreeInput(value: unknown) {
  const input = expectRecord(value, 'fs:list-tree input')
  return {
    workspaceId: expectNonEmptyString(input.workspaceId, 'workspaceId'),
    rootPath: expectNonEmptyString(input.rootPath, 'rootPath'),
    relativePath: input.relativePath === undefined ? undefined : expectString(input.relativePath, 'relativePath')
  }
}

export function parseFileSystemReadFileInput(value: unknown) {
  const input = expectRecord(value, 'fs:read-file input')
  return {
    workspaceId: expectNonEmptyString(input.workspaceId, 'workspaceId'),
    rootPath: expectNonEmptyString(input.rootPath, 'rootPath'),
    relativePath: expectString(input.relativePath, 'relativePath')
  }
}

export function parseFileSystemWatchFileInput(value: unknown) {
  const input = expectRecord(value, 'fs:watch-file input')
  return {
    workspaceId: expectNonEmptyString(input.workspaceId, 'workspaceId'),
    rootPath: expectNonEmptyString(input.rootPath, 'rootPath'),
    relativePath: expectString(input.relativePath, 'relativePath')
  }
}

export function parseFileSystemUnwatchFileInput(value: unknown) {
  const input = expectRecord(value, 'fs:unwatch-file input')
  return {
    watchId: expectNonEmptyString(input.watchId, 'watchId')
  }
}

export function parseCreateAgentProfileInput(value: unknown): CreateAgentProfileInput {
  const input = expectRecord(value, 'agent:create input')
  return {
    name: expectNonEmptyString(input.name, 'name'),
    provider: expectAgentProvider(input.provider),
    command: expectString(input.command, 'command'),
    commandTemplate: expectString(input.commandTemplate, 'commandTemplate'),
    model: input.model === undefined ? undefined : expectString(input.model, 'model'),
    role: input.role === undefined ? undefined : expectString(input.role, 'role'),
    systemPrompt: input.systemPrompt === undefined ? undefined : expectString(input.systemPrompt, 'systemPrompt'),
    parentProvider: input.parentProvider === undefined ? undefined : expectAgentProvider(input.parentProvider)
  }
}

export function parseUpdateAgentProfileInput(value: unknown): UpdateAgentProfileInput {
  const input = expectRecord(value, 'agent:update input')
  return {
    name: input.name === undefined ? undefined : expectNonEmptyString(input.name, 'name'),
    command: input.command === undefined ? undefined : expectString(input.command, 'command'),
    commandTemplate: input.commandTemplate === undefined ? undefined : expectString(input.commandTemplate, 'commandTemplate'),
    model: input.model === undefined ? undefined : input.model === null ? undefined : expectString(input.model, 'model'),
    role: input.role === undefined ? undefined : input.role === null ? undefined : expectString(input.role, 'role'),
    systemPrompt: input.systemPrompt === undefined ? undefined : input.systemPrompt === null ? undefined : expectString(input.systemPrompt, 'systemPrompt'),
    parentProvider: input.parentProvider === undefined ? undefined : input.parentProvider === null ? undefined : expectAgentProvider(input.parentProvider)
  }
}

export function parseGitDiffInput(value: unknown): GitDiffInput {
  const input = expectRecord(value, 'git:get-diff input')
  return {
    workspaceId: expectNonEmptyString(input.workspaceId, 'workspaceId'),
    rootPath: expectNonEmptyString(input.rootPath, 'rootPath'),
    base: expectGitRef(input.base, 'base'),
    includeUncommitted: typeof input.includeUncommitted === 'boolean' ? input.includeUncommitted : true,
    ...(input.head === undefined || input.head === null ? {} : { head: expectGitRef(input.head, 'head') }),
    ...(input.mode === undefined || input.mode === null ? {} : { mode: expectCompareMode(input.mode) })
  }
}

function expectCompareMode(value: unknown): GitCompareMode {
  if (value !== 'merge-base' && value !== 'direct' && value !== 'staged') throw new Error('mode must be "merge-base", "direct" or "staged"')
  return value
}

export function parseGitFileAtRefInput(value: unknown): GitFileAtRefInput {
  const input = expectRecord(value, 'git:file-at-ref input')
  return {
    workspaceId: expectNonEmptyString(input.workspaceId, 'workspaceId'),
    rootPath: expectNonEmptyString(input.rootPath, 'rootPath'),
    ref: expectGitRef(input.ref, 'ref'),
    path: expectRepoRelativePath(input.path, 'path')
  }
}

/** A repository-relative path: no traversal, no absolute roots, no NUL. */
function expectRepoRelativePath(value: unknown, label: string): string {
  const text = expectNonEmptyString(value, label)
  if (text.includes('\0') || /^([a-zA-Z]:)?[\\/]/.test(text) || text.split(/[\\/]/).includes('..')) {
    throw new Error(`${label} must be a path inside the repository`)
  }
  return text
}

export function parseGitFileOriginalInput(value: unknown): GitFileOriginalInput {
  const input = expectRecord(value, 'git:file-original input')
  const base = parseGitDiffInput(input)
  if (input.side !== undefined && input.side !== null && input.side !== 'index') throw new Error('side must be "index"')
  return { ...base, path: expectRepoRelativePath(input.path, 'path'), oldPath: input.oldPath === undefined ? undefined : expectRepoRelativePath(input.oldPath, 'oldPath'), ...(input.side === 'index' ? { side: 'index' as const } : {}) }
}

export function parseGitBranchInput(value: unknown): { workspaceId: string; rootPath: string } {
  const input = expectRecord(value, 'git:get-branch input')
  return {
    workspaceId: expectNonEmptyString(input.workspaceId, 'workspaceId'),
    rootPath: expectNonEmptyString(input.rootPath, 'rootPath')
  }
}

export function parseSearchInput(value: unknown): import('../../../shared/types/search').SearchInput {
  const input = expectRecord(value, 'search:run input')
  return {
    workspaceId: expectNonEmptyString(input.workspaceId, 'workspaceId'),
    rootPath: expectNonEmptyString(input.rootPath, 'rootPath'),
    query: expectString(input.query, 'query'),
    isRegex: input.isRegex === undefined ? undefined : expectBoolean(input.isRegex, 'isRegex'),
    caseSensitive: input.caseSensitive === undefined ? undefined : expectBoolean(input.caseSensitive, 'caseSensitive'),
    includeIgnored: input.includeIgnored === undefined ? undefined : expectBoolean(input.includeIgnored, 'includeIgnored'),
    globs: input.globs === undefined ? undefined : expectStringArray(input.globs, 'globs'),
    contextLines: input.contextLines === undefined ? undefined : expectPositiveIntegerOrZero(input.contextLines, 'contextLines')
  }
}

export function parseSearchFilesInput(value: unknown): import('../../../shared/types/search').SearchFilesInput {
  const input = expectRecord(value, 'search:list-files input')
  return {
    workspaceId: expectNonEmptyString(input.workspaceId, 'workspaceId'),
    rootPath: expectNonEmptyString(input.rootPath, 'rootPath')
  }
}

// Subset of git's check-ref-format rules — accepts the characters legal in branch
// names, tags, SHAs, and short refspecs we actually surface (HEAD~3, origin/main, v1.2.3).
// Rejects shell metacharacters that would be dangerous if a future caller forgets
// `shell:false`.
const GIT_REF_PATTERN = /^[A-Za-z0-9_./@~^{}-]+$/

function expectGitRef(value: unknown, label: string): string {
  const text = expectNonEmptyString(value, label)
  if (!GIT_REF_PATTERN.test(text) || text.includes('..') || text.startsWith('-')) {
    throw new Error(`${label} must be a valid git ref (alphanumerics, ._/@~^{}-)`)
  }
  return text
}

export function parseGitHubWorkspaceInput(value: unknown): GitHubWorkspaceInput {
  const input = expectRecord(value, 'github workspace input')
  return expectGitHubWorkspace(input)
}

export function parseGitHubCommitInput(value: unknown): GitHubCommitInput {
  const input = expectRecord(value, 'github commit input')
  return {
    ...expectGitHubWorkspace(input),
    message: expectNonEmptyString(input.message, 'message')
  }
}

export function parseGitHubFileInput(value: unknown): GitHubFileInput {
  const input = expectRecord(value, 'github file input')
  const path = expectNonEmptyString(input.path, 'path').replace(/\\/g, '/')
  if (path.startsWith('/') || /^[A-Za-z]:\//.test(path) || path.split('/').includes('..') || path.includes('\0')) {
    throw new Error('path must stay inside the workspace')
  }
  return { ...expectGitHubWorkspace(input), path }
}

export function parseGitHubCommitDetailsInput(value: unknown): GitHubCommitDetailsInput {
  const input = expectRecord(value, 'github commit details input')
  return {
    ...expectGitHubWorkspace(input),
    oid: expectNonEmptyString(input.oid, 'oid')
  }
}

export function parseGitHubCreateBranchInput(value: unknown): GitHubCreateBranchInput {
  const input = expectRecord(value, 'github create branch input')
  return {
    ...expectGitHubWorkspace(input),
    name: expectNonEmptyString(input.name, 'name'),
    checkout: input.checkout === undefined ? undefined : expectBoolean(input.checkout, 'checkout')
  }
}

export function parseGitHubCheckoutBranchInput(value: unknown): GitHubCheckoutBranchInput {
  const input = expectRecord(value, 'github checkout branch input')
  return {
    ...expectGitHubWorkspace(input),
    name: expectNonEmptyString(input.name, 'name'),
    force: input.force === undefined ? undefined : expectBoolean(input.force, 'force')
  }
}

export function parseGitHubPullRequestListInput(value: unknown): GitHubPullRequestListInput {
  const input = expectRecord(value, 'github list pull requests input')
  const state = input.state === undefined ? 'open' : expectPullRequestState(input.state)
  return {
    ...expectGitHubWorkspace(input),
    state
  }
}

export function parseGitHubPrAutoMergeInput(value: unknown): import('../../../shared/types/github').GitHubPrAutoMergeInput {
  const input = expectRecord(value, 'github pull request auto-merge input')
  const number = input.number
  if (typeof number !== 'number' || !Number.isInteger(number) || number <= 0) throw new Error('Invalid pull request number.')
  if (typeof input.enable !== 'boolean') throw new Error('Invalid auto-merge flag.')
  return { ...expectGitHubWorkspace(input), number, enable: input.enable }
}

export function parseGitHubCreatePullRequestInput(value: unknown): GitHubCreatePullRequestInput {
  const input = expectRecord(value, 'github create pull request input')
  return {
    ...expectGitHubWorkspace(input),
    title: expectNonEmptyString(input.title, 'title'),
    body: input.body === undefined ? '' : expectString(input.body, 'body'),
    base: input.base === undefined ? undefined : expectNonEmptyString(input.base, 'base'),
    head: input.head === undefined ? undefined : expectNonEmptyString(input.head, 'head'),
    draft: input.draft === undefined ? undefined : expectBoolean(input.draft, 'draft')
  }
}

export function parseGitHubCreateReleaseInput(value: unknown): GitHubCreateReleaseInput {
  const input = expectRecord(value, 'github create release input')
  return {
    ...expectGitHubWorkspace(input),
    tagName: expectNonEmptyString(input.tagName, 'tagName'),
    title: input.title === undefined ? undefined : expectNonEmptyString(input.title, 'title'),
    notes: input.notes === undefined ? undefined : expectString(input.notes, 'notes'),
    generateNotes: input.generateNotes === undefined ? undefined : expectBoolean(input.generateNotes, 'generateNotes'),
    prerelease: input.prerelease === undefined ? undefined : expectBoolean(input.prerelease, 'prerelease'),
    draft: input.draft === undefined ? undefined : expectBoolean(input.draft, 'draft')
  }
}

export function parseGitHubWorkflowRunInput(value: unknown): GitHubWorkflowRunInput {
  const input = expectRecord(value, 'github run workflow input')
  return {
    ...expectGitHubWorkspace(input),
    workflowId: expectNonEmptyString(input.workflowId, 'workflowId'),
    ref: input.ref === undefined ? undefined : expectNonEmptyString(input.ref, 'ref'),
    fields: input.fields === undefined ? undefined : expectStringRecord(input.fields, 'fields')
  }
}

export function parseGitHubCreateCheckpointInput(value: unknown): GitHubCreateCheckpointInput {
  const input = expectRecord(value, 'github create checkpoint input')
  return {
    ...expectGitHubWorkspace(input),
    name: expectNonEmptyString(input.name, 'name'),
    description: input.description === undefined ? undefined : expectString(input.description, 'description')
  }
}

export function parseGitHubRestoreCheckpointInput(value: unknown): GitHubRestoreCheckpointInput {
  const input = expectRecord(value, 'github restore checkpoint input')
  return {
    ...expectGitHubWorkspace(input),
    checkpointId: expectNonEmptyString(input.checkpointId, 'checkpointId')
  }
}

export function parseGitHubDeleteCheckpointInput(value: unknown): GitHubDeleteCheckpointInput {
  const input = expectRecord(value, 'github delete checkpoint input')
  return {
    checkpointId: expectNonEmptyString(input.checkpointId, 'checkpointId')
  }
}

export function parseGitHubConnectRepositoryInput(value: unknown): GitHubConnectRepositoryInput {
  const input = expectRecord(value, 'github connect repository input')
  return {
    ...expectGitHubWorkspace(input),
    fullName: expectNonEmptyString(input.fullName, 'fullName'),
    url: input.url === undefined || input.url === null ? null : expectNonEmptyString(input.url, 'url')
  }
}

export function expectRecord(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${label} must be an object`)
  }
  return value as Record<string, unknown>
}

function expectDirection(value: unknown): 'vertical' | 'horizontal' {
  if (value !== 'vertical' && value !== 'horizontal') {
    throw new Error('direction must be "vertical" or "horizontal"')
  }
  return value
}

function expectLayout(value: unknown): WorkspaceLayout {
  if (typeof value !== 'string' || !LAYOUTS.has(value as WorkspaceLayout)) {
    throw new Error('layout must be a supported workspace grid')
  }
  return value as WorkspaceLayout
}

function expectLayoutPreset(value: unknown): WorkspaceLayoutPreset {
  if (!Number.isInteger(value) || !LAYOUT_PRESETS.has(Number(value) as WorkspaceLayoutPreset)) {
    throw new Error('layoutPreset must be one of 1, 2, 4, 6, 8, 10, 12, 14, 16')
  }
  return Number(value) as WorkspaceLayoutPreset
}

function expectTheme(value: unknown): WorkspaceThemeId {
  if (typeof value !== 'string' || !THEMES.has(value as WorkspaceThemeId)) {
    throw new Error('themeId must be one of midnight, nord, dracula, ocean, monokai, amber')
  }
  return value as WorkspaceThemeId
}

function expectDensity(value: unknown): WorkspaceDensity {
  if (typeof value !== 'string' || !DENSITIES.has(value as WorkspaceDensity)) {
    throw new Error('uiDensity must be default, compact or comfortable')
  }
  return value as WorkspaceDensity
}

function expectTaskColumn(value: unknown): TaskColumn {
  if (typeof value !== 'string' || !TASK_COLUMNS.has(value as TaskColumn)) {
    throw new Error('column must be one of backlog, ready, running, review, done')
  }
  return value as TaskColumn
}

function expectTaskStatus(value: unknown): TaskRunStatus {
  if (typeof value !== 'string' || !TASK_STATUSES.has(value as TaskRunStatus)) {
    throw new Error('runStatus must be one of idle, running, verifying, passed, failed')
  }
  return value as TaskRunStatus
}

function expectPaneType(value: unknown): PaneType {
  if (typeof value !== 'string' || !PANE_TYPES.has(value as PaneType)) {
    throw new Error('type must be one of terminal, tasks, editor, review')
  }
  return value as PaneType
}

function expectGitHubTab(value: unknown): GitHubPanelTab {
  if (typeof value !== 'string' || !GITHUB_TABS.has(value as GitHubPanelTab)) {
    throw new Error('githubActiveTab must be a supported GitHub panel tab')
  }
  return value as GitHubPanelTab
}

function expectPullRequestState(value: unknown): GitHubPullRequestListInput['state'] {
  if (typeof value !== 'string' || !PR_STATES.has(value as GitHubPullRequestListInput['state'])) {
    throw new Error('state must be open, closed or all')
  }
  return value as GitHubPullRequestListInput['state']
}

function expectGitHubWorkspace(input: Record<string, unknown>): GitHubWorkspaceInput {
  return {
    workspaceId: expectNonEmptyString(input.workspaceId, 'workspaceId'),
    rootPath: expectNonEmptyString(input.rootPath, 'rootPath')
  }
}

function expectStringRecord(value: unknown, label: string): Record<string, string> {
  const input = expectRecord(value, label)
  const result: Record<string, string> = {}
  for (const [key, item] of Object.entries(input)) {
    result[key] = expectString(item, `${label}.${key}`)
  }
  return result
}

function expectAgentProvider(value: unknown): AgentProvider {
  if (typeof value !== 'string' || !AGENT_PROVIDERS.has(value as AgentProvider)) {
    throw new Error('provider must be one of ' + ALL_PROVIDERS.join(', '))
  }
  return value as AgentProvider
}

function expectNonEmptyString(value: unknown, label: string): string {
  const text = expectString(value, label).trim()
  if (text.length === 0) {
    throw new Error(`${label} must not be empty`)
  }
  return text
}

function expectString(value: unknown, label: string): string {
  if (typeof value !== 'string') {
    throw new Error(`${label} must be a string`)
  }
  return value
}

function expectStringArray(value: unknown, label: string): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new Error(`${label} must be an array of strings`)
  }
  return value
}

export function expectBoolean(value: unknown, label: string): boolean {
  if (typeof value !== 'boolean') {
    throw new Error(`${label} must be a boolean`)
  }
  return value
}

function expectEditorWidth(value: unknown): number {
  if (!Number.isFinite(value) || Number(value) < 0 || Number(value) > 100) {
    throw new Error('editorWidthPercent must be between 0 and 100')
  }
  return Number(value)
}

function expectPanelWidth(value: unknown): number {
  if (!Number.isFinite(value) || Number(value) < 0 || Number(value) > 100) {
    throw new Error('panel width must be between 0 and 100')
  }
  return Number(value)
}

export function expectPositiveInteger(value: unknown, label: string): number {
  if (!Number.isInteger(value) || Number(value) <= 0) {
    throw new Error(`${label} must be a positive integer`)
  }
  return Number(value)
}

function expectPositiveIntegerOrZero(value: unknown, label: string): number {
  if (!Number.isInteger(value) || Number(value) < 0) {
    throw new Error(`${label} must be a non-negative integer`)
  }
  return Number(value)
}

export function parseGitHubCreateWorktreeInput(value: unknown): import('../../../shared/types/github').GitHubCreateWorktreeInput {
  const input = expectRecord(value, 'github:create-worktree input')
  return {
    rootPath: expectNonEmptyString(input.rootPath, 'rootPath'),
    branch: expectNonEmptyString(input.branch, 'branch'),
    path: expectNonEmptyString(input.path, 'path'),
    createBranch: input.createBranch === true,
    baseRef: input.baseRef === undefined || input.baseRef === null ? undefined : expectNonEmptyString(input.baseRef, 'baseRef'),
    fetchBase: input.fetchBase === true
  }
}

export function parseGitHubWorktreePathInput(value: unknown): import('../../../shared/types/github').GitHubWorktreePathInput {
  const input = expectRecord(value, 'github:worktree path input')
  return {
    rootPath: expectNonEmptyString(input.rootPath, 'rootPath'),
    path: expectNonEmptyString(input.path, 'path')
  }
}

function expectStringList(value: unknown, name: string): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.some((v) => typeof v !== 'string')) throw new Error(`${name} must be a string array`)
  return value as string[]
}

function parseCleanupContext(value: unknown): import('../../../shared/types/worktree-cleanup').WorktreeCleanupContext {
  const input = value === undefined ? {} : expectRecord(value, 'worktree-cleanup context')
  return {
    activePaths: expectStringList(input.activePaths, 'activePaths'),
    runningTerminalPaths: expectStringList(input.runningTerminalPaths, 'runningTerminalPaths'),
    liveAgentPaths: expectStringList(input.liveAgentPaths, 'liveAgentPaths')
  }
}

export function parseWorktreeCleanupScanInput(value: unknown): import('../../../shared/types/worktree-cleanup').WorktreeCleanupScanInput {
  const input = expectRecord(value, 'github:scan-worktree-cleanup input')
  return { rootPath: expectNonEmptyString(input.rootPath, 'rootPath'), context: parseCleanupContext(input.context) }
}

export function parseWorktreeCleanupRemoveInput(value: unknown): import('../../../shared/types/worktree-cleanup').WorktreeCleanupRemoveInput {
  const input = expectRecord(value, 'github:remove-worktree-cleanup input')
  if (!Array.isArray(input.targets) || input.targets.length === 0 || input.targets.length > 200) {
    throw new Error('targets must be a non-empty array')
  }
  return {
    rootPath: expectNonEmptyString(input.rootPath, 'rootPath'),
    context: parseCleanupContext(input.context),
    targets: input.targets.map((raw: unknown) => {
      const target = expectRecord(raw, 'cleanup target')
      return { path: expectNonEmptyString(target.path, 'path'), force: target.force === true }
    })
  }
}

export function parseRepoConfigInput(value: unknown): { rootPath: string } {
  const input = expectRecord(value, 'github:repo-config input')
  return { rootPath: expectNonEmptyString(input.rootPath, 'rootPath') }
}

export function parseApproveRepoHookInput(value: unknown): {
  rootPath: string
  kind: 'setup' | 'archive'
  contentHash: string
} {
  const input = expectRecord(value, 'github:approve-repo-hook input')
  if (input.kind !== 'setup' && input.kind !== 'archive') throw new Error('kind must be "setup" or "archive"')
  return {
    rootPath: expectNonEmptyString(input.rootPath, 'rootPath'),
    kind: input.kind,
    contentHash: expectNonEmptyString(input.contentHash, 'contentHash')
  }
}

function expectBoundedStringArray(value: unknown, field: string, maxItems = 100): string[] {
  if (!Array.isArray(value) || value.length > maxItems) throw new Error(`${field} must be an array of at most ${maxItems} strings`)
  return value.map((item) => expectString(item, field))
}

export function parseSaveWorktreeTemplateInput(value: unknown): { rootPath: string } & import('../../../shared/types/repo-config').WorktreeTemplateSaveInput {
  const input = expectRecord(value, 'repository:saveWorktreeTemplate input')
  return {
    rootPath: expectNonEmptyString(input.rootPath, 'rootPath'),
    sharedDirectories: expectBoundedStringArray(input.sharedDirectories ?? [], 'sharedDirectories'),
    copyFiles: expectBoundedStringArray(input.copyFiles ?? [], 'copyFiles'),
    worktreeInclude: expectBoundedStringArray(input.worktreeInclude ?? [], 'worktreeInclude'),
    ...(input.setupScript === undefined ? {} : { setupScript: expectString(input.setupScript, 'setupScript') }),
    ...(input.archiveScript === undefined ? {} : { archiveScript: expectString(input.archiveScript, 'archiveScript') })
  }
}

export function parseTrustWorktreeSensitiveCopyInput(value: unknown): { rootPath: string; contentHash: string; trusted: boolean } {
  const input = expectRecord(value, 'repository:trustWorktreeSensitiveCopy input')
  if (typeof input.trusted !== 'boolean') throw new Error('trusted must be a boolean')
  return {
    rootPath: expectNonEmptyString(input.rootPath, 'rootPath'),
    contentHash: expectString(input.contentHash ?? '', 'contentHash'),
    trusted: input.trusted
  }
}

export function parseGitHubRemoveWorktreeInput(value: unknown): import('../../../shared/types/github').GitHubRemoveWorktreeInput {
  const input = expectRecord(value, 'github:remove-worktree input')
  return {
    rootPath: expectNonEmptyString(input.rootPath, 'rootPath'),
    path: expectNonEmptyString(input.path, 'path'),
    force: input.force === true,
    allowFailedArchiveHook: input.allowFailedArchiveHook === true,
    deleteBranch: input.deleteBranch === true
  }
}

export function parseLinearSetApiKeyInput(value: unknown) {
  const input = expectRecord(value, 'linear:set-api-key input')
  return { apiKey: expectNonEmptyString(input.apiKey, 'apiKey') }
}

export function parseLinearListIssuesInput(value: unknown): LinearListIssuesInput {
  const input = expectRecord(value, 'linear:list-issues input')
  return {
    scope: expectLinearScope(input.scope),
    teamId: input.teamId === undefined || input.teamId === null ? null : expectNonEmptyString(input.teamId, 'teamId'),
    query: input.query === undefined || input.query === null ? null : expectString(input.query, 'query'),
    includeCompleted: input.includeCompleted === true
  }
}

export function parseLinearIssueIdInput(value: unknown) {
  const input = expectRecord(value, 'linear:get-issue input')
  return { issueId: expectNonEmptyString(input.issueId, 'issueId') }
}

export function parseLinearWorktreeFromIssueInput(value: unknown): LinearWorktreeFromIssueInput {
  const input = expectRecord(value, 'linear:worktree-from-issue input')
  return {
    workspaceId: expectNonEmptyString(input.workspaceId, 'workspaceId'),
    rootPath: expectNonEmptyString(input.rootPath, 'rootPath'),
    issueId: expectNonEmptyString(input.issueId, 'issueId'),
    baseRef: input.baseRef === undefined || input.baseRef === null ? null : expectGitRef(input.baseRef, 'baseRef')
  }
}

function expectLinearScope(value: unknown): LinearIssueScope {
  if (value === 'assigned' || value === 'created' || value === 'team') return value
  throw new Error('scope must be assigned, created or team')
}
