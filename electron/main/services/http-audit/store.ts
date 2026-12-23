import { isSensitiveHeaderName, parseHttpCalls, pathTemplate, redactCommand, statusFromOutput, type HttpCall } from './parse'
import { HttpAuditHistory } from './history'

export { HTTP_AUDIT_MAX_ROWS, HTTP_AUDIT_RETENTION_DAYS, HttpAuditHistory, mapHttpAuditRow, resolveAuditActor, type HttpAuditDeps } from './history'

const MAX_PENDING_STARTS = 2048
const SHELL_TOOL_RE = /^(bash|powershell|pwsh|sh|shell|local_shell|local_shell_call|commandexecution|run_command)$/i
const FETCH_TOOL_RE = /^(webfetch|web_fetch|fetch)$/i
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]'])
const ENV_HOST_RE = /\$\{?[A-Za-z_][A-Za-z0-9_]*\}?/

export interface HttpAuditIngestInput {
  paneId?: string
  threadId?: string
  actor?: string
  workspaceId: string
  agent: string
  sessionId?: string | null
  at?: number
  record: unknown
  source?: 'hook' | 'rollout'
  durationMs?: number | null
}

type AuditedHttpCall = Omit<HttpCall, 'tool'> & { tool: string }

function fallbackDynamicHost(command: string): string {
  const match = ENV_HOST_RE.exec(command)
  return match ? match[0] : '(dynamic)'
}

