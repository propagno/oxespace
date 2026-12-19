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
}

function close(code = 0) {
  if (stopping) return
  stopping = true
  clearTimeout(timer)
  process.exitCode = code
  process.stdin.destroy()
  if (child && child.exitCode === null && !child.signalCode) {
    // Give tools such as browser controllers an opportunity to release
    // their descendants on EOF. Escalate only against this exact child.
    child.stdin.end()
    const terminate = setTimeout(() => child.kill(), 500)
    const force = setTimeout(() => child.kill('SIGKILL'), 1500)
    child.once('exit', () => { clearTimeout(terminate); clearTimeout(force) })
    terminate.unref()
    force.unref()
  }
}
function reply(id, result) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n')
}
function rejectPending() {
  if (stopping) return
  if (cached) {
    try { fs.unlinkSync(file) } catch { /* cold next time */ }
  }
  for (const id of pending.keys()) {
    if (typeof id === 'symbol') continue
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32000, message: 'MCP discovery changed or activation failed. Reconnect to refresh tools.' } }) + '\n')
  }
  close(1)
}
function start() {
  child = spawn(command, args, { shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] })
  child.once('error', () => state === 'checking' ? rejectPending() : close(1))
  child.once('close', code => {
    if (!stopping && state === 'checking') rejectPending()
    else close(code ?? 1)
  })
  child.stdin.on('error', () => close(1))
  consume(child.stdout, fromServer, () => process.stdout)
}

function fromServer(msg, raw) {
  if (state === 'checking') {
    if (!hello && msg.id === init.id && isDeepStrictEqual(msg.result, cached.hello)) {
      hello = msg.result
      child.stdin.write(JSON.stringify(initialized) + '\n' + JSON.stringify(listing) + '\n')
      return
    }
    if (!hello || msg.id !== listing.id || !isDeepStrictEqual(msg.result, cached.tools)) return rejectPending()
    clearTimeout(timer)
    for (const line of pending.values()) child.stdin.write(line)
    pending.clear()
    queuedBytes = 0
    state = 'live'
    return
  }
  if (!hello && msg.id === init.id) {
    hello = msg.result
    if (!hello || hello.capabilities?.tools?.listChanged || !isDeepStrictEqual(Object.keys(hello.capabilities || {}), ['tools'])) state = 'live'
  } else if (listing && msg.id === listing.id) {
    remember(msg.result)
    state = 'live'
  }
  if (!process.stdout.write(raw)) {
    child.stdout.pause()
    process.stdout.once('drain', () => child.stdout.resume())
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
  if (state === 'cold') {
    if (msg.method === 'tools/list' && msg.id != null && !Object.keys(msg.params || {}).some(k => k !== '_meta')) listing = msg
    else if (msg.method !== 'notifications/initialized') state = 'live'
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

// Parse only until discovery completes. Forward the rest byte for byte,
// including any bytes already buffered after the final response.
function consume(input, onMessage, target) {
  let rest = Buffer.alloc(0)
  function receive(chunk) {
    let data = rest.length ? Buffer.concat([rest, chunk]) : chunk
    while (!stopping) {
      if (state === 'live') {
        input.off('data', receive)
        if (data.length) target().write(data)
        input.pipe(target(), { end: false })
        return
      }
      const end = data.indexOf(10)
      if (end === -1 && data.length <= budget) { rest = Buffer.from(data); return }
      if (end === -1 || end > budget) {
        if (state === 'cold') { state = 'live'; continue }
        return rejectPending()
      }
      const raw = data.subarray(0, end + 1)
      data = data.subarray(end + 1)
      try { onMessage(JSON.parse(raw), raw) } catch {
        if (state === 'cold') {
          state = 'live'
          data = Buffer.concat([raw, data])
          continue
        }
        return close(1)
      }
    }
  }
  input.on('data', receive)
  input.on('error', () => close(1))
}
process.stdin.once('end', () => close())
process.stdout.on('error', () => close(1))
process.once('SIGTERM', () => close())
process.once('SIGINT', () => close())
consume(process.stdin, fromClient, () => child.stdin)
