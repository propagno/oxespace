import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { createOxeApi } from './api'
import { waitForServices } from './startup'

// Default EventEmitter cap is 10. Each TerminalView subscribes to `terminal:data`
// + `terminal:exit`, plus the renderer keeps visited workspaces mounted, so the
// cap is reached as soon as the user opens ~5 panes. Bumping to 100 covers the
// realistic upper bound (multi-workspace, multi-pane layouts) and silences the
// MaxListenersExceededWarning that was masquerading as a leak.
ipcRenderer.setMaxListeners(100)

const ipc = process.argv.includes('--oxe-wait-for-services') ? waitForServices(ipcRenderer) : ipcRenderer
contextBridge.exposeInMainWorld('oxe', createOxeApi(ipc, file => {
  try { return webUtils.getPathForFile(file) } catch { return '' }
}, { listenPortChannel: true, listenVisibility: true }))
