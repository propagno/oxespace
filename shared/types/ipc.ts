import type { CreateWorkspaceInput, ShellProfile, UpdateWorkspaceBackgroundStateInput, UpdateWorkspaceEditorStateInput, UpdateWorkspaceGitHubStateInput, UpdateWorkspaceReviewStateInput, UpdateWorkspaceSettingsInput, UpdateWorkspaceWorktreeStateInput, Workspace, WorkspaceCreateRefusal } from './workspace'
import type { AgentProfile, AgentReadiness, CreateAgentProfileInput, UpdateAgentProfileInput } from './agent'
import type {
  CreateTaskInput,
  ReorderTasksInput,
  RunTaskInput,
  Task,
  TaskExecution,
  TaskVerifyOutputEvent,
  UpdateTaskInput,
  VerifyTaskInput
} from './task'
import type {
  GitHubBranch,
  GitHubCheckoutBranchInput,
  GitHubCheckpoint,
  GitHubCliStatus,
  GitHubCommit,
  GitHubCommitDetails,
  GitHubCommitDetailsInput,
  GitHubCommitInput,
  GitHubConnectRepositoryInput,
  GitHubConnectedRepository,
  GitHubCreateBranchInput,
  GitHubCreateCheckpointInput,
  GitHubCreatePullRequestInput,
  GitHubCreateReleaseInput,
  GitHubDeleteCheckpointInput,
  GitHubFileInput,
  GitHubMessageResult,
  GitHubPullRequest,
  GitHubPullRequestListInput,
  GitHubRelease,
  GitHubRepositorySummary,
  GitHubRestoreCheckpointInput,
  GitHubWorkflow,
  GitHubWorkflowRunDetails,
  GitHubWorkflowRun,
  GitHubWorkflowRunInput,
  GitHubWorkspaceInput,
  GitHubWorkspaceStatus
} from './github'
import type {
  AddIntegrationMemberInput,
  AttachIntegrationSessionInput,
  CreateIntegrationGroupInput,
  CreateIntegrationHandoffInput,
  IntegrationContextInput,
  IntegrationContextResult,
  IntegrationGroup,
  IntegrationHandoff,
  IntegrationSession,
  UpdateIntegrationGroupInput,
  UpdateIntegrationMemberInput
} from './integration'
import type { FileSystemApi } from './filesystem'

export type { ShellProfile, Workspace, UpdateWorkspaceBackgroundStateInput, UpdateWorkspaceEditorStateInput, UpdateWorkspaceGitHubStateInput, UpdateWorkspaceReviewStateInput, UpdateWorkspaceSettingsInput, UpdateWorkspaceWorktreeStateInput, AgentProfile, AgentReadiness }
export type { Task, TaskExecution, TaskVerifyOutputEvent }
export type { GitBranchInput, GitBranchStatus, GitDiff, GitDiffFile, GitDiffHunk, GitDiffLine, GitDiffInput, GitLineType } from './git'
export type { GitHubBranch, GitHubCheckpoint, GitHubCliStatus, GitHubCommit, GitHubCommitDetails, GitHubConnectedRepository, GitHubMessageResult, GitHubPanelTab, GitHubPullRequest, GitHubRelease, GitHubRepositorySummary, GitHubWorkflow, GitHubWorkflowRun, GitHubWorkflowRunDetails, GitHubWorkspaceStatus } from './github'
export type { IntegrationGroup, IntegrationMember, IntegrationHandoff, IntegrationRole, IntegrationSession, IntegrationStatus } from './integration'
export type { FileSystemApi, FileSystemFileChangedEvent, FileSystemListTreeInput, FileSystemProbePathsInput, FileProbeKind, FileSystemReadBinaryInput, FileSystemReadBinaryResult, FileSystemReadFileInput, FileSystemReadFileResult, FileSystemUnwatchFileInput, FileSystemWatchFileInput, FileSystemWatchFileResult, FileSystemWriteFileInput, FileSystemWriteFileResult, FileTreeNode, FileTreeNodeType } from './filesystem'
import type { TerminalStartInput, TerminalWriteInput, TerminalResizeInput, TerminalStopInput, TerminalDataEvent, TerminalExitEvent, TerminalActivityEvent, TerminalAttachInput, TerminalAttachResult, TerminalDetachInput, TerminalDetachResult, TerminalStatusResult, TerminalSizeLease, TerminalSizeLeaseEvent, SplitPaneInput, UpdatePaneTypeInput, UpdatePaneNameInput } from './ipc/terminal'
export type { TerminalSizeLease, TerminalSizeLeaseEvent, TerminalStartInput, TerminalWriteInput, TerminalResizeInput, TerminalStopInput, TerminalDataEvent, TerminalExitEvent, TerminalActivityEvent, TerminalAttachInput, TerminalAttachResult, TerminalDetachInput, TerminalDetachResult, TerminalStatusResult, TerminalQuitBehavior, PaneAgentResume, PaneAgentSession, SplitPaneInput, UpdatePaneTypeInput, UpdatePaneNameInput } from './ipc/terminal'

import { AGENTS_CHANNELS } from './ipc/agents'
export type { AgentsApi } from './ipc/agents'
import { OXE_AGENTS_CHANNELS } from './ipc/oxe-agents'
import { CHANNEL_IPC } from './channel'
import { MEDIA_IPC } from './media'
export type { OxeAgentsApi } from './ipc/oxe-agents'

