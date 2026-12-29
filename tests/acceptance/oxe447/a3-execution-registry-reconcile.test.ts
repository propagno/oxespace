import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ExecutionBindingStore } from '../../../electron/main/services/execution-binding-store'
import { ExecutionRegistry, executionSignal, onExecutionEnded } from '../../../electron/main/services/execution-registry'
import { createSecretCipher, type SafeStorageLike } from '../../../electron/main/services/oxequery/secret-cipher'

function fakeSafeStorage(): SafeStorageLike {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => Buffer.from(`enc:${Buffer.from(value, 'utf8').toString('base64')}`, 'utf8'),
    decryptString: (value: Buffer) => {
      const text = value.toString('utf8')
      if (!text.startsWith('enc:')) throw new Error('Invalid ciphertext')
      return Buffer.from(text.slice(4), 'base64').toString('utf8')
    }
  }
}

describe('OXE-447 A3 — ExecutionRegistry persistence and daemon live-session reconciliation', () => {
  const dirs: string[] = []

  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  it.each([true, false])('protects a new execution while awaiting an older daemon snapshot (success=%s)', async success => {
    const registry = new ExecutionRegistry()
    const pane = { paneId: 'reopened', workspaceId: 'ws', cwd: tmpdir() }
    const old = registry.register(pane)
    const pending = registry.reconcileDaemonSessions(async () => {
      if (!success) throw Error('Daemon unavailable')
      return []
    })
    const current = registry.register(pane)
    await pending
    expect(registry.isLive(old.OXESPACE_EXECUTION_ID)).toBe(false)
    expect(registry.forPane(pane.paneId)?.id).toBe(current.OXESPACE_EXECUTION_ID)
  })

  it('revokes a vanished pane exactly once and never revives stale disk credentials over a replacement', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'oxe447-stale-'))
    dirs.push(dir)
    const store = new ExecutionBindingStore({ filePath: join(dir, 'bindings.json'), cipher: createSecretCipher(fakeSafeStorage(), 'win32', {}) })
    const registry = new ExecutionRegistry({ store })
    const pane = { paneId: 'same', workspaceId: 'ws', cwd: dir }
    const old = registry.register(pane)
    const stale = store.load()
    const current = registry.register(pane)
    const thread = registry.register({ owner: { kind: 'thread', id: 'same' }, workspaceId: 'ws', cwd: dir })
    const ended: string[] = []
    const off = onExecutionEnded(execution => ended.push(execution.id))
    try {
      store.save(stale)
      await registry.reconcileWithLiveSessions(['same'])
      expect(registry.isLive(old.OXESPACE_EXECUTION_ID)).toBe(false)
      expect(registry.forPane('same')?.id).toBe(current.OXESPACE_EXECUTION_ID)
      await registry.reconcileWithLiveSessions([])
      await registry.reconcileWithLiveSessions([])
      expect(ended).toEqual([current.OXESPACE_EXECUTION_ID])
      expect(registry.isLive(thread.OXESPACE_EXECUTION_ID)).toBe(true)
      store.save(stale)
      await registry.reconcileWithLiveSessions(['same'])
      expect(registry.forPane('same')).toBeUndefined()
    } finally { off() }
  })

  it('re-hydrates ONLY bindings confirmed live in the daemon and purges dead sessions on restart', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'oxe447-a3-'))
    dirs.push(dir)
    const filePath = join(dir, 'execution-bindings.json')
    const cipher = createSecretCipher(fakeSafeStorage(), 'win32', {})

    // App run #1: register two panes + one thread execution.
    const store1 = new ExecutionBindingStore({ filePath, cipher })
    const registry1 = new ExecutionRegistry({ store: store1 })

    const liveEnv = registry1.register({ paneId: 'pane-live', workspaceId: 'ws-1', cwd: dir, access: 'workspace' })
    const deadEnv = registry1.register({ paneId: 'pane-dead', workspaceId: 'ws-1', cwd: dir, access: 'read-only' })
    const threadEnv = registry1.register({ owner: { kind: 'thread', id: 'thr-1' }, workspaceId: 'ws-1', cwd: dir })

    // Raw file on disk must never contain plaintext execution tokens.
    const rawOnDisk = readFileSync(filePath, 'utf8')
    expect(rawOnDisk).not.toContain(liveEnv.OXESPACE_EXECUTION_TOKEN)
    expect(rawOnDisk).not.toContain(deadEnv.OXESPACE_EXECUTION_TOKEN)

    // Simulate app restart: fresh ExecutionRegistry instance backed by the same persisted store.
    const store2 = new ExecutionBindingStore({ filePath, cipher })
    const registry2 = new ExecutionRegistry({ store: store2 })

    // Before reconciliation, nothing is trusted yet.
    expect(registry2.isLive(liveEnv.OXESPACE_EXECUTION_ID)).toBe(false)
    expect(registry2.isLive(deadEnv.OXESPACE_EXECUTION_ID)).toBe(false)

    // Daemon reports ONLY pane-live as alive; pane-dead exited while app was closed.
    const first = await registry2.reconcileWithLiveSessions(['pane-live'])
    expect(first.restored).toEqual(['pane-live'])
    expect(first.purged).toContain('pane-dead')

    // pane-live authenticates with its original execution ID + token and has an active AbortSignal.
    const restored = registry2.authenticate(
      liveEnv.OXESPACE_EXECUTION_ID,
      liveEnv.OXESPACE_EXECUTION_TOKEN,
      'ws-1'
    )
    expect(restored.paneId).toBe('pane-live')
    expect(restored.access).toBe('workspace')
    expect(executionSignal(restored.owner)?.aborted).toBe(false)

    // pane-dead and non-pane thread binding are refused immediately.
    expect(() => registry2.authenticate(deadEnv.OXESPACE_EXECUTION_ID, deadEnv.OXESPACE_EXECUTION_TOKEN, 'ws-1')).toThrow()
    expect(() => registry2.authenticate(threadEnv.OXESPACE_EXECUTION_ID, threadEnv.OXESPACE_EXECUTION_TOKEN, 'ws-1')).toThrow()

    // Persisted store now holds ONLY pane-live; dead entry was purged from disk.
    const remaining = store2.load()
    expect(remaining.map(b => b.paneId)).toEqual(['pane-live'])

    // Reconciling a second time with the same live set is idempotent and preserves the signal.
    const second = await registry2.reconcileWithLiveSessions(['pane-live'])
    expect(second.purged).toEqual([])
    expect(registry2.isLive(liveEnv.OXESPACE_EXECUTION_ID)).toBe(true)
    expect(executionSignal(restored.owner)?.aborted).toBe(false)

    // Ending pane-live aborts its signal and clears it from the persisted store.
    registry2.end('pane-live')
    expect(executionSignal(restored.owner)?.aborted).toBe(true)
    expect(store2.load()).toEqual([])
  })
})
