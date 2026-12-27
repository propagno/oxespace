#!/usr/bin/env node
// OXESpace MCP bridge — spawned by agent CLIs (Claude Code, Copilot, Codex)
// when they parse `.mcp.json`. Speaks MCP JSON-RPC 2.0 over stdio outward,
// forwards every `tools/list` / `tools/call` to a localhost HTTP endpoint
// running inside OXESpace main. Holds zero business logic — pure forwarder.
//
// Env contract (set by mcp-sync.service.ts when writing per-workspace .mcp.json):
//   OXESPACE_MCP_PORT     – TCP port of the local RPC server (127.0.0.1)
//   OXESPACE_MCP_TOKEN    – Bearer token for /rpc (constant-time validated)
//   OXESPACE_WORKSPACE_ID – workspace UUID scope (per .mcp.json)
//
// Dual era: legacy 2025-06-18 handshake and 2026-07-28 per-request metadata.

'use strict'

const http = require('node:http')
const { createHash, createHmac, randomUUID } = require('node:crypto')
const { setTimeout: wait } = require('node:timers/promises')

const PORT = process.env.OXESPACE_MCP_PORT
const TOKEN = process.env.OXESPACE_MCP_TOKEN
const CLIENT_NONCE = randomUUID()
const WSID = process.env.OXESPACE_WORKSPACE_ID || ''
const MEMORY_RUN = process.env.OXESPACE_MEMORY_RUN_ID || ''
const OPTIONAL_MEMORY = process.argv.includes('--optional-memory')
// The workspace's .mcp.json entry, started by the agent OXESpace launched in a Code terminal with its own bridge: list
// nothing, so the agent pays for the OXESpace tools once (bridge-plan.ts, PROJECT_ENTRY_FLAG and PANE_BRIDGE_ENV).
// OXESPACE_PANE_BRIDGE is a fresh token per launch. The first project entry started with it claims it for its parent,
// the launched agent, which starts its servers before it can run anything. A `claude` that agent starts later inherits
// the token but is another parent, so its entry serves as usual instead of leaving it with no OXESpace tools.
function stepsAside() {
  const token = process.env.OXESPACE_PANE_BRIDGE || ''
  if (!process.argv.includes('--project-entry') || !/^[A-Za-z0-9-]{16,64}$/.test(token)) return false
  const fs = require('node:fs')
  const claim = require('node:path').join(require('node:os').tmpdir(), `oxespace-pane-bridge-${token}.json`)
  const mine = JSON.stringify({ parent: process.ppid })
  try { fs.writeFileSync(claim, mine, { flag: 'wx' }); return true } catch { /* claimed already */ }
  try {
    const parent = JSON.parse(fs.readFileSync(claim, 'utf8')).parent
    // The same agent restarting its server.
    if (parent === process.ppid) return true
    let alive = false
    try { process.kill(parent, 0); alive = true } catch (error) { alive = error.code === 'EPERM' }
    if (!alive) { fs.writeFileSync(claim, mine); return true }
  } catch { /* unreadable claim: serve, never leave the agent without tools */ }
  return false
}
const STEPS_ASIDE = stepsAside()
// Sent once per session in initialize: which OXESpace tools to reach for and how to find the rest (R3). Claude's tool search reads it to decide
// when to look here (S5, docs/design/teardown-s7-s5.md). One line, at most 600 chars; the T8 test reads and measures it.
const INSTRUCTIONS = 'OXESpace tools for this project and app. Use only the tools listed for this client. oxespace_project_context: project overview. oxespace_search: exact text and file list. oxespace_git: history and diffs. oxespace_capabilities: available operations. oxespace_tools_search: discover tools by intent. oxespace_tools_enable: request an eligible group in legacy clients that refresh their list.'
const allowIndex = process.argv.indexOf('--allowed-tools')
const allowedTools = allowIndex < 0 ? null : new Set(JSON.parse(process.argv[allowIndex + 1]))
// Groups this session may turn on with oxespace_tools_enable: { group: [tool, ...] } (B7.2). Off groups are never here.
const enableIndex = process.argv.indexOf('--enableable-groups')
const enableable = enableIndex < 0 || !allowedTools ? null : JSON.parse(process.argv[enableIndex + 1])
const enabledGroups = new Set()
// Modern requests and explicitly static legacy profiles see the full eligible
// set, including on-demand groups. An enable call never mutates this projection.
const eligibleTools = allowedTools && new Set([...allowedTools, ...Object.values(enableable || {}).flat()])
const staticLegacy = process.argv.includes('--static-tools')
const MODERN_VERSION = '2026-07-28'
const VERSION_KEY = 'io.modelcontextprotocol/protocolVersion'
const CAPS_KEY = 'io.modelcontextprotocol/clientCapabilities'
const SERVER_KEY = 'io.modelcontextprotocol/serverInfo'
const MAX_FRAME_BYTES = 1024 * 1024
const MAX_RPC_RESPONSE = 16 * 1024 * 1024
const MAX_IN_FLIGHT = 64
const PAGE_SIZE = 128
const pending = new Map()
const PROTOCOL_VERSION = '2025-06-18'
const SERVER_NAME = 'oxespace'
const SERVER_VERSION = '0.1.0'
const MAX_READ_RETRIES = 2
// Pre-list compatibility with the original quality-check callers. The main
// registry supplies retry policy after discovery. No inference from tool names.
const READ_ONLY_TOOLS = new Set(['oxespace_quality_check'])
let retryableTools = READ_ONLY_TOOLS
let snapshot

