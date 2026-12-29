import { expect, it, vi } from 'vitest'
import { PaneBranchTracker } from '../../electron/main/services/terminal/pane-branch'
import { openInMemoryDatabase } from '../../electron/main/db/index'
import { TerminalManager } from '../../electron/main/services/terminal.service'

it('shares an in-flight branch lookup per directory across 16 panes, then reads a checkout afresh', async () => {
  const read = vi.fn(async (dir: string) => dir === 'project' ? 'main' : 'other')
  const tracker = new PaneBranchTracker(read)
  const panes = Array.from({ length: 16 }, (_, i) => String(i))
  await Promise.all([...panes.map(id => tracker.track(id, 'project')), tracker.track('different', 'elsewhere')])
  expect(read).toHaveBeenCalledTimes(2)
  expect(tracker.get('different')?.branch).toBe('other')
  read.mockResolvedValue('feature')
  await Promise.all(panes.map(id => tracker.refresh(id)))
  expect(read).toHaveBeenCalledTimes(3)
  expect(tracker.get('15')).toEqual({ startedOn: 'main', branch: 'feature', switched: true })
})

it('does not hold on to failed reads or reattach forgotten panes', async () => {
  const read = vi.fn().mockRejectedValueOnce(new Error('busy')).mockResolvedValue('main')
  const tracker = new PaneBranchTracker(read)
  await expect(tracker.track('a', 'dir')).rejects.toThrow('busy')
  const pending = tracker.track('a', 'dir')
  tracker.forget('a')
  await pending
  expect(tracker.get('a')).toBeNull()
  expect(read).toHaveBeenCalledTimes(2)
})

it('never launches a branch refresh from terminal health polling', async ({ onTestFinished }) => {
  const db = openInMemoryDatabase()
  onTestFinished(() => { db.close() })
  const manager = new TerminalManager(db)
  const branches = manager['branches']
  const read = vi.spyOn(branches, 'refresh').mockResolvedValue(null)
  vi.spyOn(branches, 'isTracked').mockReturnValue(true)
  for (let i = 0; i < 128; i++) manager.status(String(i % 16))
  expect(read).not.toHaveBeenCalled()
  await manager.branch('a')
  expect(read).toHaveBeenCalledOnce()
})
