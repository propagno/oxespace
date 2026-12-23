import { app } from 'electron'

/**
 * OXE-543 · The services' quit hooks share ONE `before-quit` listener. Nine modules each added their own `app.once` (and
 * remote.ipc an `app.on`), which with index.ts's two quit listeners made 11 and Node's MaxListenersExceededWarning on
 * every launch. The order is unchanged: the dispatcher is added at the first registration (core-services, before
 * index.ts adds the quit drain), so its hooks run where theirs did, in the order they were registered, and still
 * through `app.emit`, so the close guard's gate (window-close-guard.ts) holds them like any listener. A hook that throws
 * no longer stops the ones after it (nor index.ts's drain): it is caught and logged.
 */
type QuitHook = { run: (event: Electron.Event) => unknown; every: boolean }

interface QuitTarget { on(name: 'before-quit', listener: (event: Electron.Event) => void): unknown }

const hooks: QuitHook[] = []
let installedOn: QuitTarget | null = null

function dispatch(event: Electron.Event): void {
  // A once-hook leaves before it runs, so a quit it starts again does not run it twice.
  for (const hook of [...hooks]) {
    if (!hook.every) hooks.splice(hooks.indexOf(hook), 1)
    try {
      const result = hook.run(event)
      if (result && typeof (result as Promise<unknown>).catch === 'function') (result as Promise<unknown>).catch(error => console.warn('[quit] a before-quit hook failed:', error))
    } catch (error) {
      console.warn('[quit] a before-quit hook failed:', error)
    }
  }
}

function add(run: QuitHook['run'], every: boolean, target: QuitTarget): void {
  if (installedOn !== target) {
    // A test's stand-in app may have no `on`: the hooks are kept, nothing listens.
    if (typeof target?.on === 'function') target.on('before-quit', dispatch)
    installedOn = target
  }
  hooks.push({ run, every })
}

/** Runs `run` on the first `before-quit` that reaches the app's listeners (as `app.once`). */
export function onceBeforeQuit(run: (event: Electron.Event) => unknown, target: QuitTarget = app): void { add(run, false, target) }

/** Runs `run` on every `before-quit` that reaches the app's listeners (as `app.on`). */
export function onEveryBeforeQuit(run: (event: Electron.Event) => unknown, target: QuitTarget = app): void { add(run, true, target) }

/** Tests: forget the hooks and the listener's target. */
export function resetBeforeQuitForTest(): void {
  hooks.length = 0
  installedOn = null
}
