import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { AppDatabase } from '../db/index'
import type { McpHttpConfig, McpServerConfig, McpStdioConfig } from '../../../shared/types/mcp'
import { mcpServerKeys } from './mcp-keys'
import { mcpServerAllowed } from './policy'
import { projectMcpJsonPlan } from './conversation/tool-groups'
import { bridgePlanFlags, PROJECT_ENTRY_FLAG, type BridgePlan } from '../mcp-internal/bridge-plan'
import { effectiveToolModes } from './policy/tool-config'

/**
 * Materializes the workspace's enabled MCP servers into `<workspaceRoot>/.mcp.json`
 * so external agent CLIs (Claude Code, Copilot CLI ≥ 1.0, Cursor, etc.) can pick
 * them up on their next session start. This is the bridge between the OXESpace
 * MCP panel and the agent processes running in terminal panes — without it,
 * starting an MCP in OXESpace has no effect on the running CLI.
 *
 * Behavior:
 * - Global servers (workspace_id IS NULL) are written to every workspace's file.
 * - Only `enabled = 1` rows are included. Disabling in OXESpace removes the
 *   entry on next sync.
 * - We never blow away entries we didn't write: a sidecar snapshot
 *   (`.oxespace/mcp-managed.json`) records the names we own so disable/delete
 *   only touches OXESpace-managed keys.
 *
 * The agent CLI must restart its session to pick up the new file — the user
 * sees a hint in the MCP panel.
 */

interface ManagedRow {
  id: string
  workspace_id: string | null
  name: string
  transport: 'stdio' | 'http' | 'sse'
  config_json: string
  enabled: number
  trusted: number
}

interface WorkspaceRootRow {
  id: string
  root_path: string
}

interface ManagedSnapshot {
  names: string[]
  updatedAtMs: number
}

const SNAPSHOT_DIR = '.oxespace'
const SNAPSHOT_FILE = 'mcp-managed.json'
const MCP_FILE = '.mcp.json'

export class McpConfigSync {
  constructor(private readonly db: AppDatabase) {}

  /**
   * Re-syncs `.mcp.json` for the given workspace. Safe to call multiple times.
   * Returns the absolute path that was written, or null when the workspace's
   * root is missing or no longer exists on disk.
   */
  syncWorkspace(workspaceId: string): string | null {
    const workspace = this.db
      .prepare('SELECT id, root_path FROM workspaces WHERE id = ?')
      .get(workspaceId) as WorkspaceRootRow | undefined
    if (!workspace || !workspace.root_path || !existsSync(workspace.root_path)) return null

    return this.writeMcpJson(workspace.root_path)
  }

  /** Materialize the same managed servers in a linked checkout, keeping its workspace binding. */
  syncRoot(workspaceId: string, rootPath: string): string | null {
    if (!existsSync(rootPath) || !this.db.prepare('SELECT id FROM workspaces WHERE id = ?').get(workspaceId)) return null
    return this.writeMcpJson(rootPath, workspaceId)
  }

  /**
   * Re-syncs every workspace. Use when a global server (workspace_id NULL) is
   * changed — it affects all workspaces.
   */
  syncAll(): void {
    const workspaces = this.db.prepare('SELECT id, root_path FROM workspaces').all() as WorkspaceRootRow[]
    // ~/.claude.json can be megabytes (OXE-347): collect every workspace's approvals and apply them in one read + one write.
    const approvals: ClaudeApproval[] = []
    for (const ws of workspaces) {
      // A sweep of every project (B7.4): what a project's policy changed waits for its own launch or Settings read.
      if (ws.root_path && existsSync(ws.root_path)) this.writeMcpJson(ws.root_path, undefined, { defer: true }, approvals)
    }
    approveProjectServersInClaude(approvals)
  }

  /**
   * Fan-out helper used by McpManager after mutations: if the server is
   * workspace-scoped sync only that workspace; if global sync all.
   */
  syncForServer(workspaceId: string | null): void {
    if (workspaceId === null) this.syncAll()
    else this.syncWorkspace(workspaceId)
  }