function parseDirectFetchCall(toolName: string, toolInput: Record<string, unknown>): { call: AuditedHttpCall; commandForRedact: string } | null {
  const rawUrl = typeof toolInput.url === 'string' ? toolInput.url.trim()
    : typeof toolInput.uri === 'string' ? toolInput.uri.trim() : ''
  if (!rawUrl) return null
  const method = typeof toolInput.method === 'string' && toolInput.method.trim()
    ? toolInput.method.trim().toUpperCase().slice(0, 16)
    : 'GET'
  const headerNames: string[] = []
  if (toolInput.headers && typeof toolInput.headers === 'object' && !Array.isArray(toolInput.headers)) {
    for (const key of Object.keys(toolInput.headers as Record<string, unknown>)) {
      const clean = key.trim()
      if (clean) headerNames.push(isSensitiveHeaderName(clean) ? `•••• (${clean})` : clean)
    }
  }
  const rawBody = toolInput.body
  const hasBody = rawBody !== undefined && rawBody !== null && rawBody !== ''
  const bodyBytes = hasBody ? Buffer.byteLength(typeof rawBody === 'string' ? rawBody : JSON.stringify(rawBody), 'utf8') : null
  const commandForRedact = `${method} ${rawUrl}`

  if (/^\$[A-Za-z_{]/.test(rawUrl)) {
    const slash = rawUrl.indexOf('/')
    const path = slash >= 0 ? pathTemplate(rawUrl.slice(slash)) : '/'
    return {
      commandForRedact,
      call: {
        tool: toolName,
        method,
        scheme: 'https',
        host: fallbackDynamicHost(rawUrl),
        port: 443,
        path,
        queryKeys: [],
        headerNames,
        hasBody,
        bodyBytes,
        insecure: false,
        plainHttpExternal: false
      }
    }
  }

  const withScheme = /^https?:\/\//i.test(rawUrl) ? rawUrl : /^[\w.-]+(:\d+)?(\/|$)/.test(rawUrl) ? `https://${rawUrl}` : null
  if (!withScheme) return null
  try {
    const u = new URL(withScheme)
    const scheme = u.protocol === 'http:' ? 'http' : 'https'
    const host = u.hostname ? u.hostname.toLowerCase() : null
    if (!host) return null
    const port = u.port ? Number(u.port) : scheme === 'http' ? 80 : 443
    const queryKeys: string[] = []
    for (const [k] of u.searchParams) if (!queryKeys.includes(k)) queryKeys.push(k)
    const plainHttpExternal = scheme === 'http' && !LOOPBACK_HOSTS.has(host) && !host.startsWith('127.')
    return {
      commandForRedact,
      call: {
        tool: toolName,
        method,
        scheme,
        host,
        port,
        path: pathTemplate(u.pathname || '/'),
        queryKeys,
        headerNames,
        hasBody,
        bodyBytes,
        insecure: false,
        plainHttpExternal
      }
    }
  } catch {
    return null
  }
}

/** The audit with its writer: what agents' hook events and Codex rollouts go through. */
export class HttpAuditLog extends HttpAuditHistory {
  private readonly preToolStarts = new Map<string, number>()

  ingest = (input: HttpAuditIngestInput): number => {
    try {
      if (!input || typeof input.record !== 'object' || input.record === null) return 0
      const record = input.record as Record<string, unknown>
      const eventName = typeof record.hook_event_name === 'string' ? record.hook_event_name : ''
      const toolUseId = typeof record.tool_use_id === 'string' ? record.tool_use_id.trim() : ''
      const at = typeof input.at === 'number' && Number.isFinite(input.at) ? Math.trunc(input.at) : this.now()

      if (eventName === 'PreToolUse') {
        if (toolUseId) {
          if (this.preToolStarts.size >= MAX_PENDING_STARTS) {
            const oldest = this.preToolStarts.keys().next().value
            if (oldest !== undefined) this.preToolStarts.delete(oldest)
          }
          this.preToolStarts.set(toolUseId, at)
        }
        return 0
      }

      if ((eventName !== 'PostToolUse' && eventName !== 'PostToolUseFailure') || !toolUseId) return 0

      const toolName = typeof record.tool_name === 'string' ? record.tool_name.trim() : ''
      const isShell = SHELL_TOOL_RE.test(toolName)
      const isFetch = !isShell && FETCH_TOOL_RE.test(toolName)
      if (!isShell && !isFetch) return 0

      const toolInput = record.tool_input && typeof record.tool_input === 'object'
        ? (record.tool_input as Record<string, unknown>)
        : null
      if (!toolInput) return 0

      let shell: 'bash' | 'powershell' = /^(powershell|pwsh)$/i.test(toolName) ? 'powershell' : 'bash'
      let command = ''
      let calls: AuditedHttpCall[] = []

      if (isFetch) {
        const direct = parseDirectFetchCall(toolName, toolInput)
        if (!direct) return 0
        calls = [direct.call]
        command = direct.commandForRedact
      } else {
        command = typeof toolInput.command === 'string' ? toolInput.command
          : typeof toolInput.CommandLine === 'string' ? toolInput.CommandLine
          : typeof toolInput.cmd === 'string' ? toolInput.cmd : ''
        if (!command.trim()) return 0
        calls = parseHttpCalls(command, shell)
        if (calls.length === 0 && shell === 'bash' && /\b(?:Invoke-RestMethod|Invoke-WebRequest|irm|iwr)\b/i.test(command)) {
          shell = 'powershell'
          calls = parseHttpCalls(command, 'powershell')
        }
      }
      if (calls.length === 0) return 0

      let durationMs: number | null = null
      if (typeof input.durationMs === 'number' && Number.isFinite(input.durationMs)) {
        durationMs = Math.max(0, Math.round(input.durationMs))
      } else if (this.preToolStarts.has(toolUseId)) {
        const startedAt = this.preToolStarts.get(toolUseId)!
        this.preToolStarts.delete(toolUseId)
        durationMs = Math.max(0, at - startedAt)
      }

      const toolResponse = record.tool_response && typeof record.tool_response === 'object'
        ? (record.tool_response as Record<string, unknown>)
        : null
      const stdoutHead = typeof toolResponse?.stdoutHead === 'string'
        ? toolResponse.stdoutHead
        : (typeof toolResponse?.stdout === 'string' ? toolResponse.stdout.slice(0, 4096) : '')
      const status = statusFromOutput(stdoutHead)
      const outputTruncated = toolResponse?.truncated === true ? 1 : 0
      const commandRedacted = redactCommand(command, shell).slice(0, 512)
      const actor = input.actor ?? (input.threadId ? `thread:${input.threadId}` : `pane:${input.paneId ?? 'unknown'}`)
      const workspaceId = String(input.workspaceId || '')
      const agent = String(input.agent || 'claude-code')
      const sessionId = typeof input.sessionId === 'string'
        ? input.sessionId
        : (typeof record.session_id === 'string' ? record.session_id : null)
      const source = input.source === 'rollout' ? 'rollout' : 'hook'

      const stmt = this.db.prepare(`
        INSERT OR IGNORE INTO agent_http_audit (
          ts, actor, workspace_id, agent, session_id, source, tool_use_id, call_index,
          tool, method, scheme, host, port, path_template, query_keys_json, header_names_json,
          has_body, body_bytes, status, duration_ms, insecure, plain_http_external,
          command_redacted, output_truncated
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)

      let added = 0
      this.db.transaction(() => {
        calls.forEach((call, callIndex) => {
          const host = call.host?.trim() || fallbackDynamicHost(command)
          const info = stmt.run(
            at,
            actor,
            workspaceId,
            agent,
            sessionId,
            source,
            toolUseId,
            callIndex,
            call.tool,
            call.method,
            call.scheme,
            host,
            call.port,
            call.path,
            JSON.stringify(call.queryKeys),
            JSON.stringify(call.headerNames),
            call.hasBody ? 1 : 0,
            call.bodyBytes,
            status,
            durationMs,
            call.insecure ? 1 : 0,
            call.plainHttpExternal ? 1 : 0,
            commandRedacted,
            outputTruncated
          )
          if (info.changes > 0) added += 1
        })
      })()
      if (added > 0) this.notifyChanged(workspaceId)
      return added
    } catch {
      return 0
    }
  }
}
