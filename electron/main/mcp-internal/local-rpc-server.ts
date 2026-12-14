import { redactSecrets } from '../../../shared/secrets'
import { redactToolResult } from './rpc-protection'
import { ExecutionLedger } from './execution-ledger'
import http from 'node:http'
import { randomUUID, timingSafeEqual } from 'node:crypto'
import type {
  InternalMcpJsonRpcRequest,
  InternalMcpJsonRpcResponse
} from '../../../shared/types/mcp-internal'
import { INTERNAL_MCP_ERROR_CODES } from '../../../shared/types/mcp-internal'
import { capabilities, findTool, type ToolContext } from './tool-registry'
import { errorResult } from './tool-registry'
import { ToolResultCache } from './tool-result-cache'

/**
 * Localhost JSON-RPC server that backs the OXESpace MCP bridge.
 *
 * The bridge process (resources/mcp-bridge/oxespace-mcp.js) is spawned by
 * an agent CLI in each pane. The bridge forwards `tools/list` / `tools/call`
 * here. We validate the bearer token + workspace id, dispatch through the
 * tool registry, and return a JSON-RPC envelope.
 *
 * Hardened defaults:
 *   - Bound to 127.0.0.1 ONLY (no LAN exposure)
 *   - Bearer token with constant-time compare
 *   - Require live credentials or a one-time external read approval for the requested workspace
 *   - JSON-RPC errors stay in the -32000..-32099 server-error range
 *   - Request body capped at 64 KB to keep a renegade bridge from OOM'ing main
 */

const MAX_BODY_BYTES = 64 * 1024
const MAX_CONCURRENT_CALLS = 64
const STARTED_AT = Date.now()

export interface LocalRpcDeps extends Omit<ToolContext, 'workspaceId'> {
  /** Where a cut tool result keeps its full text. Without it, a cut result only says how much was left out. */
  toolOutputRoot?: string
  externalReadBroker?: import('../services/agent-actions/approval-broker').ApprovalBroker
  /** Optional shared/custom read-through tool result cache (defaults to a per-server LRU cache). */
  toolResultCache?: ToolResultCache
}

export interface LocalRpcServer {
  start(port: number): Promise<{ port: number }>
  stop(): Promise<void>
  setToken(token: string): void
  getStatus(): { running: boolean; port: number | null; uptimeMs: number }
}

