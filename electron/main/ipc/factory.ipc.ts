import { BrowserWindow, ipcMain } from 'electron'
import { IPC_CHANNELS } from '../../../shared/types/ipc'
import type { AppDatabase } from '../db'
import type { WorkspaceService } from '../services/workspace.service'
import { FactoryService } from '../services/factory/service'
import type { ResolveIdentity } from '../services/factory/identity'
import { expectRecord, parseBoundedId } from './validation'

export function registerFactory(db: AppDatabase, workspaces: WorkspaceService, supports: (id: string, provider: string, model: string) => boolean,
  resolveIdentity: ResolveIdentity) {
  const channels = IPC_CHANNELS.factory
  const service = new FactoryService(db, supports, change => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) window.webContents.send(channels.changed, change)
    }
  }, resolveIdentity)
  service.enable()
  for (const method of ['list', 'get', 'events', 'command', 'template', 'saveTemplate'] as const) {
    // The global IPC sender guard authenticates the trusted app frame before invoking this handler.
    ipcMain.handle(channels[method], (_event, raw) => {
      const input = expectRecord(raw, 'factory')
      const workspaceId = parseBoundedId(input.workspaceId, 'workspaceId', 128)
      const workspace = workspaces.get(workspaceId)
      if (!workspace) throw Error('INVALID_SCOPE')
      return service.call({ workspaceId, root: workspace.rootPath, owner: 'renderer', user: true },
        method === 'saveTemplate' ? 'save_template' : method, input)
    })
  }
  return service
}
