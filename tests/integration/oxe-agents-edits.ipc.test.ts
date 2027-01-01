import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { createFakeIpcMain } from '../helpers/fake-ipc-main'
import { removeTempDir } from '../helpers/removeTempDir'
import { OxeAgentsService } from '../../electron/main/services/conversation/oxe-agents.service'
import { OXE_AGENTS_CHANNELS as channels } from '../../shared/types/ipc/oxe-agents'

const ipcMain = createFakeIpcMain()
vi.mock('electron', () => ({ ipcMain }))
const { registerOxeAgentsIpc } = await import('../../electron/main/ipc/oxe-agents.ipc')

afterEach(() => {
  vi.useRealTimers()
  for (const channel of ipcMain.channels()) ipcMain.removeHandler(channel)
})

test('edits bind the original agent and reject stale briefs and skills in the same millisecond', async () => {
  const rootDir = mkdtempSync(join(tmpdir(), 'agent-edits-'))
  try {
    vi.useFakeTimers({ toFake: ['Date'] })
    const agents = registerOxeAgentsIpc(new OxeAgentsService({ rootDir }))
    const a = agents.create({ name: 'One', brief: 'original' })
    const b = agents.create({ name: 'Two', brief: 'other' })
    const expectedRevision = { agentId: a.id, updatedAt: a.updatedAt }
    expect(a.updatedAt).toBe(b.updatedAt)
    const edit = { expectedRevision, brief: 'winner' }
    await expect(ipcMain.invoke(channels.update, b.id, edit)).rejects.toThrow('STALE_REVISION')
    const results = await Promise.allSettled([
      ipcMain.invoke(channels.update, a.id, edit),
      ipcMain.invoke(channels.update, a.slug, { ...edit, brief: 'obsolete' })
    ])
    expect(results[0].status).toBe('fulfilled')
    expect(results[1]).toMatchObject({ status: 'rejected', reason: expect.objectContaining({ message: 'STALE_REVISION' }) })
    const current = agents.get(a.id)!
    expect(current.updatedAt).not.toBe(a.updatedAt)
    expect(current.brief).toBe('winner')
    const skill = { name: 'Review', body: 'first', description: 'test', expectedRevision: { agentId: a.id, updatedAt: current.updatedAt } }
    await expect(ipcMain.invoke(channels.saveSkill, a.id, skill)).resolves.toMatchObject({ slug: 'review' })
    await expect(ipcMain.invoke(channels.saveSkill, a.id, { ...skill, slug: 'review', body: 'late' })).rejects.toThrow('STALE_REVISION')
    await expect(ipcMain.invoke(channels.update, a.id, { ...edit, expectedRevision: skill.expectedRevision })).rejects.toThrow('STALE_REVISION')
    expect(agents.listSkills(a.id)).toMatchObject([{ body: 'first' }])
    expect(agents.get(b.id)).toEqual(b)
    await expect(ipcMain.invoke(channels.update, b.id, { brief: 'legacy' })).resolves.toMatchObject({ brief: 'legacy' })
  } finally { removeTempDir(rootDir) }
})

test('invalid revisions fail at the IPC boundary before any write', async () => {
  const rootDir = mkdtempSync(join(tmpdir(), 'agent-validation-'))
  try {
    const agents = registerOxeAgentsIpc(new OxeAgentsService({ rootDir }))
    const update = vi.spyOn(agents, 'update')
    const saveSkill = vi.spyOn(agents, 'saveSkill')
    for (const expectedRevision of [null, 'old', {}, { agentId: 'a', updatedAt: 'invalid' }, { agentId: '', updatedAt: new Date().toISOString() }]) {
      await expect(ipcMain.invoke(channels.update, 'a', { expectedRevision })).rejects.toThrow()
      await expect(ipcMain.invoke(channels.saveSkill, 'a', { name: 'test', expectedRevision })).rejects.toThrow()
    }
    expect(update).not.toHaveBeenCalled()
    expect(saveSkill).not.toHaveBeenCalled()
  } finally { removeTempDir(rootDir) }
})
