import { enabledActions, previewReceiptHint, validatePreview } from '../services/browser-preview/preview-contract'
import { stopJob } from '../services/job-commands'
import type {
  CreateWorktreeArgs,
  GetJobOutputArgs,
  InternalMcpToolCallResult,
  ListBackgroundJobsArgs,
  OpenWebPreviewArgs,
  PaneListItem,
  RemoveWorktreeArgs,
  ScriptListItem,
  StopBackgroundJobArgs,
  WorkspaceListItem
} from '../../../shared/types/mcp-internal'
import { classifyPreviewUrl, type PreviewUrl } from '../utils/preview-url'
import type { Approval } from './domain-tool'
import { discoverScripts } from '../services/scripts-discovery.service'
import type { ToolContext } from './tool-registry'

function textResult(value: unknown): InternalMcpToolCallResult {
  const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2)
  return { content: [{ type: 'text', text }] }
}

function errorResult(message: string): InternalMcpToolCallResult {
  return { content: [{ type: 'text', text: message }], isError: true }
}
import { resolve } from 'node:path'
import { detectDevServers, packageManagerFor, urlFromOutput } from '../../../shared/dev-server'
import { createToolCallBlocker } from './tool-policy'
import { previewAuthority, requirePreviewExecution } from './preview-scope'
import { PREVIEW_LOAD_WAIT_MS } from './web-preview-bus'
import type { PreviewRequest } from '../services/browser-preview/preview-automation'
import { mainMessage, type MainMessage } from '../../../shared/messages'
import { ActionRefused } from '../services/agent-actions/agent-actions'
import { englishText } from '../agent-text'

/**
 * One handler per tool. Each is a thin shape-translation layer over an
 * existing service — no business logic lives here. Validation is inline
 * to avoid pulling in a runtime schema lib (zod) for ten tools.
 */

function expectString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`Argument "${field}" must be a non-empty string`)
  }
  return value.trim()
}

function expectBoolean(value: unknown, field: string): boolean {
  if (typeof value !== 'boolean') {
    throw new Error(`Argument "${field}" must be a boolean`)
  }
  return value
}

function asRecord(value: unknown): Record<string, unknown> {
  if (value === null || value === undefined) return {}
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Arguments must be an object')
  }
  return value as Record<string, unknown>
}

/**
 * Resolve the workspace for a tool call.
 *
 * A named workspace must still exist. The RPC layer requires a specific
 * workspace before dispatching tools on behalf of external clients.
 */
async function requireWorkspace(ctx: ToolContext): Promise<{ id: string; rootPath: string; name: string }> {
  let execution: ReturnType<NonNullable<typeof ctx.executions>['authenticate']> | undefined
  try { execution = ctx.executions?.authenticate(ctx.executionId, ctx.executionToken, ctx.workspaceId) } catch { /* Generic MCP callers may not have an execution. */ }
  if (execution?.owner.kind === 'thread' || ctx.workspaceId?.startsWith('thread:')) throw new Error('This tool requires a Code workspace. Open the project in Code explicitly before using workspace or terminal tools.')
  if (ctx.workspaceId) {
    const explicit = ctx.workspaceServ.get(ctx.workspaceId)
    if (explicit) {
      return { id: explicit.id, rootPath: explicit.rootPath, name: explicit.name }
    }
    throw new Error('Workspace unavailable (stale MCP bridge env). Reconnect to the intended workspace before calling oxespace_list_workspaces.')
  }
  throw new Error('No workspace context (missing X-OXE-Workspace-Id). Connect to the intended workspace before calling oxespace_list_workspaces.')
}

/**
 * The project a read-only retrieval tool should look at.
 *
 * A Code workspace resolves as before. A Thread resolves to the checkout its
 * execution was started in, and borrows the Code workspace with the same root
 * (if the project is also open in Code) so both share one workspace.
 * `workspaceId` is null when no such workspace exists; `fileScopeId` is then the verified execution's own id
 * (`thread:<project>`), which the file system authorizes against the project's registered roots.
 */
interface ProjectScope { kind: 'code' | 'thread'; rootPath: string; workspaceId: string | null; fileScopeId: string }

const sameRoot = (a: string, b: string): boolean => {
  const norm = (value: string): string => {
    const unified = value.replace(/\\/g, '/').replace(/\/+$/, '')
    return process.platform === 'win32' ? unified.toLowerCase() : unified
  }
  return norm(a) === norm(b)
}

