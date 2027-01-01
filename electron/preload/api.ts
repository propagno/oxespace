import type { IpcRendererEvent } from 'electron'
import type { BackgroundJobOutputEvent } from '../../shared/types/background'
import packageJson from '../../package.json'
import {
  IPC_CHANNELS,
  type OxeApi,
  type TerminalActivityEvent,
  type TerminalBranchChangedEvent,
  type TerminalSizeLease,
  type TerminalSizeLeaseEvent,
  type TerminalExitEvent
} from '../../shared/types/ipc'
import { HTTP_AUDIT_CHANGED_CHANNEL } from '../../shared/types/http-audit'
import { createAgentsApi } from './agents'
import { createTerminalPortBridge } from './terminalPortBridge'
import { THREAD_TEXT_TYPED } from '../../shared/threadTextTyped'

export interface PreloadIpc {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>
  on(channel: string, listener: (event: IpcRendererEvent, payload: unknown) => void): void
  removeListener(channel: string, listener: (event: IpcRendererEvent, payload: unknown) => void): void
}

export function createOxeApi(
  ipc: PreloadIpc,
  getPathForFile?: (file: File) => string,
  options: { listenPortChannel?: boolean; listenVisibility?: boolean } = {}
): OxeApi {
  const C = IPC_CHANNELS
  // Keep the latest state for a panel mounted after the window was hidden.
  let visible = true
  const visibilityListeners = new Set<(value: boolean) => void>()
  if (options.listenVisibility) ipc.on(C.diagnostics.onWindowVisible, (_, value) => {
    if (typeof value !== 'boolean' || visible === value) return
    visible = value
    for (const listener of visibilityListeners) listener(value)
  })
  const terminalBridge = createTerminalPortBridge(ipc, options)
  const terminalExit = createPaneSubscriber<TerminalExitEvent>(ipc, C.terminal.onExit)
  const terminalActivity = createPaneSubscriber<TerminalActivityEvent>(ipc, C.terminal.onActivity)
  const terminalBranch = createPaneSubscriber<TerminalBranchChangedEvent>(ipc, C.terminal.branchChanged)
  const terminalSizeLease = createPaneSubscriber<TerminalSizeLeaseEvent>(ipc, C.terminal.sizeLeaseChanged)
  const argvValue = (prefix: string): string | undefined =>
    process.argv.find(arg => arg.startsWith(prefix))?.slice(prefix.length)
  const inv = <T>(channel: string): T =>
    ((...args: unknown[]) => ipc.invoke(channel, ...args)) as unknown as T
  const invDef = <T>(channel: string, fallback: unknown): T =>
    ((input?: unknown) => ipc.invoke(channel, input ?? fallback)) as unknown as T
  const rpc = (channel: string) =>
    (op: string, input?: unknown): never => ipc.invoke(channel, { op, input }) as never
  const sub = <T>(channel: string) =>
    (listener: (payload: T) => void): (() => void) => subscribe(ipc, channel, listener)
  const subVoid = (channel: string) =>
    (listener: () => void): (() => void) => subscribe(ipc, channel, () => listener())
  const bind = <T>(
    channels: Record<string, string>,
    overrides?: Record<string, unknown>,
    omit?: readonly string[]
  ): T => {
    const out: Record<string, unknown> = {}
    for (const [key, ch] of Object.entries(channels)) {
      if (omit?.includes(key)) continue
      if (key === 'changed') out.onChanged = sub(ch)
      else out[key] = /^on[A-Z]/.test(key) ? sub(ch) : inv(ch)
    }
    return Object.assign(out, overrides) as T
  }

  return {
    agentRuntime: bind(C.agentRuntime),
    agentAccount: bind(C.agentAccount, {
      submitCode: inv(C.agentAccount.code),
      openBrowser: inv(C.agentAccount.browser)
    }, ['code', 'browser']),
    thread: bind(C.thread, {
      sideOpen: (id: string, options?: unknown) =>
        options !== undefined ? ipc.invoke(C.thread.sideOpen, id, options) : ipc.invoke(C.thread.sideOpen, id),
      sendReview: (id: string, text: string, request: import('../../shared/threadReview').ThreadReviewRequest) =>
        ipc.invoke(C.thread.send, id, text, [], undefined, request),
      sendTyped: (id: string, text: string, attachmentIds?: string[]) =>
        ipc.invoke(C.thread.send, id, text, attachmentIds, THREAD_TEXT_TYPED),
      steerTyped: (id: string, text: string, attachmentIds?: string[]) =>
        ipc.invoke(C.thread.steer, id, text, attachmentIds, THREAD_TEXT_TYPED),
      onPlacesChanged: sub(C.thread.placesChanged),
      onToolTabsChanged: sub(C.thread.toolTabsChanged),
      onBackgroundChanged: sub(C.thread.backgroundChanged)
    }, ['placesChanged', 'toolTabsChanged', 'backgroundChanged']),
    factory: bind(C.factory),
    delegation: bind(C.delegation),
    app: bind(C.app, {
      waitForStartup: process.argv.includes('--oxe-wait-for-services'),
      version: packageJson.version,
      // Sandboxed preloads still get Electron's polyfilled `process`, so the
      // renderer can branch on the host OS (script commands, path separators)
      // without an IPC round-trip.
      platform: process.platform,
      windowsBuildNumber: process.platform === 'win32' ? Number(argvValue('--oxe-win-build=')) || undefined : undefined,
      // The main process passes app.getLocale() as an argument: a sandboxed preload cannot call app APIs.
      locale: argvValue('--oxe-locale=') ?? '',
      // OXE-411 · OXESPACE_TERM_LEVERS when it is set (shared/terminal-levers.ts); absent, the renderer uses the default.
      termLevers: argvValue('--oxe-term-levers='),
      onCloseRequested: sub(C.app.closeRequested),
      answerClose: inv(C.app.closeAnswer),
      getPathForFile: (file: File) => getPathForFile?.(file) ?? ''
    }, ['closeRequested', 'closeAnswer']),
    workspace: bind(C.workspace),
    terminal: bind(C.terminal, {
      onData: terminalBridge.onData,
      ack: terminalBridge.ack,
      attach: async (input: import('../../shared/types/ipc').TerminalAttachInput) => {
        const res = await ipc.invoke(C.terminal.attach, input) as import('../../shared/types/ipc').TerminalAttachResult
        if (res?.running && typeof res.ptyId === 'number' && typeof res.frameSeq === 'number') {
          terminalBridge.syncCursor(input.paneId, res.ptyId, res.frameSeq)
        }
        return res
      },
      stop: (input: import('../../shared/types/ipc').TerminalStopInput) => {
        terminalBridge.clearPane(input.paneId)
        return ipc.invoke(C.terminal.stop, input) as Promise<void>
      },
      restart: (input: import('../../shared/types/ipc').TerminalStopInput) => {
        terminalBridge.clearPane(input.paneId)
        return ipc.invoke(C.terminal.restart, input) as Promise<void>
      },
      onExit: (paneId: string, listener: (event: TerminalExitEvent) => void) =>
        terminalExit(paneId, (event) => { terminalBridge.clearPane(paneId); listener(event) }),
      onBranchChanged: terminalBranch,
      sizeLease: (paneId: string, takeBack?: boolean) => ipc.invoke(C.terminal.sizeLease, paneId, takeBack === true) as Promise<TerminalSizeLease | null>,
      onSizeLeaseChanged: terminalSizeLease,
      onActivity: terminalActivity,
      getTransportStats: terminalBridge.getStats
    }, ['branchChanged', 'sizeLeaseChanged']),
    agent: bind(C.agent),
    tasks: bind(C.tasks),
    fs: bind(C.fs),
    git: bind(C.git),
    search: bind(C.search),
    clipboard: bind(C.clipboard),
    oxeQuery: { call: rpc(C.oxeQuery.call), onEvent: sub(C.oxeQuery.onEvent) },
    oxePod: { call: rpc(C.oxePod.call), onEvent: sub(C.oxePod.onEvent) },
    remote: bind(C.remote, {
      onPairingFailed: sub(C.remote.pairingFailed),
      startPairing: (input?: unknown) =>
        input ? ipc.invoke(C.remote.startPairing, input) : ipc.invoke(C.remote.startPairing)
    }, ['pairingFailed']),
    agentHooks: bind(C.agentHooks),
    notifications: bind(C.notifications),
    approvals: bind(C.approvals, { onOpenRequest: sub(C.approvals.openRequest) }, ['openRequest']),
    agentPermissions: bind(C.agentPermissions, { onChanged: subVoid(C.agentPermissions.changed) }),
    activity: bind(C.activity),
    oxe: bind(C.oxe),
    copilot: bind(C.copilot),
    agentCredits: bind(C.agentCredits),
    contextUsage: bind(C.contextUsage),
    github: bind(C.github, {
      listWorktreesPanel: inv(C.worktreesPanel.list),
      removeWorktreePanel: inv(C.worktreesPanel.remove)
    }),
    pullRequest: bind(C.pullRequest),
    worktreesPanel: bind(C.worktreesPanel),
    integration: bind(C.integration, { listGroups: invDef(C.integration.listGroups, {}) }),
    background: bind(C.background, {
      onOutput: (listener: (event: BackgroundJobOutputEvent) => void) =>
        subscribe<BackgroundJobOutputEvent | BackgroundJobOutputEvent[]>(ipc, C.background.onOutput, payload => {
          if (Array.isArray(payload)) {
            for (const line of payload) listener(line)
          } else listener(payload)
        })
    }),
    session: bind(C.session),
    skill: bind(C.skill, {
      list: invDef(C.skill.list, {}),
      onChange: subVoid(C.skill.onChange)
    }),
    mcp: bind(C.mcp),
    agents: createAgentsApi(ipc),
    agentState: bind(C.agentState),
    mcpInternal: bind(C.mcpInternal),
    // R0b: no argument crosses: main picks the newest export file itself.
    dataExport: bind(C.dataExport),
    browserPreview: bind(C.browserPreview),
    oxeContext: bind(C.oxeContext),
    diagnostics: bind(C.diagnostics, {
      onWindowVisible(listener: (visible: boolean) => void) {
        listener(visible)
        visibilityListeners.add(listener)
        return () => { visibilityListeners.delete(listener) }
      },
      watch: invDef(C.diagnostics.watch, {}),
      incidents: invDef(C.diagnostics.incidents, {})
    }, ['killProcessGroup']),
    policy: bind(C.policy, { get: invDef(C.policy.get, null) }),
    httpAudit: bind(C.httpAudit, { onChanged: sub(HTTP_AUDIT_CHANGED_CHANNEL) }),
    android: bind({ ...C.android, ...C.androidActions }, {
      onFrame: sub(C.android.frame),
      onOpenPanel: sub(IPC_CHANNELS.android.openPanel)
    }, ['frame', 'openPanel']),
    schedules: bind(C.schedules),
    agentActivity: bind({ ...C.agentActivity, mcpTimeline: C.mcpReceipts.timeline }),
    paneConversation: bind(C.paneConversation),
    featureUsage: bind(C.featureUsage),
    hostsProxy: bind(C.hostsProxy),
    repository: bind(C.repository),
    remoteHosts: { call: rpc(C.remoteHosts.call), onChanged: subVoid(C.remoteHosts.changed) },
    oxeAgents: bind(C.oxeAgents),
    channel: bind(C.channel),
    media: bind(C.media)
  }
}

