import { createHash, randomBytes } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { app } from 'electron'
import type { AppDatabase } from '../db/index'
import type { BackgroundManager } from '../services/background.service'
import type { FileSystemService } from '../services/file-system.service'
import type { GitHubWorktreeApi } from '../../../shared/types/github'
import type { McpManager } from '../services/mcp.service'
import type { WorkspaceService } from '../services/workspace.service'
import type {
  InternalMcpStatus,
  InternalMcpWebPreviewEvent,
  InternalMcpWorktreeChangedEvent
} from '../../../shared/types/mcp-internal'
import { createLocalRpcServer, type LocalRpcServer } from './local-rpc-server'
import { AgentActions } from '../services/agent-actions/agent-actions'
import { ActionAudit } from '../services/agent-actions/action-audit'
import { ApprovalBroker } from '../services/agent-actions/approval-broker'
import { appApprovalPrompter } from '../services/agent-actions/approval-prompter'
import { activeTools } from './tool-registry'
import { WebPreviewBus } from './web-preview-bus'
import { WorktreeEventBus } from './worktree-event-bus'
import { pruneToolOutputs } from './tool-result-bound'
import { auditJsonl } from '../services/audit-export'
import { ensureAntigravityMcpBridge } from '../services/mcp-sync.service'

/**
 * Lifecycle for the internal "oxespace" MCP server.
 *
 * Responsibilities (in order, run from main on app-ready):
 *   1. Generate or reuse the port + token (singleton row `internal_mcp_meta`).
 *   2. Materialize the bridge script under `<userData>/bin/oxespace-mcp.js`.
 *   3. Insert/update the global row in `mcp_servers` (workspace_id NULL,
 *      trusted=1, enabled=1) so `mcp-sync` propagates to every workspace.
 *   4. Start the local RPC server on 127.0.0.1:<port>.
 *   5. Force a sync pass so existing workspaces gain the entry immediately.
 *
 * Reuses port+token across app restarts: agent CLIs that the user kept
 * running with their pane open already cached this env at spawn time. If
 * we generate new credentials every boot, those panes break on the next
 * tool call. The DB row keeps the truth.
 */

interface InternalMcpMetaRow {
  id: string
  port: number
  token: string
  generated_at: number
  server_row_id: string | null
}

export interface InternalMcpDeps {
  threads?: Promise<import('../services/conversation/thread-manager').ThreadManager>
  delegation?: import('../services/delegation.service').DelegationService
  team?: import('../services/coordination/team-access').TeamAccess
  executions?: import('../services/execution-registry').ExecutionRegistry
  factory?: import('./tool-registry').ToolContext['factory']
  delegationAgents?: () => unknown
  oxeQuery?: () => import('../services/oxequery/agent-gateway').AgentGateway | undefined
  oxeQueryError?: () => string | undefined
  git?: import('./tool-registry').ToolContext['git']
  app?: import('./app-services').AppServices
  db: AppDatabase
  mcpManager: McpManager
  workspaceServ: WorkspaceService
  github: GitHubWorktreeApi
  background: BackgroundManager
  fileSystem: FileSystemService
  androidDevices?: import('./tool-registry').ToolContext['androidDevices']
  androidAccess?: import('./tool-registry').ToolContext['androidAccess']
  askAndroidScreenshot?: import('./tool-registry').ToolContext['askAndroidScreenshot']
  askAndroidLifecycle?: import('./tool-registry').ToolContext['askAndroidLifecycle']
  openAndroidPanel?: import('./tool-registry').ToolContext['openAndroidPanel']
  oxeAgents?: import('./tool-registry').ToolContext['oxeAgents']
  openOxeAgent?: import('./tool-registry').ToolContext['openOxeAgent']
  openDelegationCreateDialog?: import('./tool-registry').ToolContext['openDelegationCreateDialog']
}

export interface InternalMcpHandle {
  start(): Promise<void>
  stop(): Promise<void>
  getStatus(): InternalMcpStatus
  regenerateToken(): Promise<InternalMcpStatus>
  onWebPreview(listener: (event: InternalMcpWebPreviewEvent) => void): () => void
  onWorktreeChanged(listener: (event: InternalMcpWorktreeChangedEvent) => void): () => void
  actionAudit(limit: number): import('../../../shared/types/mcp-internal').AgentActionEntry[]
  /** Every audit entry still kept, as JSON lines (Thread permissions, agent actions, OxeQuery). */
  exportAudit(): string
}