export async function requireProjectScope(ctx: ToolContext): Promise<ProjectScope> {
  let execution: ReturnType<NonNullable<typeof ctx.executions>['authenticate']> | undefined
  try { execution = ctx.executions?.authenticate(ctx.executionId, ctx.executionToken, ctx.workspaceId) } catch { /* Generic MCP callers may not have an execution. */ }
  if (execution?.owner.kind === 'thread') {
    const rootPath = execution.canonicalRoot || execution.cwd
    const match = ctx.workspaceServ.list().find(ws => sameRoot(ws.rootPath, rootPath))
    return { kind: 'thread', rootPath, workspaceId: match?.id ?? null, fileScopeId: match?.id ?? execution.workspaceId }
  }
  if (ctx.workspaceId?.startsWith('thread:')) throw new Error('This Thread execution could not be verified. Start a new turn and try again.')
  const ws = await requireWorkspace(ctx)
  return { kind: 'code', rootPath: ws.rootPath, workspaceId: ws.id, fileScopeId: ws.id }
}

async function listWorkspaces(_args: unknown, ctx: ToolContext): Promise<InternalMcpToolCallResult> {
  const all = ctx.workspaceServ.list()
  const visible = ctx.executionId ? all : all.filter(ws => ws.id === ctx.workspaceId)
  const items: WorkspaceListItem[] = visible.map((ws) => ({
    id: ws.id,
    name: ws.name,
    rootPath: ws.rootPath,
    isActive: ws.isActive === true
  }))
  return textResult(items)
}

async function listPanes(_args: unknown, ctx: ToolContext): Promise<InternalMcpToolCallResult> {
  const ws = await requireWorkspace(ctx)
  const full = ctx.workspaceServ.get(ws.id)
  if (!full) return errorResult(`Workspace ${ws.id} disappeared mid-call`)
  const items: PaneListItem[] = full.panes.map((p) => ({
    id: p.id,
    type: p.type,
    rowIndex: p.rowIndex,
    columnIndex: p.columnIndex,
    agentName: p.agentName ?? null,
    status: p.status,
    rootPath: p.rootPath ?? null,
    displayName: p.displayName ?? null
  }))
  return textResult(items)
}

async function listWorktrees(_args: unknown, ctx: ToolContext): Promise<InternalMcpToolCallResult> {
  const ws = await requireWorkspace(ctx)
  const trees = await ctx.github.listWorktrees({ workspaceId: ws.id, rootPath: ws.rootPath })
  return textResult(trees)
}

async function createWorktree(args: unknown, ctx: ToolContext): Promise<InternalMcpToolCallResult> {
  const ws = await requireWorkspace(ctx)
  const input = asRecord(args) as Partial<CreateWorktreeArgs>
  const path = expectString(input.path, 'path')
  const branch = expectString(input.branch, 'branch')
  const createBranch = input.createBranch === undefined ? false : expectBoolean(input.createBranch, 'createBranch')
  // Without an explicit base the new branch inherits the main worktree's HEAD,
  // which is whatever the user last checked out there. Agents get the same
  // default the panel does: the repository's own default branch on its remote.
  const baseRef = input.baseRef === undefined
    ? (createBranch ? (await ctx.github.resolveWorktreeBase({ workspaceId: ws.id, rootPath: ws.rootPath })).baseRef : undefined)
    : expectString(input.baseRef, 'baseRef')
  const fetchBase = input.fetchBase === undefined ? false : expectBoolean(input.fetchBase, 'fetchBase')
  const result = await ctx.github.createWorktree({ rootPath: ws.rootPath, path, branch, createBranch, baseRef, fetchBase })
  ctx.worktree.emitChanged({ workspaceId: ws.id, rootPath: ws.rootPath, action: 'created', requestedAt: Date.now() })
  return textResult(result)
}

async function removeWorktree(args: unknown, ctx: ToolContext): Promise<InternalMcpToolCallResult> {
  const ws = await requireWorkspace(ctx)
  const input = asRecord(args) as Partial<RemoveWorktreeArgs>
  const path = expectString(input.path, 'path')
  if (input.force !== undefined) expectBoolean(input.force, 'force')
  // A63 (TECH LEAD): guarded worktree removal. Never forced, and an agent never deletes a
  // branch, whatever it asks; a refusal carries the refusal code into the agent audit.
  const guard = ctx.worktreesPanel ?? (await import('../services/github/worktree-guard')).worktreeRemoveGuard()
  if (!guard) throw new ActionRefused('The Worktrees panel is unavailable right now.', 'unavailable')
  const result = await guard.remove({ rootPath: ws.rootPath, path, deleteBranch: false, via: 'agent' })
  if (!result.ok) throw new ActionRefused(englishText(result.refusal as MainMessage), result.refusal.code)
  ctx.worktree.emitChanged({ workspaceId: ws.id, rootPath: ws.rootPath, action: 'removed', requestedAt: Date.now() })
  return textResult({ ok: true, path, branchDeleted: false })
}

