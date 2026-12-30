import { IPC_CHANNELS } from '../../shared/types/ipc'
import type { PreloadIpc } from './api'

/** Only the first window with the built renderer and real services can navigate while main is registering IPC.
 * Listen immediately. Calls must wait for the same sender-checked startup reply.
 * Keep the original failure result for the recovery screen and fail closed on IPC error.
 */
export function waitForServices(ipc: PreloadIpc): PreloadIpc {
  const channel = IPC_CHANNELS.app.startupFailure
  let ready = false
  const started = ipc.invoke(channel)
  void started.then(() => { ready = true }, () => { /* forwarded to callers */ })
  return {
    on: ipc.on.bind(ipc),
    removeListener: ipc.removeListener.bind(ipc),
    invoke(name, ...args) {
      if (name === channel) return started
      if (ready) return ipc.invoke(name, ...args)
      return started.then(() => ipc.invoke(name, ...args))
    }
  }
}