export const IPC_CHANNELS = {
  agents: AGENTS_CHANNELS,
  agentRuntime: {
    getRuntime: 'agent-runtime:get', listChoices: 'agent-runtime:choices', previewSwitch: 'agent-runtime:preview',
    requestSwitch: 'agent-runtime:switch', cancelSwitch: 'agent-runtime:cancel'
  },
  agentAccount: { read: 'agent-account:read', login: 'agent-account:login', logout: 'agent-account:logout', cancel: 'agent-account:cancel', code: 'agent-account:code', browser: 'agent-account:browser', changed: 'agent-account:changed', listAccounts: 'agent-account:list-accounts', createAccount: 'agent-account:create-account', renameAccount: 'agent-account:rename-account', deleteAccount: 'agent-account:delete-account', setDefaultAccount: 'agent-account:set-default-account', continueThread: 'agent-account:continue-thread' },
  thread: { projectDiff: 'thread:project-diff', artifact: 'thread:artifact', exportPortable: 'thread:export-portable', exportDraft: 'thread:export-draft', importPortable: 'thread:import-portable', models: 'thread:models', providerModels: 'thread:provider-models', configure: 'thread:configure', setBackupModels: 'thread:set-backup-models', accountPool: 'thread:account-pool', setAccountPool: 'thread:set-account-pool', claudeArtifacts: 'thread:claude-artifacts', setClaudeArtifacts: 'thread:set-claude-artifacts', command: 'thread:command', recover: 'thread:recover', observe: 'thread:observe', commands: 'thread:commands', listCustomAgents: 'thread:list-custom-agents', projects: 'thread:projects', addProject: 'thread:project-add', relinkProject: 'thread:project-relink', setProjectHidden: 'thread:project-hidden', list: 'thread:list', runningForClose: 'thread:running-for-close', pendingRequestsAll: 'thread:pending-requests-all', sideOpen: 'thread:side-open', sideSend: 'thread:side-send', sideClose: 'thread:side-close', onSideEvent: 'thread:side-event', respondPending: 'thread:respond-pending', create: 'thread:create', read: 'thread:read', history: 'thread:history', attach: 'thread:attach', removeAttachment: 'thread:remove-attachment', send: 'thread:send', steer: 'thread:steer', stopTask: 'thread:stop-task', turnFiles: 'thread:turn-files', turnsFiles: 'thread:turns-files', undoTurnFile: 'thread:undo-turn-file', turnFileHunks: 'thread:turn-file-hunks', undoTurnHunk: 'thread:undo-turn-hunk', sections: 'thread:sections', saveSections: 'thread:sections-save', sessions: 'thread:sessions', session: 'thread:session', createChat: 'thread:chat-create', openChat: 'thread:chat-open', permissionRules: 'thread:permission-rules', addPermissionRule: 'thread:permission-rule-add', removePermissionRule: 'thread:permission-rule-remove', auditLog: 'thread:audit-log', debugEvents: 'thread:debug-events', autoApproveReads: 'thread:auto-approve-reads', setAutoApproveReads: 'thread:set-auto-approve-reads', idleSuspendMinutes: 'thread:idle-suspend-minutes', setIdleSuspendMinutes: 'thread:set-idle-suspend-minutes', newConversationAccess: 'thread:new-conversation-access', setNewConversationAccess: 'thread:set-new-conversation-access', shellCheck: 'thread:shell-check', usageSummary: 'thread:usage-summary', workRuns: 'thread:work-runs', cancelWork: 'thread:work-cancel', updateQueued: 'thread:queue-update', deleteQueued: 'thread:queue-delete', reorderQueued: 'thread:queue-reorder', readSince: 'thread:read-since', retryTurn: 'thread:retry-turn', editPrompt: 'thread:edit-prompt', executePlan: 'thread:execute-plan', contextUsage: 'thread:context-usage', resumeQueue: 'thread:queue-resume', sendQueuedNow: 'thread:queue-send-now', interrupt: 'thread:interrupt', approve: 'thread:approve', respond: 'thread:respond', pin: 'thread:pin', keepAfterPr: 'thread:keep-after-pr', clearArchived: 'thread:clear-archived', prSummaries: 'thread:pr-summaries', changed: 'thread:changed', setStreamTargets: 'thread:stream-targets', onStream: 'thread:stream', worktreeInspect: 'thread:worktree-inspect', worktreeFinish: 'thread:worktree-finish', places: 'thread:places', placeDiff: 'thread:place-diff', placeRead: 'thread:place-read', resolvePath: 'thread:resolve-path', placeDriftAnswer: 'thread:place-drift-answer', placeUndo: 'thread:place-undo', placeRestore: 'thread:place-restore', placeDiscard: 'thread:place-discard', panes: 'thread:panes', collisions: 'thread:collisions', activeWriters: 'thread:active-writers', agentSummary: 'thread:agent-summary', placesChanged: 'thread:places-changed', steerQueued: 'thread:queue-steer', toolTabs: 'thread:tool-tabs', toolTabsChanged: 'thread:tool-tabs-changed', background: 'thread:background', backgroundChanged: 'thread:background-changed' },
  factory: { projects: 'factory:projects', list: 'factory:list', get: 'factory:get', events: 'factory:events', changed: 'factory:changed', command: 'factory:command',
    template: 'factory:template', saveTemplate: 'factory:save-template' },
  delegation: { create: 'delegation:create', status: 'delegation:status', preview: 'delegation:preview', configure: 'delegation:configure', control: 'delegation:control', message: 'delegation:message', details: 'delegation:details', changed: 'delegation:changed', configureTarget: 'delegation:configure-target', adopt: 'delegation:adopt', onOpenCreateDialog: 'delegation:open-create-dialog' },
  app: {
    getUpdateState: 'app:get-update-state',
    checkForUpdates: 'app:check-for-updates',
    quitAndInstall: 'app:quit-and-install',
    downloadUpdate: 'app:download-update',
    setUpdatePreferences: 'app:set-update-preferences',
    onUpdateState: 'app:update-state',
    setAppearance: 'app:set-appearance',
    setLanguage: 'app:set-language',
    setUiScale: 'app:set-ui-scale',
    connectivity: 'app:connectivity', onConnectivity: 'app:connectivity-changed', about: 'app:about',
    /** F26: main → window before a close or quit, and the window's answer. */
    closeRequested: 'app:close-requested', closeAnswer: 'app:close-answer',
    /** The main window's only way out to the system browser or mail app. */
    openExternal: 'app:open-external',
    /** B18: a project file in a detected editor or its folder; the editors found; the preferred one. */
    openIn: 'app:open-in', openInTargets: 'app:open-in-targets', setOpenInPreference: 'app:set-open-in-preference',
    /** T87: the database could not be opened; the window's blocking screen and its two actions. */
    startupFailure: 'app:startup-failure', openBackupsFolder: 'app:open-backups-folder', quitAfterStartupFailure: 'app:quit-after-startup-failure',
    relaunchAfterStartupFailure: 'app:relaunch-after-startup-failure'
  },
  workspace: {
    list: 'workspace:list',
    create: 'workspace:create',
    setActive: 'workspace:set-active',
    delete: 'workspace:delete',
    closePane: 'workspace:close-pane',
    splitPane: 'workspace:split-pane',
    createPane: 'workspace:create-pane',
    /** Main changed a workspace on its own (an agent opened or closed a pane): the new state. */
    onChanged: 'workspace:on-changed',
    updatePaneType: 'workspace:update-pane-type',
    updatePaneName: 'workspace:update-pane-name',
    setPaneAgent: 'workspace:set-pane-agent',
    setPaneRootPath: 'workspace:set-pane-root-path',
    updateEditorState: 'workspace:update-editor-state',
    updateReviewState: 'workspace:update-review-state',
    updateBackgroundState: 'workspace:update-background-state',
    updateWorktreeState: 'workspace:update-worktree-state',
    reorder: 'workspace:reorder',
    updateGitHubState: 'workspace:update-github-state',
    updateSettings: 'workspace:update-settings',
    pickFolder: 'workspace:pick-folder',
    /** OXE-367: whether the workspace's folder is still there. */
    rootStatus: 'workspace:root-status',
    /** OXE-367: points a workspace whose folder moved at another folder; same checks as create. */
    relink: 'workspace:relink',
    shellProfiles: 'workspace:shell-profiles',
    createGitHubTerminalPane: 'workspace:create-github-terminal-pane'
  },
  terminal: {
    start: 'terminal:start',
    write: 'terminal:write',
    resize: 'terminal:resize',
    stop: 'terminal:stop',
    restart: 'terminal:restart',
    // A terminal VIEW attaches to and detaches from a session whose lifetime is
    // owned by the main process. Unmounting a pane no longer kills its shell,
    // so returning to a workspace does not pay a respawn.
    attach: 'terminal:attach',
    detach: 'terminal:detach', ack: 'terminal:ack',
    status: 'terminal:status',
    // T54 · Settings › Terminal: a session that skipped permissions resumes that way only with this on.
    resumeBypass: 'terminal:resume-bypass',
    setResumeBypass: 'terminal:set-resume-bypass',
    agentsFullAccess: 'terminal:agents-full-access',
    setAgentsFullAccess: 'terminal:set-agents-full-access',
    quitBehavior: 'terminal:quit-behavior', setQuitBehavior: 'terminal:set-quit-behavior',
    // A18 (T73) · The pane's branch and where it started, for the pane header; read, then pushed on change.
    branch: 'terminal:branch',
    branchChanged: 'terminal:branch-changed',
    sizeLease: 'terminal:size-lease', // 1.5.0 · a phone holds the pane's size: read, pushed on change, taken back by the person
    sizeLeaseChanged: 'terminal:size-lease-changed',
    onData: 'terminal:data',
    onExit: 'terminal:exit',
    onActivity: 'terminal:activity'
  },
  agent: {
    list:        'agent:list',
    create:      'agent:create',
    update:      'agent:update',
    delete:      'agent:delete',
    discover:    'agent:discover',
    getReadiness:'agent:get-readiness',
    compatibility: 'agent:compatibility'
  },
  tasks: {
    list: 'tasks:list',
    create: 'tasks:create',
    update: 'tasks:update',
    delete: 'tasks:delete',
    reorder: 'tasks:reorder',
    run: 'tasks:run',
    verify: 'tasks:verify',
    executions: 'tasks:executions',
    onVerifyOutput: 'tasks:verify-output',
    addDependency: 'tasks:add-dependency',
    removeDependency: 'tasks:remove-dependency',
    getReady: 'tasks:get-ready'
  },
  fs: {
    listTree: 'fs:list-tree',
    probePaths: 'fs:probe-paths',
    readFile: 'fs:read-file',
    readBinary: 'fs:read-binary',
    watchFile: 'fs:watch-file',
    unwatchFile: 'fs:unwatch-file',
    onFileChanged: 'fs:file-changed'
  },
  git: {
    getBranch: 'git:get-branch',
    getStatus: 'git:get-status',
    getDiff: 'git:get-diff',
    getDiffSummary: 'git:diff-summary',
    getFileOriginal: 'git:file-original',
    getFileAtRef: 'git:file-at-ref',
    changedCount: 'git:changed-count',
    onDiffUpdate: 'git:diff-update'
  },
  search: {
    run: 'search:run',
    cancel: 'search:cancel',
    listFiles: 'search:list-files'
  },
  clipboard: {
    saveImageToTemp: 'clipboard:save-image-to-temp',
    readText: 'clipboard:read-text',
    writeText: 'clipboard:write-text',
    /** The Edit menu: an editing command on the focused field of the window that asks. */
    edit: 'clipboard:edit'
  },
  oxeQuery: {
    call: 'oxeQuery:call',
    onEvent: 'oxeQuery:event'
  },
  oxePod: { call: 'oxePod:call', onEvent: 'oxePod:event', 'containers.panel': 'oxePod:call' },
  remote: {
    status: 'remote:status', devices: 'remote:devices', changed: 'remote:changed', setEnabled: 'remote:set-enabled', startPairing: 'remote:start-pairing',
    cancelPairing: 'remote:cancel-pairing', answerPairing: 'remote:answer-pairing', revoke: 'remote:revoke', rename: 'remote:rename',
    setDesktopName: 'remote:set-desktop-name', setPhoneWrite: 'remote:set-phone-write', setPhoneHidden: 'remote:set-phone-hidden', setAllowVpn: 'remote:set-allow-vpn', pairingFailed: 'remote:pairing-failed',
    firewallStatus: 'remote:firewall-status', firewallRepair: 'remote:firewall-repair', firewallUndo: 'remote:firewall-undo', vpnDiagnostics: 'remote:vpn-diagnostics'
  },
  agentHooks: {
    status: 'agent-hooks:status',
    install: 'agent-hooks:install',
    remove: 'agent-hooks:remove',
    onStatus: 'agent-hooks:on-status',
    onLocation: 'agent-hooks:on-location'
  },
  notifications: {
    notify: 'notifications:notify',
    setEnabled: 'notifications:set-enabled',
    onActivate: 'notifications:on-activate'
  },
  /** B10 · Approvals (shared/types/approvals.ts). Main frame only; never an MCP tool. */
  approvals: {
    list: 'approvals:list',
    respond: 'approvals:respond',
    ack: 'approvals:ack',
    unavailable: 'approvals:unavailable',
    history: 'approvals:history',
    preview: 'approvals:preview',
    alwaysAllow: 'approvals:always-allow',
    openRequest: 'approvals:open-request',
    onRequested: 'approvals:requested',
    onResolved: 'approvals:resolved'
  },
  /** F7 · What agents can do (shared/types/agent-permissions.ts). Main frame only; never an MCP tool. */
  agentPermissions: {
    list: 'agent-permissions:list',
    revokeRule: 'agent-permissions:revoke-rule',
    setDatabaseAccess: 'agent-permissions:set-database-access',
    setHostAccess: 'agent-permissions:set-host-access',
    undo: 'agent-permissions:undo',
    changed: 'agent-permissions:changed'
  },
  /** F30 · The activity center's entries (shared/types/activity.ts). Main frame only; never an MCP tool. */
  activity: {
    recent: 'activity:recent',
    record: 'activity:record',
    seen: 'activity:seen',
    resolve: 'activity:resolve'
  },
  copilot: {
    credits: 'copilot:credits'
  },
  agentCredits: {
    get: 'agent-credits:get'
  },
  contextUsage: {
    get: 'context-usage:get'
  },
  oxe: {
    detect: 'oxe:detect',
    status: 'oxe:status',
    statusSummary: 'oxe:status-summary',
    openDashboard: 'oxe:open-dashboard',
    startDashboard: 'oxe:start-dashboard',
    stopDashboard: 'oxe:stop-dashboard',
    watchEvents: 'oxe:watch-events',
    unwatchEvents: 'oxe:unwatch-events',
    onEventsChanged: 'oxe:on-events-changed'
  },
  background: {
    list: 'background:list',
    start: 'background:start',
    stop: 'background:stop',
    remove: 'background:remove',
    getOutput: 'background:get-output',
    onOutput: 'background:on-output',
    onUpdate: 'background:on-update'
  },
  session: {
    list: 'session:list',
    onPartial: 'session:list-partial',
    fork: 'session:fork',
    delete: 'session:delete',
    cleanup: 'session:cleanup',
    search: 'session:search'
  },
  skill: {
    list: 'skill:list',
    get: 'skill:get',
    invoke: 'skill:invoke',
    create: 'skill:create',
    onChange: 'skill:on-change'
  },
  mcp: {
    list: 'mcp:list',
    create: 'mcp:create',
    update: 'mcp:update',
    delete: 'mcp:delete',
    start: 'mcp:start',
    test: 'mcp:test',
    diagnose: 'mcp:diagnose',
    stop: 'mcp:stop',
    openSignIn: 'mcp:open-sign-in',
    discover: 'mcp:discover',
    importDiscovered: 'mcp:import-discovered',
    callTool: 'mcp:call-tool',
    listResources: 'mcp:list-resources',
    readResource: 'mcp:read-resource',
    connectOAuth: 'mcp:oauth-connect',
    disconnectOAuth: 'mcp:oauth-disconnect',
    oauthStatus: 'mcp:oauth-status',
    onHealth: 'mcp:on-health'
  },
  github: {
    getCliStatus: 'github:get-cli-status',
    getWorkspaceStatus: 'github:get-workspace-status',
    fetch: 'github:fetch',
    pullFfOnly: 'github:pull-ff-only',
    stageAll: 'github:stage-all',
    unstageAll: 'github:unstage-all',
    stageFile: 'github:stage-file',
    unstageFile: 'github:unstage-file',
    commit: 'github:commit',
    generateCommitMessage: 'github:generate-commit-message',
    push: 'github:push',
    commitAndPush: 'github:commit-and-push',
    listBranches: 'github:list-branches',
    listWorktrees: 'github:list-worktrees',
    createWorktree: 'github:create-worktree',
    removeWorktree: 'github:remove-worktree',
    resolveWorktreeBase: 'github:resolve-worktree-base',
    getWorktreeStatus: 'github:get-worktree-status',
    getRepoConfig: 'github:get-repo-config',
    scanWorktreeCleanup: 'github:scan-worktree-cleanup',
    removeWorktreeCleanup: 'github:remove-worktree-cleanup',
    approveRepoHook: 'github:approve-repo-hook',
    createBranch: 'github:create-branch',
    checkoutBranch: 'github:checkout-branch',
    listPullRequests: 'github:list-pull-requests',
    createPullRequest: 'github:create-pull-request',
    getPullRequestStatus: 'github:get-pull-request-status',
    setPullRequestAutoMerge: 'github:set-pull-request-auto-merge',
    listCommits: 'github:list-commits',
    getCommitDetails: 'github:get-commit-details',
    listReleases: 'github:list-releases',
    createRelease: 'github:create-release',
    listWorkflows: 'github:list-workflows',
    listWorkflowRuns: 'github:list-workflow-runs',
    getWorkflowRunDetails: 'github:get-workflow-run-details',
    runWorkflow: 'github:run-workflow',
    rerunRun: 'github:rerun-run',
    getRunLogs: 'github:get-run-logs',
    listCheckpoints: 'github:list-checkpoints',
    createCheckpoint: 'github:create-checkpoint',
    restoreCheckpoint: 'github:restore-checkpoint',
    deleteCheckpoint: 'github:delete-checkpoint',
    listConnectedRepositories: 'github:list-connected-repositories',
    connectRepository: 'github:connect-repository'
  },
  /** A60: the Pull request tab, GitHub or Azure DevOps in one shape. */
  pullRequest: { state: 'pull-request:state' },
  /** A63 / N9: the Worktrees panel (list with owner, merged, changed, disk, activity; a guarded Remove). */
  worktreesPanel: { list: 'worktrees-panel:list', remove: 'worktrees-panel:remove' },
  repository: { getWorktreeTemplate: 'repository:getWorktreeTemplate', saveWorktreeTemplate: 'repository:saveWorktreeTemplate', previewWorktreeTemplate: 'repository:previewWorktreeTemplate', trustWorktreeSensitiveCopy: 'repository:trustWorktreeSensitiveCopy' },
  integration: {
    listGroups: 'integration:list-groups',
    createGroup: 'integration:create-group',
    updateGroup: 'integration:update-group',
    deleteGroup: 'integration:delete-group',
    addMember: 'integration:add-member',
    updateMember: 'integration:update-member',
    removeMember: 'integration:remove-member',
    attachSession: 'integration:attach-session',
    listHandoffs: 'integration:list-handoffs',
    createHandoff: 'integration:create-handoff',
    updateHandoff: 'integration:update-handoff',
    buildContext: 'integration:build-context'
  },
  agentState: {
    list: 'agent-state:list',
    markSeen: 'agent-state:mark-seen',
    explain: 'agent-state:explain',
    onChanged: 'agent-state:changed'
  },
  mcpInternal: {
    getStatus: 'mcp-internal:get-status',
    toolGroups: 'mcp-internal:tool-groups', setToolGroupMode: 'mcp-internal:set-tool-group-mode', toolRules: 'mcp-internal:tool-rules', setToolRule: 'mcp-internal:set-tool-rule',
    regenerateToken: 'mcp-internal:regenerate-token',
    onWebPreview: 'mcp-internal:on-web-preview',
    onWorktreeChanged: 'mcp-internal:on-worktree-changed',
    actionAudit: 'mcp-internal:action-audit',
    exportAudit: 'mcp-internal:export-audit'
  },
  // R0b: the one-time export of the removed features' data. The window never sends a path.
  dataExport: {
    state: 'data-export:state',
    markNoticeShown: 'data-export:mark-notice-shown',
    exportAgain: 'data-export:export-again',
    open: 'data-export:open',
    reveal: 'data-export:reveal'
  },
  browserPreview: {
    listTabs: 'browser-preview:list-tabs',
    session: 'browser-preview:session',
    mount: 'browser-preview:mount',
    bounds: 'browser-preview:bounds',
    setAccess: 'browser-preview:set-access',
    designMode: 'browser-preview:design-mode',
    setZoom: 'browser-preview:set-zoom',
    reload: 'browser-preview:reload',
    back: 'browser-preview:back',
    forward: 'browser-preview:forward',
    captureElement: 'browser-preview:capture-element',
    captureElementFile: 'browser-preview:capture-element-file',
    captureClipboard: 'browser-preview:capture-clipboard',
    captureSessionArtifact: 'browser-preview:capture-session-artifact',
    close: 'browser-preview:close',
    revokeGrant: 'browser-preview:revoke-grant',
    setDevice: 'browser-preview:set-device',
    onEvent: 'browser-preview:event'
  },
  android: {
    status: 'android:status',
    changed: 'android:changed',
    connect: 'android:connect',
    disconnect: 'android:disconnect',
    frame: 'android:frame',
    tap: 'android:tap',
    swipe: 'android:swipe',
    key: 'android:key',
    rotate: 'android:rotate',
    screenshot: 'android:screenshot',
    setAgentsCanSee: 'android:set-agents-can-see',
    startEmulator: 'android:start-emulator',
    /** main → window: open the Android device panel (an agent asked for the device). */
    openPanel: 'android:open-panel'
  },
  /** The person's own actions on a device from the Android panel; apart from the mirror's channels, which F5 fixed. */
  /** The person's schedules: requests to an agent sent at a set time. Never reachable by an agent. */
  schedules: { state: 'schedules:state', runs: 'schedules:runs', save: 'schedules:save', remove: 'schedules:remove', setEnabled: 'schedules:set-enabled', setPaused: 'schedules:set-paused', setMaxConcurrent: 'schedules:set-max-concurrent', runNow: 'schedules:run-now', reviewQueue: 'schedules:review-queue', reviewDiff: 'schedules:review-diff', createPrFromRun: 'schedules:create-pr-from-run', applyRunToCheckout: 'schedules:apply-run-to-checkout', discardRun: 'schedules:discard-run', changed: 'schedules:changed' },
  androidActions: { pickApk: 'android-actions:pick-apk', installApk: 'android-actions:install-apk', openLink: 'android-actions:open-link', pair: 'android-actions:pair', stopEmulator: 'android-actions:stop-emulator' },
  oxeContext: {
    buildPaneManifest: 'oxe-context:build-pane-manifest'
  },
  diagnostics: {
    getSnapshot: 'diagnostics:get-snapshot',
    exportReport: 'diagnostics:export-report',
    reportInteractive: 'diagnostics:report-interactive',
    buildIssueReport: 'diagnostics:build-issue-report',
    recordFirstAnswer: 'diagnostics:record-first-answer',
    watch: 'diagnostics:watch', unwatch: 'diagnostics:unwatch', onMetrics: 'diagnostics:metrics', incidents: 'diagnostics:incidents',
    clearIncidents: 'diagnostics:clear-incidents', onIncidentsChanged: 'diagnostics:incidents-changed', previewBundle: 'diagnostics:preview-bundle',
    exportBundle: 'diagnostics:export-bundle', analysisSummary: 'diagnostics:analysis-summary', reportPerf: 'diagnostics:report-perf',
    reportRendererError: 'diagnostics:report-renderer-error', agentProcesses: 'diagnostics:agent-processes',
    onWindowVisible: 'diagnostics:window-visible',
    resourceUsage: 'diagnostics:resource-usage', killProcessGroup: 'diagnostics:kill-process-group'
  },
  policy: {
    get: 'policy:get',
    acceptChange: 'policy:accept-change',
    reviewChange: 'policy:review-change',
    onChanged: 'policy:changed'
  },
  httpAudit: {
    list: 'http-audit:list'
  },
  mcpReceipts: { timeline: 'agent-activity:mcp-timeline' },
  agentActivity: {
    list: 'agent-activity:list',
    detail: 'agent-activity:detail',
    badge: 'agent-activity:badge',
    changed: 'agentActivity:changed' // main -> renderer, AgentActivityChange
  },
  paneConversation: {
    has: 'pane-conversation:has',
    page: 'pane-conversation:page',
    watch: 'pane-conversation:watch',
    unwatch: 'pane-conversation:unwatch',
    changed: 'pane-conversation:changed'
  },
  featureUsage: {
    state: 'feature-usage:state',
    setEnabled: 'feature-usage:set-enabled',
    export: 'feature-usage:export',
    clear: 'feature-usage:clear',
    record: 'feature-usage:record',
    changed: 'feature-usage:changed'
  },
  hostsProxy: {
    state: 'hosts-proxy:state', setEnabled: 'hosts-proxy:set-enabled',
    clear: 'hosts-proxy:clear', retry: 'hosts-proxy:retry', changed: 'hosts-proxy:changed'
  },
  remoteHosts: { call: 'remote-hosts:call', changed: 'remote-hosts:changed' },
  channel: CHANNEL_IPC,
  media: MEDIA_IPC,
  oxeAgents: OXE_AGENTS_CHANNELS,
} as const

