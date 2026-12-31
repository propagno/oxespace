import { perfJournal } from './services/perf/perf-journal'
import { app, BrowserWindow, clipboard, crashReporter, dialog, ipcMain, Notification, protocol, session } from 'electron'
import log from 'electron-log/main.js'
import { randomUUID } from 'node:crypto'
import { existsSync, realpathSync } from 'node:fs'
import { access, writeFile } from 'node:fs/promises'
import { homedir, release, tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { MEDIA_SCHEME } from './services/media/media-url'
import { bootstrapCoreServices, type DelegationHandleRef } from './bootstrap/core-services'
import { openDatabaseWithMetadata, resolveAppDatabasePath, type AppDatabase } from './db/index'
import { e2eMocksEnabled } from './e2e/e2e-mode'
import { mainLanguage, systemLocale, tMain } from './i18n'
import { registerAppUpdateIpc, startAutoUpdater } from './ipc/app-update.ipc'
import { initialWindowColors, registerAppearanceIpc, savedUiScale } from './ipc/appearance.ipc'
import { registerBrowserPreviewIpc } from './ipc/browser-preview.ipc'
import { installIncidentHooks } from './ipc/diagnostics.ipc'
import { installIpcSenderGuard, trustAppWindow } from './ipc/ipc-sender-guard'
import { notificationsEnabled } from './ipc/notifications.ipc'
import { RendererRecoveryPolicy, showRendererGiveUp } from './renderer-recovery'
import type { RpcServerHandle } from './runtime/rpc/server'
import { removeLegacyAgentHooks } from './services/agent-hooks/legacy-cleanup'
import { APP_VERSION } from './services/app-info'
import { ApprovalNotifier } from './services/approvals/approval-notifier'
import { securePreviewGuest, securePreviewSession, WEB_PREVIEW_PARTITION_PREFIX } from './services/browser-preview-security'
import { configureExperimentalFeatures } from './services/experimental-features'
import { redactLogMessage } from './services/log-redaction'
import { recordRuntime, startRuntimeDiagnostics, stopRuntimeDiagnostics } from './services/runtime-diagnostics'
import { describeStartupFailure, registerStartupFailureIpc } from './startup-failure'
import { afterFirstInteraction, markAppReady, measureStartup, trackWindowStartup } from './startup-timing'
import { flushStorage } from './storage-flush'
import { singleInstanceDisabled } from './test-switches'
import { guardMainWindowLinks, isLoopbackHttpUrl } from './utils/external-open'
import { endRunningHelpers } from './utils/process-tree'
import { quitMark } from './quit-marks'
import { closeApprovedWindow, installCloseGuard, setCloseIdleProbe } from './window-close-guard'
import { messageKey, messageValues } from '../../shared/messages'
import { IPC_CHANNELS } from '../../shared/types/ipc'
import { parseWindowsBuildNumber, WINDOWS_BUILD_ARG } from '../../shared/windows-pty'
import { readConsoleMessage } from './utils/console-message'

const mainEntry = performance.now()
installIpcSenderGuard() // B12: before any channel exists (markAppReady registers one ahead of registerIpcHandlers)
protocol.registerSchemesAsPrivileged([{ scheme: MEDIA_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }])
log.initialize()
log.transports.file.maxSize = 512 * 1024
// OXE-548: lines go to main.log through electron-log's own queue (fs.writeFile, one at a time, in order), never a
// writeFileSync per line on the main loop. Set before the first line: the file reads it when it is opened.
log.transports.file.sync = false
log.hooks.push(redactLogMessage)
log.transports.console.level = false // the file already keeps the diagnostic; not duplicated into Linux syslog

// Keep agent UI, streaming, and background IPC responsive when another fullscreen/game window has focus
// (prevents Windows/Chromium from demoting the renderer process to Priority 4 / Idle / EcoQoS).
app.commandLine.appendSwitch('disable-background-timer-throttling')
app.commandLine.appendSwitch('disable-renderer-backgrounding')
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')

// Short-lived DOM wrappers from tab churn otherwise accumulate until a late major GC.
// Reduce the renderer nursery and collect sooner without capping the old generation.
// Keep explicit runtime settings (e.g. a developer's profiling flags) intact.
if (!app.commandLine.hasSwitch('js-flags')) {
  app.commandLine.appendSwitch('js-flags', '--max-semi-space-size=4 --heap-growing-percent=30')
}

// Local crash capture: minidumps in <userData>/Crashpad on a renderer/GPU/main crash; uploadToServer:false keeps
// them on-device (privacy). Must be called before `app` is ready.
try {
  crashReporter.start({ submitURL: '', uploadToServer: false, compress: true })
} catch (err) {
  log.warn('[main] crashReporter init failed:', err instanceof Error ? err.message : err)
}

// Global safety net: a stray throw or rejected promise in the main process must be logged (electron-log writes
// to userData/logs/main.log) rather than crash the app or vanish silently. These are last-resort catches —
// handlers should still deal with their own errors; this keeps a single bug from taking the app down.
let unexpectedErrorShown = false
process.on('uncaughtException', (error) => {
  log.error('[main] uncaughtException', error)
  recordRuntime('process-error', { kind: 'main', state: error instanceof Error ? error.message.slice(0, 200) : String(error).slice(0, 200) })
  // The app keeps running, but its state is no longer known: say so once, and offer a clean restart.
  if (unexpectedErrorShown || !app.isReady() || !app.isPackaged) return
  unexpectedErrorShown = true
  // B10: the app's modal when a window acknowledges it within 3 s; the system dialog otherwise (the window may be what broke).
  void Promise.all([import('./services/approvals'), import('./services/approvals/drafts')])
    .then(([{ approvalCenter }, { crashDraft }]) => approvalCenter.ask(crashDraft()))
    .then(outcome => { if (outcome.intent === 'allow') { app.relaunch(); app.quit() } }).catch(() => {})
})
process.on('unhandledRejection', (reason) => {
  log.error('[main] unhandledRejection', reason)
})

const isDev = !app.isPackaged
if (isDev && !process.env.OXESPACE_DB_PATH) {
  app.setPath('userData', join(app.getPath('appData'), 'oxespace-dev'))
}
let ipcRegistered = false
let memoryShutdownStarted = false
let onMainWindowCreated: ((window: BrowserWindow) => void) | null = null
const clipboardImageTempFiles = new Set<string>()
const CLIPBOARD_IMAGE_TTL_MS = 30 * 60 * 1000

// Returns a `deferredInit` callback for non-critical, potentially slow startup
// work (internal MCP server: RPC port bind + .mcp.json rewrites across all
// workspaces). The caller runs it AFTER the main window is shown so the first
// paint isn't blocked behind it. No-op for the mock/native-failure paths.
async function registerIpcHandlers(ready: Promise<void>, beginNavigation: () => void): Promise<() => void> {
  const noop = (): void => {}
  if (ipcRegistered) return noop
  installIncidentHooks() // B8.3: a throwing handler or a crashed window becomes an incident; before any handler exists

  // Launched from a desktop icon, this process inherits the session PATH, not
  // the shell's — so agent CLIs under ~/.local/bin, ~/.npm-global/bin or a
  // version manager are invisible. Hydrate asynchronously so cold start and
  // ready-to-show are never blocked on a user's login profile (POSIX only).
  void import('./utils/login-shell-path').then(({ applyLoginShellPathAsync }) => applyLoginShellPathAsync()).then((recoveredPath) => {
    if (recoveredPath.length > 0) log.info(`[main] PATH recovered from login shell: +${recoveredPath.join(', ')}`)
  }).catch(() => undefined)

  // App update IPC is always registered (even on native failure / e2e mocks
  // below) so Settings and the update indicator keep working.
  registerAppUpdateIpc()
  registerAppearanceIpc()
  registerBrowserPreviewIpc()

  // T48: never in a packaged build, whatever the environment says (e2e/e2e-mode.ts).
  if (e2eMocksEnabled(process.env, app.isPackaged)) {
    if (process.env.OXESPACE_E2E_PREVIEW_SERVICE) {
      const { PreviewAutomation } = await import('./services/browser-preview/preview-automation')
      ;(globalThis as typeof globalThis & { preview: InstanceType<typeof PreviewAutomation> }).preview = new PreviewAutomation()
      // The spec revokes agent access from main while an approval modal blocks the window, as it does in the product.
      ;(globalThis as typeof globalThis & { previewService: unknown }).previewService = (await import('./services/browser-preview.service')).browserPreviewService
    }
    // Dynamic so the ~475 lines of E2E doubles land in their own chunk instead
    // of the main entry bundle. A normal launch never resolves this import.
    const { registerE2eMockIpcHandlers } = await import('./e2e/mock-ipc')
    registerE2eMockIpcHandlers()
    ipcRegistered = true
    return noop
  }

  // The built renderer can parse its own modules while SQLite opens.
  // Register the answer first, even on a slow migration or a database failure.
  const reportStartupFailure = registerStartupFailureIpc(ready)
  // Chromium binds custom protocols to the document when navigation begins.
  // Install the route before loadFile, but keep file access closed until the
  // workspace can authorize requests. Keep the decoder off the startup path.
  let serveMedia: ((request: Request) => Promise<Response>) | undefined = undefined
  protocol.handle(MEDIA_SCHEME, request => serveMedia
    ? serveMedia(request)
    : new Response(null, { status: 503, headers: { 'Cache-Control': 'no-store' } }))
  beginNavigation()

  // R0b: capture pre-migration version from the single SQLite open so export knows a 1.4 upgrade (1–91) from a fresh install (0).
  let db: AppDatabase
  let previousDbVersion: number
  try {
    ;({ db, previousVersion: previousDbVersion } = measureStartup('database', openDatabaseWithMetadata))
  } catch (error) {
    log.error('Native startup failed', error)
    // T87: one blocking screen with the reason, and no other handler behind it (startup-failure.ts).
    reportStartupFailure(describeStartupFailure(error, resolveAppDatabasePath()))
    ipcRegistered = true
    return noop
  }

  // Give Chromium a turn to start the document request before the burst
  // of synchronous work evaluating the service modules.
  if (parallelStartup) await new Promise<void>(resolve => setImmediate(resolve))
  configureExperimentalFeatures(app.getPath('userData'))
  const delegationRef: DelegationHandleRef = {}
  const coreReady = measureStartup('core-services', () => bootstrapCoreServices({ db, rootExists: existsSync, delegationRef }))
  // Resolve modules while the PTY host starts. Handlers still require the complete core.
  const [core, workspace] = await Promise.all([
    coreReady,
    import('./bootstrap/workspace-services').then(({ bootstrapWorkspaceServices }) =>
      measureStartup('workspace-services', () => bootstrapWorkspaceServices(coreReady)))
  ])
  if (core.utilityPty) {
    const utilityPty = core.utilityPty
    onMainWindowCreated = (window: BrowserWindow) => {
      void import('./services/terminal/utility-pty')
        .then(({ attachBrowserWindowToUtilityPty }) => attachBrowserWindowToUtilityPty(utilityPty, window))
        .catch(() => undefined)
    }
  }
  const [
    { createMediaHandler }, { buildThreadMediaGalleryAsync }, { createThreadMediaWindow },
    { extractThreadMediaWithNativeFallback, registerMediaIpc }, { existingMediaRoots }, { TemporaryImages }
  ] = await measureStartup('media-imports', () => Promise.all([
    import('./services/media/media-protocol'), import('./services/media/thread-media-index'),
    import('./services/media/thread-media-window'), import('./ipc/media.ipc'),
    import('./services/media/media-roots'), import('./services/conversation/thread-attachments')
  ]))
  const readMediaWindow = createThreadMediaWindow(db)
  const attachmentsRoot = join(app.getPath('userData'), 'thread-attachments')
  const mediaRootCandidates = (opts?: { workspaceId?: string; agentSlug?: string; extraRoot?: string }): { searchRoots: string[]; allowedRoots: string[] } => {
    const search: string[] = []
    const add = (p: string | undefined | null) => { if (p && !search.includes(p)) search.push(p) }
    add(opts?.extraRoot)
    if (opts?.agentSlug) {
      const agent = workspace.oxeAgentsService.list().find(a => a.slug === opts.agentSlug || a.id === opts.agentSlug)
      add(agent?.homePath)
    }
    const workspaces = db.prepare('SELECT id, root_path FROM workspaces').all() as Array<{ id: string; root_path: string }>
    if (opts?.workspaceId) {
      add(workspaces.find(w => w.id === opts.workspaceId)?.root_path)
    }
    for (const w of workspaces) add(w.root_path)
    for (const a of workspace.oxeAgentsService.list()) add(a.homePath)
    const projectRows = db.prepare('SELECT root_path FROM thread_project_contexts').all() as Array<{ root_path: string }>
    for (const row of projectRows) add(row.root_path)
    add(attachmentsRoot)
    add(join(app.getPath('userData'), 'web-preview-captures'))
    add(join(homedir(), '.oxespace', 'agents'))
    const allowed = [...search]
    const addAllowed = (p: string | undefined | null) => { if (p && !allowed.includes(p)) allowed.push(p) }
    addAllowed(join(homedir(), '.gemini', 'antigravity-cli', 'brain'))
    addAllowed(join(homedir(), '.gemini', 'antigravity', 'brain'))
    return { searchRoots: search, allowedRoots: allowed }
  }
  const collectMediaRoots = (opts?: Parameters<typeof mediaRootCandidates>[0]) => {
    const { searchRoots, allowedRoots } = mediaRootCandidates(opts)
    const existing = allowedRoots.filter(path => existsSync(path))
    return { searchRoots: searchRoots.filter(path => existing.includes(path)), allowedRoots: existing }
  }
  const readMediaHints = async (threadId: string) => {
    try {
      const thread = (await workspace.threadManager.manager).readThread(threadId)
      return { thread, turnPaths: readMediaWindow(threadId)?.turnPaths() }
    } catch { return null }
  }
  serveMedia = createMediaHandler(() => mediaRootCandidates().allowedRoots, attachmentsRoot)
  registerMediaIpc({
    images: new TemporaryImages(attachmentsRoot, app.getPath('temp')),
    hasThread: async id => Boolean((await workspace.threadManager.manager).readThread(id)),
    resolveContext: async input => {
      const snap = input.threadId ? await readMediaHints(input.threadId) : null
      const base = await existingMediaRoots(mediaRootCandidates({
        workspaceId: input.workspaceId ?? snap?.thread.workspaceId,
        agentSlug: input.agentSlug,
        extraRoot: snap?.thread.rootPath
      }), access)
      const turnPaths = snap?.turnPaths
      return { ...base, ...(turnPaths?.length ? { turnPaths } : {}) }
    },
    threadGallery: async (threadId, signal, refresh) => {
      try {
        const thread = (await workspace.threadManager.manager).readThread(threadId)
        const start = performance.now()
        const window = readMediaWindow(threadId)
        perfJournal()?.add('media:journal', performance.now() - start)
        if (!window || !window.events.length) return []
        return buildThreadMediaGalleryAsync(threadId, { thread, events: window.events },
          () => existingMediaRoots(mediaRootCandidates({ workspaceId: thread.workspaceId, extraRoot: thread.rootPath }), access),
          { signal, refresh, cacheKey: window.cacheKey, extract: extractThreadMediaWithNativeFallback })
      } catch { return [] }
    },
    allowedRoots: () => collectMediaRoots().allowedRoots
  })
  ipcMain.handle(IPC_CHANNELS.clipboard.saveImageToTemp, async () => {
    const item = (await clipboard.read()).find(value => value.types.includes('image/png'))
    if (!item) return null
    const image = await item.getType('image/png')
    const filePath = join(tmpdir(), `oxe-paste-${randomUUID()}.png`)
    await writeFile(filePath, Buffer.from(await image.arrayBuffer()))
    clipboardImageTempFiles.add(filePath)
    const timer = setTimeout(() => {
      void cleanupTempFile(filePath)
    }, CLIPBOARD_IMAGE_TTL_MS)
    timer.unref?.()
    return filePath
  })
  const { DelegationService } = core
  const delegationService = new DelegationService(db, {
    workspace: workspace.internalMcpWorkspaceServ,
    git: workspace.internalMcpGithub,
    executions: core.executions,
    validateAgent: id => { workspace.launcher.resolve(id) },
    threadHost: workspace.threadDelegationHost,
    launch: task => workspace.launcher.launch(task),
    stop: paneId => core.terminalManager.stop({ paneId }),
    changed: (workspaceId, taskId) => {
      for (const window of BrowserWindow.getAllWindows()) window.webContents.send(IPC_CHANNELS.delegation.changed, { workspaceId, taskId })
      core.notifyAgentsChanged()
    }
    // R0d: no enrich. The delegated agent starts from the explicit handoff, evidence files and selected conversations.
  })
  delegationRef.current = delegationService

  const seenApprovalNotifications = new Map<string, Set<string>>()
  const approvalNotifier = new ApprovalNotifier({
    show: ({ title, body, actions, onAction }) => {
      if (!Notification.isSupported()) return { close: () => undefined }
      const lang = mainLanguage()
      const notification = new Notification({
        title: tMain(messageKey(title.code) as never, messageValues(title, lang)),
        body: tMain(messageKey(body.code) as never, messageValues(body, lang)),
        silent: false,
        actions: actions.map(action => ({ type: 'button', text: action === 'open' ? tMain('common.open' as never, { defaultValue: 'Open' }) : action }))
      })
      notification.on('click', () => onAction('open'))
      notification.on('action', (_event, index) => { const chosen = actions[index]; if (chosen) onAction(chosen) })
      notification.show()
      return { close: () => notification.close() }
    },
    focused: () => BrowserWindow.getAllWindows().some(win => !win.isDestroyed() && win.isFocused()),
    enabled: notificationsEnabled,
    focusWindow: () => {
      const win = BrowserWindow.getAllWindows().find(item => !item.isDestroyed())
      if (!win) return
      if (win.isMinimized()) win.restore()
      win.show()
      win.focus()
    },
    openRequest: requestId => {
      for (const win of BrowserWindow.getAllWindows()) if (!win.isDestroyed()) win.webContents.send(IPC_CHANNELS.approvals.openRequest, requestId)
    }
  })
  workspace.delegatedThreadObserver.current = thread => {
    delegationService.observeThread(thread)
    try {
      const pending = core.agentThreadHistory.pendingRequestsOf(thread.id) // OXE-413: not the whole window on every change
      const previous = seenApprovalNotifications.get(thread.id) ?? new Set<string>()
      const current = new Set<string>()
      for (const req of pending) {
        if (req.state !== 'pending') continue
        current.add(req.id)
        if (!previous.has(req.id)) {
          approvalNotifier.pending({
            requestId: req.id,
            threadId: thread.id,
            agent: thread.provider === 'codex' ? 'Codex' : thread.provider === 'antigravity' ? 'Antigravity' : 'Claude',
            pane: thread.title || 'Chat',
            risk: req.impact?.risk ?? 'medium',
            title: req.title
          })
        }
      }
      for (const oldId of previous) if (!current.has(oldId)) approvalNotifier.resolved(oldId)
      seenApprovalNotifications.set(thread.id, current)
    } catch { /* notification bookkeeping never blocks thread observation */ }
  }
  core.registerDelegationIpc(delegationService)

  const { bootstrapInternalMcpAndAudit } = await import('./bootstrap/internal-mcp-and-audit')
  const { internalMcp, runDataExport } = await measureStartup('mcp-audit', () => bootstrapInternalMcpAndAudit({ core, workspace, delegationService, previousDbVersion }))
  let memoryShutdownComplete = false
  // OXE-500: one budget for the whole quit, and a trace that names a slow step. The sequence lives in quit-shutdown.ts,
  // loaded on demand, so the main entry keeps its size budget; if that chunk cannot load, a bare bounded quit runs.
  const disposePtyOnQuit = (detachOnQuit: boolean): void => {
    if (!detachOnQuit) {
      try { core.utilityPty?.dispose() } catch { /* already gone */ }
      try { core.ptyDaemon?.dispose() } catch { /* already gone */ }
    }
    endRunningHelpers()
  }
  const runQuit = (q: typeof import('./quit-shutdown') | null, detachOnQuit: boolean, terminalsDrained: Promise<unknown>): void => {
    const storage = flushStorage(session.defaultSession)
    if (!q) {
      const go = (): void => { if (memoryShutdownComplete) return; memoryShutdownComplete = true; disposePtyOnQuit(detachOnQuit); app.quit(); setTimeout(() => { disposePtyOnQuit(detachOnQuit); app.exit(0) }, 500).unref() }
      setTimeout(go, 1500).unref()
      void Promise.allSettled([terminalsDrained, storage]).finally(go)
      return
    }
    q.runQuitSequence({
      terminalsDrained,
      steps: [['storage', storage], ['threads', workspace.threadManager.stop()], ['delegation', delegationService?.stop()], ['android', core.androidDevices.stopOwned()]],
      last: ['mcp', () => internalMcp.stop()],
      // The drain ends the PTY host when a terminal did not exit; here when the budget ran out before the drain did.
      disposePtyHost: detachOnQuit ? undefined : () => disposePtyOnQuit(false),
      quitApp: () => app.quit(),
      exitApp: code => { disposePtyOnQuit(detachOnQuit); app.exit(code) },
      log: line => {
        log.info(line)
        if (process.env.OXESPACE_QUIT_TRACE === '1') console.info(line)
      },
      warn: line => console.warn(line),
      onComplete: () => { memoryShutdownComplete = true }
    })
  }
  app.once('will-quit', () => {
    // The renderer can write its final draft after the initial storage flush.
    try { session.defaultSession.flushStorageData() } catch { /* session already closed */ }
    const detachOnQuit = Boolean(core.ptyDaemon) && core.terminalManager.quitBehavior() === 'detach'
    disposePtyOnQuit(detachOnQuit)
  })
  app.on('before-quit', (event) => {
    if (memoryShutdownComplete) return
    event.preventDefault()
    if (memoryShutdownStarted) return
    memoryShutdownStarted = true
    quitMark('accepted')
    if (process.env.OXESPACE_QUIT_TRACE === '1') {
      app.once('will-quit', () => quitMark('will-quit'))
      app.once('quit', () => quitMark('app-quit'))
      process.once('exit', () => quitMark('process-exit'))
    }
    // Overlap normal renderer unload with the drain only after F26 accepted quit.
    if (process.platform === 'win32') setImmediate(closeApprovedWindow)
    const detachOnQuit = Boolean(core.ptyDaemon) && core.terminalManager.quitBehavior() === 'detach'
    // At once, before the other before-quit listeners: OXE-392/OXE-447 detach daemon PTYs, or stop every terminal and
    // drain its exit before teardown; OXE-500: the drain then ends the PTY host, so no terminal outlives the app.
    const terminalsDrained = detachOnQuit
      ? core.terminalManager.detachForQuit()
      : core.terminalManager.stopAllAndDrain()
    void import('./quit-shutdown').then(q => runQuit(q, detachOnQuit, terminalsDrained), () => runQuit(null, detachOnQuit, terminalsDrained))
  })
  app.once('before-quit', () => {
    for (const filePath of clipboardImageTempFiles) void cleanupTempFile(filePath)
    workspace.fileSystemService.closeAll()
    workspace.backgroundManager.shutdown()
    workspace.skillService.dispose()
    workspace.mcpManager.stopAll()
    workspace.oxeService.disposeAll()
    void core.hostsProxy.stop()
    // Keep the hook metadata bridge alive for the bounded memory shutdown drain.
    void rpcServer?.stop()
  })
  ipcRegistered = true
  // Deferred until after the window is shown — all of this is non-critical for
  // first paint and was previously blocking it (sync .mcp.json rewrites, skill
  // folder scan, orphan-job UPDATE, RPC port bind). Order matters: primeConfigs()
  // writes each workspace's .mcp.json from the table; internalMcp.start() then
  // rewrites its own row with the live port last.
  return () => {
    if (memoryShutdownStarted) return
    measureStartup('mcp-prime', () => workspace.mcpManager.primeConfigs())
    workspace.backgroundManager.init()
    void workspace.threadManager.manager.then(manager => {
      setCloseIdleProbe(() => workspace.backgroundManager.idleForClose() && manager.runningForClose().length === 0)
    }, () => { /* No snapshot during startup failure. The window uses the normal IPC path. */ })
    void measureStartup('mcp-start', () => internalMcp.start())
    // F3 · Local RPC bus (named pipe / unix socket). Out-of-process callers
    // (CLI now, orchestration coordinator later) reach the same services the
    // renderer reaches over IPC. Failure here must not affect the app.
    void import('./runtime/rpc/server')
      .then(({ startRpcServer }) => memoryShutdownStarted ? undefined : startRpcServer({
        db,
        gitHubService: workspace.gitHubService,
        appVersion: APP_VERSION,
        userDataPath: app.getPath('userData'),
        onError: (error) => log.warn('[rpc] transport error:', error.message)
      }))
      .then((handle) => {
        if (!handle) return
        if (memoryShutdownStarted) return handle.stop()
        rpcServer = handle
        log.info(`[rpc] listening on ${handle.endpoint}`)
      })
      .catch((error: unknown) => log.warn('[rpc] failed to start:', toMessage(error)))
    // Keep RPC and the live MCP port at first show. Maintenance can wait
    // for the first painted screen. Each step starts on its own event-loop turn.
    afterFirstInteraction([
      () => measureStartup('user-skills', () => workspace.skillService.init()),
      () => {
        // R0b: the one-time export of the removed features' data, after the window shows; it never throws.
        void runDataExport()
      },
      () => {
        void removeLegacyAgentHooks({
          claudeSettings: join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'settings.json'),
          windowsClaude: process.platform === 'win32' ? { home: homedir(), directory: join(app.getPath('userData'), 'agent-hooks') } : undefined,
          codexHooks: join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'hooks.json'),
          memoryAdapters: join(app.getPath('userData'), 'memory', 'adapters')
        }).then(({ skipped, missingLaunchers }) => {
          if (skipped.length) log.warn('[agent-hooks] Skipped migration of %d configuration file(s).', skipped.length)
          if (missingLaunchers) log.warn('[agent-hooks] Claude settings contain %d missing external hook executable(s). Check hooks in settings.json.', missingLaunchers)
        }).catch(() => log.warn('[agent-hooks] Could not finish hook migration.'))
      },
      () => {
        void startAutoUpdater(undefined, (message) => log.warn('[updater] failed to load:', message))
      }
    ], () => memoryShutdownStarted, () => log.warn('[startup] optional maintenance failed'))
  }
}