async function listScripts(_args: unknown, ctx: ToolContext): Promise<InternalMcpToolCallResult> {
  const ws = await requireWorkspace(ctx)
  const scripts = await discoverScripts(ctx.fileSystem, ws.id, ws.rootPath)
  const items: ScriptListItem[] = scripts.map((s) => ({
    id: s.id,
    name: s.name,
    relativePath: s.relativePath,
    extension: s.extension,
    command: s.command
  }))
  return textResult(items)
}

async function listBackgroundJobs(args: unknown, ctx: ToolContext): Promise<InternalMcpToolCallResult> {
  const ws = await requireWorkspace(ctx)
  const input = asRecord(args) as Partial<ListBackgroundJobsArgs>
  const allowedStatuses = new Set(['running', 'pending', 'exited', 'failed', 'killed'])
  if (input.status !== undefined && !allowedStatuses.has(String(input.status))) {
    return errorResult(`Invalid status "${input.status}". Allowed: ${[...allowedStatuses].join(', ')}.`)
  }
  const jobs = ctx.background.list(ws.id)
  const filtered = input.status ? jobs.filter((j) => j.status === input.status) : jobs
  return textResult(filtered)
}

async function stopBackgroundJob(args: unknown, ctx: ToolContext): Promise<InternalMcpToolCallResult> {
  const ws = await requireWorkspace(ctx)
  const input = asRecord(args) as Partial<StopBackgroundJobArgs>
  const jobId = expectString(input.jobId, 'jobId')
  // Verify the job belongs to this workspace before stopping — prevents
  // a malicious agent in workspace A from killing workspace B's job by id.
  const owned = ctx.background.list(ws.id).some((j) => j.id === jobId)
  if (!owned) {
    return errorResult(`Job ${jobId} not found in this workspace`)
  }
  stopJob(ctx.background, jobId)
  return textResult({ stopped: true, jobId })
}

const MAX_JOB_OUTPUT_CURSORS = 512
const jobOutputCursors = new Map<string, number>()

export function resetJobOutputCursors(): void {
  jobOutputCursors.clear()
}

function setJobOutputCursor(key: string, offset: number): void {
  if (jobOutputCursors.has(key)) jobOutputCursors.delete(key)
  jobOutputCursors.set(key, offset)
  while (jobOutputCursors.size > MAX_JOB_OUTPUT_CURSORS) {
    const oldest = jobOutputCursors.keys().next().value
    if (oldest === undefined) break
    jobOutputCursors.delete(oldest)
  }
}

async function getJobOutput(args: unknown, ctx: ToolContext): Promise<InternalMcpToolCallResult> {
  const ws = await requireWorkspace(ctx)
  const input = asRecord(args) as Partial<GetJobOutputArgs>
  const jobId = expectString(input.jobId, 'jobId')
  const sinceOffset = input.sinceOffset === undefined ? undefined : input.sinceOffset
  if (sinceOffset !== undefined && (typeof sinceOffset !== 'number' || !Number.isInteger(sinceOffset) || sinceOffset < 0)) {
    throw new Error('Argument "sinceOffset" must be a non-negative integer')
  }
  const delta = input.delta === undefined ? false : expectBoolean(input.delta, 'delta')
  // Same workspace-ownership guard as stopBackgroundJob — an agent in
  // workspace A must not read workspace B's job output by id.
  const job = ctx.background.list(ws.id).find((j) => j.id === jobId)
  if (!job) {
    return errorResult(`Job ${jobId} not found in this workspace`)
  }
  const chunk = ctx.background.getOutput(jobId)
  const baseOffset = typeof chunk.startCharOffset === 'number' && Number.isFinite(chunk.startCharOffset) && chunk.startCharOffset >= 0
    ? chunk.startCharOffset
    : 0
  const computedTotal = baseOffset + chunk.lines.reduce((sum, line) => sum + line.length + 1, 0)
  const totalOffset = typeof chunk.totalChars === 'number' && Number.isFinite(chunk.totalChars) && chunk.totalChars >= computedTotal
    ? chunk.totalChars
    : computedTotal
  const isRunning = job.status === 'running' || job.status === 'pending'
  const cursorKey = `${ctx.executionId ?? ws.id}:${jobId}`

  if (sinceOffset === undefined && !delta) {
    setJobOutputCursor(cursorKey, totalOffset)
    return textResult({
      ...chunk,
      nextOffset: totalOffset,
      hasMore: isRunning
    })
  }

  const effectiveOffset = sinceOffset !== undefined ? sinceOffset : (jobOutputCursors.get(cursorKey) ?? 0)
  let deltaLines: string[] = []
  let deltaStartSequence: number
  let truncatedBeforeOffset = false

  if (effectiveOffset >= totalOffset) {
    deltaLines = []
    deltaStartSequence = chunk.startSequence + chunk.lines.length
  } else if (effectiveOffset <= baseOffset) {
    deltaLines = [...chunk.lines]
    deltaStartSequence = chunk.startSequence
    truncatedBeforeOffset = effectiveOffset < baseOffset
  } else {
    let pos = baseOffset
    let skipped = 0
    for (let i = 0; i < chunk.lines.length; i++) {
      const line = chunk.lines[i]
      const lineEnd = pos + line.length + 1
      if (lineEnd <= effectiveOffset) {
        pos = lineEnd
        skipped++
        continue
      }
      if (effectiveOffset > pos) {
        const partial = line.slice(effectiveOffset - pos)
        if (partial.length > 0) deltaLines.push(partial)
        deltaLines.push(...chunk.lines.slice(i + 1))
      } else {
        deltaLines = chunk.lines.slice(i)
      }
      break
    }
    deltaStartSequence = chunk.startSequence + skipped
  }

  setJobOutputCursor(cursorKey, totalOffset)
  return textResult({
    jobId: chunk.jobId,
    startSequence: deltaStartSequence,
    lines: deltaLines,
    sinceOffset: effectiveOffset,
    nextOffset: totalOffset,
    hasMore: isRunning,
    delta: true,
    ...(truncatedBeforeOffset ? { truncatedBeforeOffset: true } : {})
  })
}

