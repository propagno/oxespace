/**
 * F26 binding: hangs `services/close-guard.ts` on the main window's `close` and on the app's `before-quit`, and
 * answers `app:close-answer`. Small and static: it runs on every launch, before the first close can happen.
 *
 * `before-quit` is gated by wrapping `app.emit`, not by a listener. A listener cannot stop the other `before-quit`
 * listeners (the quit drain in index.ts, the service stops), and a quit the person then cancels must not have stopped
 * anything. While the window is asked, no `before-quit` listener runs; once the answer is `proceed`, `app.quit()` is
 * issued again and every listener, the drain included, runs as it always did. Electron looks `emit` up on the object
 * for its native events, so the wrapper sees them (checked against Electron 44).
 *
 * Never asked: an OS shutdown or session end (`query-session-end` / `session-end` on Windows, `powerMonitor`
 * `shutdown` on Linux and macOS), an update install (`bypassCloseGuard()` from the updater), and `app.exit()`, which
 * emits neither event. E2E launches with mocked natives use the double in `e2e/close-guard-mock.ts` instead, so
 * Playwright's `app.close()` is never held.
 */
import { app, ipcMain, powerMonitor, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import { IPC_CHANNELS } from '../../shared/types/ipc'
import { CloseGuard, parseCloseAnswerInput } from './services/close-guard'
import { recordIncident } from './services/diagnostics/incident-sink'
import { quitMark } from './quit-marks'
import { e2eMocksEnabled } from './e2e/e2e-mode'

let guard: CloseGuard | null = null
let target: BrowserWindow | null = null
let probeIdle: (() => boolean) | undefined

export function setBackgroundIdleProbe(probe: () => boolean): void {
  probeIdle = probe
}

function backgroundIdle(): boolean {
  try { return probeIdle?.() === true } catch { return false }
}

/** Asks `window` before it closes and before the app quits. Called for each main window; the last one is asked. */
export function installCloseGuard(window: BrowserWindow): void {
  if (e2eMocksEnabled(process.env, app.isPackaged)) return
  target = window
  if (guard) guard.rearm()
  else guard = createGuard()
  const current = guard
  window.on('close', event => {
    quitMark('window-request')
    if (current.intercept('close')) event.preventDefault()
  })
  window.on('query-session-end', () => { current.bypass() })
  window.on('session-end', () => { current.bypass() })
  window.webContents.on('render-process-gone', () => current.rendererGone())
  window.on('closed', () => {
    if (target !== window) return
    quitMark('window-closed')
    target = null
    current.rendererGone()
  })
}

// Called only from the accepted before-quit path. Keep beforeunload and
// close handlers intact. The regular app.quit() still runs after the drain.
export function closeApprovedWindow(): void {
  quitMark('window-close')
  try { if (target && !target.isDestroyed()) target.close() } catch { /* already closing */ }
}

/** The updater's install-and-restart: never ask. Returns the undo for an install that failed to start. */
export function bypassCloseGuard(): () => void {
  return guard?.bypass() ?? (() => {})
}

interface Emitting { emit(name: string | symbol, ...args: unknown[]): boolean }

/**
 * Wraps `target.emit` so `before-quit` reaches no listener while `shouldGate()` says the window is being asked; it
 * then prevents the native event. Fails open: if `shouldGate` (or the prevention) throws, `onError` is told and the
 * event goes to every listener exactly as without the wrapper. If Electron ever stopped routing `before-quit`
 * through `emit`, nothing would be gated and quitting would work as it did before F26; the E2E canary
 * (e2e/close-guard-canary.spec.ts) fails first. Returns the unwrap.
 */
export function gateBeforeQuit(target: Emitting, shouldGate: () => boolean, onError: () => void): () => void {
  const emit = target.emit
  const gated = function (this: Emitting, name: string | symbol, ...args: unknown[]): boolean {
    if (name === 'before-quit') {
      try {
        quitMark('request')
        if (shouldGate()) {
          (args[0] as { preventDefault?: () => void } | undefined)?.preventDefault?.()
          quitMark('guard-wait')
          return true
        }
      } catch {
        try { onError() } catch { /* the quit goes on regardless */ }
      }
    }
    return emit.call(this, name, ...args)
  }
  target.emit = gated
  return () => { if (target.emit === gated) target.emit = emit }
}

/**
 * The forced path: `close()` would hand the decision back to the page (`beforeunload`/`unload`), and a renderer busy
 * enough to miss the 3 s answer is busy enough to never run them, so the window stayed open. `destroy()` skips the
 * page and the `close` event, so the guard is not asked again. Fails open to `close()` if destroying throws.
 */
function destroyTarget(): void {
  const window = target
  if (!window || window.isDestroyed()) return
  try { window.destroy() } catch { try { window.close() } catch { /* nothing left to try */ } }
}

function createGuard(): CloseGuard {
  let idleRequest: string | undefined
  const created = new CloseGuard({
    send: request => {
      if (!target || target.isDestroyed() || target.webContents.isDestroyed()) return false
      const window = target
      const contents = window.webContents
      idleRequest = undefined
      // A quit during navigation can reach the initial blank document before
      // main.tsx subscribes. Keep the original deadline and ask exactly once.
      if (contents.isLoadingMainFrame()) {
        contents.once('did-finish-load', () => {
          const pending = created.current()
          if (target !== window || contents.isDestroyed() || pending?.requestId !== request.requestId || created.isHeld()) return
          try { contents.send(IPC_CHANNELS.app.closeRequested, pending) } catch { /* original deadline still applies */ }
        })
      } else {
        if (backgroundIdle()) idleRequest = request.requestId
        quitMark(idleRequest ? 'guard-idle' : 'guard-lookup')
        contents.send(IPC_CHANNELS.app.closeRequested, idleRequest ? { ...request, backgroundIdle: true } : request)
      }
      return true
    },
    close: forced => {
      if (!target || target.isDestroyed()) return
      if (forced) destroyTarget()
      else target.close()
    },
    quit: forced => {
      // Gone first, so Electron's quit has no window left to wait on; on Windows and Linux window-all-closed quits too.
      try { if (forced) destroyTarget() } finally { app.quit() }
    },
    incident: code => recordIncident(code)
  })
  gateBeforeQuit(app, () => created.intercept('quit'), () => created.failOpen())
  try { powerMonitor.on('shutdown', () => { created.bypass() }) } catch { /* not available before ready, or on this OS */ }
  ipcMain.handle(IPC_CHANNELS.app.closeAnswer, (event: IpcMainInvokeEvent, input: unknown) => {
    if (!target || target.isDestroyed() || event.sender !== target.webContents) throw new Error('Close answer requires the main window')
    const answer = parseCloseAnswerInput(input)
    if (idleRequest === answer.requestId) {
      idleRequest = undefined
      const pending = created.current()
      if (answer.answer === 'proceed' && pending?.requestId === answer.requestId && !backgroundIdle()) {
        // A job arrived during the round trip. Ask once without the hint, keeping
        // the original deadline. A hold or cancellation always wins.
        quitMark('guard-recheck')
        target.webContents.send(IPC_CHANNELS.app.closeRequested, pending)
        return
      }
    }
    quitMark(`guard-${answer.answer}`)
    created.answer(answer)
  })
  return created
}
