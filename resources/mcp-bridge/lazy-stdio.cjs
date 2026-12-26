'use strict'
// Optional tools-only discovery relay. Cold launches pass through. A warm
// launch replays *discovery* only. Before sending any call we compare the
// entire live handshake and schema to what the client saw. Never retry calls.
const { spawn } = require('node:child_process')
const { createCipheriv, createDecipheriv, createHmac, randomBytes } = require('node:crypto')
const fs = require('node:fs')
const { isDeepStrictEqual } = require('node:util')

const [file, ref, command, ...args] = process.argv.slice(2)
const secret = process.env[ref]
for (const k of Object.keys(process.env)) if (/^OXESPACE_LAZY_MCP_/i.test(k)) delete process.env[k]
const budget = 256 * 1024
let child, timer, key, cached, init, initialized, listing, hello
let state = 'opening', stopping = false
const stateless = ref?.startsWith('OXESPACE_LAZY_MCP_STATELESS_')
const active = new Map()
const partial = new Set()
let idleTimer
const pending = new Map()
let queuedBytes = 0

function configure(request) {
  if (!/^[a-f0-9]{64}$/.test(secret || '') || request?.method !== 'initialize' || request.id == null) return
  const env = Object.keys(process.env).sort().filter(k => !/^OXESPACE_/i.test(k)).map(k => [k, process.env[k]])
  key = createHmac('sha256', Buffer.from(secret, 'hex'))
    .update(JSON.stringify([process.cwd(), command, args, env, request.params])).digest()
  try {
    const stat = fs.lstatSync(file)
    if (!stat.isFile() || stat.size > budget) return
    const data = fs.readFileSync(file)
    const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12))
    decipher.setAuthTag(data.subarray(12, 28))
    const value = JSON.parse(Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]))
    const age = Date.now() - value.at
    if (age >= 0 && age < 300000) cached = value
  } catch { /* absent, unreadable or expired application scope: cold discovery */ }
}

function remember(tools) {
  if (!key || !hello || !Array.isArray(tools?.tools) || tools.nextCursor || hello.protocolVersion !== init.params?.protocolVersion ||
      !isDeepStrictEqual(Object.keys(hello.capabilities || {}), ['tools']) ||
      hello.capabilities.tools?.listChanged || hello._meta || tools._meta ||
      !tools.tools.every(tool => typeof tool?.name === 'string' && tool.inputSchema)) return
  const bytes = Buffer.from(JSON.stringify({ hello, tools, at: Date.now() }))
  if (bytes.length + 28 > budget) return
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const data = Buffer.concat([cipher.update(bytes), cipher.final()])
  try {
    // Never follow a replaced link or truncate another writer's file.
    try { fs.unlinkSync(file) } catch (error) { if (error.code !== 'ENOENT') return }
    fs.writeFileSync(file, Buffer.concat([iv, cipher.getAuthTag(), data]), { mode: 0o600, flag: 'wx' })
  } catch { /* a cache failure never blocks a cold launch */ }
  return { hello, tools }
}

