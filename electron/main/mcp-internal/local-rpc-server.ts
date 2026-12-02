import http from 'node:http'
import { randomUUID, timingSafeEqual } from 'node:crypto'
import type {
  InternalMcpJsonRpcRequest,
  InternalMcpJsonRpcResponse
} from '../../../shared/types/mcp-internal'
import { INTERNAL_MCP_ERROR_CODES } from '../../../shared/types/mcp-internal'
import { activeTools, findTool, type ToolContext } from './tool-registry'
import { errorResult } from './tool-registry'
import { boundToolResult, DEFAULT_TOOL_OUTPUT_LIMIT, toolOutputSaver } from './tool-result-bound'
import { extractFreshFlag, getToolCachePolicy, ToolResultCache, type ToolCacheContext } from './tool-result-cache'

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
 *   - X-OXE-Workspace-Id preferred when valid; handlers fall back to the active
 *     workspace when the header is missing or points at a deleted id
 *   - JSON-RPC errors stay in the -32000..-32099 server-error range
 *   - Request body capped at 64 KB to keep a renegade bridge from OOM'ing main
 */

const MAX_BODY_BYTES = 64 * 1024
const STARTED_AT = Date.now()

export interface LocalRpcDeps extends Omit<ToolContext, 'workspaceId'> {
  /** Where a cut tool result keeps its full text. Without it, a cut result only says how much was left out. */
  toolOutputRoot?: string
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
    memoryRunId?: string,
    executionId?: string,
    executionToken?: string
  ): Promise<InternalMcpJsonRpcResponse> => {
    const id = parsed.id ?? null
    if (parsed.method === 'memory/session') {
      return { jsonrpc: '2.0', id, result: await deps.memory?.observe(parsed.params) ?? { allowed: false } }
    }

    if (parsed.method === 'ping') {
      return { jsonrpc: '2.0', id, result: { ok: true } }
    }

    if (parsed.method === 'tools/list') {
      const tools = activeTools().map((entry) => entry.descriptor)
      return { jsonrpc: '2.0', id, result: { tools } }
    }

    if (parsed.method === 'tools/call') {
      const params = (parsed.params ?? {}) as { name?: string; arguments?: unknown }
      const name = params.name
      if (typeof name !== 'string' || !name) {
        return {
          jsonrpc: '2.0',
          id,
          error: { code: INTERNAL_MCP_ERROR_CODES.INVALID_PARAMS, message: 'tools/call: missing tool name' }
        }
      }
      const tool = findTool(name)
      if (!tool) {
        return {
          jsonrpc: '2.0',
          id,
          error: { code: INTERNAL_MCP_ERROR_CODES.TOOL_NOT_FOUND, message: `Unknown tool: ${name}` }
        }
      }
      // Workspace-scoped tools no longer hard-fail when the header is missing.
      // Handlers call requireWorkspace(), which prefers a valid header id and
      // otherwise falls back to the active workspace (stale/missing bridge env).
      try {
          const ctx: ToolContext = {
          documentation: deps.documentation,
          captureRoot: deps.captureRoot,
          db: deps.db, threads: deps.threads,
            delegation: deps.delegation, executions: deps.executions, delegationAgents: deps.delegationAgents, executionId, executionToken,
          memory: deps.memory,
          oxeQuery: deps.oxeQuery,
          oxeQueryError: deps.oxeQueryError,
          agentActions: deps.agentActions,
          git: deps.git,
          app: deps.app,
          memoryRunId,
          workspaceId,
          workspaceServ: deps.workspaceServ,
          github: deps.github,
          background: deps.background,
          fileSystem: deps.fileSystem,
          webPreview: deps.webPreview,
          worktree: deps.worktree,
          androidDevices: deps.androidDevices,
          androidAccess: deps.androidAccess,
          askAndroidScreenshot: deps.askAndroidScreenshot,
          askAndroidLifecycle: deps.askAndroidLifecycle,
          openAndroidPanel: deps.openAndroidPanel,
          oxeAgents: deps.oxeAgents,
          openOxeAgent: deps.openOxeAgent,
          openDelegationCreateDialog: deps.openDelegationCreateDialog
        }
        // A tool the project's, user's or organization's policy blocks never runs, whichever client calls it.
        const blocked = (await import('./tool-policy')).toolCallBlocked(tool.descriptor.name, ctx)
        if (blocked) return { jsonrpc: '2.0', id, result: errorResult(blocked) }

        const toolDefinesFresh = Object.hasOwn(tool.descriptor.inputSchema.properties, 'fresh')
        const { fresh, sanitizedArgs } = extractFreshFlag(params.arguments, toolDefinesFresh)
        const cachePolicy = getToolCachePolicy(name, sanitizedArgs)

        let authFailedDuringCall = false
        let resolvedWorkspaceScope = workspaceId ?? 'global'
        let resolvedCwd: string | undefined
        let resolvedSessionKey = executionId ?? `ws:${resolvedWorkspaceScope}`

        if (deps.executions && (executionId !== undefined || executionToken !== undefined || cachePolicy?.requiresAuthCheck)) {
          try {
            const auth = deps.executions.authenticate(executionId, executionToken, workspaceId)
            resolvedWorkspaceScope = auth.workspaceId
            resolvedCwd = auth.canonicalRoot || auth.cwd
            resolvedSessionKey = auth.id
          } catch {
            // Never bypass auth failures through the cache; let the tool handler reject the call.
            authFailedDuringCall = true
          }
        } else {
          const explicitWs = workspaceId ? deps.workspaceServ.get(workspaceId) : null
          const activeWs = explicitWs ?? deps.workspaceServ.list().find((ws) => ws.isActive === true) ?? null
          if (activeWs) {
            resolvedWorkspaceScope = activeWs.id
            resolvedCwd = activeWs.rootPath
            if (!executionId) resolvedSessionKey = `ws:${activeWs.id}`
          }
        }

        const cacheCtx: ToolCacheContext = {
          sessionKey: resolvedSessionKey,
          workspaceScope: resolvedWorkspaceScope,
          ...(resolvedCwd ? { cwd: resolvedCwd } : {})
        }

        if (cachePolicy && !authFailedDuringCall) {
          const hit = toolResultCache.lookup(name, sanitizedArgs, cacheCtx, { fresh })
          if (hit.hit) {
            return { jsonrpc: '2.0', id, result: hit.result }
          }
        }

        const result = await tool.handler(sanitizedArgs, ctx)
        const save = deps.toolOutputRoot ? toolOutputSaver(deps.toolOutputRoot, name) : undefined
        const finalResult = (await import('./untrusted-output')).fenceUntrusted(
          name,
          sanitizedArgs,
          boundToolResult(result, tool.outputLimit ?? DEFAULT_TOOL_OUTPUT_LIMIT, save)
        )

        if (cachePolicy && !authFailedDuringCall && !finalResult.isError) {
          toolResultCache.set(name, sanitizedArgs, cacheCtx, cachePolicy, finalResult)
        } else if (!cachePolicy) {
          toolResultCache.invalidateForTool(name, sanitizedArgs, {
            workspaceScope: resolvedWorkspaceScope,
            cwd: resolvedCwd
          })
        }

        return { jsonrpc: '2.0', id, result: finalResult }
      } catch (caught) {
        const message = caught instanceof Error ? caught.message : String(caught)
        const errBlock = errorResult(message)
        // Surface the failure as an MCP "isError" content payload — agents
        // render this inline rather than treating it as transport failure.
        return { jsonrpc: '2.0', id, result: errBlock }
      }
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
    const rawRequestId = req.headers['x-oxe-request-id']
    const requestId = typeof rawRequestId === 'string' && /^[a-f\d-]{36}$/i.test(rawRequestId) ? rawRequestId : randomUUID()
    const rawToolName = parsed.method === 'tools/call' && parsed.params && typeof parsed.params === 'object'
      ? (parsed.params as { name?: unknown }).name : parsed.method
    const toolName = typeof rawToolName === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(rawToolName) ? rawToolName : 'unknown'
    const started = Date.now()
    const slow = setTimeout(() => console.warn(`[internal-mcp] slow request=${requestId} tool=${toolName} elapsedMs=${Date.now() - started}`), 5000)
    slow.unref?.()
    res.once('close', () => {
      if (!res.writableEnded) console.warn(`[internal-mcp] client-disconnected request=${requestId} tool=${toolName} elapsedMs=${Date.now() - started}`)
    })
    try {
      const envelope = await dispatchRpc(parsed, workspaceId, typeof runHeader === 'string' ? runHeader : undefined,
        typeof executionId === 'string' ? executionId : undefined, typeof executionToken === 'string' ? executionToken : undefined)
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
          void handle(req, res).catch((err) => {
            try { respondText(res, 500, err instanceof Error ? err.message : 'internal error') } catch { /* socket closed */ }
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