/** Live RPC bus handle, closed on app shutdown. */
let rpcServer: RpcServerHandle | null = null

/** Protocol of a URL, or empty when it cannot be parsed. */
function safeProtocol(value: string | undefined): string {
  if (!value) return ''
  try {
    return new URL(value).protocol
  } catch {
    return ''
  }
}

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Unknown native startup error'
}

async function cleanupTempFile(filePath: string): Promise<void> {
  clipboardImageTempFiles.delete(filePath)
  try {
    const { unlink } = await import('node:fs/promises')
    await unlink(filePath)
  } catch {
    // Temp file may already be gone.
  }
}

// Exercise the same preload barrier and window reveal when running the local
// production bundle with real services. HMR and the mock bridge have their
// own startup lifecycle (the latter never registers the readiness handler).
const parallelStartup = app.isPackaged ||
  (!process.env.ELECTRON_RENDERER_URL && !e2eMocksEnabled(process.env, app.isPackaged))

function createMainWindow(first = false): BrowserWindow {
  // Windows wants the multi-resolution .ico; Linux/macOS cannot read it and
  // would silently fall back to Electron's default icon, so they get the PNG.
  const iconFile = process.platform === 'win32' ? 'icon.ico' : 'icon.png'
  const iconPath = isDev
    ? join(process.cwd(), 'resources', iconFile)
    : join(process.resourcesPath, iconFile)

  // The renderer draws its own title bar (menu bar, context, update state), so
  // the OS frame is hidden. Windows/Linux keep the native caption buttons through
  // the overlay (transparent so the themed title bar shows through); macOS keeps
  // its traffic lights inset and its native application menu.
  const frameOptions: Partial<Electron.BrowserWindowConstructorOptions> = process.platform === 'darwin'
    ? { titleBarStyle: 'hiddenInset' }
    : { titleBarStyle: 'hidden', titleBarOverlay: { color: '#00000000', symbolColor: initialWindowColors().symbols, height: 36 } }

  const winBuild = process.platform === 'win32' ? parseWindowsBuildNumber(release()) : undefined
  const mainWindow = trustAppWindow(new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 960,
    minHeight: 640,
    show: false,
    title: 'OXESpace',
    icon: iconPath,
    backgroundColor: initialWindowColors().background,
    ...frameOptions,
    webPreferences: {
      preload: join(app.getAppPath(), 'out', 'preload', 'index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      // The preload bundle only uses Electron's contextBridge/IPC subset, so it
      // remains compatible with Chromium's renderer sandbox. Native PTY/SQLite
      // stay exclusively in the main process behind validated IPC handlers.
      sandbox: true,
      // No <webview> (B12): the Browser preview and Design Mode run in a main-process WebContentsView.
      webviewTag: false, // the will-attach-webview handler below stays as a backstop
      backgroundThrottling: false,
      zoomFactor: savedUiScale(),
      // A sandboxed preload cannot ask app.getLocale() or os.release(), so the default interface language and Windows build travel as arguments.
      additionalArguments: [
        ...(first && parallelStartup ? ['--oxe-wait-for-services'] : []),
        `--oxe-locale=${systemLocale()}`,
        ...(process.env.OXESPACE_TERM_LEVERS ? [`--oxe-term-levers=${process.env.OXESPACE_TERM_LEVERS}`] : []),
        ...(winBuild ? [`${WINDOWS_BUILD_ARG}${winBuild}`] : [])
      ] // OXE-411 levers (H,Q default unless set) + OXE-436 ConPTY buildNumber
    }
  }))

  if (process.platform !== 'darwin') mainWindow.setMenuBarVisibility(false)

  // Hard gate on <webview> attachment: the guest may only ever load our own
  // design-guest preload, never with node integration, and always sandboxed.
  // Without this, a compromised renderer could attach a privileged guest.
  const DESIGN_GUEST_PRELOAD = join(app.getAppPath(), 'out', 'preload', 'design-guest.cjs')
  mainWindow.webContents.on('will-attach-webview', (_event, webPreferences, params) => {
    webPreferences.preload = DESIGN_GUEST_PRELOAD
    webPreferences.nodeIntegration = false
    webPreferences.contextIsolation = true
    webPreferences.sandbox = true
    // Each Code workspace or Thread conversation gets an in-memory profile.
    // Never accept a persistent or application partition from the renderer.
    if (!params.partition?.startsWith(WEB_PREVIEW_PARTITION_PREFIX) || !/^[a-zA-Z0-9:-]{1,100}$/.test(params.partition.slice(WEB_PREVIEW_PARTITION_PREFIX.length))) {
      params.partition = `${WEB_PREVIEW_PARTITION_PREFIX}${randomUUID()}`
    }
    securePreviewSession(session.fromPartition(params.partition))
    // Popups stay off; the iframe this replaced could not open windows either.
    // (webview params are the raw attribute strings — absent means disabled.)
    delete params.allowpopups
    // Only http(s) guests: no file:, no about:, no custom schemes.
    if (!/^https?:$/i.test(safeProtocol(params.src))) {
      params.src = 'about:blank'
    }
  })

  // The <webview> guest carries the old sandboxed iframe's restrictions explicitly (they are not defaults), in its
  // own in-memory partition. It is not trusted by the IPC sender guard: no channel answers it.
  // A guest must not be able to spawn windows; external links go to the OS browser.
  mainWindow.webContents.on('did-attach-webview', (_event, guestWebContents) => {
    securePreviewGuest(guestWebContents)
  })

  // `clipboard-read` / `clipboard-sanitized-write` allow terminal Ctrl+V paste, which reads via navigator.clipboard.readText(). A
  // handler without them silently denied clipboard-read, which is what broke paste. No `media`: nothing in the window
  // uses the microphone or camera since OXEVoice left (B21), so a request for them is denied.
  const ALLOWED_PERMISSIONS = new Set(['clipboard-read', 'clipboard-sanitized-write'])
  mainWindow.webContents.session.setPermissionRequestHandler((webContents, permission, callback, details) => {
    const isMainWindow = webContents === mainWindow.webContents
    const isMainFrame = details.isMainFrame !== false
    callback(isMainWindow && isMainFrame && ALLOWED_PERMISSIONS.has(permission))
  })
  // Some clipboard reads go through the synchronous check handler rather than
  // the async request handler; allow the same set there so Ctrl+V never stalls.
  mainWindow.webContents.session.setPermissionCheckHandler((webContents, permission) => {
    const isMainWindow = webContents === null || webContents === mainWindow.webContents
    return isMainWindow && ALLOWED_PERMISSIONS.has(permission)
  })

  // With backgroundThrottling disabled, document.hidden can remain false after a native hide.
  const reportVisibility = (): void => {
    if (mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) return
    mainWindow.webContents.send(IPC_CHANNELS.diagnostics.onWindowVisible,
      mainWindow.isVisible() && !mainWindow.isMinimized())
  }
  mainWindow.on('hide', reportVisibility)
  mainWindow.on('show', reportVisibility)
  mainWindow.on('minimize', reportVisibility)
  mainWindow.on('restore', reportVisibility)
  mainWindow.webContents.on('did-finish-load', reportVisibility)

  // Relax frame-blocking headers only for loopback development servers. Remote
  // sites retain their X-Frame-Options/frame-ancestors policy even when the user
  // explicitly enables external preview mode in the renderer.
  mainWindow.webContents.session.webRequest.onHeadersReceived((details, callback) => {
    if (details.resourceType !== 'subFrame' || !details.responseHeaders || !isLoopbackHttpUrl(details.url)) {
      callback({ responseHeaders: details.responseHeaders })
      return
    }
    const next: Record<string, string[]> = {}
    for (const [key, value] of Object.entries(details.responseHeaders)) {
      const lower = key.toLowerCase()
      if (lower === 'x-frame-options') continue // drop entirely
      if (lower === 'content-security-policy') {
        // Keep the CSP but remove just the frame-ancestors directive that
        // would block embedding; leave script-src / connect-src / etc alone.
        const values = Array.isArray(value) ? value : [value]
        next[key] = values
          .map((v) => v.split(';').filter((d) => !d.trim().toLowerCase().startsWith('frame-ancestors')).join(';').trim())
          .filter((v) => v.length > 0)
        continue
      }
      next[key] = Array.isArray(value) ? value : [value]
    }
    callback({ responseHeaders: next })
  })

  // The window that holds the preload API only ever shows the app itself, and opens nothing on its own: a link leaves
  // through app:open-external, after the person confirmed its host. The rest is denied and journalled.
  const appUrl = isDev && process.env.ELECTRON_RENDERER_URL
    ? new URL(process.env.ELECTRON_RENDERER_URL).origin
    : pathToFileURL(join(app.getAppPath(), 'out', 'renderer', 'index.html')).href
  guardMainWindowLinks(mainWindow.webContents, appUrl)

  mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL) => {
    log.error('Renderer failed to load', { errorCode, errorDescription, validatedURL })
    if (isDev) console.error('[OXESpace] Renderer failed to load', { errorCode, errorDescription, validatedURL })
  })
  const rendererRecovery = new RendererRecoveryPolicy()
  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    recordRuntime('renderer-gone', { kind: 'Renderer', state: details.reason, exitCode: details.exitCode })
    log.error('Renderer process gone', details)
    if (isDev) console.error('[OXESpace] Renderer process gone', details)
    // Terminals live in the main process, so a reloaded window reattaches to them.
    if (memoryShutdownStarted) return
    const next = rendererRecovery.decide(details.reason)
    if (next === 'reload' && !mainWindow.isDestroyed()) {
      setTimeout(() => { if (!memoryShutdownStarted && !mainWindow.isDestroyed()) mainWindow.webContents.reload() }, 250)
    } else if (next === 'give-up' && !mainWindow.isDestroyed()) {
      void showRendererGiveUp(mainWindow, { app, t: tMain, show: options => dialog.showMessageBox(mainWindow, options) })
    }
  })
  // One parameter: the positional arguments are deprecated and Electron warns about any listener that declares them (OXE-545).
  mainWindow.webContents.on('console-message', (event) => {
    if (!isDev) return
    const { level, message, lineNumber, sourceId } = readConsoleMessage(event)
    if (level >= 2) console.error(`[OXESpace renderer:${level}] ${message} (${sourceId}:${lineNumber})`)
  })

  return mainWindow
}

