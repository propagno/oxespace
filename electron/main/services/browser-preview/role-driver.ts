import { app, utilityProcess, type WebContents } from 'electron'
import { join } from 'node:path'
import { onceBeforeQuit } from '../../before-quit'
import { brokerForGuest } from './debugger-broker'
import type { ExtensionInput } from './preview-contract'

const workers = new Map<WebContents, Driver>()
export function roleDriverStats(guest: WebContents) {
  const driver = workers.get(guest)
  const metrics = app.getAppMetrics()
  const usage = (pid?: number) => {
    const row = metrics.find(item=>item.pid===pid)
    return row ? {pid, cpuPercent:row.cpu.percentCPUUsage, workingSetKiB:row.memory.workingSetSize} : null
  }
  return { guest: usage(guest.getOSProcessId()), worker:usage(driver?.pid), active: !!driver, busy: driver?.isBusy() ?? false, residents: workers.size, capacity: 4, idleTimeoutMs: 30000 }
}
let quitHookInstalled = false
const permitted = new Set([
  'Inspector.enable',
  'Page.enable',
  'Page.getFrameTree',
  'Page.createIsolatedWorld',
  'Page.setLifecycleEventsEnabled',
  'Runtime.enable',
  'Runtime.callFunctionOn',
  'Runtime.evaluate',
  'Runtime.releaseObject',
  'Runtime.getProperties',
  'DOM.describeNode',
  'DOM.resolveNode',
  'DOM.getContentQuads',
  'DOM.getBoxModel',
  'Page.getLayoutMetrics',
  'Runtime.runIfWaitingForDebugger'
])
const events =
  /^(Runtime\.executionContext(Created|Destroyed|sCleared)|Page\.(frame(Attached|Detached|Navigated|StartedLoading|StoppedLoading)|navigatedWithinDocument|lifecycleEvent))$/
type Outcome = { matched?: boolean; reason?: string }
interface Request {
  id: number
  method: string
  sessionId?: string
  params?: Record<string, unknown>
}
interface Driver {
  pid: number | undefined
  isBusy(): boolean
  owner: string
  run(input: ExtensionInput, check: () => void): Promise<Outcome>
  close(): void
}