export function createLocalRpcServer(deps: LocalRpcDeps): LocalRpcServer {
  const ledger = new ExecutionLedger(deps.db, deps.background)
  let inFlight = 0
  const detached = new Set<Promise<unknown>>()
  function trackDetached(work: Promise<unknown>) {
    detached.add(work)
    const remove = () => detached.delete(work)
    void work.then(remove, remove)
  }
  let token: string | null = null
  let server: http.Server | null = null
  let actualPort: number | null = null
  const toolResultCache = deps.toolResultCache ?? new ToolResultCache()

  const respond = (
    res: http.ServerResponse,
    status: number,
    body: InternalMcpJsonRpcResponse | { ok: true; uptimeMs: number; version: string }
  ): void => {
    const payload = JSON.stringify(body)
    res.writeHead(status, {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(payload).toString(),
      'Cache-Control': 'no-store'
    })
    res.end(payload)
  }

  const respondText = (res: http.ServerResponse, status: number, message: string): void => {
    const payload = JSON.stringify({ ok: false, message })
    res.writeHead(status, {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(payload).toString()
    })
    res.end(payload)
  }

  const validateAuth = (req: http.IncomingMessage): boolean => {
    if (!token) return false
    const header = req.headers.authorization
    if (typeof header !== 'string' || !header.startsWith('Bearer ')) return false
    const provided = header.slice('Bearer '.length)
    const a = Buffer.from(provided)
    const b = Buffer.from(token)
    if (a.length !== b.length) return false
    return timingSafeEqual(a, b)
  }

  const readBody = (req: http.IncomingMessage): Promise<string> => {
    return new Promise((resolve, reject) => {
      let total = 0
      let chunks = ''
      req.setEncoding('utf8')
      req.on('data', (chunk: string) => {
        total += Buffer.byteLength(chunk)
        if (total > MAX_BODY_BYTES) {
          reject(new Error('Request body exceeds limit'))
          req.destroy()
          return
        }
        chunks += chunk
      })
      req.on('end', () => resolve(chunks))
      req.on('error', reject)
    })
  }

  const dispatchRpc = async (
    parsed: InternalMcpJsonRpcRequest,
    workspaceId: string | null,
    requestId: string,
    controller: AbortController,
    memoryRunId?: string,
    executionId?: string,
    executionToken?: string,
    clientNonce?: string
  ): Promise<InternalMcpJsonRpcResponse> => {
    const id = parsed.id ?? null
    if (parsed.method === 'memory/session') {
      return { jsonrpc: '2.0', id, result: await deps.memory?.observe(parsed.params) ?? { allowed: false } }
    }

    if (parsed.method === 'ping') {
      return { jsonrpc: '2.0', id, result: { ok: true } }
    }

    if (parsed.method === 'tools/list') {
      const { names, ifNoneMatch } = (parsed.params ?? {}) as { names?: string[]; ifNoneMatch?: string }
      const ctx = { ...deps, workspaceId, executionId, executionToken }
      if (executionId || executionToken) {
        try {
          if (!deps.executions?.authenticate(executionId, executionToken, workspaceId)) throw new Error()
        } catch { return { jsonrpc: '2.0', id, result: { tools: [] } } }
      }
      const blocked = (await import('./tool-policy')).createToolCallBlocker(ctx, undefined, undefined, { recordIncidents: false })
      // Legacy catalog probes carry no client identity. A workspace-bound
      // external bridge can only request single-call consent for reviewed reads.
      const external = !executionId && !!clientNonce && !!workspaceId
      // Project bridges implement discovery over this filtered catalog locally.
      // Neither descriptor grants a tools/call route or an execution identity.
      const bridgeMetadata = (name: string) => Array.isArray(names) &&
        (name === 'oxespace_capabilities' || name === 'oxespace_tools_enable')
      const { result, count } = capabilities.list(Array.isArray(names) ? new Set(names) : undefined,
        name => (!external || capabilities.externalReads.has(name) || bridgeMetadata(name)) && !blocked(name), ifNoneMatch)
      ledger.listed(count)
      return { jsonrpc: '2.0', id, result }
    }

    if (parsed.method === 'tools/call') {
      ledger.recordAdmission('attempts')
      const params = (parsed.params ?? {}) as { name?: string; arguments?: unknown }
      const name = params.name
      if (typeof name !== 'string' || !name) {
        ledger.recordAdmission('malformed')
        return {
          jsonrpc: '2.0',
          id,
          error: { code: INTERNAL_MCP_ERROR_CODES.INVALID_PARAMS, message: 'tools/call: missing tool name' }
        }
      }
      const tool = findTool(name)
      if (!tool) {
        ledger.recordAdmission('unknownTool')
        return {
          jsonrpc: '2.0',
          id,
          error: { code: INTERNAL_MCP_ERROR_CODES.TOOL_NOT_FOUND, message: `Unknown tool: ${redactSecrets(name).slice(0, 128)}` }
        }
      }
      if (inFlight + detached.size >= MAX_CONCURRENT_CALLS) {
        ledger.recordAdmission('busy')
        return { jsonrpc: '2.0', id, result: errorResult('Too many simultaneous MCP calls. Retry later.') }
      }
      const credentials = [token, executionToken, clientNonce]
      inFlight++
      try {
        const offered = (params as { offered?: unknown }).offered
        const recovery = (params as { recovery?: unknown }).recovery
        const ctx: ToolContext = {
          ...deps, workspaceId, memoryRunId, executionId, executionToken,
          recoveryTool: recovery === 'oxespace_operation_read' || recovery === null ? recovery : 'oxespace_operations',
          offered: Array.isArray(offered) ? new Set(offered.filter((name): name is string => typeof name === 'string')) : undefined
        }
        const { executeTool } = await import('./tool-executor')
        const result = await executeTool({ ctx, entry: tool, args: params.arguments, requestId, controller,
          clientNonce, credentials, ledger, cache: toolResultCache, deps, trackDetached,
          deadlineAt: (parsed as { deadlineAt?: unknown }).deadlineAt })
        return { jsonrpc: '2.0', id, result }
      } catch (caught) {
        ledger.recordAdmission('beforeStart')
        const message = caught instanceof Error ? caught.message : String(caught)
        const errBlock = redactToolResult(errorResult(message), credentials)
        // Surface the failure as an MCP "isError" content payload — agents
        // render this inline rather than treating it as transport failure.
        return { jsonrpc: '2.0', id, result: errBlock }
      } finally { inFlight-- }
    }

    return {
      jsonrpc: '2.0',
      id,
      error: { code: INTERNAL_MCP_ERROR_CODES.METHOD_NOT_FOUND, message: `Method not found: ${parsed.method}` }
    }
  }

  const handle = async (req: http.IncomingMessage, res: http.ServerResponse): Promise<void> => {
    // /healthz is auth'd too — no public probes.
    if (req.method === 'GET' && req.url === '/healthz') {
      if (!validateAuth(req)) {
        respondText(res, 401, 'unauthorized')
        return
      }
      respond(res, 200, { ok: true, uptimeMs: Date.now() - STARTED_AT, version: '0.1.0' })
      return
    }

    if (req.method !== 'POST' || req.url !== '/rpc') {
      respondText(res, 404, 'not found')
      return
    }

    if (!validateAuth(req)) {
      respondText(res, 401, 'unauthorized')
      return
    }

    let body: string
    try {
      body = await readBody(req)
    } catch (caught) {
      respondText(res, 413, caught instanceof Error ? caught.message : 'body read failed')
      return
    }

    let parsed: InternalMcpJsonRpcRequest
    try {
      parsed = JSON.parse(body) as InternalMcpJsonRpcRequest
    } catch {
      respond(res, 400, {
        jsonrpc: '2.0',
        id: null,
        error: { code: INTERNAL_MCP_ERROR_CODES.INVALID_REQUEST, message: 'Invalid JSON' }
      })
      return
    }
    if (!parsed || parsed.jsonrpc !== '2.0' || typeof parsed.method !== 'string') {
      respond(res, 400, {
        jsonrpc: '2.0',
        id: parsed?.id ?? null,
        error: { code: INTERNAL_MCP_ERROR_CODES.INVALID_REQUEST, message: 'Malformed JSON-RPC envelope' }
      })
      return
    }

    const workspaceHeader = req.headers['x-oxe-workspace-id']
    const workspaceId = typeof workspaceHeader === 'string' && workspaceHeader.trim() ? workspaceHeader.trim() : null

    const runHeader = req.headers['x-oxe-memory-run-id']
    const executionId = req.headers['x-oxe-execution-id']
    const executionToken = req.headers['x-oxe-execution-token']
    const nonce = req.headers['x-oxe-client-nonce']
    const rawRequestId = req.headers['x-oxe-request-id']
    const requestId = typeof rawRequestId === 'string' && /^[a-f\d-]{36}$/i.test(rawRequestId) ? rawRequestId : randomUUID()
    const rawToolName = parsed.method === 'tools/call' && parsed.params && typeof parsed.params === 'object'
      ? (parsed.params as { name?: unknown }).name : parsed.method
    const toolName = typeof rawToolName === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(rawToolName) ? rawToolName : 'unknown'
    const started = Date.now()
    const slow = setTimeout(() => console.warn(`[internal-mcp] slow request=${requestId} tool=${toolName} elapsedMs=${Date.now() - started}`), 5000)
    slow.unref?.()
    const controller = new AbortController()
    res.once('close', () => {
      if (!res.writableEnded) controller.abort()
      if (!res.writableEnded) console.warn(`[internal-mcp] client-disconnected request=${requestId} tool=${toolName} elapsedMs=${Date.now() - started}`)
    })
    try {
      const envelope = await dispatchRpc(parsed, workspaceId, requestId, controller, typeof runHeader === 'string' ? runHeader : undefined,
        typeof executionId === 'string' && executionId ? executionId : undefined, typeof executionToken === 'string' && executionToken ? executionToken : undefined,
        typeof nonce === 'string' ? nonce : undefined)
      respond(res, 200, envelope)
      if (Date.now() - started >= 2000 || 'error' in envelope || 'result' in envelope && (envelope.result as { isError?: boolean })?.isError) {
        console.warn(`[internal-mcp] completed request=${requestId} tool=${toolName} elapsedMs=${Date.now() - started} status=${'error' in envelope ? 'rpc-error' : 'result' in envelope && (envelope.result as { isError?: boolean })?.isError ? 'tool-error' : 'ok'}`)
      }
    } finally { clearTimeout(slow) }
  }

  return {
    async start(port: number): Promise<{ port: number }> {
      if (server) throw new Error('LocalRpcServer already started')
      return new Promise<{ port: number }>((resolve, reject) => {
        const s = http.createServer((req, res) => {
          void handle(req, res).catch(() => {
            try { respondText(res, 500, 'internal error') } catch { /* socket closed */ }
          })
        })
        s.once('error', (err) => reject(err))
        s.listen(port, '127.0.0.1', () => {
          const address = s.address()
          if (typeof address === 'object' && address && 'port' in address) {
            actualPort = address.port
            server = s
            resolve({ port: actualPort })
          } else {
            reject(new Error('Failed to read bound port'))
          }
        })
      })
    },
    async stop(): Promise<void> {
      if (!server) return
      ledger.dispose()
      await new Promise<void>((resolve, reject) => {
        server!.close((err) => (err ? reject(err) : resolve()))
      })
      server = null
      actualPort = null
    },
    setToken(next: string): void {
      token = next
    },
    getStatus() {
      return {
        running: server !== null,
        port: actualPort,
        uptimeMs: Date.now() - STARTED_AT
      }
    }
  }
}
