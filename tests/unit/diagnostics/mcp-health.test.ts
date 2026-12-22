import { expect, it } from 'vitest'
import { countMcpHealth } from '../../../electron/main/services/mcp-health'

it('keeps health precedence and counts quarantine independently of a failed probe', () => {
  const rows = ['ready', 'starting', 'failed', 'quarantined', 'unknown', 'tested'].map(id => ({
    id, guard_json: id === 'quarantined' ? JSON.stringify({ pin: { hash: 'fixture' }, quarantine: { at: 1 } }) : null
  }))
  expect(countMcpHealth(rows,
    new Map([['ready', { initialized: true }], ['starting', { initialized: false }]]),
    new Map([
      ['failed', { health: 'unhealthy' as const }], ['quarantined', { health: 'unhealthy' as const }],
      ['ready', { health: 'unhealthy' as const }], ['starting', { health: 'healthy' as const }],
      ['tested', { health: 'healthy' as const }]
    ])
  )).toEqual({ total: 6, healthy: 2, failing: 1, quarantined: 1 })
})
