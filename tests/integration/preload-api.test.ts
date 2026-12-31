import { describe, expect, test, vi } from 'vitest'
import { IPC_CHANNELS } from '../../shared/types/ipc'
import { createOxeApi, type PreloadIpc } from '../../electron/preload/api'

describe('preload api', () => {
  test('passes review lookup intent without a typed command marker or attachments', async () => {
    const ipc = createFakeIpc(), api = createOxeApi(ipc)
    const request = { batchId: '2094d174-44b7-422c-880b-f9a03c6abd48', recipient: 'target', checkOnly: true }
    await api.thread!.sendReview!('thread-A', 'review', request)
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.thread.send, 'thread-A', 'review', [], undefined, request)
  })

  test('only requests turn metadata windows when explicitly negotiated', async () => {
    const ipc = createFakeIpc(), api = createOxeApi(ipc)
    await api.thread!.read('thread-A')
    await api.thread!.read('thread-A', 1)
    await api.thread!.history!('thread-A', 123, 50)
    await api.thread!.history!('thread-A', 123, 50, 1)
    expect(vi.mocked(ipc.invoke).mock.calls).toEqual([
      [IPC_CHANNELS.thread.read, 'thread-A'],
      [IPC_CHANNELS.thread.read, 'thread-A', 1],
      [IPC_CHANNELS.thread.history, 'thread-A', 123, 50],
      [IPC_CHANNELS.thread.history, 'thread-A', 123, 50, 1]
    ])
  })
  test('checks provider state through a dedicated read-only IPC method', async () => {
    const ipc = createFakeIpc(), api = createOxeApi(ipc)
    await api.thread!.observe!('thread-A')
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.thread.observe, 'thread-A')
    await api.thread!.observe!('thread-A', 'occ:example')
    expect(ipc.invoke).toHaveBeenLastCalledWith(IPC_CHANNELS.thread.observe, 'thread-A', 'occ:example')
    expect(ipc.invoke).toHaveBeenCalledTimes(2)
  })
  test('F11: exposes featureUsage and hostsProxy APIs without raw ipc access', async () => {
    const ipc = createFakeIpc(), api = createOxeApi(ipc)
    await api.featureUsage.state()
    await api.featureUsage.setEnabled({ enabled: true, clear: false })
    await api.featureUsage.export()
    await api.featureUsage.clear()
    await api.featureUsage.record('commandBar')
    await api.hostsProxy.state()
    await api.hostsProxy.setEnabled(true)
    await api.hostsProxy.clear()
    await api.hostsProxy.retry()
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.featureUsage.state)
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.featureUsage.setEnabled, { enabled: true, clear: false })
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.featureUsage.export)
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.featureUsage.clear)
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.featureUsage.record, 'commandBar')
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.hostsProxy.state)
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.hostsProxy.setEnabled, true)
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.hostsProxy.clear)
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.hostsProxy.retry)
    const usageListener = vi.fn(), proxyListener = vi.fn()
    api.featureUsage.onChanged(usageListener)
    api.hostsProxy.onChanged(proxyListener)
    expect(ipc.on).toHaveBeenCalledWith(IPC_CHANNELS.featureUsage.changed, expect.any(Function))
    expect(ipc.on).toHaveBeenCalledWith(IPC_CHANNELS.hostsProxy.changed, expect.any(Function))
  })
  test('exposes httpAudit API without raw ipc access', async () => {
    const ipc = createFakeIpc(), api = createOxeApi(ipc)
    await api.httpAudit.list({ workspaceId: 'ws-1' })
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.httpAudit.list, { workspaceId: 'ws-1' })
    expect(ipc.invoke).toHaveBeenCalledTimes(1)
  })

  test('exposes agentActivity API without raw ipc access', async () => {
    const ipc = createFakeIpc(), api = createOxeApi(ipc)
    await api.agentActivity.list({ sources: ['http'] })
    await api.agentActivity.detail('http:1')
    await api.agentActivity.badge({ connectionId: 'c-1' })
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.agentActivity.list, { sources: ['http'] })
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.agentActivity.detail, 'http:1')
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.agentActivity.badge, { connectionId: 'c-1' })
    expect(ipc.invoke).toHaveBeenCalledTimes(3)
  })

  test('F5: exposes browserPreview grant/device and android mirror APIs without raw ipc access', async () => {
    const ipc = createFakeIpc(), api = createOxeApi(ipc)
    await api.browserPreview.revokeGrant({ ownerKey: 'code:ws-1', tabId: 't-1' })
    await api.browserPreview.setDevice({ ownerKey: 'code:ws-1', tabId: 't-1', deviceId: 'pixel-8', rotated: false })
    await api.android!.status()
    await api.android!.setAgentsCanSee({ serial: 'emulator-5554', value: true })
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.browserPreview.revokeGrant, { ownerKey: 'code:ws-1', tabId: 't-1' })
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.browserPreview.setDevice, { ownerKey: 'code:ws-1', tabId: 't-1', deviceId: 'pixel-8', rotated: false })
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.android.status)
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.android.setAgentsCanSee, { serial: 'emulator-5554', value: true })
  })
  test('OXE-109: listens for main opening the Android device panel', () => {
    const ipc = createFakeIpc(), api = createOxeApi(ipc)
    const listener = vi.fn()
    api.android!.onOpenPanel!(listener)
    expect(ipc.on).toHaveBeenCalledWith(IPC_CHANNELS.android.openPanel, expect.any(Function))
  })
  test('exposes portable Thread import and export only through validated IPC methods', async () => {
    const ipc = createFakeIpc(), api = createOxeApi(ipc)
    await api.thread!.exportDraft!('sample')
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.thread.exportDraft, 'sample')
    await api.thread!.exportPortable!('thread-A')
    await api.thread!.importPortable!('thread-A')
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.thread.exportPortable, 'thread-A')
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.thread.importPortable, 'thread-A')
  })
  test('exposes the 1.4 contracts: connectivity, About and answering a pending request by generation', async () => {
    const ipc = createFakeIpc(), api = createOxeApi(ipc)
    await api.app.connectivity!()
    await api.app.about!()
    const input = { threadId: 'thread-A', requestId: 'request-1', generation: 3, response: { decision: 'accept' as const } }
    await api.thread!.respondPending!(input)
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.app.connectivity)
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.app.about)
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.thread.respondPending, input)
    expect(ipc.invoke).toHaveBeenCalledTimes(3)
    const listener = vi.fn()
    api.app.onConnectivity!(listener)
    expect(ipc.on).toHaveBeenCalledWith(IPC_CHANNELS.app.onConnectivity, expect.any(Function))
  })
  test('F26: subscribes to close requests and sends the answer as given', async () => {
    const ipc = createFakeIpc(), api = createOxeApi(ipc)
    const listener = vi.fn()
    const unsubscribe = api.app.onCloseRequested!(listener)
    expect(ipc.on).toHaveBeenCalledWith(IPC_CHANNELS.app.closeRequested, expect.any(Function))
    expect(typeof unsubscribe).toBe('function')
    await api.app.answerClose!({ requestId: 'r-1', answer: 'hold' })
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.app.closeAnswer, { requestId: 'r-1', answer: 'hold' })
  })
  test('exposes workspace and terminal APIs without raw ipc access', async () => {
    const ipc = createFakeIpc()
    const api = createOxeApi(ipc)

    await api.workspace.list()
    await api.workspace.create({ rootPath: 'C:/repo', layout: '1x1' })
    await api.workspace.pickFolder()
    await api.workspace.updatePaneType({ paneId: 'pane-1', type: 'editor' })
    await api.workspace.updateEditorState({ workspaceId: 'workspace-1', editorVisible: true, editorWidthPercent: 40 })
    await api.workspace.updateReviewState({ workspaceId: 'workspace-1', reviewPanelVisible: true, reviewPanelWidthPercent: 36 })
    await api.workspace.updateSettings({ workspaceId: 'workspace-1', themeId: 'nord', layoutPreset: 6 })
    await api.terminal.write({ paneId: 'pane-1', data: 'pwd\r' })
    await api.tasks.list('workspace-1')
    await api.tasks.create({ workspaceId: 'workspace-1', title: 'Task' })
    await api.fs.listTree({ workspaceId: 'workspace-1', rootPath: 'C:/repo' })
    await api.fs.readFile({ workspaceId: 'workspace-1', rootPath: 'C:/repo', relativePath: 'README.md' })
    await api.fs.watchFile({ workspaceId: 'workspace-1', rootPath: 'C:/repo', relativePath: 'README.md' })
    await api.fs.unwatchFile({ watchId: 'watch-1' })
    await api.git.getBranch({ workspaceId: 'workspace-1', rootPath: 'C:/repo' })

    await api.github.getCliStatus({ workspaceId: 'workspace-1', rootPath: 'C:/repo' })
    await api.github.getWorkspaceStatus({ workspaceId: 'workspace-1', rootPath: 'C:/repo' })
    await api.github.fetch({ workspaceId: 'workspace-1', rootPath: 'C:/repo' })
    await api.github.pullFfOnly({ workspaceId: 'workspace-1', rootPath: 'C:/repo' })
    await api.github.stageAll({ workspaceId: 'workspace-1', rootPath: 'C:/repo' })
    await api.github.unstageAll({ workspaceId: 'workspace-1', rootPath: 'C:/repo' })
    await api.github.stageFile({ workspaceId: 'workspace-1', rootPath: 'C:/repo', path: 'src/a.ts' })
    await api.github.unstageFile({ workspaceId: 'workspace-1', rootPath: 'C:/repo', path: 'src/a.ts' })
    await api.github.commit({ workspaceId: 'workspace-1', rootPath: 'C:/repo', message: 'init' })
    await api.github.generateCommitMessage({ workspaceId: 'workspace-1', rootPath: 'C:/repo' })
    await api.github.push({ workspaceId: 'workspace-1', rootPath: 'C:/repo' })
    await api.github.commitAndPush({ workspaceId: 'workspace-1', rootPath: 'C:/repo', message: 'init' })
    await api.github.listBranches({ workspaceId: 'workspace-1', rootPath: 'C:/repo' })
    await api.github.createBranch({ workspaceId: 'workspace-1', rootPath: 'C:/repo', name: 'feat/x' })
    await api.github.checkoutBranch({ workspaceId: 'workspace-1', rootPath: 'C:/repo', name: 'main' })
    await api.github.listPullRequests({ workspaceId: 'workspace-1', rootPath: 'C:/repo', state: 'open' })
    await api.github.createPullRequest({ workspaceId: 'workspace-1', rootPath: 'C:/repo', title: 'PR', body: '' })
    await api.github.listCommits({ workspaceId: 'workspace-1', rootPath: 'C:/repo' })
    await api.github.getCommitDetails({ workspaceId: 'workspace-1', rootPath: 'C:/repo', oid: 'abc123' })
    await api.github.listReleases({ workspaceId: 'workspace-1', rootPath: 'C:/repo' })
    await api.github.createRelease({ workspaceId: 'workspace-1', rootPath: 'C:/repo', tagName: 'v1.0.0' })
    await api.github.listWorkflows({ workspaceId: 'workspace-1', rootPath: 'C:/repo' })
    await api.github.listWorkflowRuns({ workspaceId: 'workspace-1', rootPath: 'C:/repo' })
    await api.github.getWorkflowRunDetails({ rootPath: 'C:/repo', runId: 123 })
    await api.github.runWorkflow({ workspaceId: 'workspace-1', rootPath: 'C:/repo', workflowId: 'wf-1' })
    await api.github.listCheckpoints({ workspaceId: 'workspace-1', rootPath: 'C:/repo' })
    await api.github.createCheckpoint({ workspaceId: 'workspace-1', rootPath: 'C:/repo', name: 'snap-1' })
    await api.github.restoreCheckpoint({ workspaceId: 'workspace-1', rootPath: 'C:/repo', checkpointId: 'cp-1' })
    await api.github.deleteCheckpoint({ checkpointId: 'cp-1' })
    await api.github.listConnectedRepositories({ workspaceId: 'workspace-1', rootPath: 'C:/repo' })
    await api.github.connectRepository({ workspaceId: 'workspace-1', rootPath: 'C:/repo', fullName: 'org/repo' })

    expect(api).not.toHaveProperty('ipcRenderer')
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.workspace.list)
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.workspace.create, { rootPath: 'C:/repo', layout: '1x1' })
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.workspace.pickFolder)
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.workspace.updatePaneType, { paneId: 'pane-1', type: 'editor' })
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.workspace.updateEditorState, { workspaceId: 'workspace-1', editorVisible: true, editorWidthPercent: 40 })
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.workspace.updateReviewState, { workspaceId: 'workspace-1', reviewPanelVisible: true, reviewPanelWidthPercent: 36 })
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.workspace.updateSettings, { workspaceId: 'workspace-1', themeId: 'nord', layoutPreset: 6 })
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.terminal.write, { paneId: 'pane-1', data: 'pwd\r' })
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.tasks.list, 'workspace-1')
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.tasks.create, { workspaceId: 'workspace-1', title: 'Task' })
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.fs.listTree, { workspaceId: 'workspace-1', rootPath: 'C:/repo' })
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.fs.readFile, { workspaceId: 'workspace-1', rootPath: 'C:/repo', relativePath: 'README.md' })
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.fs.watchFile, { workspaceId: 'workspace-1', rootPath: 'C:/repo', relativePath: 'README.md' })
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.fs.unwatchFile, { watchId: 'watch-1' })
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.git.getBranch, { workspaceId: 'workspace-1', rootPath: 'C:/repo' })
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.github.getCliStatus, { workspaceId: 'workspace-1', rootPath: 'C:/repo' })
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.github.getWorkspaceStatus, { workspaceId: 'workspace-1', rootPath: 'C:/repo' })
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.github.fetch, { workspaceId: 'workspace-1', rootPath: 'C:/repo' })
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.github.pullFfOnly, { workspaceId: 'workspace-1', rootPath: 'C:/repo' })
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.github.stageAll, { workspaceId: 'workspace-1', rootPath: 'C:/repo' })
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.github.unstageAll, { workspaceId: 'workspace-1', rootPath: 'C:/repo' })
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.github.stageFile, { workspaceId: 'workspace-1', rootPath: 'C:/repo', path: 'src/a.ts' })
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.github.unstageFile, { workspaceId: 'workspace-1', rootPath: 'C:/repo', path: 'src/a.ts' })
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.github.commit, { workspaceId: 'workspace-1', rootPath: 'C:/repo', message: 'init' })
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.github.generateCommitMessage, { workspaceId: 'workspace-1', rootPath: 'C:/repo' })
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.github.push, { workspaceId: 'workspace-1', rootPath: 'C:/repo' })
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.github.commitAndPush, { workspaceId: 'workspace-1', rootPath: 'C:/repo', message: 'init' })
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.github.listBranches, { workspaceId: 'workspace-1', rootPath: 'C:/repo' })
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.github.createBranch, { workspaceId: 'workspace-1', rootPath: 'C:/repo', name: 'feat/x' })
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.github.checkoutBranch, { workspaceId: 'workspace-1', rootPath: 'C:/repo', name: 'main' })
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.github.listPullRequests, { workspaceId: 'workspace-1', rootPath: 'C:/repo', state: 'open' })
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.github.createPullRequest, { workspaceId: 'workspace-1', rootPath: 'C:/repo', title: 'PR', body: '' })
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.github.listCommits, { workspaceId: 'workspace-1', rootPath: 'C:/repo' })
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.github.getCommitDetails, { workspaceId: 'workspace-1', rootPath: 'C:/repo', oid: 'abc123' })
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.github.listReleases, { workspaceId: 'workspace-1', rootPath: 'C:/repo' })
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.github.createRelease, { workspaceId: 'workspace-1', rootPath: 'C:/repo', tagName: 'v1.0.0' })
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.github.listWorkflows, { workspaceId: 'workspace-1', rootPath: 'C:/repo' })
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.github.listWorkflowRuns, { workspaceId: 'workspace-1', rootPath: 'C:/repo' })
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.github.getWorkflowRunDetails, { rootPath: 'C:/repo', runId: 123 })
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.github.runWorkflow, { workspaceId: 'workspace-1', rootPath: 'C:/repo', workflowId: 'wf-1' })
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.github.listCheckpoints, { workspaceId: 'workspace-1', rootPath: 'C:/repo' })
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.github.createCheckpoint, { workspaceId: 'workspace-1', rootPath: 'C:/repo', name: 'snap-1' })
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.github.restoreCheckpoint, { workspaceId: 'workspace-1', rootPath: 'C:/repo', checkpointId: 'cp-1' })
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.github.deleteCheckpoint, { checkpointId: 'cp-1' })
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.github.listConnectedRepositories, { workspaceId: 'workspace-1', rootPath: 'C:/repo' })
    expect(ipc.invoke).toHaveBeenCalledWith(IPC_CHANNELS.github.connectRepository, { workspaceId: 'workspace-1', rootPath: 'C:/repo', fullName: 'org/repo' })
  })

  test('R0b: exposes the removed-features export without the window sending a path', async () => {
    const ipc = createFakeIpc(), api = createOxeApi(ipc)
    await api.dataExport.state()
    await api.dataExport.markNoticeShown()
    await api.dataExport.exportAgain()
    await api.dataExport.open()
    await api.dataExport.reveal()
    expect(ipc.invoke).toHaveBeenNthCalledWith(1, IPC_CHANNELS.dataExport.state)
    expect(ipc.invoke).toHaveBeenNthCalledWith(2, IPC_CHANNELS.dataExport.markNoticeShown)
    expect(ipc.invoke).toHaveBeenNthCalledWith(3, IPC_CHANNELS.dataExport.exportAgain)
    expect(ipc.invoke).toHaveBeenNthCalledWith(4, IPC_CHANNELS.dataExport.open)
    expect(ipc.invoke).toHaveBeenNthCalledWith(5, IPC_CHANNELS.dataExport.reveal)
    expect(ipc.invoke).toHaveBeenCalledTimes(5)
  })

  test('returns unsubscribe functions for terminal and task listeners', () => {
    const ipc = createFakeIpc()
    const api = createOxeApi(ipc)
    const unsubscribe = api.terminal.onData('pane-1', () => undefined)
    const unsubscribeTask = api.tasks.onVerifyOutput(() => undefined)
    const unsubscribeFs = api.fs.onFileChanged(() => undefined)

    unsubscribe()
    unsubscribeTask()
    unsubscribeFs()

    expect(ipc.on).toHaveBeenCalledWith(IPC_CHANNELS.terminal.onData, expect.any(Function))
    expect(ipc.removeListener).toHaveBeenCalledWith(IPC_CHANNELS.terminal.onData, expect.any(Function))
    expect(ipc.on).toHaveBeenCalledWith(IPC_CHANNELS.tasks.onVerifyOutput, expect.any(Function))
    expect(ipc.removeListener).toHaveBeenCalledWith(IPC_CHANNELS.tasks.onVerifyOutput, expect.any(Function))
    expect(ipc.on).toHaveBeenCalledWith(IPC_CHANNELS.fs.onFileChanged, expect.any(Function))
    expect(ipc.removeListener).toHaveBeenCalledWith(IPC_CHANNELS.fs.onFileChanged, expect.any(Function))
  })

  test('shares one IPC subscription while routing terminal events by pane', () => {
    const ipc = createFakeIpc()
    const api = createOxeApi(ipc)
    const first = vi.fn()
    const second = vi.fn()
    const unsubscribeFirst = api.terminal.onData('pane-1', first)
    const unsubscribeSecond = api.terminal.onData('pane-2', second)

    expect(ipc.on).toHaveBeenCalledTimes(1)
    const listener = vi.mocked(ipc.on).mock.calls[0][1]
    listener({} as never, { paneId: 'pane-2', data: 'only second' })

    expect(first).not.toHaveBeenCalled()
    expect(second).toHaveBeenCalledWith({ paneId: 'pane-2', data: 'only second' })
    unsubscribeFirst()
    expect(ipc.removeListener).not.toHaveBeenCalled()
    unsubscribeSecond()
    expect(ipc.removeListener).toHaveBeenCalledTimes(1)
  })

  test('OXE-436: exposes windowsBuildNumber from --oxe-win-build arg on win32', () => {
    const origArgv = process.argv
    try {
      process.argv = [...origArgv, '--oxe-win-build=26200']
      const api = createOxeApi(createFakeIpc())
      if (process.platform === 'win32') {
        expect(api.app.windowsBuildNumber).toBe(26200)
      } else {
        expect(api.app.windowsBuildNumber).toBeUndefined()
      }

      process.argv = [...origArgv.filter((arg) => !arg.startsWith('--oxe-win-build=')), '--oxe-win-build=invalid']
      expect(createOxeApi(createFakeIpc()).app.windowsBuildNumber).toBeUndefined()

      process.argv = origArgv.filter((arg) => !arg.startsWith('--oxe-win-build='))
      expect(createOxeApi(createFakeIpc()).app.windowsBuildNumber).toBeUndefined()
    } finally {
      process.argv = origArgv
    }
  })
})

function createFakeIpc(): PreloadIpc {
  return {
    invoke: vi.fn().mockResolvedValue(undefined),
    on: vi.fn(),
    removeListener: vi.fn()
  }
}

test('replays native visibility for late subscribers without exposing Electron events', () => {
  const ipc = createFakeIpc()
  const api = createOxeApi(ipc, undefined, { listenVisibility: true })
  const emit = vi.mocked(ipc.on).mock.calls.find(([channel]) => channel === IPC_CHANNELS.diagnostics.onWindowVisible)![1]
  const event = {} as Parameters<typeof emit>[0]
  emit(event, false)
  const listener = vi.fn()
  const off = api.diagnostics.onWindowVisible!(listener)
  emit(event, 'true')
  emit(event, false)
  emit(event, true)
  off()
  emit(event, false)
  expect(listener.mock.calls).toEqual([[false], [true]])
})
