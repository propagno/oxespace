import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, vi } from 'vitest'
import { HandoffNoticeWatcher } from '../../electron/main/services/handoff/handoff-watcher'
import { removeTempDir } from '../helpers/removeTempDir'

const hooks = vi.hoisted(() => {
  const close = vi.fn()
  const watch = vi.fn((_path: string, _notify: (type: string, filename: string | null) => void) => ({ close }))
  return { close, watch }
})
vi.mock('node:fs', async load => ({ ...await load<typeof import('node:fs')>(), watch: hooks.watch }))

test('one canonical directory handle survives until the last consumer leaves', async () => {
  const rootPath = await mkdtemp(join(tmpdir(), 'oxe-watch-'))
  const watcher = new HandoffNoticeWatcher()
  const watch = (relativePath: string, consumerPaneId: string) => watcher.watchFile({
    rootPath, relativePath, consumerPaneId, debounceMs: 10,
    origin: { paneId: 'source', provider: 'codex', label: 'Source' }
  })
  try {
    const a = await watch('a.md', 'pane-a')
    const b = await watch('b.md', 'pane-b')
    expect(hooks.watch).toHaveBeenCalledTimes(1)
    const notify = hooks.watch.mock.calls[0][1]
    await writeFile(join(rootPath, 'a.md'), 'a')
    await writeFile(join(rootPath, 'b.md'), 'b')
    notify('rename', 'a.md')
    await vi.waitFor(() => expect(watcher.listNotices('pane-a')).toHaveLength(1))
    expect(watcher.listNotices('pane-b')).toHaveLength(0)
    a.stop()
    a.stop()
    expect(hooks.close).not.toHaveBeenCalled()
    notify('change', null)
    await vi.waitFor(() => expect(watcher.listNotices('pane-b')).toHaveLength(1))
    b.stop()
    watcher.dispose()
    expect(hooks.close).toHaveBeenCalledTimes(1)
  } finally {
    watcher.dispose()
    removeTempDir(rootPath)
  }
})
