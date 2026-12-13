import { startJob, stopJob } from '../services/job-commands'
import { ipcMain } from 'electron'
import { IPC_CHANNELS } from '../../../shared/types/ipc'
import type { BackgroundManager } from '../services/background.service'

export function registerBackgroundIpc(manager: BackgroundManager): void {
  ipcMain.handle(IPC_CHANNELS.background.list, (_event, workspaceId: unknown) => {
    if (typeof workspaceId !== 'string' || !workspaceId) throw new Error('workspaceId is required')
    return manager.list(workspaceId)
  })

  ipcMain.handle(IPC_CHANNELS.background.start, (_event, input: unknown) => {
    return startJob(manager, input)
  })

  ipcMain.handle(IPC_CHANNELS.background.stop, (_event, jobId: unknown) => {
    stopJob(manager, jobId)
  })

  ipcMain.handle(IPC_CHANNELS.background.remove, (_event, jobId: unknown) => {
    if (typeof jobId !== 'string' || !jobId) throw new Error('jobId is required')
    manager.remove(jobId)
  })

  ipcMain.handle(IPC_CHANNELS.background.getOutput, (_event, jobId: unknown) => {
    if (typeof jobId !== 'string' || !jobId) throw new Error('jobId is required')
    return manager.getOutput(jobId)
  })
}