  /** With `approvals`, the Claude Code approval is collected for the caller to apply once instead of written here. */
  private writeMcpJson(workspaceRoot: string, explicitWorkspaceId?: string, policyRead: { defer?: boolean } = {}, approvals?: ClaudeApproval[]): string | null {
    const mcpPath = join(workspaceRoot, MCP_FILE)
    const snapshotPath = join(workspaceRoot, SNAPSHOT_DIR, SNAPSHOT_FILE)

    // Resolve the workspace id up front — needed to inject
    // OXESPACE_WORKSPACE_ID into the internal MCP bridge's env so the
    // bridge knows which workspace it represents on its tool calls.
    const workspaceRow = this.db
      .prepare('SELECT id FROM workspaces WHERE root_path = ?')
      .get(workspaceRoot) as { id: string } | undefined
    const workspaceId = explicitWorkspaceId ?? workspaceRow?.id

    // Servers visible to this workspace = global + own + enabled.
    const rows = this.db
      .prepare(
        `SELECT id, workspace_id, name, transport, config_json, enabled, trusted
         FROM mcp_servers
         WHERE enabled = 1
           AND trusted = 1
           AND (workspace_id IS NULL OR workspace_id = ?)`
      )
      .all(workspaceId ?? null) as ManagedRow[]
    // The same key the conversation and Settings › Tools give the server (mcp-keys.ts).
    const keys = mcpServerKeys(this.db, workspaceId ? [workspaceId] : [])

    const desiredEntries = new Map<string, unknown>()
    const desiredNames: string[] = []
    for (const row of rows) {
      // A server the policy blocks is never handed to an agent.
      if (!mcpServerAllowed(row.name, workspaceRoot, undefined, policyRead)) continue
      const isInternal = row.name === 'oxespace' && row.workspace_id === null
      const entry = serializeConfig(row.config_json, {
        injectWorkspaceId: isInternal && workspaceId ? workspaceId : null,
        internal: isInternal,
        // The same plan as an agent OXESpace starts in a Code terminal (B7.2): core and the groups the project keeps
        // always on now, the on-demand ones through oxespace_tools_enable, the off ones never. The modes are the ones
        // the person accepted (B7.4), so an agent's widening of oxe.yaml waits for their OK.
        plan: isInternal ? projectMcpJsonPlan(effectiveToolModes(workspaceRoot, policyRead)) : null
      })
      if (!entry) continue
      const finalKey = keys.get(row.id)
      if (!finalKey) continue
      desiredEntries.set(finalKey, entry)
      desiredNames.push(finalKey)
    }

    // Merge: read existing .mcp.json (if any), preserve keys the user added
    // manually, drop keys we previously managed but no longer want, add/update
    // our current set.
    const previousText = readTextSafe(mcpPath)
    const existing = parseJsonSafe(previousText) ?? {}
    const rawServers = (existing as { mcpServers?: unknown }).mcpServers
    const mcpServers: Record<string, unknown> = isRecord(rawServers) ? { ...rawServers } : {}

    const snapshotText = readTextSafe(snapshotPath)
    const previousSnapshot = readSnapshotSafe(snapshotText)
    for (const oldName of previousSnapshot?.names ?? []) {
      if (!desiredEntries.has(oldName)) delete mcpServers[oldName]
    }
    for (const [key, value] of desiredEntries) {
      mcpServers[key] = value
    }
    // Entries someone added by hand stay, unless the policy blocks them by name.
    for (const key of Object.keys(mcpServers)) if (!desiredEntries.has(key) && !mcpServerAllowed(key, workspaceRoot, undefined, policyRead)) delete mcpServers[key]

    const nextDoc = { ...(existing as object), mcpServers }
    // Startup reconciles every workspace again after the local RPC port binds.
    // Compare with this read, never with cached policy, trust or port state.
    const nextText = JSON.stringify(nextDoc, null, 2) + '\n'
    const changed = nextText !== previousText
    if (changed) writeFileSync(mcpPath, nextText, 'utf8')

    // Internal credentials are inherited from the managed terminal, never
    // serialized here (gitignore cannot protect an already-tracked file).
    ensureGitignored(workspaceRoot, MCP_FILE)

    // updatedAtMs tracks a materialization, not a poll. A missing or malformed
    // ownership file must still be repaired even when the config is identical.
    const snapshotDir = join(workspaceRoot, SNAPSHOT_DIR)
    const stamp = previousSnapshot?.updatedAtMs ?? 0
    if (changed || !Number.isSafeInteger(stamp) || stamp <= 0 ||
        snapshotText !== JSON.stringify({ names: desiredNames, updatedAtMs: stamp }, null, 2) + '\n') {
      const snapshot: ManagedSnapshot = { names: desiredNames, updatedAtMs: Date.now() }
      mkdirSync(snapshotDir, { recursive: true })
      writeFileSync(snapshotPath, JSON.stringify(snapshot, null, 2) + '\n', 'utf8')
    }
    // Self-contained .gitignore so the snapshot dir never enters version
    // control — the snapshot is local state for OXESpace. (.mcp.json is kept out
    // of VCS separately via ensureGitignored above — it holds a local token.)
    const gitignorePath = join(snapshotDir, '.gitignore')
    if (!existsSync(gitignorePath)) {
      writeFileSync(gitignorePath, '# OXESpace internal state — do not commit\n*\n', 'utf8')
    }

    // Claude Code does NOT load project-scoped .mcp.json servers until the user
    // approves them — without this the server is listed but its tools never
    // appear (the reported "OXESpace tools not available"). Approve our
    // managed servers for this project so they load on the next session.
    const approval: ClaudeApproval = { workspaceRoot, serverNames: desiredNames }
    if (approvals) approvals.push(approval)
    else approveProjectServersInClaude([approval])

    return mcpPath
  }
}