export interface WorkspaceApi {
  list(): Promise<Workspace[]>
  onChanged(listener: (workspace: Workspace) => void): () => void
  /** The workspace, or the refusal of a root that is not an existing folder (nothing was written then). */
  create(input: CreateWorkspaceInput): Promise<Workspace | WorkspaceCreateRefusal>
  setActive(id: string): Promise<Workspace>
  delete(id: string): Promise<void>
  closePane(id: string): Promise<Workspace | null>
  splitPane(input: SplitPaneInput): Promise<Workspace>
  createPane(input: { workspaceId: string; sourcePaneId?: string }): Promise<{ workspace: Workspace; paneId: string }>
  updatePaneType(input: UpdatePaneTypeInput): Promise<Workspace>
  updatePaneName(input: UpdatePaneNameInput): Promise<Workspace>
  setPaneAgent(input: { paneId: string; agentProfileId: string | null; preserveSession?: boolean }): Promise<Workspace>
  setPaneRootPath(input: { paneId: string; rootPath: string | null }): Promise<Workspace>
  updateEditorState(input: UpdateWorkspaceEditorStateInput): Promise<Workspace>
  updateReviewState(input: UpdateWorkspaceReviewStateInput): Promise<Workspace>
  updateBackgroundState(input: UpdateWorkspaceBackgroundStateInput): Promise<Workspace>
  updateWorktreeState(input: UpdateWorkspaceWorktreeStateInput): Promise<Workspace>
  reorder(orderedIds: string[]): Promise<Workspace[]>
  updateGitHubState(input: UpdateWorkspaceGitHubStateInput): Promise<Workspace>
  updateSettings(input: UpdateWorkspaceSettingsInput): Promise<Workspace>
  pickFolder(): Promise<string | null>
  /** OXE-367: whether the workspace's folder is still there (an existing folder that can be listed). */
  rootStatus(id: string): Promise<{ available: boolean }>
  /** OXE-367: the same workspace and panes on another folder, or the refusal of that folder (nothing was written then). */
  relink(input: { workspaceId: string; rootPath: string }): Promise<Workspace | WorkspaceCreateRefusal>
  shellProfiles(): Promise<ShellProfile[]>
  createGitHubTerminalPane(workspaceId: string): Promise<{ id: string }>
}