function loadMainWindow(mainWindow: BrowserWindow, servicesReady: Promise<void> = Promise.resolve()): void {
  // On Windows the hidden compositor can defer ready-to-show for a second
  // after the document and its themed splash have loaded. Use the first of
  // the two signals, never an empty window or a timer. Keep the real paint
  // event independent for startup telemetry.
  const reveal = (): void => {
    mainWindow.removeListener('ready-to-show', reveal)
    mainWindow.webContents.removeListener('did-finish-load', reveal)
    void servicesReady.then(() => {
      if (!memoryShutdownStarted && !mainWindow.isDestroyed()) mainWindow.show()
    })
  }
  mainWindow.once('ready-to-show', reveal)
  // The reveal signal depends on document readiness, independently of how
  // services start. A bundled renderer can also load after IPC registration.
  if (process.platform === 'win32' && !(isDev && process.env.ELECTRON_RENDERER_URL)) {
    mainWindow.webContents.once('did-finish-load', reveal)
  }
  installCloseGuard(mainWindow)

  if (isDev && process.env.ELECTRON_RENDERER_URL) {
    const rendererUrl = process.env.ELECTRON_RENDERER_URL
    console.log(`[OXESpace] Loading renderer ${rendererUrl}`)
    void mainWindow.loadURL(rendererUrl).catch((error) => {
      log.error('Renderer loadURL failed', error)
      console.error('[OXESpace] Renderer loadURL failed', error)
    })
  } else {
    const rendererFile = join(app.getAppPath(), 'out', 'renderer', 'index.html')
    void mainWindow.loadFile(rendererFile).catch((error) => {
      log.error('Renderer loadFile failed', error)
      if (isDev) console.error('[OXESpace] Renderer loadFile failed', error)
    })
  }
}