function createPaneSubscriber<TPayload extends { paneId: string }>(
  ipc: PreloadIpc,
  channel: string
): (paneId: string, listener: (event: TPayload) => void) => () => void {
  const listeners = new Map<string, Set<(event: TPayload) => void>>()
  let wrapped: ((event: IpcRendererEvent, payload: unknown) => void) | null = null

  return (paneId, listener) => {
    let paneListeners = listeners.get(paneId)
    if (!paneListeners) {
      paneListeners = new Set()
      listeners.set(paneId, paneListeners)
    }
    paneListeners.add(listener)

    if (!wrapped) {
      wrapped = (_event, payload) => {
        const event = payload as TPayload
        for (const target of listeners.get(event.paneId) ?? []) target(event)
      }
      ipc.on(channel, wrapped)
    }

    return () => {
      const targets = listeners.get(paneId)
      if (!targets) return
      targets.delete(listener)
      if (targets.size === 0) listeners.delete(paneId)
      if (listeners.size === 0 && wrapped) {
        ipc.removeListener(channel, wrapped)
        wrapped = null
      }
    }
  }
}

function subscribe<TPayload>(
  ipc: PreloadIpc,
  channel: string,
  listener: (event: TPayload) => void
): () => void {
  const wrapped = (_event: IpcRendererEvent, payload: unknown): void => {
    listener(payload as TPayload)
  }

  ipc.on(channel, wrapped)
  return () => ipc.removeListener(channel, wrapped)
}