/** A18 (T73) · A pane's branch, the branch it started on, and whether it switched; null branches outside a repository or detached. */
export interface TerminalPaneBranch {
  branch: string | null
  startedOn: string | null
  switched: boolean
}

export interface TerminalBranchChangedEvent extends TerminalPaneBranch {
  paneId: string
}

export interface TerminalApi {
  sizeLease?(paneId: string, takeBack?: boolean): Promise<TerminalSizeLease | null> // with takeBack, ends a phone's hold first; the phone is refused until it opens the terminal again
  onSizeLeaseChanged?(paneId: string, listener: (event: TerminalSizeLeaseEvent) => void): () => void
  /** A18 · The pane's branch now; null for a pane that is not tracked. */
  branch?(paneId: string): Promise<TerminalPaneBranch | null>
  onBranchChanged?(paneId: string, listener: (event: TerminalBranchChangedEvent) => void): () => void
  start(input: TerminalStartInput): Promise<void>
  /** T54 · Whether a Claude session that skipped permissions resumes that way. Off by default. */
  resumeBypass?(): Promise<boolean>
  setResumeBypass?(enabled: boolean): Promise<boolean>
  /** Settings > Terminal: agents started in a pane skip their permission prompts (on by default). */
  agentsFullAccess?(): Promise<boolean>
  setAgentsFullAccess?(enabled: boolean): Promise<boolean>
  quitBehavior?(): Promise<import('./ipc/terminal').TerminalQuitBehavior>; setQuitBehavior?(mode: import('./ipc/terminal').TerminalQuitBehavior): Promise<import('./ipc/terminal').TerminalQuitBehavior>
  write(input: TerminalWriteInput): Promise<void>
  resize(input: TerminalResizeInput): Promise<void>
  stop(input: TerminalStopInput): Promise<void>
  restart(input: TerminalStopInput): Promise<void>
  attach(input: TerminalAttachInput): Promise<TerminalAttachResult>
  detach(input: TerminalDetachInput): Promise<TerminalDetachResult | void>; ack?(paneId: string, chars: number): Promise<void> | void; getTransportStats?(): import('./ipc/terminal').TerminalTransportStats
  status(paneId: string): Promise<TerminalStatusResult>
  onData(paneId: string, listener: (event: TerminalDataEvent) => void): () => void
  onExit(paneId: string, listener: (event: TerminalExitEvent) => void): () => void
  onActivity(paneId: string, listener: (event: TerminalActivityEvent) => void): () => void
}