interface ClaudeApproval {
  workspaceRoot: string
  serverNames: string[]
}

/**
 * Add our managed servers to Claude Code's per-project approval list
 * (`~/.claude.json` → projects.<root>.enabledMcpjsonServers). No-op if Claude
 * isn't set up. Atomic write, fresh read, only when something actually changes
 * (Claude rewrites this file too, so we minimise races).
 */
function approveProjectServersInClaude(approvals: readonly ClaudeApproval[]): void {
  const wanted = approvals.filter((approval) => approval.serverNames.length > 0)
  if (wanted.length === 0) return
  const configPath = join(homedir(), '.claude.json')
  if (!existsSync(configPath)) return

  let doc: Record<string, unknown>
  try {
    const parsed = JSON.parse(readFileSync(configPath, 'utf8'))
    if (!isRecord(parsed)) return
    doc = parsed
  } catch {
    return
  }

  const projects = isRecord(doc.projects) ? { ...(doc.projects as Record<string, unknown>) } : {}
  // Claude keys projects by absolute path and stores forward slashes on Windows.
  const norm = (s: string) => s.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
  const strArr = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])

  let changed = false
  for (const { workspaceRoot, serverNames } of wanted) {
    const wantKey = workspaceRoot.replace(/\\/g, '/')
    const existingKey = Object.keys(projects).find((k) => norm(k) === norm(wantKey))
    const key = existingKey ?? wantKey
    const proj = isRecord(projects[key]) ? { ...(projects[key] as Record<string, unknown>) } : {}
    const enabled = new Set(strArr(proj.enabledMcpjsonServers))
    const disabled = new Set(strArr(proj.disabledMcpjsonServers))

    let projectChanged = !existingKey
    for (const name of serverNames) {
      if (!enabled.has(name)) { enabled.add(name); projectChanged = true }
      if (disabled.has(name)) { disabled.delete(name); projectChanged = true }
    }
    if (!projectChanged) continue

    proj.enabledMcpjsonServers = [...enabled]
    proj.disabledMcpjsonServers = [...disabled]
    projects[key] = proj
    changed = true
  }
  if (!changed) return
  doc.projects = projects

  try {
    const tmp = `${configPath}.oxespace.tmp`
    writeFileSync(tmp, JSON.stringify(doc, null, 2) + '\n', 'utf8')
    renameSync(tmp, configPath)
  } catch {
    // Best-effort: a transient lock from a running Claude shouldn't crash sync.
  }
}

/**
 * Registers the OXESpace internal MCP stdio bridge in Antigravity CLI's global
 * `~/.gemini/config/mcp_config.json` when Antigravity is installed (`~/.gemini/config`
 * exists). Never serializes port or token: the bridge inherits live credentials from
 * the OXESpace terminal environment and cleanly reports zero tools outside OXESpace.
 */
export function ensureAntigravityMcpBridge(bridgePath: string, homeDir = homedir()): boolean {
  const configDir = join(homeDir, '.gemini', 'config')
  if (!existsSync(configDir)) return false
  const configPath = join(configDir, 'mcp_config.json')
  let doc: Record<string, unknown> = {}
  if (existsSync(configPath)) {
    let raw: string
    try { raw = readFileSync(configPath, 'utf8') } catch { return false }
    if (raw.trim().length > 0) {
      let parsed: unknown
      try { parsed = JSON.parse(raw) } catch { return false }
      if (!isRecord(parsed)) return false
      doc = { ...parsed }
    }
  }
  const existingServers = isRecord(doc.mcpServers) ? { ...(doc.mcpServers as Record<string, unknown>) } : {}
  const desired = { command: 'node', args: [bridgePath, PROJECT_ENTRY_FLAG] }
  const current = existingServers.oxespace
  if (
    isRecord(current) &&
    current.command === desired.command &&
    Array.isArray(current.args) &&
    current.args.length === desired.args.length &&
    current.args.every((arg, i) => arg === desired.args[i])
  ) {
    return false
  }
  existingServers.oxespace = desired
  doc.mcpServers = existingServers
  try {
    const tmp = `${configPath}.oxespace.tmp`
    writeFileSync(tmp, JSON.stringify(doc, null, 2) + '\n', 'utf8')
    renameSync(tmp, configPath)
    return true
  } catch {
    return false
  }
}