/** What the person approves before an agent opens a page that is not on this computer's loopback (B15). */
export function previewApproval(target: Extract<PreviewUrl, { kind: 'external' }>): Approval {
  return {
    summary: `open ${target.href} in the Web Preview`,
    text: `Open in the Web Preview:\n${target.href}`,
    notes: [mainMessage('approvals.note.preview.notLocal', {})]
  }
}

/**
 * Full Access and allowed local pages use the audited write gate. Other external pages require confirmation.
 */
async function openWebPreview(args: unknown, ctx: ToolContext): Promise<InternalMcpToolCallResult> {
  const execution = requirePreviewExecution(ctx)
  const verifyExecution = (): void => {
    const current = requirePreviewExecution(ctx)
    if (current.id !== execution.id || current.generation !== execution.generation ||
        current.owner.kind !== execution.owner.kind || current.owner.id !== execution.owner.id ||
        current.canonicalRoot !== execution.canonicalRoot || ctx.signal?.aborted)
      throw Error('Preview authorization changed')
  }
  const input = asRecord(args) as Partial<OpenWebPreviewArgs> & { inspect?: boolean }
  if (input.inspect !== undefined && typeof input.inspect !== 'boolean') return errorResult('Invalid inspect option')
  let url = expectString(input.url, 'url')
  let reusedHref: string | undefined
  if (url === 'project') {
    const scope = await requireProjectScope(ctx)
    const config = async (relativePath: string) => {
      const file = await ctx.fileSystem.readFile({workspaceId:scope.fileScopeId,rootPath:scope.rootPath,relativePath}).catch(()=>null)
      return file && file.content.length <= 262144 ? file.content : null
    }
    // Match DevServerMenu's command exactly, including the project's package manager.
    const rootFiles = scope.kind === 'code' && ctx.background && ctx.fileSystem.listTree
      ? ctx.fileSystem.listTree({workspaceId:scope.fileScopeId,rootPath:scope.rootPath})
        .then(nodes => nodes.filter(node => node.type !== 'directory').map(node => node.name), () => [])
      : []
    const [launchJson,packageJson,files] = await Promise.all([config('.claude/launch.json'),config('package.json'),rootFiles])
    const binding = await ctx.webPreview.projectTab?.(execution.workspaceId, execution.owner)
    verifyExecution()
    if (binding?.state === 'blocked') return textResult({ opened: false, next: 'Check Browser access, active tab and pause status before continuing.' })
    const servers = detectDevServers({ launchJson, packageJson, packageManager: packageManagerFor(files) })
    const configured = new Set<string>()
    for (const server of servers) {
      const candidate = classifyPreviewUrl(server.url)
      if (candidate.kind === 'local') configured.add(new URL(candidate.href).origin)
    }
    // The background manager also lists related worktrees. Only use this workspace's
    // live dev jobs and their matching command and folder. Never read a Chat terminal.
    const running = new Set<string>()
    if (scope.kind === 'code' && servers.length && ctx.background) {
      let inspected = 0
      for (const job of ctx.background.list(execution.workspaceId)) {
        if (job.workspaceId !== execution.workspaceId || job.status !== 'running') continue
        const config = servers.find(server => job.label === 'dev server: ' + server.name &&
          server.command === job.command && sameRoot(resolve(scope.rootPath, server.cwd ?? ''), job.cwd))
        if (!config || classifyPreviewUrl(config.url).kind !== 'local') continue
        if (++inspected > 12) return textResult({opened:false, next:'Multiple running servers. Supply the exact URL.'})
        const output = ctx.background.getOutput(job.id)
        const printed = output.jobId === job.id && !output.startCharOffset
          ? urlFromOutput(output.lines.slice(0, 100).map(line => line.slice(0, 1024)).join('\n')) : null
        if (!printed) continue
        const candidate = classifyPreviewUrl(printed)
        if (candidate.kind === 'local') running.add(new URL(candidate.href).origin)
      }
    }
    const origins = running.size ? running : configured
    const active = binding?.state === 'active' ? classifyPreviewUrl(binding.href) : undefined
    const launchedInChat = scope.kind === 'thread' && binding?.state === 'active' && binding.fromDevServer === true
    if (active?.kind === 'local' && (launchedInChat || origins.has(new URL(active.href).origin))) {
      reusedHref = active.href
      url = new URL(active.href).origin
    } else if (binding?.state === 'active' && origins.size) {
      return textResult({opened:false, origins:[...origins].slice(0,12),next:'The current tab is on another site. Ask which local server to open.'})
    } else if (!running.size && configured.size === 1 && !servers.some(server => !server.command)) {
      return textResult({opened:false, origins:[...configured],next:'Start the project server from Browser or supply the running URL.'})
    } else if (origins.size === 1) {
      url = [...origins][0]
    } else {
      return textResult({opened:false,origins:[...origins].slice(0,12),next:origins.size?
        'Ask which local server to use. Open the chosen URL explicitly.':'Start the project server from Browser or supply its URL.'})
    }
  }
  const target = classifyPreviewUrl(url)
  if (target.kind === 'refused') {
    // Never echo a URL that carries credentials.
    if (target.reason === 'credentials') return errorResult('The preview does not open URLs with a user name or password in them.')
    return errorResult(`URL "${url}" is not safe to open (must be http or https).`)
  }
  const threadId = execution.owner.kind === 'thread' ? execution.owner.id : undefined
  const ownerKey = threadId ? `thread:${threadId}` : execution.workspaceId
  const calledAt = Date.now()
  // Runs only once the page was let through, so nothing is waited for or probed before the OK.
  const open = async (): Promise<InternalMcpToolCallResult> => {
    verifyExecution()
    if (!reusedHref) ctx.webPreview.emitPreview({ workspaceId: execution.workspaceId, threadId, url: target.href, requestedAt: Date.now() })
    // External approval has its own time allowance. The RPC signal still caps the entire operation.
    const budget = target.kind === 'external' ? PREVIEW_LOAD_WAIT_MS
      : Math.max(0, PREVIEW_LOAD_WAIT_MS - (Date.now() - calledAt))
    const load = reusedHref ? 'loaded' : ctx.signal
      ? await ctx.webPreview.confirmLoad?.(ownerKey, target.href, budget, ctx.signal)
      : target.kind === 'local'
        ? await ctx.webPreview.confirmLoad?.(ownerKey, target.href)
        : await ctx.webPreview.confirmLoad?.(ownerKey, target.href, budget)
    verifyExecution()
    if (load === 'loaded' && target.kind === 'local' && input.inspect && ctx.documentation && enabledActions().length) {
      const blocked = createToolCallBlocker(ctx, undefined, undefined, {recordIncidents:false})
      if ((ctx.offered && !ctx.offered.has('oxespace_preview_interact')) || blocked('oxespace_preview_interact'))
        return textResult({opened:true, inspection:null, next:'Inspection unavailable in this project.'})
      const service = await ctx.documentation()
      const verify = () => {
        verifyExecution()
        if (blocked('oxespace_preview_interact')) throw Error('Preview authorization changed')
      }
      verify()
      try {
        const inspection = await service.preview.run(execution.workspaceId, { action: 'inspect', expectedUrl: reusedHref ?? target.href }, verify, execution.owner)
        verify()
        return textResult({ opened: true, workspaceId: execution.workspaceId, threadId, inspection })
      } catch {
        verifyExecution()
        return textResult({ opened: true, inspection: null, next: 'Check status. Do not reopen or bypass access controls.' })
      }
    }
    if (reusedHref) return textResult({ opened: true, reused: true, workspaceId: execution.workspaceId, threadId })
    if (load === 'loaded') return textResult({ opened: true, workspaceId: execution.workspaceId, threadId, url: target.href, next: 'The page loaded. Use oxespace_preview_interact with action=inspect before interacting or capturing.' })
    if (load === 'failed') return textResult({ opened: false, failed: true, workspaceId: execution.workspaceId, threadId, url: target.href, next: 'The page did not load. Check that its server is running and answers at this URL, then open it again.' })
    return textResult({ queued: true, workspaceId: execution.workspaceId, threadId, url: target.href, next: 'Opening requested, load unconfirmed. Use oxespace_preview_interact with action=status or inspect to confirm the active URL before retrying or interacting.' })
  }
  const { runGated } = await import('./app-settings-actions')
  if (target.kind === 'local') return runGated({ tool: 'oxespace_open_web_preview', level: 'write', handler: open }, args, ctx)
  // The registry passes the effective session access after applying the workspace ceiling.
  const workspace = execution.workspaceId.startsWith('thread:') ? undefined : ctx.workspaceServ.get(execution.workspaceId)
  const host = new URL(target.href).hostname
  // Loaded here, on an agent's first external page, not at start: the permissions model lives in the approvals chunk.
  const { activeHostDecision } = await import('../services/approvals/agent-permissions')
  const hostDecision = activeHostDecision(workspace?.rootPath ?? execution.canonicalRoot, host)
  if (hostDecision === 'deny') {
    return errorResult(`Agents may not open ${host} in this workspace. The person can change that in Settings › What agents can do.`)
  }
  if (hostDecision === 'allow' && execution.access === 'full-access' && ctx.sessionAccess === 'full-access') {
    const current = () => ctx.webPreview.projectTab?.(execution.workspaceId,execution.owner)
    const tab = await current()
    verifyExecution()
    if (tab?.state === 'blocked' || (tab?.state === 'active' && tab.external === false))
      return textResult({opened:false, next:'Check Browser access, external sites and pause status before continuing.'})
    if (tab?.state !== 'active' || !tab.assisted) {
      return runGated({tool:'oxespace_open_web_preview',level:'write',handler:async()=>{
        const latest = await current()
        const authority = previewAuthority(ctx)
        if (authority.access !== 'full-access' || latest?.state !== tab?.state ||
            (latest?.state === 'active' && (latest.assisted || latest.external === false)) ||
            activeHostDecision(authority.rootPath, host) !== 'allow')
          throw Error('Preview authorization changed')
        return open()
      }},args,ctx)
    }
  }
  // The approval center's record exists: the panel opens on it while the agent waits; nothing loads before the OK.
  const asked = (approvalId: string): void => {
    ctx.webPreview.emitPreview({ workspaceId: execution.workspaceId, threadId, url: target.href, requestedAt: Date.now(), permission: 'ask', approvalId })
  }
  return runGated({ tool: 'oxespace_open_web_preview', level: 'confirm', handler: open, confirm: async () => previewApproval(target) }, args, ctx, asked)
}