export interface AgentApi {
  list(): Promise<AgentProfile[]>
  create(input: CreateAgentProfileInput): Promise<AgentProfile>
  update(id: string, input: UpdateAgentProfileInput): Promise<AgentProfile>
  delete(id: string): Promise<void>
  discover(forceRefresh?: boolean | 'first-run'): Promise<AgentReadiness[]>
  getReadiness(): Promise<AgentReadiness[]>
  /** The last nightly provider contract result; null when it cannot be read. */
  compatibility?(): Promise<import('../providerCompatibility').ProviderCompatibility | null>
}

export interface TaskApi {
  list(workspaceId: string): Promise<Task[]>
  create(input: CreateTaskInput): Promise<Task>
  update(id: string, input: UpdateTaskInput): Promise<Task>
  delete(id: string): Promise<void>
  reorder(input: ReorderTasksInput): Promise<Task[]>
  run(input: RunTaskInput): Promise<Task>
  verify(input: VerifyTaskInput): Promise<Task>
  executions(taskId: string): Promise<TaskExecution[]>
  onVerifyOutput(listener: (event: TaskVerifyOutputEvent) => void): () => void
  addDependency(input: { taskId: string; dependsOnTaskId: string }): Promise<Task>
  removeDependency(input: { taskId: string; dependsOnTaskId: string }): Promise<Task>
  getReady(workspaceId: string): Promise<string[]>
}