// Started without the app's port and token (a client reading .mcp.json outside an OXESpace terminal): still answer, so the
// client never hangs on initialize. It lists nothing and every call says where to start the agent (homologation of #316).
const UNCONNECTED = (!PORT || !TOKEN) && !OPTIONAL_MEMORY
const UNCONNECTED_MESSAGE = 'OXESpace is not connected to this session: start the agent from an OXESpace terminal, with OXESpace running.'
if (UNCONNECTED) process.stderr.write('[oxespace-mcp] missing OXESPACE_MCP_PORT/TOKEN env: is OXESpace running? Listing no tools.\n')
/** The tool names OXESpace listed last, before this session's filter; null until the first tools/list. */
let serverTools = null

/** Write a JSON-RPC envelope to stdout, newline-delimited. */
function send(envelope) {
  if (!process.stdout.write(JSON.stringify(envelope) + '\n')) process.stdin.pause()
}

process.stdout.on('drain', () => process.stdin.resume())

function ok(id, result) {
  const request = pending.get(id)
  if (request?.signal.aborted) return
  if (request?.modern) {
    result = { ...result, resultType: 'complete', _meta: { ...result._meta, [SERVER_KEY]: { name: SERVER_NAME, version: SERVER_VERSION } } }
  }
  send({ jsonrpc: '2.0', id, result })
}

function instructions(profile, dynamic) {
  if (STEPS_ASIDE || UNCONNECTED || (OPTIONAL_MEMORY && !MEMORY_RUN) || profile?.size === 0) return {}
  const text = INSTRUCTIONS.split('. ').filter(sentence => {
    const name = sentence.match(/^oxespace_\w+/)?.[0]
    return !name || ((!profile || profile.has(name)) && (name !== 'oxespace_tools_enable' || dynamic))
  }).join('. ')
  return { instructions: text.endsWith('.') ? text : text + '.' }
}

const textResult = (data, isError = false) => ({ content: [{ type: 'text', text: JSON.stringify(data) }], ...(isError ? { isError: true } : {}) })

/**
 * oxespace_tools_enable, answered here: the bridge owns this session's tool list. Turning a group on adds its tools and
 * tells the client the list changed; policy and each tool's own level still apply when a tool is called.
 */