async function qualityCheck(args: unknown, ctx: ToolContext): Promise<InternalMcpToolCallResult> {
  const scope = await requireProjectScope(ctx)
  // File reads go through the scoped file system: a Code workspace's id, or the verified conversation's project id.
  const ws = { id: scope.fileScopeId, rootPath: scope.rootPath }
  const input = asRecord(args)
  const baseRef = typeof input.baseRef === 'string' && input.baseRef.trim() ? input.baseRef.trim() : undefined
  const acceptanceCriteria = Array.isArray(input.acceptanceCriteria)
    ? input.acceptanceCriteria.filter((item): item is string => typeof item === 'string' && item.trim() !== '').map((item) => item.trim())
    : undefined
  const maxFindings = typeof input.maxFindings === 'number' ? input.maxFindings : undefined
  const files = Array.isArray(input.files)
    ? input.files.filter((item): item is string => typeof item === 'string' && item.trim() !== '').map(item => item.trim())
    : undefined
  try {
    // Quality analysis is an infrequent, user-triggered workflow. Keep its
    // parser and heuristics out of the Electron main-process startup chunk.
    const { QualityControllerService } = await import('../services/quality-controller.service')
    const qualityController = new QualityControllerService()
    const report = await qualityController.check(ws.id, ws.rootPath, ctx.fileSystem, { baseRef, files, acceptanceCriteria, maxFindings })
    const findings = report.findings.length > 0
      ? report.findings.map((finding, index) => [
          `${index + 1}. [${finding.severity.toUpperCase()}] ${finding.code}: ${finding.message}`,
          finding.files.length > 0 ? `   Files: ${finding.files.join(', ')}` : '',
          `   Action: ${finding.recommendation}`
        ].filter(Boolean).join('\n')).join('\n')
      : 'No heuristic gaps detected.'
    return textResult([
      `[OXESpace Quality Controller] outcome=validation · verdict=${report.verdict.toUpperCase()} · ${report.summary} · ${report.durationMs}ms`,
      files ? `Scope: ${files.length} explicitly selected path(s).` : 'Scope: complete Git worktree diff.',
      findings,
      `\nAcceptance evidence: ${report.evidence.acceptanceCriteria.filter((item) => item.status === 'evidenced').length}/${report.evidence.acceptanceCriteria.length}`,
      `Limitations: ${(report.limitations ?? []).join(' ')}`
    ].join('\n'))
  } catch (err) {
    return errorResult(`[OXESpace Quality Controller] outcome=infrastructure · retryable=false\nQuality check could not run: ${err instanceof Error ? err.message : String(err)}`)
  }
}