export interface GitApi {
  getBranch(input: import('./git').GitBranchInput): Promise<import('./git').GitBranchStatus>
  getStatus(input: import('./git').GitBranchInput): Promise<import('./git').GitControlStatus>
  getDiff(input: import('./git').GitDiffInput): Promise<import('./git').GitDiff>
  getDiffSummary(input: import('./git').GitDiffInput): Promise<import('./git').GitDiffSummary>
  getFileOriginal(input: import('./git').GitFileOriginalInput): Promise<import('./git').GitFileOriginal>
  getFileAtRef(input: import('./git').GitFileAtRefInput): Promise<import('./git').GitFileOriginal>
  /** OXE-185: the number of changed files (git status) of a scope, debounced in main; null when git cannot tell. */
  changedCount(input: { rootPath: string; refresh?: boolean }): Promise<number | null>
  onDiffUpdate(listener: (diff: import('./git').GitDiff) => void): () => void
}

export interface SearchApi {
  run(input: import('./search').SearchInput): Promise<import('./search').SearchResult>
  cancel(): Promise<void>
  listFiles(input: import('./search').SearchFilesInput): Promise<import('./search').SearchFilesResult>
}

export interface GitHubApi {
  /** With `poll` (OXE-516), a first reading still on its way answers at once with `pending: true`. */
  getCliStatus(input: import('./github').GitHubPollInput): Promise<GitHubCliStatus>
  getWorkspaceStatus(input: GitHubWorkspaceInput): Promise<GitHubWorkspaceStatus>
  fetch(input: GitHubWorkspaceInput): Promise<GitHubMessageResult>
  pullFfOnly(input: GitHubWorkspaceInput): Promise<GitHubMessageResult>
  stageAll(input: GitHubWorkspaceInput): Promise<GitHubMessageResult>
  unstageAll(input: GitHubWorkspaceInput): Promise<GitHubMessageResult>
  stageFile(input: GitHubFileInput): Promise<GitHubMessageResult>
  unstageFile(input: GitHubFileInput): Promise<GitHubMessageResult>
  commit(input: GitHubCommitInput): Promise<GitHubMessageResult>
  generateCommitMessage(input: GitHubWorkspaceInput): Promise<GitHubMessageResult>
  push(input: GitHubWorkspaceInput): Promise<GitHubMessageResult>
  commitAndPush(input: GitHubCommitInput): Promise<GitHubMessageResult>
  listBranches(input: GitHubWorkspaceInput): Promise<GitHubBranch[]>
  createBranch(input: GitHubCreateBranchInput): Promise<GitHubMessageResult>
  checkoutBranch(input: GitHubCheckoutBranchInput): Promise<GitHubMessageResult>
  listWorktrees(input: GitHubWorkspaceInput): Promise<import('./github').GitHubWorktree[]>
  createWorktree(input: import('./github').GitHubCreateWorktreeInput): Promise<GitHubMessageResult>
  removeWorktree(input: import('./github').GitHubRemoveWorktreeInput): Promise<GitHubMessageResult>
  resolveWorktreeBase(input: import('./github').GitHubWorkspaceInput): Promise<import('./github').GitHubWorktreeBase>
  getWorktreeStatus(input: import('./github').GitHubWorktreePathInput): Promise<import('./github').GitHubWorktreeStatus>
  getRepoConfig(input: { rootPath: string }): Promise<import('./repo-config').RepoConfigSnapshot>
  scanWorktreeCleanup(input: import('./worktree-cleanup').WorktreeCleanupScanInput): Promise<import('./worktree-cleanup').WorktreeCleanupCandidate[]>
  removeWorktreeCleanup(input: import('./worktree-cleanup').WorktreeCleanupRemoveInput): Promise<import('./worktree-cleanup').WorktreeCleanupRemoveResult[]>
  /** A63: every non-main worktree of a repository, merged first then oldest first. */
  listWorktreesPanel(input: { rootPath: string }): Promise<import('../../electron/main/services/github/worktrees-panel').WorktreesPanelRow[]>
  /** A63: the guarded Remove; a refusal comes back as { ok: false, refusal } with a C3 code. */
  removeWorktreePanel(input: { rootPath: string; path: string; deleteBranch: boolean; confirmUnmerged?: boolean }): Promise<import('../../electron/main/services/github/worktrees-panel').WorktreesPanelRemoveResult>
  /** Approves the hook script whose hash the user was shown; refused if the file changed since. */
  approveRepoHook(input: { rootPath: string; kind: import('./repo-config').RepoHookKind; contentHash: string }): Promise<import('./repo-config').RepoConfigSnapshot>
  listPullRequests(input: GitHubPullRequestListInput): Promise<GitHubPullRequest[]>
  createPullRequest(input: GitHubCreatePullRequestInput): Promise<GitHubMessageResult>
  /** With `poll` (OXE-516), a first reading still on its way answers at once with `{ pending: true }`. */
  getPullRequestStatus(input: import('./github').GitHubPollInput): Promise<import('./github').GitHubPrStatus | import('./github').GitHubPending | null>
  setPullRequestAutoMerge(input: import('./github').GitHubPrAutoMergeInput): Promise<GitHubMessageResult>
  listCommits(input: GitHubWorkspaceInput): Promise<GitHubCommit[]>
  getCommitDetails(input: GitHubCommitDetailsInput): Promise<GitHubCommitDetails>
  listReleases(input: GitHubWorkspaceInput): Promise<GitHubRelease[]>
  createRelease(input: GitHubCreateReleaseInput): Promise<GitHubMessageResult>
  listWorkflows(input: GitHubWorkspaceInput): Promise<GitHubWorkflow[]>
  listWorkflowRuns(input: GitHubWorkspaceInput): Promise<GitHubWorkflowRun[]>
  getWorkflowRunDetails(input: { rootPath: string; runId: number }): Promise<GitHubWorkflowRunDetails>
  runWorkflow(input: GitHubWorkflowRunInput): Promise<GitHubMessageResult>
  rerunRun(input: { rootPath: string; runId: number; failedOnly: boolean }): Promise<GitHubMessageResult>
  getRunLogs(input: { rootPath: string; runId: number; failedOnly: boolean }): Promise<{ logs: string; truncated: boolean; bytes: number }>
  listCheckpoints(input: GitHubWorkspaceInput): Promise<GitHubCheckpoint[]>
  createCheckpoint(input: GitHubCreateCheckpointInput): Promise<GitHubCheckpoint>
  restoreCheckpoint(input: GitHubRestoreCheckpointInput): Promise<GitHubMessageResult>
  deleteCheckpoint(input: GitHubDeleteCheckpointInput): Promise<GitHubMessageResult>
  listConnectedRepositories(input: GitHubWorkspaceInput): Promise<GitHubConnectedRepository[]>
  connectRepository(input: GitHubConnectRepositoryInput): Promise<GitHubConnectedRepository>
}

/** What the Edit menu can ask of the focused field; the keyboard does the same without asking. */
export const EDIT_COMMANDS = ['undo', 'redo', 'cut', 'copy', 'paste', 'selectAll'] as const
export type EditCommand = typeof EDIT_COMMANDS[number]

export interface ClipboardApi {
  saveImageToTemp(): Promise<string | null>
  readText(): Promise<string>
  writeText(text: string): Promise<boolean>
  /** Runs the command on the window's focused field. False when the command is not one of EDIT_COMMANDS. */
  edit?(command: EditCommand): Promise<boolean>
}

export interface AgentNotificationPayload {
  title: string
  body: string
  /** Pane to focus when the user clicks the notification. */
  paneId: string
  workspaceId: string
  /** What the notification is about; the main process picks the image. Without it, the app icon. */
  icon?: import('./app').NotificationIcon
  /** No sound (a finished notice while Settings › Notifications has the finish sound off). Without it, the system sound. */
  silent?: boolean
}