const SINGLETON_ID = 'singleton'
const SERVER_NAME = 'oxespace'
const BRIDGE_DEST_DIR = 'bin'
const BRIDGE_DEST_FILE = 'oxespace-mcp.cjs'

export function createInternalMcpHandle(deps: InternalMcpDeps): InternalMcpHandle {
  let browserPreview: Promise<{ preview: import('../services/browser-preview/preview-automation').PreviewAutomation }> | undefined
  // Load state only, never page content. The preview service loads with the first page an agent opens, not at start.
  const webPreview = new WebPreviewBus((ownerKey, url) => import('../services/browser-preview.service').then(module => module.browserPreviewService.loadState(ownerKey, url)))
  webPreview.projectTab = async (workspaceId, owner) => {
    const { browserPreviewService: service } = await import('../services/browser-preview.service')
    const availability = service.automationAvailability(workspaceId, owner)
    if (availability === 'closed') return { state: 'closed' }
    if (availability !== 'ready') return { state: 'blocked' }
    const tab = service.activeFor(workspaceId, owner)
    if (!tab?.visible || tab.guest.isLoading()) return { state: 'blocked' }
    const href = tab.guest.getURL()
    return { state: 'active', href, assisted:service.isAssisted(tab.window,tab.ownerKey), external:tab.external, fromDevServer: service.isServerTab(tab.window, tab.ownerKey, tab.tabId, href) }
  }
  const worktree = new WorktreeEventBus()
  const actionAudit = new ActionAudit(deps.db)
  actionAudit.prune()
  const toolOutputRoot = join(app.getPath('userData'), 'tool-output')
  pruneToolOutputs(toolOutputRoot)
  const broker = new ApprovalBroker(appApprovalPrompter)
  const rpc: LocalRpcServer = createLocalRpcServer({
    externalReadBroker: broker,
    toolOutputRoot,
    captureRoot: join(app.getPath('userData'), 'web-preview-captures'),
    db: deps.db, threads: deps.threads,
    // Browser preview automation for oxespace_preview_interact and the capture tool (R9: the documentation runtime is gone).
    documentation: () => browserPreview ??= import('../services/browser-preview/preview-automation').then(module => ({ preview: new module.PreviewAutomation() })).catch(error => { browserPreview = undefined; throw error }),
    delegation: deps.delegation, executions: deps.executions, delegationAgents: deps.delegationAgents, team: deps.team,
    oxeQuery: deps.oxeQuery,
    oxeQueryError: deps.oxeQueryError,
    agentActions: new AgentActions({ broker, audit: actionAudit }),
    git: deps.git,
    app: deps.app,
    workspaceServ: deps.workspaceServ,
    github: deps.github,
    background: deps.background,
    fileSystem: deps.fileSystem,
    webPreview,
    worktree,
    androidDevices: deps.androidDevices,
    androidAccess: deps.androidAccess,
    askAndroidScreenshot: deps.askAndroidScreenshot,
    askAndroidLifecycle: deps.askAndroidLifecycle,
    openAndroidPanel: deps.openAndroidPanel,
    factory: deps.factory,
    oxeAgents: deps.oxeAgents,
    openOxeAgent: deps.openOxeAgent,
    openDelegationCreateDialog: deps.openDelegationCreateDialog
  })

  let lastError: string | null = null
  let serverRowId: string | null = null
  let bridgePath: string | null = null
  let activePort: number | null = null
  let startedAtMs: number = Date.now()

  async function start(): Promise<void> {
    startedAtMs = Date.now()
    try {
      const meta = loadOrCreateMeta(deps.db)
      // 1. Materialize bridge and local `oxe` CLI shims — needs to exist before the DB row references it.
      bridgePath = await ensureBridgeScript()
      ensureAntigravityMcpBridge(bridgePath)
      await ensureOxeCliScripts().catch((err) => {
        // eslint-disable-next-line no-console
        console.warn('[internal-mcp] oxe CLI materialization skipped:', err instanceof Error ? err.message : String(err))
      })

      // 2. Ensure the global mcp_servers row exists.
      serverRowId = ensureServerRow(deps.mcpManager, bridgePath, meta.port, meta.token, meta.server_row_id)
      if (serverRowId !== meta.server_row_id) {
        updateMetaServerRow(deps.db, serverRowId)
      }

      // 3. Start the local RPC server. The saved port may be 0 (first run —
      //    OS assigns) or a previously-bound real port that might now be
      //    taken. Either way, once we know the ACTUAL bound port we reconcile
      //    it back into the meta row + the mcp_servers env so `.mcp.json`
      //    carries a real port (not the 0 placeholder). Missing this step was
      //    the bug that left the bridge connecting to 127.0.0.1:0 and failing
      //    every tool call with ECONNREFUSED.
      rpc.setToken(meta.token)
      let bound: number
      try {
        bound = (await rpc.start(meta.port)).port
      } catch {
        bound = (await rpc.start(0)).port
      }
      if (bound !== meta.port) {
        updateMetaPort(deps.db, bound)
      }
      // ALWAYS rebind the row with the ACTUAL bound port — even when it matches
      // meta.port. This forces mcp-sync to rewrite every workspace's .mcp.json
      // with the live port; a previous run that bound a different port could
      // otherwise leave .mcp.json pointing at a dead port (the bridge then
      // fails every tool call with ECONNREFUSED).
      rebindServerRow(deps.mcpManager, serverRowId, bridgePath, bound, meta.token)
      activePort = bound
      lastError = null
      // eslint-disable-next-line no-console
      console.log(`[internal-mcp] ready on 127.0.0.1:${bound} · bridge: ${bridgePath}`)
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err)
      // Don't rethrow — the app should still boot even if the internal MCP
      // can't bind (corporate firewall, port exhaustion, etc.). Status is
      // surfaced via getStatus() in the MCP panel card.
      // eslint-disable-next-line no-console
      console.warn('[internal-mcp] start failed:', lastError)
    }
  }

  async function stop(): Promise<void> {
    try {
      await deps.factory?.stop()
      await rpc.stop()
    } catch (err) {
      // eslint-disable-next-line no-console
      console.warn('[internal-mcp] stop error:', err instanceof Error ? err.message : err)
    }
  }

  async function regenerateToken(): Promise<InternalMcpStatus> {
    const meta = loadOrCreateMeta(deps.db)
    const nextToken = randomBytes(32).toString('hex')
    updateMetaToken(deps.db, nextToken)
    rpc.setToken(nextToken)
    if (serverRowId && bridgePath && activePort !== null) {
      rebindServerRow(deps.mcpManager, serverRowId, bridgePath, activePort, nextToken)
    }
    // After token change, all panes need to be restarted to pick up the env.
    // We surface that warning via the UI toast — no automatic restart.
    return getStatus()
  }

  function getStatus(): InternalMcpStatus {
    const rpcStatus = rpc.getStatus()
    return {
      running: rpcStatus.running,
      port: rpcStatus.port,
      bridgePath,
      serverRowId,
      lastError,
      uptimeMs: rpcStatus.running ? Date.now() - startedAtMs : 0,
      toolCount: activeTools().length,
      tools: activeTools().map((entry) => ({
        name: entry.descriptor.name,
        description: entry.descriptor.description
      }))
    }
  }

  function onWebPreview(listener: (event: InternalMcpWebPreviewEvent) => void): () => void {
    return webPreview.subscribe(listener)
  }

  function onWorktreeChanged(listener: (event: InternalMcpWorktreeChangedEvent) => void): () => void {
    return worktree.subscribe(listener)
  }

  return { start, stop, getStatus, regenerateToken, onWebPreview, onWorktreeChanged, actionAudit: limit => actionAudit.list({ limit }), exportAudit: () => auditJsonl(deps.db) }
}