async function captureWebPreview(args: unknown, ctx: ToolContext): Promise<InternalMcpToolCallResult> {
  const execution = requirePreviewExecution(ctx)
  const input = asRecord(args)
  const fileName = input.fileName
  const selector = input.selector
  if (selector !== undefined && (!input.targetToken || typeof selector !== 'string' || !selector.trim() ||
      selector.length > 512 || input.element !== undefined)) throw Error('Invalid capture selector')
  const targetToken = input.targetToken
  if(targetToken !== undefined && (!enabledActions().length || typeof targetToken !== 'string' || !/^[a-f0-9-]{36}$/.test(targetToken) || input.element!==undefined)) throw Error('Invalid preview target')
  const owner = execution.owner.kind === 'thread' ? execution.owner.id : execution.workspaceId
  // The capture store loads with the first capture, not at start (main's entry budget).
  const { isPreviewCaptureName, readPreviewCapture, savePreviewCapture } = await import('../services/browser-preview/preview-capture-store')
  if (input.element !== undefined) {
    if (!isPreviewCaptureName(input.element)) throw new Error('element must be a capture file name, for example element-mf3k2a-1a2b3c4d.png')
    if (fileName !== undefined) throw new Error('Pass either element or fileName, not both')
    if (!ctx.captureRoot) return errorResult('Preview capture directory is unavailable')
    let png: Buffer
    try {
      png = await readPreviewCapture(ctx.captureRoot, owner, input.element)
    } catch {
      return errorResult(`No capture named ${input.element} for this execution`)
    }
    return { content: [{ type: 'image', data: png.toString('base64'), mimeType: 'image/png' }], isError: false }
  }
  if (fileName !== undefined && (typeof fileName !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}\.png$/.test(fileName))) throw new Error('fileName must be a short PNG basename, for example aba-1.png')
  if (!ctx.documentation) return errorResult('Browser preview service unavailable')
  const verify = (): void => { ctx.executions!.authenticate(ctx.executionId, ctx.executionToken, ctx.workspaceId) }
  const service = await ctx.documentation()
  const shot = await service.preview.capture(execution.workspaceId, { ...(typeof selector === 'string' ? { mode: 'element', selector } : { mode: 'viewport' }), ...(typeof targetToken==='string'?{targetToken}:{}) }, verify, execution.owner)
  verify()
  const content: InternalMcpToolCallResult['content'] = []
  if (typeof fileName === 'string') {
    if (!ctx.captureRoot) throw new Error('Preview capture directory is unavailable')
    const { directory, path } = await savePreviewCapture(ctx.captureRoot, owner, fileName, shot.png)
    content.push({ type: 'text', text: JSON.stringify({ directory, path, bytes: shot.png.length, pageUrl: shot.pageUrl }) })
  }
  content.push({ type: 'image', data: shot.png.toString('base64'), mimeType: 'image/png' })
  return { content, isError: false }
}