const beforeLock = performance.now()
// T50: a packaged build allows a second instance only on its own --user-data-dir (test-switches.ts).
const gotLock = singleInstanceDisabled({
  env: process.env,
  isPackaged: app.isPackaged,
  userDataDirSwitch: app.commandLine.getSwitchValue('user-data-dir'),
  defaultUserData: () => join(app.getPath('appData'), app.getName()),
  realpath: realpathSync.native,
}) || app.requestSingleInstanceLock()

if (!gotLock) {
  app.quit()
} else {
  const lockAcquired = performance.now()
  const diagnosticsDir = join(app.getPath('userData'), 'diagnostics')
  startRuntimeDiagnostics(diagnosticsDir, APP_VERSION)
  app.on('child-process-gone', (_event, details) => {
    recordRuntime('child-gone', { kind: details.type, state: details.reason, exitCode: details.exitCode })
  })
  app.once('will-quit', stopRuntimeDiagnostics)
  const waitingForReady = performance.now()
  app.whenReady().then(async () => {
    markAppReady({ mainEntry, beforeLock, lockAcquired, waitingForReady })
    const mainWindow = trackWindowStartup(measureStartup('window-create', () => createMainWindow(true)))
    let release!: () => void
    const ready = new Promise<void>(resolve => { release = resolve })
    let navigating = false
    const beginNavigation = (): void => {
      if (parallelStartup) {
        navigating = true
        loadMainWindow(mainWindow, ready)
      }
    }
    const deferredInit = await measureStartup('ipc-handlers', () => registerIpcHandlers(ready, beginNavigation)).catch(error => {
      if (!mainWindow.isDestroyed()) mainWindow.destroy()
      throw error
    })
    if (memoryShutdownStarted || mainWindow.isDestroyed()) return
    onMainWindowCreated?.(mainWindow)
    if (!navigating) loadMainWindow(mainWindow)
    release()
    // Kick off non-critical work after the window is shown. Idempotent + fallback: if show
    // never fires (load failure, render-process-gone, slow first paint), a 3s timer still runs the deferred init so the
    // internal MCP server / config sync always start. setImmediate yields so the first frame lands before the heavy work.
    let kicked = false
    const kick = (): void => {
      if (kicked || memoryShutdownStarted) return
      kicked = true
      setImmediate(() => measureStartup('deferred-init', deferredInit))
    }
    mainWindow.once('show', kick)
    const fallbackTimer = setTimeout(kick, 3000)
    fallbackTimer.unref?.()

    app.on('activate', () => {
      if (!memoryShutdownStarted && BrowserWindow.getAllWindows().length === 0) {
        const restored = createMainWindow()
        onMainWindowCreated?.(restored)
        loadMainWindow(restored)
      }
    })
  })

  app.on('second-instance', () => {
    if (memoryShutdownStarted) return
    const [window] = BrowserWindow.getAllWindows()
    if (!window) return
    if (window.isMinimized()) window.restore()
    window.focus()
  })

  app.on('window-all-closed', () => {
    if (!memoryShutdownStarted && process.platform !== 'darwin') {
      app.quit()
    }
  })
}
