import { describe, expect, test, vi } from 'vitest'
import { SearchService } from '../../electron/main/services/search.service'

const daemon = vi.hoisted(() => ({ listFiles: vi.fn(), searchFiles: vi.fn() }))
vi.mock('../../electron/main/services/terminal/daemon-pty', () => ({
  getActivePtyDaemonClient: () => daemon
}))

describe('native search admission', () => {
  test('shares only simultaneous scans for an identical root and isolates result arrays', async () => {
    const service = new SearchService()
    daemon.listFiles.mockResolvedValueOnce({ files: ['first'], truncated: false })
      .mockResolvedValueOnce({ files: ['second'], truncated: false })
      .mockResolvedValueOnce({ files: ['new'], truncated: false })
    const [a, b, other] = await Promise.all([
      service.listFiles('.'), service.listFiles('.'), service.listFiles('tests')
    ])
    expect(daemon.listFiles).toHaveBeenCalledTimes(2)
    expect(a.files).toEqual(['first'])
    a.files.pop()
    expect(b.files).toEqual(['first'])
    expect(other.files).toEqual(['second'])
    expect((await service.listFiles('.')).files).toEqual(['new'])
  })

  test('honors daemon backpressure and releases the pending scan for retry', async () => {
    const service = new SearchService()
    const error = new Error('native_read_busy')
    daemon.listFiles.mockRejectedValueOnce(error)
      .mockResolvedValueOnce({ files: ['retry'], truncated: false })
    daemon.searchFiles.mockRejectedValueOnce(error)
    expect((await service.listFiles('.')).error).toBe(error.message)
    expect((await service.search({ workspaceId: 'test', rootPath: '.', query: 'needle' })).error).toBe(error.message)
    expect((await service.listFiles('.')).files).toEqual(['retry'])
  })
})