async function deviceScreenshot(args: unknown, ctx: ToolContext): Promise<InternalMcpToolCallResult> {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return errorResult('Arguments must be an object.')
  const input = args as Record<string, unknown>
  if (Object.keys(input).some(key => key !== 'serial')) return errorResult('Only "serial" is accepted.')
  const serial = expectString(input.serial, 'serial')
  let execution: ReturnType<NonNullable<ToolContext['executions']>['authenticate']> | undefined
  try { execution = ctx.executions?.authenticate(ctx.executionId, ctx.executionToken, ctx.workspaceId) } catch { /* handled below */ }
  if (!execution) return errorResult('An authenticated OXESpace execution is required to capture an Android screenshot.')
  const access = ctx.androidAccess?.()
  if (!access) return errorResult('Android device service is unavailable.')
  const owner = execution.owner
  const take = () => access.screenshot({
    serial,
    sessionKey: execution.id,
    ask: ({ serial: s, sessionKey }) =>
      ctx.askAndroidScreenshot
        ? ctx.askAndroidScreenshot({ serial: s, sessionKey, owner, label: `${owner.kind}:${owner.id}` })
        : Promise.resolve(false)
  })
  let shot: Awaited<ReturnType<typeof take>>
  try {
    shot = await take()
  } catch (error) {
    // A failed capture's handling loads only when a capture fails (main's entry budget).
    const { recoverAndroidCapture } = await import('./android-capture-advice')
    const recovered = await recoverAndroidCapture(error, serial, take, () => access.startAdbServer())
    if (recovered.advice !== undefined) return errorResult(recovered.advice)
    shot = recovered.shot
  }
  if (!shot.ok) {
    const notAllowed = shot.code === 'android.agents.notAllowed'
    // OXE-109: the person sees the request where it can be answered, the Android device panel, opened for them.
    if (notAllowed) ctx.openAndroidPanel?.({ workspaceId: execution.workspaceId, serial })
    return errorResult(
      notAllowed
        ? (ctx.openAndroidPanel
          ? 'Agents can see is off for this device. OXESpace opened the Android device panel for the person; ask them to turn on Agents can see there, then try again.'
          : 'Agents can see is off for this device. Ask the person to enable Agents can see in the Android device panel.')
        : 'The person declined the Android screenshot request.'
    )
  }
  return { content: [{ type: 'image', data: shot.png, mimeType: 'image/png' }], isError: false }
}
const SAFE_PREVIEW_ERROR_PATTERN = /^(Invalid |Live workspace|Open this workspace|User declined|Preview |Inspect the current|Operation in progress|Selector |Element |Only text inputs|Unsupported |Provide a |Text exceeds|Scroll delta|Enable External|External preview|File |Key |No matching |Coordinates )/

