import { BrowserWindow, ipcMain } from 'electron'
import type { AppDatabase } from '../db'
import { IPC_CHANNELS } from '../../../shared/types/ipc'
import type { ChannelCreateInput, ChannelMemberInput } from '../../../shared/types/channel'
import { channelsBetaEnabled } from '../services/experimental-features'
import { ChannelService, type ResolvedChannelAgent } from '../services/channels/channel-application.service'
import { ChannelLanes, type LaneThreads } from '../services/channels/channel-lane'
import { ChannelRepository } from '../services/channels/channel-repository'
import { channelChanged, setChannelService } from '../services/channels/channel-runtime'
import { DelegationRepository } from '../services/delegation/delegation.repository'
import { projectIdentity } from '../services/project-identity'

const text = (value: unknown, field: string): string => { if (typeof value !== 'string' || !value) throw new Error(`${field} is required`); return value }
function fields<T>(value: unknown, allowed: readonly string[]): T {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
    Object.entries(value).some(([key, field]) => !allowed.includes(key) || (field !== undefined && typeof field !== 'string'))) {
    throw new Error('Invalid channel input')
  }
  return value as T
}

/**
 * Front C · Channels. Every handler answers while enabled; `channel:state` always answers so the
 * window knows whether to show channels at all. Text typed in the window is the person's.
 */
export function registerChannelIpc(
  db: AppDatabase,
  threads: Promise<LaneThreads & { send(id: string, text: string): Promise<void> }>,
  options?: { resolveAgent?: (slugOrId: string) => ResolvedChannelAgent | null }
): ChannelService | null {
  const enabled = channelsBetaEnabled()
  ipcMain.handle(IPC_CHANNELS.channel.state, () => ({ enabled }))
  const off = () => { throw new Error('Channels are disabled in this app') }
  if (!enabled) {
    setChannelService(null)
    for (const [key, channel] of Object.entries(IPC_CHANNELS.channel)) if (key !== 'state' && key !== 'changed') ipcMain.handle(channel, off)
    return null
  }
  const changed = (channelId: string) => {
    channelChanged(channelId)
    for (const window of BrowserWindow.getAllWindows()) if (!window.isDestroyed()) window.webContents.send(IPC_CHANNELS.channel.changed, channelId)
  }
  const repository = new ChannelRepository(db)
  const delegations = new DelegationRepository(db)
  const service = new ChannelService(repository, new ChannelLanes(threads), {
    changed,
    activeWork: project => delegations.activeCount(project),
    deliver: async (threadId, body) => { await (await threads).send(threadId, body) },
    resolveAgent: options?.resolveAgent
  })
  service.start()
  setChannelService(service)
  ipcMain.handle(IPC_CHANNELS.channel.list, (_event, workspaceId: unknown) => service.list(text(workspaceId, 'Workspace')))
  ipcMain.handle(IPC_CHANNELS.channel.listAll, () => service.listAll())
  ipcMain.handle(IPC_CHANNELS.channel.create, async (_event, input: unknown) => {
    const created = service.create(fields<ChannelCreateInput>(input, ['workspaceId', 'projectId', 'rootPath', 'name', 'purpose', 'accessMode']))
    // The identity delegation counts by, so channel work and delegations share the project's limit.
    repository.setDelegationProject(created.id, await projectIdentity(created.rootPath).catch(() => null))
    return created
  })
  ipcMain.handle(IPC_CHANNELS.channel.update, (_event, id: unknown, input: unknown) => service.update(text(id, 'Channel'), fields(input, ['name', 'purpose', 'accessMode'])))
  ipcMain.handle(IPC_CHANNELS.channel.addMember, (_event, id: unknown, input: unknown) => service.addMember(text(id, 'Channel'), fields<ChannelMemberInput>(input, ['agentId', 'agentSlug', 'label', 'provider', 'model', 'accessMode'])))
  ipcMain.handle(IPC_CHANNELS.channel.removeMember, (_event, id: unknown, memberId: unknown) => service.removeMember(text(id, 'Channel'), text(memberId, 'Member')))
  ipcMain.handle(IPC_CHANNELS.channel.setLead, (_event, id: unknown, memberId: unknown) => service.setLead(text(id, 'Channel'), memberId === null ? null : text(memberId, 'Member')))
  ipcMain.handle(IPC_CHANNELS.channel.archive, (_event, id: unknown) => service.archive(text(id, 'Channel')))
  ipcMain.handle(IPC_CHANNELS.channel.delete, (_event, id: unknown) => service.delete(text(id, 'Channel')))
  ipcMain.handle(IPC_CHANNELS.channel.send, (_event, id: unknown, body: unknown) => service.send(text(id, 'Channel'), body, { kind: 'person' }))
  ipcMain.handle(IPC_CHANNELS.channel.cancel, (_event, id: unknown, taskId: unknown) => service.cancel(text(id, 'Channel'), text(taskId, 'Task')))
  ipcMain.handle(IPC_CHANNELS.channel.pauseChain, (_event, id: unknown) => service.pauseChain(text(id, 'Channel'), { kind: 'person' }))
  ipcMain.handle(IPC_CHANNELS.channel.read, (_event, id: unknown, after: unknown) => service.read(text(id, 'Channel'), typeof after === 'number' && Number.isInteger(after) && after >= 0 ? after : undefined))
  return service
}