export interface AgentHooksApi {
  status(): Promise<import('./agent-hooks').AgentHooksStatus[]>
  install(agent: import('./agent-hooks').AgentHookAgent): Promise<import('./agent-hooks').AgentHooksStatus>
  remove(agent: import('./agent-hooks').AgentHookAgent): Promise<import('./agent-hooks').AgentHooksStatus>
  /** Pane status pushed by an agent's own lifecycle hooks. */
  onStatus(listener: (event: import('./agent-hooks').AgentHookStatusEvent) => void): () => void
  /** The directory an agent session reports working in, sent when it changes. */
  onLocation(listener: (event: import('./agent-hooks').AgentHookLocationEvent) => void): () => void
}

export interface NotificationsApi {
  notify(payload: AgentNotificationPayload): Promise<boolean>
  /** Tells the main process whether Settings › Desktop notifications is on; off, main shows none (OXE-368). */
  setEnabled(enabled: boolean): Promise<void>
  onActivate(listener: (payload: { paneId: string; workspaceId: string }) => void): () => void
}

export interface OxeIntegrationApi {
  detect(force?: boolean): Promise<import('./oxe').OxeDetect>
  status(rootPath: string, force?: boolean): Promise<import('./oxe').OxeStatusResult>
  /** Cheap, versioned summary for the hot path (oxe-cc ≥ 1.13; falls back to full status detection otherwise). */
  statusSummary(rootPath: string, force?: boolean): Promise<import('./oxe').OxeSummaryResult>
  /** Legacy fire-and-forget: opens the dashboard in the external browser. */
  openDashboard(rootPath: string): Promise<{ ok: boolean; error: string | null }>
  /** Start (or reuse) an embedded dashboard server and return its URL/port (oxe-cc ≥ 1.14). */
  startDashboard(rootPath: string): Promise<import('./oxe').OxeDashboardHandle>
  /** Kill the embedded dashboard server for a workspace root. */
  stopDashboard(rootPath: string): Promise<{ ok: boolean }>
  /** Watch the workspace's .oxe/ for changes; fires onEventsChanged. */
  watchEvents(rootPath: string): Promise<{ ok: boolean }>
  unwatchEvents(rootPath: string): Promise<{ ok: boolean }>
  onEventsChanged(listener: (payload: { rootPath: string }) => void): () => void
}

export interface CopilotApi {
  /** Global Copilot AI-Credits snapshot for the gh-authenticated account. */
  credits(force?: boolean): Promise<import('./copilot').CopilotCredits>
}

export interface AgentCreditsApi {
  /** Per-provider quota snapshot (Claude/Codex). Hidden for unsupported providers. */
  get(input: import('./agentCredits').AgentCreditsInput): Promise<import('./agentCredits').AgentCreditsSnapshot>
}

export interface ContextUsageApi {
  /** Live context-window % for a pane's provider (Claude/Codex/Copilot). */
  get(input: import('./contextUsage').ContextUsageInput): Promise<import('./contextUsage').ContextUsageChip>
}

export interface AppUpdateApi {
  getUpdateState(): Promise<import('./updater').AppUpdateState>
  checkForUpdates(): Promise<import('./updater').AppUpdateState>
  quitAndInstall(): Promise<boolean>
  /** Downloads an available update when the mode does not do it on its own. */
  downloadUpdate?(): Promise<import('./updater').AppUpdateState>
  setUpdatePreferences?(preferences: import('./updater').AppUpdatePreferences): Promise<import('./updater').AppUpdateState>
  onUpdateState(listener: (state: import('./updater').AppUpdateState) => void): () => void
  /** Mirrors the person's light/dark choice into the native window; resolves to the mode in effect. */
  setAppearance?(mode: 'system' | 'light' | 'dark'): Promise<'light' | 'dark'>
  /** Tells the main process which language the interface shows, for native dialogs and notifications. */
  setLanguage?(language: import('../i18n').Language): Promise<void>
  /** Zooms the whole window (0.9–1.25) and saves it for the next start; resolves to the factor in effect. */
  setUiScale?(factor: number): Promise<number>
}

/** F6 (ccr-f6-conversation.md §A19, §A22): one conversation tab with its count; null when a count has no number. */
export interface ThreadToolTabEntry {
  tab: 'conversation' | 'queries' | 'containers' | 'changes'
  count: number | null
}
/** F6 A22 (T77): a background shell of a conversation, the agent's or OXESpace's own. */
export interface ThreadBackgroundShell {
  id: string
  command: string
  startedBy: 'agent' | 'oxespace'
  state: 'running' | 'stopped' | 'unknown'
  exitCode?: number | null
  since: number
  tail: string[]
  canStop: boolean
}
/** F6: steer with a queued message, the tool tabs and the background shells, with their { threadId } pushes. */
export interface ThreadCockpitApi {
  steerQueued(id: string, itemId: string): Promise<void>
  toolTabs(id: string): Promise<ThreadToolTabEntry[]>
  background(id: string): Promise<ThreadBackgroundShell[]>
  onToolTabsChanged(listener: (event: { threadId: string }) => void): () => void
  onBackgroundChanged(listener: (event: { threadId: string }) => void): () => void
}

export interface OxeApi {
  agentRuntime?: import('./agent-runtime').AgentRuntimeApi
  agentAccount?: import('./agentAuth').AgentAccountApi
  thread?: import('./thread').ThreadApi & ThreadCockpitApi
  factory: import('./factory').FactoryApi
  delegation: import('./delegation').DelegationApi
  app: {
    version: string
    /** Host OS, so renderer code can build platform-correct shell commands. */
    platform: NodeJS.Platform
    /** Windows OS build number (e.g. 26200 on Win 11 24H2) for xterm ConPTY compatibility; undefined off Windows. */
    windowsBuildNumber?: number
    /** The operating system's locale (Electron's app.getLocale()), which picks the default interface language. */
    locale: string
    /** OXE-411 · OXESPACE_TERM_LEVERS when set, a comma list (shared/terminal-levers.ts); absent, the default levers. */
    termLevers?: string
  } & AppUpdateApi & import('./app').AppInfoApi
  workspace: WorkspaceApi
  terminal: TerminalApi
  agent: AgentApi
  tasks: TaskApi
  fs: FileSystemApi
  git: GitApi
  search: SearchApi
  github: GitHubApi
  pullRequest?: import('./pull-request').PullRequestApi
  worktreesPanel?: {
    list(input: { rootPath: string }): Promise<import('../../electron/main/services/github/worktrees-panel').WorktreesPanelRow[]>
    remove(input: { rootPath: string; path: string; deleteBranch: boolean; confirmUnmerged?: boolean }): Promise<import('../../electron/main/services/github/worktrees-panel').WorktreesPanelRemoveResult>
  }
  integration: IntegrationApi
  clipboard: ClipboardApi
  notifications: NotificationsApi
  approvals?: import('./approvals').ApprovalsApi
  agentPermissions?: import('./agent-permissions').AgentPermissionsApi
  activity?: import('./activity').ActivityApi
  agentHooks: AgentHooksApi
  oxeQuery: import('./oxequery').OxeQueryApi
  oxePod: import('./oxepod').OxePodApi
  remote?: import('./remote').RemoteApi
  oxe: OxeIntegrationApi
  copilot: CopilotApi
  agentCredits: AgentCreditsApi
  contextUsage: ContextUsageApi
  background: BackgroundApi
  session: SessionApi
  skill: SkillApi
  mcp: McpApi
  mcpInternal: McpInternalApi & import('./mcp-tools').McpToolGroupsApi
  agentState: import('./agent-state').AgentStateApi
  agents: import('./ipc/agents').AgentsApi
  browserPreview: import('./browser-preview').BrowserPreviewApi
  oxeContext: OxeContextApi
  diagnostics: import('./diagnostics').DiagnosticsApi
  policy: import('../policy').PolicyApi
  dataExport: DataExportApi
  httpAudit: import('./http-audit').HttpAuditApi
  android?: AndroidApi
  schedules?: SchedulesApi
  agentActivity: import('./agent-activity').AgentActivityApi
  paneConversation?: PaneConversationApi
  featureUsage: FeatureUsageApi
  hostsProxy: import('./hosts-proxy').HostsProxyApi
  repository?: import('./repo-config').RepositoryWorktreeTemplateApi
  remoteHosts?: import('./remote-hosts').RemoteHostsApi
  oxeAgents?: import('./ipc/oxe-agents').OxeAgentsApi
  channel?: import('./channel').ChannelApi
  media?: import('./media').MediaApi
}

