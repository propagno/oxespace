import { tmpdir } from 'node:os'
import { expect, it, vi } from 'vitest'
import { openInMemoryDatabase } from '../../electron/main/db'
import { TerminalManager } from '../../electron/main/services/terminal.service'
import { createDaemonPtyModule, DaemonPtyClient, setActivePtyDaemonClient } from '../../electron/main/services/terminal/daemon-pty'
import { defaultPtyDaemonEndpoint, generateDaemonToken } from '../../electron/main/services/terminal/pty-daemon-protocol'

function fixture() {
  const reconnect = vi.fn(async () => { throw Error('would start a replacement') })
  const client = new DaemonPtyClient({ endpoint: defaultPtyDaemonEndpoint('detach-quit-test', tmpdir()), token: generateDaemonToken(), reconnect })
  return { client, reconnect }
}

it('late listing and resource reads cannot reconnect the exiting app in detach mode', async () => {
  const db = openInMemoryDatabase()
  const { client, reconnect } = fixture()
  const daemon = createDaemonPtyModule(client)
  const manager = new TerminalManager(db, { daemon, pty: daemon })
  const shutdown = vi.spyOn(client, 'shutdown')
  try {
    await manager.detachForQuit()
    expect(await manager.listDaemonSessions()).toEqual([])
    await expect(daemon.getResourceUsage()).rejects.toThrow()
    expect(reconnect).not.toHaveBeenCalled()
    expect(shutdown).not.toHaveBeenCalled()
  } finally {
    setActivePtyDaemonClient(null)
    db.close()
  }
})

it('a regular detach still allows a new connection on demand', async () => {
  const { client, reconnect } = fixture()
  await client.detachClient()
  await expect(client.listSessions()).rejects.toThrow('would start a replacement')
  expect(reconnect).toHaveBeenCalledOnce()
})