function close(code = 0) {
  if (stopping) return
  stopping = true
  clearTimeout(timer)
  clearTimeout(idleTimer)
  process.exitCode = code
  process.stdin.destroy()
  if (state !== 'retiring') endBackend()
}
function endBackend() {
  if (child && child.exitCode === null && !child.signalCode) {
    // Give tools such as browser controllers an opportunity to release
    // their descendants on EOF. Escalate only against this exact child.
    child.stdin.end()
    const backend = child
    const terminate = setTimeout(() => backend.kill(), 500)
    const force = setTimeout(() => backend.kill('SIGKILL'), 1500)
    child.once('exit', () => { clearTimeout(terminate); clearTimeout(force) })
    terminate.unref()
    force.unref()
  }
}
function reply(id, result) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n')
}
function invalidateDiscovery() {
  if (cached) {
    try { fs.unlinkSync(file) } catch { /* cold next time */ }
    cached = undefined
  }
}
function rejectPending() {
  if (stopping) return
  invalidateDiscovery()
  for (const id of pending.keys()) {
    if (typeof id === 'symbol') continue
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32000, message: 'MCP discovery changed or activation failed. Reconnect to refresh tools.' } }) + '\n')
  }
  close(1)
}
// Only explicit stateless, static tools-only servers qualify. Any unexpected
// traffic (subscriptions, progress, cancellation, tasks, dynamic capabilities)
// permanently restores transparent forwarding for the rest of this session.
function passthrough() {
  clearTimeout(idleTimer)
  partial.clear()
  active.clear()
  state = 'live'
}
function armIdle(delay = 300_000) {
  clearTimeout(idleTimer)
  if (state !== 'observing' || stopping) return
  for (const method of active.values()) if (method !== 'tools/list') return
  idleTimer = setTimeout(() => {
    if (state !== 'observing' || stopping || pending.size) return
    // A discovery poll is not tool activity. Let its reply drain without
    // resetting the inactivity period on every refresh.
    if (active.size) return armIdle(1000)
    if (partial.size || child.stdin.writableLength || child.stdout.readableLength || process.stdin.readableLength ||
        process.stdout.writableLength || child.stdout.isPaused()) return armIdle()
    // Pause instead of admitting another request until the old process and
    // its pipes have closed. Resume through the same verified warm handshake.
    process.stdin.pause()
    state = 'retiring'
    endBackend()
  }, delay)
  idleTimer.unref()
}
function observeCall(msg) {
  if (state !== 'observing') return
  const refresh = msg?.method === 'tools/list' && msg.jsonrpc === '2.0' &&
    (msg.params === undefined || (msg.params !== null && typeof msg.params === 'object' &&
      !Array.isArray(msg.params) && !Object.keys(msg.params).length))
  if ((!refresh && msg?.method !== 'tools/call') || !['number', 'string'].includes(typeof msg.id) ||
      active.has(msg.id) || active.size >= 32 || msg.params?.task || msg.params?._meta) return passthrough()
  if (!refresh) clearTimeout(idleTimer)
  active.set(msg.id, msg.method)
}
function interrupted() {
  if (stopping) return
  if (state === 'checking') return rejectPending()
  for (const id of active.keys()) {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32000,
      message: 'MCP connection lost. Operation outcome unknown. Check before retrying.' } }) + '\n')
  }
  close(1)
}
function start() {
  child = spawn(command, args, { shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] })
  child.once('error', interrupted)
  child.once('close', code => {
    if (stopping) return
    if (state === 'retiring') {
      partial.delete(child.stdout)
      child = undefined
      hello = undefined
      state = 'waiting'
      process.stdin.resume()
    } else if (state === 'checking' || active.size) interrupted()
    else close(code ?? 1)
  })
  child.stdin.on('error', interrupted)
  consume(child.stdout, fromServer, () => process.stdout)
}

function fromServer(msg, raw) {
  // Even a server that declared a static catalog can invalidate it. Never
  // replay that snapshot to the next client after a list-change notification.
  if (msg?.method === 'notifications/tools/list_changed') invalidateDiscovery()
  if (state === 'retiring') return close(1)
  if (state === 'observing') {
    const method = active.get(msg?.id)
    if (msg?.method || !active.delete(msg?.id)) passthrough()
    else if (method === 'tools/list') {
      if (msg.error || !isDeepStrictEqual(msg.result, cached.tools)) {
        invalidateDiscovery()
        passthrough()
      }
    } else if (msg.result?.task || msg.result?._meta) passthrough()
    else armIdle()
    return forward(raw)
  }
  if (state === 'checking') {
    if (!hello && msg.id === init.id && isDeepStrictEqual(msg.result, cached.hello)) {
      hello = msg.result
      child.stdin.write(JSON.stringify(initialized) + '\n' + JSON.stringify(listing) + '\n')
      return
    }
    if (!hello || msg.id !== listing.id || !isDeepStrictEqual(msg.result, cached.tools)) return rejectPending()
    clearTimeout(timer)
    state = stateless ? 'observing' : 'live'
    for (const line of pending.values()) {
      if (state === 'observing') observeCall(JSON.parse(line))
      child.stdin.write(line)
    }
    pending.clear()
    queuedBytes = 0
    armIdle()
    return
  }
  if (!hello && msg.id === init.id) {
    hello = msg.result
    if (!hello || hello.capabilities?.tools?.listChanged || !isDeepStrictEqual(Object.keys(hello.capabilities || {}), ['tools'])) state = 'live'
  } else if (listing && msg.id === listing.id) {
    const discovery = remember(msg.result)
    if (stateless && discovery && initialized) {
      cached = discovery
      state = 'observing'
      armIdle()
    } else state = 'live'
  } else if (stateless) passthrough()
  forward(raw)
}

