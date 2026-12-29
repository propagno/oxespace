import { describe, expect, it } from 'vitest'
import { launchPhases } from '../../e2e/helpers/chat-launch-phases'

function marks(...stages: string[]) {
  return stages.map((stage, index) => ({ stage, elapsedMs: index * 10, sequence: index + 1, id: 3 }))
}

describe('provider launch diagnostics', () => {
  it('separates an account probe from the adapter and concurrent catalog request', () => {
    expect(launchPhases(marks('accountStart', 'accountProbe', 'accountSpawnStart', 'accountSpawnReturn',
      'checked', 'spawnStart', 'initializing', 'spawnReturn', 'sessionRequest', 'catalogRequest',
      'session', 'connected', 'catalogReply'))).toEqual({
      account: 'probe', accountCheckMs: 40, accountProcessSpawnMs: 10, adapterProcessSpawnMs: 20,
      sessionRequestMs: 20, catalogMs: 30, catalogAfterConnectMs: 10
    })
  })

  it('separates the MCP wait, managed environment and adapter start without inferring missing stages', () => {
    expect(launchPhases(marks('factoryStart', 'mcpPrepareStart', 'mcpPrepareEnd', 'managedStart', 'managedEnd',
      'factoryEnd', 'adapterStart', 'initializing', 'initialized', 'adapterReady', 'connected')))
      .toMatchObject({ mcpPrepareMs: 10, managedSetupMs: 10, adapterStartMs: 30 })
    expect(launchPhases(marks('mcpPrepareStart', 'failed')))
      .toMatchObject({ mcpPrepareMs: null, managedSetupMs: null, adapterStartMs: null })
    expect(launchPhases(marks('adapterStart', 'cancelled'))?.adapterStartMs).toBeNull()
  })

  it('counts only the catalog interval when it begins after connection', () => {
    expect(launchPhases(marks('connected', 'session', 'catalogRequest', 'catalogReply')))
      .toMatchObject({ catalogAfterConnectMs: 10, sessionRequestMs: null })
    expect(launchPhases(marks('catalogRequest', 'catalogReply', 'connected'))?.catalogAfterConnectMs).toBe(0)
  })

  it('leaves unavailable stages empty for reused adapters and partial launches', () => {
    expect(launchPhases(marks('accountStart', 'accountJoined', 'checked', 'reused', 'connected')))
      .toMatchObject({ account: 'joined', accountCheckMs: 20, catalogMs: null, adapterProcessSpawnMs: null })
    expect(launchPhases(marks('accountCached', 'catalogRequest', 'cancelled')))
      .toMatchObject({ account: 'cached', catalogAfterConnectMs: null })
  })

  it('rejects mixed launches, missing sequences and negative spans', () => {
    const [first, second] = marks('sessionRequest', 'session')
    expect(launchPhases([first, { ...second, id: 4 }])).toBeNull()
    expect(launchPhases([second])).toBeNull()
    expect(launchPhases([first, { ...second, elapsedMs: -1 }])).toBeNull()
    expect(launchPhases(marks('session', 'sessionRequest'))?.sessionRequestMs).toBeNull()
  })
})
