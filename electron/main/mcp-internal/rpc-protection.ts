import { createHash } from 'node:crypto'
import { realpathNative as realpath } from '../services/file-system.service'
import { mainMessage } from '../../../shared/messages'
import { REDACTED, redactSecrets } from '../../../shared/secrets'
import type { InternalMcpToolCallResult } from '../../../shared/types/mcp-internal'
import type { ApprovalBroker } from '../services/agent-actions/approval-broker'
import type { ToolContext } from './tool-registry'

// External clients can request one read from a named workspace. They never acquire
// a pane/thread identity or inherit the workspace currently focused in the GUI.
const externalReads = new Set([
  'oxespace_operations', 'oxespace_list_workspaces', 'oxespace_list_panes', 'oxespace_list_scripts',
  'oxespace_list_worktrees', 'oxespace_list_background_jobs', 'oxespace_get_job_output',
  'oxespace_git', 'oxespace_search', 'oxespace_tasks', 'oxespace_threads',
  'oxespace_terminal', 'oxespace_github', 'oxespace_skills', 'oxespace_settings',
  'oxespace_mcp_servers', 'oxespace_usage', 'oxespace_diagnostics', 'oxespace_integration',
  'oxespace_agents', 'oxespace_oxeagents', 'oxespace_tools_search', 'oxespace_quality_check'
])

export async function approveExternalRead(ctx: ToolContext, tool: string, args: unknown, client: string | undefined, broker?: ApprovalBroker) {
  const ws = ctx.workspaceId && ctx.workspaceServ.get(ctx.workspaceId)
  if (!ws || !client || !broker || !externalReads.has(tool) || !/^[a-f0-9-]{36}$/i.test(client)) {
    throw new Error('An authenticated OXESpace execution or a connected bridge with an explicit workspace is required. The active workspace is never inferred.')
  }
  if (tool === 'oxespace_operations' && (args as { action?: string })?.action === 'cancel') throw new Error('A live execution is required.')
  const targetId = (args as { workspaceId?: unknown } | undefined)?.workspaceId
  if (targetId != null && targetId !== ws.id) throw new Error('External client workspace mismatch.')
  const identity = createHash('sha256').update(client).digest('hex')
  const root = await realpath(ws.rootPath).catch(() => { throw new Error('Workspace unavailable.') })
  const fingerprint = identity.slice(0, 12)
  const target = root
  const digest = createHash('sha256').update(JSON.stringify(args ?? {})).digest('hex')
  const text = JSON.stringify({ externalClient: fingerprint, tool, workspace: ws.id, root, arguments: JSON.parse(safeText(JSON.stringify(args ?? {}))), digest }, null, 2)
  if (text.length > 8192) throw new Error('External read request too large for review.')
  const request = await broker.require(identity, ws.id, {
    actor: 'external:' + fingerprint, tool, risk: 'action', level: 'high', kind: 'mcp-confirm',
    requester: { kind: 'mcp-server', id: fingerprint, label: mainMessage('approvals.requester.mcpServer', { server: 'MCP ' + fingerprint }) },
    title: mainMessage('approvals.title.agent', {}),
    summary: mainMessage('approvals.summary.mcpConfirm', { tool, action: 'read', target }),
    target, workspaceId: ws.id, notes: [], requiredAccess: 'read-only',
    text
  }, 5000)
  if (request.state !== 'approved') throw new Error(request.state === 'pending'
    ? 'External read approval pending. Retry the same request after approval.' : 'External read not approved.')
  await assertWorkspace(ctx, root)
  return root
}

export async function assertWorkspace(ctx: ToolContext, root: string) {
  const ws = ctx.workspaceId && ctx.workspaceServ.get(ctx.workspaceId)
  if (!ws || await realpath(ws.rootPath) !== root) throw new Error('Workspace authorization expired.')
}

// Redacting serialized JSON directly can remove quotes and corrupt the payload.
function safeText(text: string): string {
  if (!/^\s*(?:\{|\[)/.test(text)) return redactSecrets(text)
  let parsed: unknown
  try { parsed = JSON.parse(text) } catch { return redactSecrets(text) }
  let changed = false
  const safe = JSON.stringify(parsed, (key, value: unknown) => {
    const sensitive = /(?:^|[_-])(?:password|passwd|pwd|secret|client[_-]?secret|api[_-]?key|(?:access|refresh|auth|execution)[_-]?token|token|authorization|cookie|set-cookie)$/i.test(key)
    const next = sensitive ? REDACTED : typeof value === 'string' ? redactSecrets(value) : value
    if (next !== value) changed = true
    return next
  })
  return changed ? safe : text
}

export function redactToolResult(result: InternalMcpToolCallResult, credentials: Array<string | null | undefined> = []): InternalMcpToolCallResult {
  return { ...result, content: result.content.map(block => {
    if (block.type !== 'text') return block
    let text = block.text
    for (const credential of credentials) {
      if (credential) text = text.replaceAll(credential, REDACTED)
    }
    return { ...block, text: safeText(text) }
  }) }
}