function enableGroup(args) {
  const group = args && typeof args === 'object' && !Array.isArray(args) && Object.keys(args).length === 1 ? args.group : undefined
  if (typeof group !== 'string') return textResult({ status: 'error', code: 'INVALID_ARGUMENTS', message: 'Pass { "group": "<name>" }.' }, true)
  if (group === 'team' || group === 'worker') return textResult({ status: 'error', code: 'ROLE_GROUP', message: `The ${group} tools follow the conversation's role and cannot be turned on.` }, true)
  const tools = enableable && Object.prototype.hasOwnProperty.call(enableable, group) ? enableable[group] : null
  if (!tools) return textResult({ status: 'error', code: 'GROUP_UNAVAILABLE', message: `The ${group} group is already offered, turned off for this project, or unknown. oxespace_capabilities lists the groups.` }, true)
  const already = enabledGroups.has(group)
  enabledGroups.add(group)
  for (const tool of tools) allowedTools.add(tool)
  if (!already) send({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' })
  // Say what the app actually lists: some tools are off in this app now (a tool this build does not register), and the
  // group's list alone would promise them (homologation of #316). Unknown until the first tools/list: then all of them.
  const added = serverTools ? tools.filter(tool => serverTools.has(tool)) : tools
  const unavailable = tools.filter(tool => !added.includes(tool))
  return textResult({ status: 'ok', group, tools: added, ...(unavailable.length ? { unavailable, unavailableReason: 'Not offered by OXESpace right now.' } : {}), note: 'If these tools do not appear in your tool list, this client did not reload it: ask the person to start a new conversation, or to set the group to always in Settings > Tools.' })
}

/** Adds this session's groups to oxespace_capabilities: which were turned on here and which still can be. */
function withSessionGroups(result) {
  if (!enableable || !result || !Array.isArray(result.content) || !result.content[0] || typeof result.content[0].text !== 'string') return result
  try {
    const body = JSON.parse(result.content[0].text)
    if (!body || typeof body !== 'object' || !body.data || typeof body.data !== 'object') return result
    body.data.sessionToolGroups = { enabled: [...enabledGroups], available: Object.keys(enableable).filter(group => !enabledGroups.has(group)), enableWith: 'oxespace_tools_enable' }
    return { ...result, content: [{ ...result.content[0], text: JSON.stringify(body) }, ...result.content.slice(1)] }
  } catch {
    return result
  }
}

function err(id, code, message, data) {
  send({ jsonrpc: '2.0', id, error: data === undefined ? { code, message } : { code, message, data } })
}

/** One POST attempt to the local OXESpace RPC server. */
function rpcOnce(method, params, timeoutMs, { requestId, signal }) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({ jsonrpc: '2.0', id: requestId, method, params,
      ...(method === 'tools/call' ? { deadlineAt: Date.now() + timeoutMs } : {}) })
    if (Buffer.byteLength(body) > 64 * 1024) return reject({ code: -32602, message: 'MCP request exceeds the local RPC byte budget.' })
    let settled = false
    const finish = (callback, value) => {
      if (settled) return
      settled = true
      clearTimeout(deadline)
      callback(value)
    }
    const deadline = setTimeout(() => req.destroy(Object.assign(new Error(`OXESpace RPC deadline exceeded (${timeoutMs} ms)`), { code: 'ETIMEDOUT' })), timeoutMs)
    const req = http.request(
      {
        signal,
        host: '127.0.0.1',
        port: Number(PORT),
        path: '/rpc',
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + TOKEN,
          'X-OXE-Workspace-Id': WSID,
          'X-OXE-Client-Nonce': CLIENT_NONCE,
          'X-OXE-Memory-Run-Id': MEMORY_RUN,
          'X-OXE-Execution-Id': process.env.OXESPACE_EXECUTION_ID || '',
          'X-OXE-Execution-Token': process.env.OXESPACE_EXECUTION_TOKEN || '',
          'X-OXE-Request-Id': requestId,
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body)
        }
      },
      (res) => {
        let chunks = ''
        let bytes = 0
        res.setEncoding('utf8')
        res.on('error', (e) => finish(reject, { code: -32603, message: 'OXESpace main response failed: ' + e.message, data: { category: 'infrastructure', retryable: true, requestId } }))
        res.on('data', (c) => {
          bytes += Buffer.byteLength(c)
          if (bytes > MAX_RPC_RESPONSE) {
            finish(reject, { code: -32000, message: 'OXESpace RPC response exceeds the byte budget.' })
            res.destroy()
            return
          }
          chunks += c
        })
        res.on('end', () => {
          if (res.statusCode === 401) {
            finish(reject, { code: -32003, message: 'OXESpace auth rejected — restart the app to refresh the token' })
            return
          }
          if (!res.statusCode || res.statusCode >= 500) {
            finish(reject, { code: -32603, message: 'OXESpace main unavailable (status ' + res.statusCode + ')', data: { category: 'infrastructure', retryable: true, requestId } })
            return
          }
          try {
            const parsed = JSON.parse(chunks)
            if (parsed && parsed.error) {
              finish(reject, parsed.error)
            } else {
              finish(resolve, parsed && parsed.result)
            }
          } catch (e) {
            finish(reject, { code: -32603, message: 'OXESpace main returned invalid JSON', data: { category: 'infrastructure', requestId } })
          }
        })
      }
    )
    req.on('error', (e) => {
      finish(reject, { code: -32603, message: 'OXESpace main unavailable: ' + e.message, data: { category: 'infrastructure', retryable: true, requestId } })
    })
    req.setTimeout(timeoutMs, () => req.destroy(new Error('request timed out')))
    req.write(body)
    req.end()
  })
}