/** oxespace_preview_interact: drives the opted-in browser session. R0c moved its automation to services/browser-preview; R9 keeps it. */
async function previewInteract(args: unknown, ctx: ToolContext): Promise<InternalMcpToolCallResult> {
  try {
    if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('Arguments must be an object')
    const input = args as Record<string, unknown>
    validatePreview(input)
    const execution = requirePreviewExecution(ctx)
    if (!ctx.documentation) throw new Error('Preview service unavailable')
    const verify = (): void => { ctx.executions!.authenticate(ctx.executionId, ctx.executionToken, ctx.workspaceId) }
    const service = await ctx.documentation()
    verify()
    const request = input.action === 'uploadFile'
      ? { ...(input as unknown as PreviewRequest), workspaceRoot: execution.cwd }
      : (input as unknown as PreviewRequest)
    const result = await service.preview.run(execution.workspaceId, request, verify, execution.owner)
    verify()
    return { content: [{ type: 'text', text: JSON.stringify({ schemaVersion: 1, status: 'ok', data: result }) }] }
  } catch (error) {
    // Never include fill values, page errors, tokens or stack traces.
    if (error instanceof Error && error.message === 'Preview account check required') {
      return { isError:true, content:[{type:'text', text:JSON.stringify({schemaVersion:1,status:'error',error:{
        code:'PREVIEW_ACTION_FAILED',message:error.message,next:'Stop. Confirm the intended account in Browser and repeat inspect with expectedProfile and accountLabel.'
      }})}] }
    }
    const message = error instanceof Error && SAFE_PREVIEW_ERROR_PATTERN.test(error.message) ? error.message : 'Preview action failed. Verify scope, permission, preview and request parameters.'
    const guidance = error instanceof Error && error.message === 'Invalid preview receipt'
      ? { next: previewReceiptHint((args as { action?: unknown })?.action) }
      : {}
    return { isError: true, content: [{ type: 'text', text: JSON.stringify({ schemaVersion: 1, status: 'error', error: { code: 'PREVIEW_ACTION_FAILED', message, ...guidance } }) }] }
  }
}

export const handlers = {
  listWorkspaces,
  listPanes,
  listWorktrees,
  createWorktree,
  removeWorktree,
  listScripts,
  listBackgroundJobs,
  stopBackgroundJob,
  getJobOutput,
  openWebPreview,
  captureWebPreview,
  previewInteract,
  deviceScreenshot,
  qualityCheck
}