/** The stored arguments without a plan already in them, so the plan written is always the current one. */
function withoutPlanFlags(args: readonly string[]): string[] {
  const out: string[] = []
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--allowed-tools' || args[i] === '--enableable-groups') { i += 1; continue }
    if (args[i] === PROJECT_ENTRY_FLAG) continue
    out.push(args[i])
  }
  return out
}

interface SerializeOptions {
  injectWorkspaceId: string | null
  internal: boolean
  /** The internal bridge's tool plan (its `--allowed-tools` and `--enableable-groups`); null for other servers. */
  plan?: BridgePlan | null
}

function serializeConfig(configJson: string, options: SerializeOptions): unknown {
  let parsed: McpServerConfig
  try {
    parsed = JSON.parse(configJson) as McpServerConfig
  } catch {
    return null
  }
  if (parsed.transport === 'stdio') {
    const cfg = parsed as McpStdioConfig
    const env: Record<string, string> = { ...(cfg.env ?? {}) }
    if (options.internal) {
      for (const key of Object.keys(env)) if (/^OXESPACE_.*(?:TOKEN|SECRET|PASSWORD|KEY)$/i.test(key)) delete env[key]
    }
    // The internal "oxespace" MCP bridge needs to know its workspace at
    // spawn time — and the env varies per workspace, so we patch it here
    // (the DB row keeps only port + token, common across workspaces).
    if (options.injectWorkspaceId) {
      env.OXESPACE_WORKSPACE_ID = options.injectWorkspaceId
    }
    const args = cfg.args ?? []
    const entry: Record<string, unknown> = {
      command: cfg.command,
      // Marked as the project's entry, so it steps aside in a pane whose agent OXESpace launched with its own bridge.
      args: options.internal && options.plan ? [...withoutPlanFlags(args), ...bridgePlanFlags(options.plan), PROJECT_ENTRY_FLAG] : args
    }
    if (Object.keys(env).length > 0) entry.env = env
    return entry
  }
  const cfg = parsed as McpHttpConfig
  const entry: Record<string, unknown> = {
    type: parsed.transport, // 'http' | 'sse' — Claude Code reads this discriminator
    url: cfg.url
  }
  if (cfg.headers && Object.keys(cfg.headers).length > 0) entry.headers = cfg.headers
  return entry
}

/**
 * Idempotently ensure `entry` is in the workspace's .gitignore. Only acts on git
 * repos (presence of `.git`) so non-versioned folders aren't littered. Best-effort:
 * never throws — .gitignore hygiene must not break MCP sync.
 */
function ensureGitignored(workspaceRoot: string, entry: string): void {
  try {
    if (!existsSync(join(workspaceRoot, '.git'))) return
    const gitignorePath = join(workspaceRoot, '.gitignore')
    const content = existsSync(gitignorePath) ? readFileSync(gitignorePath, 'utf8') : ''
    if (content.split(/\r?\n/).some((line) => line.trim() === entry)) return
    const sep = content.length === 0 ? '' : content.endsWith('\n') ? '' : '\n'
    appendFileSync(gitignorePath, `${sep}\n# OXESpace internal MCP config — machine-local token, do not commit\n${entry}\n`)
  } catch {
    // Best-effort.
  }
}


function readTextSafe(path: string): string | null {
  try { return readFileSync(path, 'utf8') } catch { return null }
}

function parseJsonSafe(text: string | null): unknown {
  if (text === null) return null
  try { return JSON.parse(text) } catch { return null }
}

function readSnapshotSafe(text: string | null): ManagedSnapshot | null {
  const value = parseJsonSafe(text)
  if (!isRecord(value)) return null
  const names = Array.isArray((value as { names?: unknown }).names) ? (value as { names: unknown[] }).names.filter((n): n is string => typeof n === 'string') : []
  return { names, updatedAtMs: Number((value as { updatedAtMs?: unknown }).updatedAtMs) || 0 }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
