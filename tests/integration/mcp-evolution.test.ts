import { expect, test, vi } from 'vitest'
import { threadMcpArguments } from '../../electron/main/services/conversation/thread-mcp'
import { activeTools, capabilities, findTool } from '../../electron/main/mcp-internal/tool-registry'
import { rankToolCandidates } from '../../electron/main/mcp-internal/tool-search'
import { inputError, validOutput } from '../../electron/main/mcp-internal/contract-validator'
import { executionPolicy } from '../../electron/main/mcp-internal/execution-policy'
import { awaitExecution, executionDuration } from '../../electron/main/mcp-internal/execution-deadline'

test('explicit legacy actions narrow the selected contract and retain the original policy', () => {
  expect(capabilities.variants.size).toBeGreaterThan(0)
  for (const route of capabilities.variants.values()) {
    const [name, action] = route.id.split('#')
    expect(capabilities.resolve(findTool(name)!, { action })).toBe(route)
    expect(route.policy).toEqual(capabilities.routes.get(name)?.policy)
    expect(inputError(route, { action: 'unknown' })).toBeTruthy()
  }
  expect(executionPolicy('future', 'future', 'read')).toMatchObject({ external: false, retain: false, replay: false })
})

test('strict Claude receives the query binding only when operations are offered', () => {
  const plan = (tools: string[]) => threadMcpArguments('claude',
    ['--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}'], '/bridge', undefined, [], tools).join(' ')
  expect(plan(['oxespace_operations'])).toContain('oxespace_operation_read')
  expect(plan(['oxespace_operations'])).not.toContain('oxespace_operations')
  expect(plan([])).not.toContain('oxespace_operation_read')
})

test('read receipts reject cancellation and invalid result types', () => {
  const read = findTool('oxespace_operation_read')!
  expect(capabilities.resolve(read, { action: 'cancel' })).toBeUndefined()
  expect(validOutput({ operationId: 'sample', data: { ok: 'true' } }, read.descriptor.outputSchema)).toBe(false)
})

test('distinguishes underspecified changes from targeted queries in either language', () => {
  const candidates = activeTools().map(({ descriptor }) => ({ ...descriptor, source: 'internal' as const, server: 'oxespace' }))
  const search = (query: string) => rankToolCandidates(candidates, { query })
  expect(search('cancelar isso')).toMatchObject({ items: [], needsClarification: true })
  expect(search('please remove it')).toMatchObject({ items: [], needsClarification: true })
  expect(search('diferenças git').items.map(t => t.name)).toContain('oxespace_git')
  expect(search('explain query plan').needsClarification).toBeUndefined()
})

test.each([
  ['pt', 'listar workspaces', 'oxespace_list_workspaces'],
  ['pt', 'listar scripts do projeto', 'oxespace_list_scripts'],
  ['pt', 'listar agentes', 'oxespace_list_agents'],
  ['en', 'show git history', 'oxespace_git'],
  ['en', 'list worktrees', 'oxespace_list_worktrees'],
  ['en', 'list background jobs', 'oxespace_list_background_jobs']
])('ranks the intended lookup first (%s, %s)', (_locale, query, expected) => {
  const candidates = activeTools().map(({ descriptor }) => ({ ...descriptor, source: 'internal' as const, server: 'oxespace' }))
  expect(rankToolCandidates(candidates, { query }).items[0]?.name).toBe(expected)
})

test('deadlines cannot extend server limits or release unfinished work on abort', async () => {
  expect(executionDuration(10, 12)).toBe(0)
  expect(executionDuration(23, 12)).toBe(11)
  expect(executionDuration(Number.MAX_SAFE_INTEGER, 12)).toBe(executionDuration(undefined))
  const controller = new AbortController()
  const detached = vi.fn()
  let finish!: () => void
  const work = new Promise<void>(resolve => { finish = resolve })
  const response = awaitExecution(controller.signal, () => work, detached)
  controller.abort(new Error('cancelled'))
  await expect(response).rejects.toThrow('cancelled')
  expect(detached).toHaveBeenCalledWith(work)
  const start = vi.fn()
  expect(() => awaitExecution(controller.signal, start, detached)).toThrow('cancelled')
  expect(start).not.toHaveBeenCalled()
  finish()
  await work
})
