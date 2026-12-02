import { BrowserWindow, ipcMain } from 'electron'
import { HTTP_AUDIT_CHANGED_CHANNEL, type HttpAuditQuery } from '../../../shared/types/http-audit'
import { IPC_CHANNELS } from '../../../shared/types/ipc'
import type { HttpAuditHistory } from '../services/http-audit/history'

export function registerHttpAuditIpc(log: HttpAuditHistory): () => void {
  ipcMain.handle(IPC_CHANNELS.httpAudit.list, (_event, query: HttpAuditQuery) => log.list(query))
  const off = typeof log.onChanged === 'function'
    ? log.onChanged((workspaceId) => {
        for (const window of BrowserWindow.getAllWindows()) {
          if (!window.isDestroyed()) window.webContents.send(HTTP_AUDIT_CHANGED_CHANNEL, { workspaceId })
        }
      })
    : () => undefined
  return off
}