// Single-target CDP transport. Browser-wide discovery, popups, cookies, network
// bodies, input and navigation are deliberately absent. No remote debugging port.
function start(guest: WebContents, signal: AbortSignal, owner: string, life?: AbortSignal): Driver {
  const broker = brokerForGuest(guest)
  if (broker.state().devToolsOpen || signal.aborted || life?.aborted || workers.size >= 4) throw Error('Preview busy')
  const lease = broker.acquire('role')
  const spawn = () =>
    utilityProcess.fork(join(app.getAppPath(), 'out', 'main', 'browser-role-worker.js'), [], {
      serviceName: 'OXESpace Browser accessibility',
      stdio: 'ignore',
      env: Object.fromEntries(
        ['SystemRoot', 'TEMP', 'TMP', 'TMPDIR', 'LANG', 'HOME', 'USERPROFILE', 'LOCALAPPDATA'].flatMap((k) =>
          process.env[k] ? [[k, process.env[k]!]] : []
        )
      )
    })
  let child: ReturnType<typeof spawn>
  try {
    child = spawn()
  } catch (error) {
    lease.release()
    throw error
  }
  let seq = 0,
    closed = false
  let pending: { id: number; check: () => void; resolve: (out: Outcome) => void } | undefined
  let timer: ReturnType<typeof setTimeout>
  const post = (event: object) => {
    if (!closed) child.postMessage({ event })
  }
  const off = broker.onMessage((method, params) => {
    if (pending && events.test(method)) post({ sessionId: 'tab', method, params })
  })
  const unwatch = broker.onStateChange((state) => {
    if (!state.attached) close()
  })
  const targetInfo = {
    targetId: 'preview',
    type: 'page',
    title: '',
    url: guest.getURL(),
    attached: true,
    canAccessOpener: false,
    browserContextId: 'default'
  }
  function close() {
    if (closed) return
    closed = true
    clearTimeout(timer)
    signal.removeEventListener('abort', close)
    life?.removeEventListener('abort', close)
    guest.removeListener('destroyed', close)
    guest.removeListener('devtools-opened', close)
    workers.delete(guest)
    off()
    unwatch()
    lease.release()
    pending?.resolve({ reason: 'driver_unavailable' })
    pending = undefined
    if (child.pid) child.kill()
  }
  async function command({ id, method, sessionId, params }: Request) {
    const reply = (result: unknown) => post({ id, sessionId, result })
    try {
      if (!pending || closed) return
      pending.check()
      if (!sessionId) {
        if (method === 'Browser.getVersion')
          return reply({
            product: 'Chrome/' + process.versions.chrome,
            userAgent: 'Chrome/' + process.versions.chrome,
            protocolVersion: '1.3',
            revision: '',
            jsVersion: ''
          })
        if (method === 'Target.setAutoAttach') {
          const tree = await broker.sendCommand<{ frameTree: { frame: { id: string } } }>('Page.getFrameTree')
          targetInfo.targetId = tree.frameTree.frame.id
          post({
            method: 'Target.attachedToTarget',
            params: { sessionId: 'tab', targetInfo, waitingForDebugger: false }
          })
          return reply({})
        }
        if (method === 'Target.getTargetInfo')
          return reply({ targetInfo: { ...targetInfo, type: 'browser', targetId: 'browser' } })
        if (method === 'Target.getBrowserContexts') return reply({ browserContextIds: [] })
      } else if (sessionId === 'tab') {
        if (method === 'Target.getTargetInfo') return reply({ targetInfo })
        if (
          [
            'Target.setAutoAttach',
            'Log.enable',
            'Network.enable',
            'Page.addScriptToEvaluateOnNewDocument',
            'Emulation.setFocusEmulationEnabled'
          ].includes(method)
        )
          return reply({ identifier: 'unused' })
        if (permitted.has(method)) {
          if (method === 'Runtime.enable') await broker.sendCommand('Runtime.disable')
          const result = await broker.sendCommand(
            method,
            method === 'Page.createIsolatedWorld' ? { ...params, grantUniveralAccess: false } : params
          )
          if (!pending || closed) return
          pending.check()
          return reply(result ?? {})
        }
      }
      throw Error('unsupported')
    } catch {
      post({ id, sessionId, error: { code: -32000, message: 'Unavailable on this preview' } })
    }
  }
  child.on('message', (message) => {
    if (!pending || closed) return
    if (message.command) {
      void command(message.command)
      return
    }
    if (message.id !== pending.id) return
    const result: Outcome = message.result
    if (result?.reason === 'driver_unavailable') {
      close()
      return
    }
    clearTimeout(timer)
    const task = pending
    pending = undefined
    timer = setTimeout(close, 30000)
    task.resolve(result)
  })
  child.once('exit', close)
  signal.addEventListener('abort', close, { once: true })
  life?.addEventListener('abort', close, { once: true })
  if (!quitHookInstalled) {
    onceBeforeQuit(() => {
      quitHookInstalled = false
      for (const worker of workers.values()) worker.close()
    })
    quitHookInstalled = true
  }
  guest.once('destroyed', close)
  guest.once('devtools-opened', close)
  const driver: Driver = {
    pid: child.pid,
    isBusy: () => Boolean(pending),
    owner,
    close,
    run({ role, name, condition, by }, check) {
      check()
      if (closed || pending) throw Error('Preview busy')
      return new Promise((resolve) => {
        clearTimeout(timer)
        pending = { id: ++seq, check, resolve }
        timer = setTimeout(close, 11000)
        child.postMessage({ id: seq, query: { role, name, condition, by } })
      })
    }
  }
  workers.set(guest, driver)
  return driver
}

export function waitForRole(
  guest: WebContents,
  input: ExtensionInput,
  check: () => void,
  signal: AbortSignal,
  owner: string,
  life?: AbortSignal
) {
  check()
  const existing = workers.get(guest)
  if (existing && existing.owner !== owner) existing.close()
  const driver = workers.get(guest) ?? start(guest, signal, owner, life)
  return driver.run(input, check)
}