function forward(raw) {
  if (!process.stdout.write(raw)) {
    child.stdout.pause()
    const output = child.stdout
    process.stdout.once('drain', () => output.resume())
  }
}

function fromClient(msg, raw) {
  if (state === 'opening') {
    configure(msg)
    init = msg
    if (!cached) {
      state = key ? 'cold' : 'live'
      start()
      child.stdin.write(raw)
      return
    }
    state = 'waiting'
    return reply(msg.id, cached.hello)
  }
  if (state === 'observing') {
    // Answer plain transport keepalives just as we do while waiting. They
    // neither consume a tool nor turn a stateless session into a pinned one.
    if (msg?.jsonrpc === '2.0' && msg.method === 'ping' && ['number', 'string'].includes(typeof msg.id) &&
        !active.has(msg.id) && !Object.keys(msg.params || {}).length) return reply(msg.id, {})
    observeCall(msg)
    if (!child.stdin.write(raw)) {
      process.stdin.pause()
      child.stdin.once('drain', () => { if (!stopping && state !== 'retiring') process.stdin.resume() })
    }
    return
  }
  if (state === 'cold') {
    if (stateless && listing) passthrough()
    else if (msg.method === 'tools/list' && msg.id != null && !Object.keys(msg.params || {}).some(k => k !== '_meta')) listing = msg
    else if (msg.method === 'notifications/initialized') initialized = msg
    else state = 'live'
    child.stdin.write(raw)
    return
  }
  if (msg.method === 'ping' && msg.id != null) return reply(msg.id, {})
  if (state === 'waiting' && msg.method === 'notifications/initialized') { initialized = msg; return }
  if (state === 'waiting' && initialized && msg.method === 'tools/list' && msg.id != null && !Object.keys(msg.params || {}).some(k => k !== '_meta')) {
    listing = msg
    return reply(msg.id, cached.tools)
  }
  if (msg.method === 'notifications/cancelled') {
    const id = msg.params?.requestId
    const line = pending.get(id)
    if (line) {
      pending.delete(id)
      queuedBytes -= line.length
    }
    return
  }
  if (msg.method?.startsWith('notifications/') && msg.id === undefined) {
    // Notifications are not invocations. Keep them in order if the backend
    // is starting. A tools-only endpoint does not subscribe to roots.
    if (state === 'checking') {
      if (pending.size >= 32 || (queuedBytes += raw.length) > budget) return rejectPending()
      pending.set(Symbol(), raw)
    }
    return
  }
  if (!listing || !['string', 'number'].includes(typeof msg.id) || pending.has(msg.id) || pending.size >= 32 || (queuedBytes += raw.length) > budget) return rejectPending()
  pending.set(msg.id, raw)
  if (state === 'waiting') {
    state = 'checking'
    timer = setTimeout(rejectPending, 30000)
    start()
    child.stdin.write(JSON.stringify(init) + '\n')
  }
}

// Outside the stateless pilot, parse only discovery. Forward the rest byte for byte,
// including any bytes already buffered after the final response.
function consume(input, onMessage, target) {
  let rest = Buffer.alloc(0)
  function receive(chunk) {
    partial.delete(input)
    let data = rest.length ? Buffer.concat([rest, chunk]) : chunk
    while (!stopping) {
      if (state === 'live') {
        input.off('data', receive)
        if (data.length) target().write(data)
        input.pipe(target(), { end: false })
        return
      }
      const end = data.indexOf(10)
      if (end === -1 && data.length <= budget) {
        rest = Buffer.from(data)
        if (stateless && rest.length) partial.add(input)
        return
      }
      if (end === -1 || end > budget) {
        if (state === 'cold' || state === 'observing') { passthrough(); continue }
        return rejectPending()
      }
      const raw = data.subarray(0, end + 1)
      data = data.subarray(end + 1)
      let message
      try { message = JSON.parse(raw) } catch {
        if (state === 'cold' || state === 'observing') {
          passthrough()
          data = Buffer.concat([raw, data])
          continue
        }
        return close(1)
      }
      try { onMessage(message, raw) } catch { return interrupted() }
    }
  }
  input.on('data', receive)
  input.on('error', interrupted)
}
process.stdin.once('end', () => close())
process.stdout.on('error', () => close(1))
process.once('SIGTERM', () => close())
process.once('SIGINT', () => close())
consume(process.stdin, fromClient, () => child.stdin)