export type PaneConversationPageResult =
  | import('../remote/protocol').RemotePaneConversationPage
  | { error: 'no-conversation' }
  | { error: 'conversation-changed'; reason?: 'new-session' | 'rewritten' }

export interface PaneConversationApi {
  has(paneId: string): Promise<boolean>
  page(input: import('../remote/protocol').RemotePaneConversationArgs): Promise<PaneConversationPageResult>
  watch(paneId: string): Promise<void>
  unwatch(paneId: string): Promise<void>
  onChanged(listener: (event: { paneId: string }) => void): () => void
}

export interface McpInternalApi {
  getStatus(): Promise<import('./mcp-internal').InternalMcpStatus>
  regenerateToken(): Promise<import('./mcp-internal').InternalMcpStatus>
  onWebPreview(listener: (event: import('./mcp-internal').InternalMcpWebPreviewEvent) => void): () => void
  onWorktreeChanged(listener: (event: import('./mcp-internal').InternalMcpWorktreeChangedEvent) => void): () => void
  /** Recent changes agents made through the OXESpace MCP tools, newest first. */
  actionAudit(limit?: number): Promise<import('./mcp-internal').AgentActionEntry[]>
  /** Saves every audit entry still kept as JSON lines; the path, or null when the person cancels. */
  exportAudit(): Promise<string | null>
}

/** R0b: the features removed in 1.5.0 whose data the one-time export saves or names. */
export type RemovedFeatureId = 'codegraph' | 'semantic' | 'rtk' | 'memory' | 'linear' | 'teams' | 'automations' | 'docs' | 'oxepost' | 'oxepod' | 'work'

/** Whether this install used a removed feature; only booleans leave main. */
export interface RemovedFeatureUse {
  id: RemovedFeatureId
  hadData: boolean
  hadSettings: boolean
}

/** What the notice band and Settings › Data show about the one-time export. */
export interface DataExportState {
  /** The newest export file, or null when none was written. */
  file: string | null
  exportedAt: string | null
  shownNotice: boolean
  /** True when the database before the first 1.5.0 start was a 1.4 one (versions 1–91). */
  upgrade: boolean
  /** The last failure of this app run, or null. */
  error: string | null
  removed: RemovedFeatureUse[]
}

/** R0b: the window never sends a path; open and reveal act on the newest export file and do nothing without one. */
export interface DataExportApi {
  state(): Promise<DataExportState>
  markNoticeShown(): Promise<void>
  /** Writes a new export file; its path, or null when it could not be written. */
  exportAgain(): Promise<{ file: string | null }>
  open(): Promise<void>
  reveal(): Promise<void>
}

export interface OxeContextApi {
  buildPaneManifest(input: { workspaceId: string; paneId: string }): Promise<string>
}

export interface IntegrationApi {
  listGroups(input?: { workspaceId?: string | null }): Promise<IntegrationGroup[]>
  createGroup(input: CreateIntegrationGroupInput): Promise<IntegrationGroup>
  updateGroup(input: UpdateIntegrationGroupInput): Promise<IntegrationGroup>
  deleteGroup(groupId: string): Promise<void>
  addMember(input: AddIntegrationMemberInput): Promise<IntegrationGroup>
  updateMember(input: UpdateIntegrationMemberInput): Promise<IntegrationGroup>
  removeMember(memberId: string): Promise<IntegrationGroup>
  attachSession(input: AttachIntegrationSessionInput): Promise<IntegrationSession>
  listHandoffs(groupId: string): Promise<IntegrationHandoff[]>
  createHandoff(input: CreateIntegrationHandoffInput): Promise<IntegrationHandoff>
  updateHandoff(input: import('./integration').UpdateIntegrationHandoffInput): Promise<IntegrationHandoff>
  buildContext(input: IntegrationContextInput): Promise<IntegrationContextResult>
}

export interface BackgroundApi {
  list(workspaceId: string): Promise<import('./background').BackgroundJob[]>
  start(input: import('./background').StartBackgroundJobInput): Promise<import('./background').BackgroundJob>
  stop(jobId: string): Promise<void>
  remove(jobId: string): Promise<void>
  getOutput(jobId: string): Promise<import('./background').BackgroundJobOutputChunk>
  onOutput(listener: (event: import('./background').BackgroundJobOutputEvent) => void): () => void
  onUpdate(listener: (event: import('./background').BackgroundJobUpdateEvent) => void): () => void
}

export interface SessionApi {
  list(input: import('./session').SessionListInput): Promise<import('./session').SessionSummary[]>
  onPartial(listener: (event: import('./session').SessionListPartialEvent) => void): () => void
  fork(input: import('./session').ForkSessionInput): Promise<import('./session').ForkSessionResult>
  delete(input: { workspaceRootPath: string; sessionId: string; provider: import('./agent').AgentProvider }): Promise<boolean>
  cleanup(input: { workspaceId: string; workspaceRootPath: string; provider: import('./agent').AgentProvider }): Promise<number>
  /** Full-text search across the native Claude Code and Codex transcripts. */
  search(input: import('./session-search').SessionSearchInput): Promise<import('./session-search').SessionSearchResult>
}

export interface SkillApi {
  list(input?: { workspaceRootPath?: string }): Promise<import('./skill').SkillDefinition[]>
  get(name: string): Promise<import('./skill').SkillDefinition | null>
  invoke(input: import('./skill').InvokeSkillInput): Promise<void>
  create(input: import('./skill').CreateSkillInput): Promise<import('./skill').SkillDefinition>
  onChange(listener: () => void): () => void
}

export type { McpApi } from './mcp'
import type { McpApi } from './mcp'

export type { SchedulesApi } from './schedules-api'
import type { SchedulesApi } from './schedules-api'
export type { AndroidMirrorDevice, AndroidApkPick, AndroidActionOutcome, AndroidMirrorStatus, AndroidMirrorFrame, AndroidApi } from './android'
import type { AndroidApi } from './android'

export interface FeatureUsageApi {
  state(): Promise<import('../feature-usage').FeatureUsageStatus>
  setEnabled(input: { enabled: boolean; clear?: boolean }): Promise<import('../feature-usage').FeatureUsageStatus | void>
  export(): Promise<{ path: string } | null>
  clear(): Promise<import('../feature-usage').FeatureUsageStatus | void>
  record(feature: import('../feature-usage').FeatureUsageKey): Promise<void>
  onChanged(listener: (status?: import('../feature-usage').FeatureUsageStatus) => void): () => void
}

export type { HostsProxyRow, HostsProxyStateKind, HostsProxyStatus, HostsProxyApi } from './hosts-proxy'
