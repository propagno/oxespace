import { expect, it } from 'vitest'
import { buildTurnDiffEvent, codexApprovalPaths, parseCodexToolEvent } from '../../electron/main/services/conversation/codex-conversation-helpers'
import { buildApprovalRequest, buildToolEvent, mergeToolCall } from '../../electron/main/services/conversation/antigravity-conversation-helpers'

const changes = Array.from({ length: 101 }, (_, i) => ({ path: i === 100 ? 'AGENTS.md' : `src/${i}.ts` }))

it('carries every Codex path through approval, native file change and aggregate diff', () => {
  expect(codexApprovalPaths({ changes })).toEqual(changes.map(change => change.path))
  const tool = parseCodexToolEvent('tool', { type: 'fileChange', changes }, { turnId: 'turn' }, false)
  expect(tool.type === 'tool' && tool.files).toMatchObject(changes)
  const diff = changes.map(({ path }) => `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-a\n+b\n`).join('')
  const result = buildTurnDiffEvent({ turnId: 'turn', diff })
  expect(result?.type === 'turn-diff' && result.files).toMatchObject(changes)
})

it('preserves ACP diff and location paths across partial updates and approval', () => {
  const calls = new Map()
  mergeToolCall(calls, { toolCallId: 'a', kind: 'edit', locations: changes.slice(0, 100) })
  const call = mergeToolCall(calls, { toolCallId: 'a', content: changes.map(change => ({ ...change, type: 'diff' })) })!
  const tool = buildToolEvent(call, 'turn')
  expect(tool.type === 'tool' && tool.files).toMatchObject(changes)
  expect(buildApprovalRequest('r', {}, 'edit', [], 'turn', call).paths).toEqual(changes.map(change => change.path))
})
