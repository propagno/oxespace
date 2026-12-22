import { app, ipcMain } from 'electron'
import { e2eMocksEnabled } from '../e2e/e2e-mode'
import type { AppDatabase } from '../db/index'
import { IPC_CHANNELS } from '../../../shared/types/ipc'
import { AgentService } from '../services/agent.service'
import { providerCompatibility } from '../services/provider-compatibility'
import { parseCreateAgentProfileInput, parseId, parseUpdateAgentProfileInput } from './validation'

export function registerAgentIpc(db: AppDatabase, agentService = new AgentService(db)): void {

  ipcMain.handle(IPC_CHANNELS.agent.list, () =>
    agentService.list()
  )

  ipcMain.handle(IPC_CHANNELS.agent.create, (_event, input: unknown) =>
    agentService.create(parseCreateAgentProfileInput(input))
  )

  ipcMain.handle(IPC_CHANNELS.agent.update, (_event, id: unknown, input: unknown) =>
    agentService.update(parseId(id, 'agentProfileId'), parseUpdateAgentProfileInput(input))
  )

  ipcMain.handle(IPC_CHANNELS.agent.delete, (_event, id: unknown) =>
    agentService.delete(parseId(id, 'agentProfileId'))
  )

  ipcMain.handle(IPC_CHANNELS.agent.discover, (_event, forceRefresh: unknown) =>
    forceRefresh === 'first-run' ? agentService.discoverFirstRun() : agentService.discover(forceRefresh === true)
  )

  ipcMain.handle(IPC_CHANNELS.agent.getReadiness, () =>
    agentService.getCachedReadiness()
  )

  // E2E runs offline and must not depend on the network.
  ipcMain.handle(IPC_CHANNELS.agent.compatibility, () =>
    e2eMocksEnabled(process.env, app.isPackaged) ? null : providerCompatibility()
  )
}