/* ── meta singleton helpers ───────────────────────────────────── */

function loadOrCreateMeta(db: AppDatabase): InternalMcpMetaRow {
  const existing = db
    .prepare('SELECT id, port, token, generated_at, server_row_id FROM internal_mcp_meta WHERE id = ?')
    .get(SINGLETON_ID) as InternalMcpMetaRow | undefined
  if (existing) return existing

  const port = 0 // OS-assigned on first listen; rewritten back to DB.
  const token = randomBytes(32).toString('hex')
  const now = Date.now()
  db.prepare(
    'INSERT INTO internal_mcp_meta (id, port, token, generated_at, server_row_id) VALUES (?, ?, ?, ?, ?)'
  ).run(SINGLETON_ID, port, token, now, null)
  return { id: SINGLETON_ID, port, token, generated_at: now, server_row_id: null }
}

function updateMetaPort(db: AppDatabase, port: number): void {
  db.prepare('UPDATE internal_mcp_meta SET port = ? WHERE id = ?').run(port, SINGLETON_ID)
}

function updateMetaToken(db: AppDatabase, token: string): void {
  db.prepare('UPDATE internal_mcp_meta SET token = ?, generated_at = ? WHERE id = ?').run(token, Date.now(), SINGLETON_ID)
}

function updateMetaServerRow(db: AppDatabase, serverRowId: string): void {
  db.prepare('UPDATE internal_mcp_meta SET server_row_id = ? WHERE id = ?').run(serverRowId, SINGLETON_ID)
}

