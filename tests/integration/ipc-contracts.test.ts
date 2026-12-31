import { describe, expect, test } from 'vitest'
import { IPC_CHANNELS } from '../../shared/types/ipc'
import { MCP_COVERAGE } from '../../shared/mcp-coverage'
import { createOxeApi } from '../../electron/preload/api'
import {
  parseTaskReorderInput,
  parseTerminalResizeInput,
  parseTerminalWriteInput,
  parseUpdateWorkspaceEditorStateInput,
  parseUpdateWorkspaceSettingsInput,
  parseWorkspaceCreateInput,
  parseGitHubWorkspaceInput,
  parseGitHubCommitInput,
  parseGitHubFileInput,
  parseGitHubCreateCheckpointInput,
  parseGitHubDeleteCheckpointInput
} from '../../electron/main/ipc/validation'

describe('ipc contracts', () => {
  test('the renderer can read scoped receipts on the stable wire channel, excluded from MCP tools', async () => {
    const calls: unknown[][] = []
    const api = createOxeApi({
      invoke: async (...args) => { calls.push(args); return [] },
      on: () => undefined,
      removeListener: () => undefined
    })
    await api.agentActivity.mcpTimeline?.('thread-1')
    expect(calls).toEqual([['agent-activity:mcp-timeline', 'thread-1']])
    const matches = Object.values(MCP_COVERAGE).filter(rule => rule.ipc?.includes('mcpReceipts.timeline'))
    expect(matches).toHaveLength(1)
    expect(matches[0]).toHaveProperty('excluded')
  })

  test('uses stable app update channel names, and has no semantic group (R2)', () => {
    expect(IPC_CHANNELS.app.getUpdateState).toBe('app:get-update-state')
    expect(IPC_CHANNELS.app.checkForUpdates).toBe('app:check-for-updates')
    expect(IPC_CHANNELS.app.quitAndInstall).toBe('app:quit-and-install')
    expect(IPC_CHANNELS.app.onUpdateState).toBe('app:update-state')
    expect(IPC_CHANNELS).not.toHaveProperty('semantic')
  })

  test('F11: uses stable featureUsage and hostsProxy channel names', () => {
    expect(IPC_CHANNELS.featureUsage).toEqual({
      state: 'feature-usage:state',
      setEnabled: 'feature-usage:set-enabled',
      export: 'feature-usage:export',
      clear: 'feature-usage:clear',
      record: 'feature-usage:record',
      changed: 'feature-usage:changed'
    })
    expect(IPC_CHANNELS.hostsProxy).toEqual({
      state: 'hosts-proxy:state',
      setEnabled: 'hosts-proxy:set-enabled',
      clear: 'hosts-proxy:clear',
      retry: 'hosts-proxy:retry',
      changed: 'hosts-proxy:changed'
    })
  })

  test('R0b: uses stable data export channel names', () => {
    expect(IPC_CHANNELS.dataExport).toEqual({
      state: 'data-export:state',
      markNoticeShown: 'data-export:mark-notice-shown',
      exportAgain: 'data-export:export-again',
      open: 'data-export:open',
      reveal: 'data-export:reveal'
    })
  })

  test('uses stable 1.4 contract channel names', () => {
    expect(IPC_CHANNELS.app.connectivity).toBe('app:connectivity')
    expect(IPC_CHANNELS.app.onConnectivity).toBe('app:connectivity-changed')
    expect(IPC_CHANNELS.app.about).toBe('app:about')
    expect(IPC_CHANNELS.app.closeRequested).toBe('app:close-requested')
    expect(IPC_CHANNELS.app.closeAnswer).toBe('app:close-answer')
    expect(IPC_CHANNELS.thread.runningForClose).toBe('thread:running-for-close')
    expect(IPC_CHANNELS.thread.pendingRequestsAll).toBe('thread:pending-requests-all')
    expect(IPC_CHANNELS.thread.respondPending).toBe('thread:respond-pending')
  })

  test('CR-F4-7: uses stable place channel names (ccr-f4-places-pr.md §Contract, §A14 Undo)', () => {
    expect(IPC_CHANNELS.thread).toMatchObject({
      places: 'thread:places',
      placeDiff: 'thread:place-diff',
      placeRead: 'thread:place-read',
      resolvePath: 'thread:resolve-path',
      placeDriftAnswer: 'thread:place-drift-answer',
      placeUndo: 'thread:place-undo',
      placeRestore: 'thread:place-restore',
      placeDiscard: 'thread:place-discard',
      panes: 'thread:panes',
      collisions: 'thread:collisions',
      agentSummary: 'thread:agent-summary',
      placesChanged: 'thread:places-changed'
    })
  })

  test('uses stable workspace and terminal channel names', () => {
    expect(IPC_CHANNELS.workspace.create).toBe('workspace:create')
    expect(IPC_CHANNELS.workspace.shellProfiles).toBe('workspace:shell-profiles')
    expect(IPC_CHANNELS.workspace.closePane).toBe('workspace:close-pane')
    expect(IPC_CHANNELS.workspace.updatePaneType).toBe('workspace:update-pane-type')
    expect(IPC_CHANNELS.workspace.updateEditorState).toBe('workspace:update-editor-state')
    expect(IPC_CHANNELS.workspace.updateReviewState).toBe('workspace:update-review-state')
    expect(IPC_CHANNELS.workspace.updateSettings).toBe('workspace:update-settings')
    expect(IPC_CHANNELS.workspace.pickFolder).toBe('workspace:pick-folder')
    expect(IPC_CHANNELS.terminal.write).toBe('terminal:write')
    expect(IPC_CHANNELS.terminal.resize).toBe('terminal:resize')
  })

  test('uses stable agent channel names', () => {
    expect(IPC_CHANNELS.agent.list).toBe('agent:list')
    expect(IPC_CHANNELS.agent.create).toBe('agent:create')
    expect(IPC_CHANNELS.agent.update).toBe('agent:update')
    expect(IPC_CHANNELS.agent.delete).toBe('agent:delete')
    expect(IPC_CHANNELS.agent.discover).toBe('agent:discover')
    expect(IPC_CHANNELS.agent.getReadiness).toBe('agent:get-readiness')
  })

  test('uses stable tasks channel names', () => {
    expect(IPC_CHANNELS.tasks.list).toBe('tasks:list')
    expect(IPC_CHANNELS.tasks.create).toBe('tasks:create')
    expect(IPC_CHANNELS.tasks.update).toBe('tasks:update')
    expect(IPC_CHANNELS.tasks.delete).toBe('tasks:delete')
    expect(IPC_CHANNELS.tasks.reorder).toBe('tasks:reorder')
    expect(IPC_CHANNELS.tasks.run).toBe('tasks:run')
    expect(IPC_CHANNELS.tasks.verify).toBe('tasks:verify')
    expect(IPC_CHANNELS.tasks.executions).toBe('tasks:executions')
    expect(IPC_CHANNELS.tasks.onVerifyOutput).toBe('tasks:verify-output')
  })

  test('uses stable filesystem channel names', () => {
    expect(IPC_CHANNELS.fs.listTree).toBe('fs:list-tree')
    expect(IPC_CHANNELS.fs.readFile).toBe('fs:read-file')
    expect(IPC_CHANNELS.fs.watchFile).toBe('fs:watch-file')
    expect(IPC_CHANNELS.fs.unwatchFile).toBe('fs:unwatch-file')
    expect(IPC_CHANNELS.fs.onFileChanged).toBe('fs:file-changed')
  })

  test('validates workspace create payloads', () => {
    expect(parseWorkspaceCreateInput({ rootPath: 'C:/repo', layout: '2x2', autoStart: true })).toEqual({
      rootPath: 'C:/repo',
      layout: '2x2',
      layoutPreset: undefined,
      defaultShellProfileId: undefined,
      name: undefined,
      themeId: undefined,
      uiDensity: undefined,
      autoStart: true
    })

    expect(() => parseWorkspaceCreateInput({ rootPath: 'C:/repo', layout: '8x8' })).toThrow('layout')
    expect(parseWorkspaceCreateInput({ rootPath: 'C:/repo', layoutPreset: 6, themeId: 'nord', uiDensity: 'comfortable' })).toMatchObject({
      rootPath: 'C:/repo',
      layoutPreset: 6,
      themeId: 'nord',
      uiDensity: 'comfortable'
    })

    expect(parseWorkspaceCreateInput({
      rootPath: 'C:/repo',
      agentBindings: [{ paneIndex: 1, shellProfileId: 'builtin-powershell' }]
    })).toMatchObject({
      agentBindings: [{ paneIndex: 1, shellProfileId: 'builtin-powershell' }]
    })
  })

  test('validates terminal payloads', () => {
    expect(parseTerminalWriteInput({ paneId: 'pane-1', data: 'echo ok\r' })).toEqual({
      paneId: 'pane-1',
      data: 'echo ok\r'
    })
    expect(parseTerminalResizeInput({ paneId: 'pane-1', cols: 120, rows: 32 })).toEqual({
      paneId: 'pane-1',
      cols: 120,
      rows: 32
    })
    expect(() => parseTerminalResizeInput({ paneId: 'pane-1', cols: 0, rows: 32 })).toThrow('cols')
  })

  test('validates workspace editor state payloads', () => {
    expect(parseUpdateWorkspaceEditorStateInput({ workspaceId: 'workspace-1', editorVisible: true, editorWidthPercent: 40 })).toEqual({
      workspaceId: 'workspace-1',
      editorVisible: true,
      editorExpanded: undefined,
      editorWidthPercent: 40
    })
    expect(() => parseUpdateWorkspaceEditorStateInput({ workspaceId: 'workspace-1', editorWidthPercent: 110 })).toThrow('editorWidthPercent')
  })

  test('validates workspace settings payloads', () => {
    expect(parseUpdateWorkspaceSettingsInput({ workspaceId: 'workspace-1', themeId: 'amber', uiDensity: 'comfortable', layoutPreset: 10 })).toEqual({
      workspaceId: 'workspace-1',
      themeId: 'amber',
      uiDensity: 'comfortable',
      defaultShellProfileId: undefined,
      layoutPreset: 10,
      applyShellToIdlePanes: undefined
    })
    expect(() => parseUpdateWorkspaceSettingsInput({ workspaceId: 'workspace-1', themeId: 'wrong' })).toThrow('themeId')
    expect(() => parseUpdateWorkspaceSettingsInput({ workspaceId: 'workspace-1', layoutPreset: 3 })).toThrow('layoutPreset')
  })

  test('validates task reorder payloads', () => {
    expect(parseTaskReorderInput({ workspaceId: 'workspace-1', column: 'done', orderedIds: ['a', 'b'] })).toEqual({
      workspaceId: 'workspace-1',
      column: 'done',
      orderedIds: ['a', 'b']
    })
    expect(() => parseTaskReorderInput({ workspaceId: 'workspace-1', column: 'later', orderedIds: [] })).toThrow('column')
  })

  test('uses stable github channel names', () => {
    expect(IPC_CHANNELS.github.getCliStatus).toBe('github:get-cli-status')
    expect(IPC_CHANNELS.github.getWorkspaceStatus).toBe('github:get-workspace-status')
    expect(IPC_CHANNELS.github.fetch).toBe('github:fetch')
    expect(IPC_CHANNELS.github.pullFfOnly).toBe('github:pull-ff-only')
    expect(IPC_CHANNELS.github.stageAll).toBe('github:stage-all')
    expect(IPC_CHANNELS.github.unstageAll).toBe('github:unstage-all')
    expect(IPC_CHANNELS.github.stageFile).toBe('github:stage-file')
    expect(IPC_CHANNELS.github.unstageFile).toBe('github:unstage-file')
    expect(IPC_CHANNELS.github.commit).toBe('github:commit')
    expect(IPC_CHANNELS.github.generateCommitMessage).toBe('github:generate-commit-message')
    expect(IPC_CHANNELS.github.push).toBe('github:push')
    expect(IPC_CHANNELS.github.commitAndPush).toBe('github:commit-and-push')
    expect(IPC_CHANNELS.github.listBranches).toBe('github:list-branches')
    expect(IPC_CHANNELS.github.createBranch).toBe('github:create-branch')
    expect(IPC_CHANNELS.github.checkoutBranch).toBe('github:checkout-branch')
    expect(IPC_CHANNELS.github.listPullRequests).toBe('github:list-pull-requests')
    expect(IPC_CHANNELS.github.createPullRequest).toBe('github:create-pull-request')
    expect(IPC_CHANNELS.github.listCommits).toBe('github:list-commits')
    expect(IPC_CHANNELS.github.getCommitDetails).toBe('github:get-commit-details')
    expect(IPC_CHANNELS.github.listReleases).toBe('github:list-releases')
    expect(IPC_CHANNELS.github.createRelease).toBe('github:create-release')
    expect(IPC_CHANNELS.github.listWorkflows).toBe('github:list-workflows')
    expect(IPC_CHANNELS.github.listWorkflowRuns).toBe('github:list-workflow-runs')
    expect(IPC_CHANNELS.github.runWorkflow).toBe('github:run-workflow')
    expect(IPC_CHANNELS.github.listCheckpoints).toBe('github:list-checkpoints')
    expect(IPC_CHANNELS.github.createCheckpoint).toBe('github:create-checkpoint')
    expect(IPC_CHANNELS.github.restoreCheckpoint).toBe('github:restore-checkpoint')
    expect(IPC_CHANNELS.github.deleteCheckpoint).toBe('github:delete-checkpoint')
    expect(IPC_CHANNELS.github.listConnectedRepositories).toBe('github:list-connected-repositories')
    expect(IPC_CHANNELS.github.connectRepository).toBe('github:connect-repository')
  })

  test('uses stable httpAudit channel names', () => {
    expect(IPC_CHANNELS.httpAudit).toEqual({
      list: 'http-audit:list'
    })
  })

  test('uses stable agentActivity channel names', () => {
    expect(IPC_CHANNELS.agentActivity).toEqual({
      list: 'agent-activity:list',
      detail: 'agent-activity:detail',
      badge: 'agent-activity:badge',
      changed: 'agentActivity:changed'
    })
  })

  test('F5: uses stable browserPreview grant/device and android mirror channel names', () => {
    expect(IPC_CHANNELS.browserPreview.revokeGrant).toBe('browser-preview:revoke-grant')
    expect(IPC_CHANNELS.browserPreview.setDevice).toBe('browser-preview:set-device')
    expect(IPC_CHANNELS.android.status).toBe('android:status')
    expect(IPC_CHANNELS.android.setAgentsCanSee).toBe('android:set-agents-can-see')
  })

  test('validates github payloads', () => {
    expect(parseGitHubWorkspaceInput({ workspaceId: 'w-1', rootPath: 'C:/repo' })).toEqual({ workspaceId: 'w-1', rootPath: 'C:/repo' })
    expect(() => parseGitHubWorkspaceInput({ workspaceId: '', rootPath: 'C:/repo' })).toThrow('workspaceId')

    expect(parseGitHubCommitInput({ workspaceId: 'w-1', rootPath: 'C:/repo', message: 'init' })).toEqual({ workspaceId: 'w-1', rootPath: 'C:/repo', message: 'init' })
    expect(() => parseGitHubCommitInput({ workspaceId: 'w-1', rootPath: 'C:/repo', message: '' })).toThrow('message')

    expect(parseGitHubFileInput({ workspaceId: 'w-1', rootPath: 'C:/repo', path: 'src\\file.ts' })).toEqual({ workspaceId: 'w-1', rootPath: 'C:/repo', path: 'src/file.ts' })
    expect(() => parseGitHubFileInput({ workspaceId: 'w-1', rootPath: 'C:/repo', path: '../secret' })).toThrow('inside the workspace')
    expect(() => parseGitHubFileInput({ workspaceId: 'w-1', rootPath: 'C:/repo', path: 'C:/secret' })).toThrow('inside the workspace')

    expect(parseGitHubCreateCheckpointInput({ workspaceId: 'w-1', rootPath: 'C:/repo', name: 'snap' })).toEqual({
      workspaceId: 'w-1', rootPath: 'C:/repo', name: 'snap', description: undefined
    })
    expect(() => parseGitHubCreateCheckpointInput({ workspaceId: 'w-1', rootPath: 'C:/repo', name: '' })).toThrow('name')

    expect(parseGitHubDeleteCheckpointInput({ checkpointId: 'cp-1' })).toEqual({ checkpointId: 'cp-1' })
    expect(() => parseGitHubDeleteCheckpointInput({ checkpointId: '' })).toThrow('checkpointId')
  })
})