// Timing hint only. Main classifies the URL and authorizes each request. Allow a
// 45 s approval and a separate 8 s page wait, keeping local probes short.
function previewTimeout(url) {
  if (typeof url !== 'string' || url === 'project') return 10000
  const local = /^https?:\/\/(?:(?:[a-z0-9-]+\.)*localhost|127\.0\.0\.1|\[::1\])(?=[:/?#]|$)/
  return local.test(url) && !/[\t\r\n]/.test(url) ? 10000 : 60000
}

/** Retry transport failures only when repeating the operation cannot create side effects. */
async function rpc(method, params, retryable, request) {
  const toolName = method === 'tools/call' ? params && params.name : ''
  const timeoutMs = toolName === 'oxespace_open_web_preview' ? previewTimeout(params.arguments?.url)
    : method === 'tools/list' || toolName === 'oxespace_capabilities' ? 10000 : retryable ? 20000 : 120000
  const attempts = retryable && toolName !== 'oxespace_capabilities' ? MAX_READ_RETRIES + 1 : 1
  let last
  let made = 0
  const until = Date.now() + timeoutMs
  for (let attempt = 1; attempt <= attempts; attempt++) {
    request.signal.throwIfAborted()
    const remaining = until - Date.now()
    if (remaining <= 0 && last) break
    made++
    try { return await rpcOnce(method, params, Math.max(1, remaining), request) }
    catch (error) {
      last = error
      const backoff = attempt === 1 ? 150 : 400
      if (!retryable || error.code !== -32603 || attempt === attempts || Date.now() + backoff >= until) break
      await wait(backoff, undefined, { signal: request.signal })
    }
  }
  if (retryable && last && last.code === -32603) {
    throw { ...last, message: `OXESpace main unavailable after ${made} attempts: ${last.message}`, data: { ...(last.data || {}), category: 'infrastructure', retryable: true, attempts: made } }
  }
  if (!retryable && last && last.code === -32603) {
    const guidance = toolName === 'oxespace_open_web_preview'
      ? { next: 'Check oxespace_preview_interact action=status and tabs before opening again. The page may already be open.' } : {}
    throw { ...last, data: { ...(last.data || {}), ...guidance, category: 'infrastructure', retryable: false, delivery: 'unknown', attempts: 1 } }
  }
  throw last
}

const legacyOnly = process.argv.includes('--legacy-only')
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const profileNames = eligibleTools && [...eligibleTools]
const projected = profileNames && Buffer.byteLength(JSON.stringify(profileNames)) <= 48 * 1024 ? profileNames : undefined

// Stateless cursors authenticate the page offset and the exact authorized
// snapshot. Changing the grant, workspace or tool definitions invalidates them.
function pageCursor(version, offset) {
  const digest = createHmac('sha256', TOKEN).update(JSON.stringify([
    WSID, process.env.OXESPACE_EXECUTION_ID || CLIENT_NONCE,
    process.env.OXESPACE_EXECUTION_TOKEN, version, offset
  ])).digest('base64url')
  return offset + '.' + digest
}

async function refreshCatalog(request) {
  const previous = snapshot
  const params = { names: projected, ifNoneMatch: previous?.etag }
  // Always ask main to evaluate the current grant, even on a cache hit.
  const reply = await rpc('tools/list', params, true, request)
  if (request.signal.aborted) return
  let entry
  if (reply?.notModified && previous?.etag && reply.etag === previous.etag) {
    entry = previous
  } else {
    if (!Array.isArray(reply?.tools)) throw { code: -32603, message: 'Invalid OXESpace tool snapshot.' }
    const etag = typeof reply.etag === 'string' ? reply.etag : undefined
    entry = { tools: reply.tools, etag, retryable: reply.retryable, names: new Set(reply.tools.map(tool => tool.name)) }
  }
  snapshot = entry
  serverTools = entry.names
  retryableTools = Array.isArray(entry.retryable) ? new Set(entry.retryable) : READ_ONLY_TOOLS
  return entry
}

async function listTools(request, profile, cursor) {
  const entry = await refreshCatalog(request)
  if (!entry) return
  const tools = profile ? entry.tools.filter(tool => profile.has(tool.name)) : entry.tools
  if (!request.modern) {
    if (cursor !== undefined) throw { code: -32602, message: 'Legacy tool lists use a single page.' }
    return { tools }
  }
  if (cursor === undefined && tools.length <= PAGE_SIZE) return { tools }
  const version = createHash('sha256').update(JSON.stringify(entry.etag ? [entry.etag, tools.map(t => t.name)] : tools)).digest('hex')
  let start = 0
  if (cursor !== undefined) {
    start = typeof cursor === 'string' ? Number(cursor.split('.', 1)[0]) : NaN
    if (!Number.isSafeInteger(start) || start < PAGE_SIZE || start >= tools.length || start % PAGE_SIZE || cursor !== pageCursor(version, start)) {
      throw { code: -32602, message: 'Invalid or expired tools/list cursor. Restart discovery.' }
    }
  }
  const end = start + PAGE_SIZE
  return { tools: tools.slice(start, end), ...(end < tools.length ? { nextCursor: pageCursor(version, end) } : {}) }
}

async function dispatch(msg, request) {
  const { id, method, params = {} } = msg
  const modern = request.modern
  const dynamic = !modern && !staticLegacy && !!enableable
  const profile = dynamic ? allowedTools : eligibleTools
  if (modern) {
    const meta = params._meta
    if (legacyOnly) return err(id, -32601, 'Modern MCP disabled.')
    if (typeof meta?.[VERSION_KEY] !== 'string' || !isObject(meta[CAPS_KEY])) {
      return err(id, -32602, 'Modern requests require protocolVersion and clientCapabilities in params._meta.')
    }
    if (meta[VERSION_KEY] !== MODERN_VERSION) {
      return err(id, -32022, 'Unsupported protocol version', { supported: [MODERN_VERSION, PROTOCOL_VERSION], requested: meta[VERSION_KEY] })
    }
    if (method === 'server/discover') {
      // 0.177.1 decodes DiscoverResult as CallToolResult. Declining this probe
      // selects its initialize fallback. Client metadata never grants access.
      const client = meta['io.modelcontextprotocol/clientInfo']
      if (client?.name === 'codex-mcp-client' && client.version === '0.177.1') {
        return err(id, -32601, 'Use initialize with this client version.')
      }
      return ok(id, {
        supportedVersions: [MODERN_VERSION, PROTOCOL_VERSION], capabilities: { tools: {} }, ...instructions(profile, false)
      })
    }
  } else if (method === 'initialize') {
    return ok(id, {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: { tools: dynamic ? { listChanged: true } : {} },
      serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
      ...instructions(profile, dynamic)
    })
  } else if (method === 'ping') {
    return ok(id, {})
  }

  if (method === 'tools/list') {
    if (STEPS_ASIDE || UNCONNECTED || (OPTIONAL_MEMORY && (!PORT || !TOKEN || !MEMORY_RUN))) return ok(id, { tools: [] })
    return ok(id, await listTools(request, profile, params.cursor))
  }

  if (method === 'tools/call') {
    if (UNCONNECTED) return err(id, -32002, UNCONNECTED_MESSAGE)
    if (STEPS_ASIDE) return err(id, -32602, 'OXESpace started this agent with its own OXESpace server (oxespace-delegation); use its tools')
    const { name, arguments: args } = params
    if (typeof name !== 'string' || !name) return err(id, -32602, 'Expected a tool name.')
    if (profile && !profile.has(name)) return err(id, -32602, 'This tool is not available in Thread')
    if (OPTIONAL_MEMORY && (!PORT || !TOKEN || !MEMORY_RUN)) return err(id, -32602, 'Memory is not bound to an OXESpace execution')
    // No authenticated execution: expose only names already available via
    // tools/list. Never call the privileged workspace discovery handler.
    if (WSID && projected && !process.env.OXESPACE_EXECUTION_ID && !process.env.OXESPACE_EXECUTION_TOKEN &&
        process.argv.includes('--project-entry') && (name === 'oxespace_capabilities' || (dynamic && name === 'oxespace_tools_enable'))) {
      const entry = await refreshCatalog(request)
      if (!entry) return
      if (!entry.names.has(name)) return err(id, -32602, 'Discovery is unavailable for this project.')
      if (name === 'oxespace_capabilities') {
        if (args !== undefined && (!isObject(args) || Object.keys(args).length)) return err(id, -32602, 'Expected empty arguments.')
        const tools = entry.tools.filter(tool => profile.has(tool.name)).map(tool => ({ name: tool.name }))
        const result = textResult({ schemaVersion: 1, requestId: request.requestId, status: 'ok', data: { tools } })
        return ok(id, dynamic ? withSessionGroups(result) : result)
      }
    }
    if (dynamic && name === 'oxespace_tools_enable') return ok(id, enableGroup(args))
    if (args !== undefined && !isObject(args)) return err(id, -32602, 'Expected an arguments object.')
    const offered = profile && (name === 'oxespace_capabilities' || name === 'oxespace_tools_search') ? [...profile] : undefined
    const recovery = !profile || profile.has('oxespace_operations') ? 'oxespace_operations'
      : profile.has('oxespace_operation_read') ? 'oxespace_operation_read' : null
    const result = await rpc('tools/call', { name, arguments: args, offered, recovery }, retryableTools.has(name), request)
    return ok(id, dynamic && name === 'oxespace_capabilities' ? withSessionGroups(result) : result)
  }

  err(id, -32601, 'Method not found: ' + method.slice(0, 128))
}

function receive(msg) {
  if (!isObject(msg) || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string' || !msg.method) {
    return err(null, -32600, 'Invalid request')
  }
  if (msg.id === undefined) {
    if (msg.method === 'notifications/cancelled') pending.get(msg.params?.requestId)?.controller.abort()
    return
  }
  const { id } = msg
  if (typeof id !== 'string' && !Number.isSafeInteger(id)) return err(null, -32600, 'Invalid request id')
  if (pending.has(id)) return err(null, -32600, 'Duplicate in-flight request id')
  if (pending.size >= MAX_IN_FLIGHT) return err(id, -32000, 'Too many in-flight requests.')
  if (msg.params !== undefined && !isObject(msg.params)) return err(id, -32602, 'Expected params object.')
  const meta = msg.params?._meta
  if (meta !== undefined && !isObject(meta)) return err(id, -32602, 'Expected _meta object.')
  const modern = msg.method !== 'initialize' && (msg.method === 'server/discover' || !!(meta && (VERSION_KEY in meta || CAPS_KEY in meta)))
  const controller = new AbortController()
  const request = { controller, signal: controller.signal, requestId: randomUUID(), modern }
  pending.set(id, request)
  void dispatch(msg, request).catch(error => {
    if (request.signal.aborted) return
    if (Number.isInteger(error?.code)) err(id, error.code, error.message, error.data)
    else err(id, -32603, 'OXESpace MCP request failed.')
  }).finally(() => pending.delete(id))
}

// Keep the byte limit across split UTF-8 frames. Discard a rejected frame up to
// its delimiter, so no suffix can be reinterpreted as a fresh request.
let buffer = ''
let bytes = 0
let dropping = false
process.stdin.setEncoding('utf8')
process.stdin.on('data', chunk => {
  let start = 0
  while (start < chunk.length) {
    const end = chunk.indexOf('\n', start)
    const part = chunk.slice(start, end === -1 ? undefined : end)
    start = end === -1 ? chunk.length : end + 1
    if (!dropping) {
      bytes += Buffer.byteLength(part)
      if (bytes > MAX_FRAME_BYTES) {
        dropping = true
        buffer = ''
        err(null, -32600, 'MCP frame exceeds the byte budget.')
      } else buffer += part
    }
    if (end === -1) break
    const line = buffer.trim()
    buffer = ''
    bytes = 0
    dropping = false
    if (!line) continue
    let parsed
    try { parsed = JSON.parse(line) } catch { err(null, -32700, 'Parse error'); continue }
    receive(parsed)
  }
})

function shutdown() {
  for (const request of pending.values()) request.controller.abort()
  process.exitCode = 0
  process.stdin.destroy()
}
process.stdin.on('end', shutdown)
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