/* ── bridge script materialization ────────────────────────────── */

// The bridge script is embedded at build time: Vite's `?raw` inlines the file
// into a chunk of the main bundle, loaded here once at start rather than with
// the entry. Materialization never depends on a copy plugin, on
// process.resourcesPath, or on __dirname in dev vs packaged. The on-disk copy
// under <userData>/bin is what agent CLIs spawn; this string is its source of truth.
async function ensureBridgeScript(): Promise<string> {
  const { default: bridgeSource } = await import('../../../resources/mcp-bridge/oxespace-mcp.cjs?raw')
  const destDir = join(app.getPath('userData'), BRIDGE_DEST_DIR)
  const destPath = join(destDir, BRIDGE_DEST_FILE)
  const current = existsSync(destPath) ? readFileSync(destPath, 'utf8') : ''
  if (hash(bridgeSource) === hash(current)) {
    return destPath
  }
  mkdirSync(destDir, { recursive: true })
  const tmp = destPath + '.tmp'
  writeFileSync(tmp, bridgeSource, 'utf8')
  renameSync(tmp, destPath)
  return destPath
}

function writeAtomicIfChanged(destPath: string, content: string, mode?: number): void {
  const current = existsSync(destPath) ? readFileSync(destPath, 'utf8') : ''
  if (hash(content) === hash(current)) return
  const tmp = destPath + '.tmp'
  writeFileSync(tmp, content, 'utf8')
  if (mode !== undefined && process.platform !== 'win32') {
    try { chmodSync(tmp, mode) } catch { /* ignore */ }
  }
  renameSync(tmp, destPath)
}

/** OXE-445 · Materializes `<userData>/bin/oxe-cli.cjs` plus platform shims (`oxe.cmd` / `oxe`). */
export async function ensureOxeCliScripts(destDir = join(app.getPath('userData'), BRIDGE_DEST_DIR)): Promise<string> {
  const { default: cliSource } = await import('../../../resources/mcp-bridge/oxe-cli.cjs?raw')
  mkdirSync(destDir, { recursive: true })
  const cliPath = join(destDir, 'oxe-cli.cjs')
  writeAtomicIfChanged(cliPath, cliSource, 0o755)
  writeAtomicIfChanged(join(destDir, 'oxe.cmd'), '@echo off\r\nnode "%~dp0oxe-cli.cjs" %*\r\n')
  writeAtomicIfChanged(join(destDir, 'oxe'), '#!/bin/sh\nexec node "$(dirname "$0")/oxe-cli.cjs" "$@"\n', 0o755)
  return cliPath
}

function hash(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

/* ── mcp_servers row helpers ──────────────────────────────────── */

function buildEnv(port: number, token: string): Record<string, string> {
  return {
    OXESPACE_MCP_PORT: String(port),
    OXESPACE_MCP_TOKEN: token
  }
}

function ensureServerRow(
  manager: McpManager,
  bridgePath: string,
  port: number,
  token: string,
  previousId: string | null
): string {
  const existing = previousId ? manager.get(previousId) : findGlobalByName(manager, SERVER_NAME)
  if (existing) {
    manager.update({
      id: existing.id,
      enabled: true,
      trusted: true,
      transport: 'stdio',
      config: {
        transport: 'stdio',
        command: 'node',
        args: [bridgePath],
        env: buildEnv(port, token)
      }
    })
    return existing.id
  }
  const created = manager.create({
    workspaceId: null,
    name: SERVER_NAME,
    transport: 'stdio',
    enabled: true,
    trusted: true,
    config: {
      transport: 'stdio',
      command: 'node',
      args: [bridgePath],
      env: buildEnv(port, token)
    }
  })
  return created.id
}

function rebindServerRow(manager: McpManager, id: string, bridgePath: string, port: number, token: string): void {
  manager.update({
    id,
    enabled: true,
    trusted: true,
    transport: 'stdio',
    config: {
      transport: 'stdio',
      command: 'node',
      args: [bridgePath],
      env: buildEnv(port, token)
    }
  })
}

function findGlobalByName(manager: McpManager, name: string): { id: string } | null {
  // McpManager.list(null) returns globals plus the (null) workspace's own —
  // since we pass null and globals have workspace_id NULL, we filter to that.
  const all = manager.list(null)
  return all.find((s) => s.name === name && s.workspaceId === null) ?? null
}
