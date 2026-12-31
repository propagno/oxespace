import { app, ipcMain, type IpcMainEvent, type IpcMainInvokeEvent, type WebContents } from 'electron'
import { DESIGN_MODE_CHANNELS } from '../../../shared/types/design-mode'
import { recordIncident } from '../services/diagnostics/incident-sink'

/**
 * B12 · One sender guard for every IPC channel. Installed on `ipcMain` itself before the first registration, so every
 * `handle` / `on` from any module (lazy ones, the E2E mocks, a test's `app.evaluate`) goes through it. A call is
 * answered only when it comes from the main frame of a webContents the app trusted by identity (`trustAppWindow`).
 * The one exception: a preview guest (`trustPreviewGuest`) may send the Design Mode channels, and only those.
 */
export const IPC_SENDER_REFUSED = 'ipc.sender.refused'
/** Marks a listener the guard wrapped; the contract test checks every registration carries it. */
export const IPC_GUARDED = Symbol.for('oxespace.ipcSenderGuard')
/** What a preview guest's preload (design-guest.ts) sends to the main process. Nothing else is accepted from it. */
export const GUEST_CHANNELS: ReadonlySet<string> = new Set([DESIGN_MODE_CHANNELS.grab, DESIGN_MODE_CHANNELS.cancel])

const appWindows = new WeakSet<WebContents>()
const previewGuests = new WeakSet<WebContents>()
const guarded = new WeakSet<object>()

/** The app's own window: the only sender every channel answers. Returns the window so creation stays one expression. */
export function trustAppWindow<T extends { webContents: WebContents }>(window: T): T {
  appWindows.add(window.webContents)
  return window
}

/** A Browser preview tab's guest (WebContentsView). It may send GUEST_CHANNELS and nothing else. */
export function trustPreviewGuest(guest: WebContents): void {
  previewGuests.add(guest)
}

/** A refusal carries the C3 code as its message, never a sentence; the window that sent it is not trusted to show one. */
export class IpcSenderRefusedError extends Error {
  readonly code = IPC_SENDER_REFUSED
  constructor() { super(IPC_SENDER_REFUSED); this.name = 'IpcSenderRefusedError' }
}

export function isSenderAllowed(channel: string, event: Pick<IpcMainEvent | IpcMainInvokeEvent, 'sender' | 'senderFrame'>): boolean {
  const sender = event?.sender
  if (!sender || !event.senderFrame || event.senderFrame !== sender.mainFrame) return false
  return appWindows.has(sender) || (previewGuests.has(sender) && GUEST_CHANNELS.has(channel))
}

type Listener = (event: never, ...args: never[]) => unknown
const HANDLERS = ['handle', 'handleOnce'] as const
const LISTENERS = ['on', 'once', 'addListener', 'prependListener', 'prependOnceListener'] as const
type Registrar = Record<(typeof HANDLERS)[number] | (typeof LISTENERS)[number], (channel: string, listener: Listener) => unknown>

let measure: ((channel: string, ms: number, syncMs: number) => void) | null = null
/** The performance journal's hook: each answered request's time, by channel name only. Null stops measuring. */
export function measureIpcWith(next: typeof measure): void { measure = next }

/** Runs a request handler and reports how long its answer took, sync or async; the result is returned untouched. */
function timed(channel: string, run: () => unknown): unknown {
  const report = measure
  if (!report) return run()
  const start = performance.now()
  // Only the prefix before the handler returns is known to run synchronously.
  // Continuations after an await remain part of the total request duration.
  let syncMs: number | undefined
  const done = (): void => {
    const total = performance.now() - start
    try { report(channel, total, syncMs ?? total) } catch { /* measuring never fails a request */ }
  }
  let result: unknown
  try { result = run() } catch (error) { done(); throw error }
  if (result && typeof (result as Promise<unknown>).then === 'function') {
    syncMs = performance.now() - start
    ;(result as Promise<unknown>).then(done, done)
  } else done()
  return result
}

function wrap(channel: string, listener: Listener, invoke: boolean): Listener {
  const wrapped = (event: IpcMainEvent | IpcMainInvokeEvent, ...args: unknown[]): unknown => {
    if (isSenderAllowed(channel, event)) {
      const run = (): unknown => (listener as (...values: unknown[]) => unknown)(event, ...args)
      return invoke ? timed(channel, run) : run()
    }
    recordIncident('incident.ipc.senderRefused', channel) // the channel only: no URL, path or payload
    if (invoke) throw new IpcSenderRefusedError()
    return undefined // a send has no caller to reject; it is dropped
  }
  // removeListener(channel, original) still finds it, as it finds Node's own once wrappers.
  return Object.assign(wrapped, { listener, [IPC_GUARDED]: true }) as unknown as Listener
}

/** Idempotent. Call before anything registers a channel. Also keeps guests from opening windows or nesting webviews. */
export function installIpcSenderGuard(target: object = ipcMain, application: Pick<typeof app, 'on'> | null = app): void {
  if (guarded.has(target)) return
  guarded.add(target)
  const registrar = target as Registrar
  for (const method of [...HANDLERS, ...LISTENERS]) {
    const original = registrar[method]
    if (typeof original !== 'function') continue
    const invoke = (HANDLERS as readonly string[]).includes(method)
    registrar[method] = function (this: unknown, channel: string, listener: Listener) {
      return original.call(this ?? target, channel, wrap(channel, listener, invoke))
    }
  }
  // A WebContentsView guest reports getType() === 'window' too, so the trusted set decides, one tick later: the event
  // fires inside the BrowserWindow constructor, before trustAppWindow() runs on its result.
  application?.on('web-contents-created', (_event: unknown, contents: WebContents) => setImmediate(() => {
    if (contents.isDestroyed() || appWindows.has(contents)) return // the main window sets its own open and navigation rules
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    contents.on('will-attach-webview', event => event.preventDefault())
    contents.on('will-navigate', (event, url) => { if (!/^https?:/i.test(url)) event.preventDefault() })
  }))
}
