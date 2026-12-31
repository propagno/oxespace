import { expect, it } from 'vitest'
import { personalAgentActivity } from '../../src/components/OxeAgents/personalAgentActivity'

it('preserves both identity paths, approval precedence and the saved state for inactive profiles', () => {
  const active = { archived: false, status: 'running', projectId: 'oxeagent:one', customAgentId: 'personal:two' } as const
  for (const rows of [[active, { ...active, status: 'approval' as const, customAgentId: undefined }], [
    { ...active, status: 'approval' as const, customAgentId: undefined }, active
  ]]) {
    const state = personalAgentActivity([...rows, { ...active, archived: true, status: 'approval' }])
    expect(state({ slug: 'one', state: 'idle' })).toBe('needs-you')
    expect(state({ slug: 'two', state: 'idle' })).toBe('working')
    expect(state({ slug: 'three', state: 'thinking' })).toBe('thinking')
  }
})
