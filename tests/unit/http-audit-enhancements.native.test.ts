// Runs under Electron's Node ABI: npm run test:electron -- tests/unit/http-audit-enhancements.native.test.ts
import { beforeAll, describe, expect, test } from 'vitest'
import { openInMemoryDatabase } from '../../electron/main/db/index'
import { warmShellParser } from '../../electron/main/services/conversation/shell-parse'
import { HttpAuditHistory, HttpAuditLog } from '../../electron/main/services/http-audit/store'
import { attachThreadHttpAudit, ingestThreadToolEvents } from '../../electron/main/services/conversation/thread-http-audit'
import type { ConversationThread, ThreadEvent } from '../../shared/types/thread'

beforeAll(async () => { expect(await warmShellParser()).toBe(true) })

describe('Item 13 · HttpAuditLog & OxeChat thread HTTP ingestion', () => {
  test('accepts PostToolUseFailure, WebFetch/fetch, commandExecution/run_command, dynamic $VAR hosts, and fires onChanged across instances', () => {
    const db = openInMemoryDatabase()
    try {
      const reader = new HttpAuditHistory(db, () => 1000)
      const writer = new HttpAuditLog(db, () => 1000)
      const changed: string[] = []
      const off = reader.onChanged((workspaceId) => changed.push(workspaceId))

      // PostToolUseFailure with curl
      expect(writer.ingest({
        paneId: 'p1', workspaceId: 'ws-1', agent: 'claude-code', at: 1000,
        record: {
          hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', tool_use_id: 'fail-1',
          tool_input: { command: 'curl https://api.fail.test/v1/jobs' },
          tool_response: { stdout: 'HTTP/1.1 500 Internal Server Error\r\n' }
        }
      })).toBe(1)

      // WebFetch direct URL tool
      expect(writer.ingest({
        threadId: 't-1', workspaceId: 'thread:proj-1', agent: 'claude-code', at: 2000,
        record: {
          hook_event_name: 'PostToolUse', tool_name: 'WebFetch', tool_use_id: 'fetch-1',
          tool_input: { url: 'https://docs.example.com/guide/42?key=secret', method: 'POST', headers: { Authorization: 'Bearer xyz', Accept: 'application/json' }, body: '{"hi":1}' },
          tool_response: { stdout: 'HTTP/1.1 200 OK\r\n' }
        }
      })).toBe(1)

      // Dynamic variable-host URL ($API_URL/v1/users) is preserved instead of dropped
      expect(writer.ingest({
        paneId: 'p1', workspaceId: 'ws-1', agent: 'claude-code', at: 3000,
        record: {
          hook_event_name: 'PostToolUse', tool_name: 'run_command', tool_use_id: 'dyn-1',
          tool_input: { CommandLine: 'curl $API_URL/v1/users/99' },
          tool_response: { stdout: '' }
        }
      })).toBe(1)

      // commandExecution (Codex/Antigravity)
      expect(writer.ingest({
        threadId: 't-2', workspaceId: 'thread:proj-1', agent: 'antigravity', at: 4000,
        record: {
          hook_event_name: 'PostToolUse', tool_name: 'commandExecution', tool_use_id: 'cmd-1',
          tool_input: { command: 'curl -X DELETE https://api.service.test/items/123' },
          tool_response: { stdout: 'HTTP/2 204\r\n' }
        }
      })).toBe(1)

      off()
      expect(changed).toEqual(['ws-1', 'thread:proj-1', 'ws-1', 'thread:proj-1'])

      const wsRows = reader.list({ workspaceId: 'ws-1' }).rows
      expect(wsRows).toHaveLength(2)
      expect(wsRows.find(r => r.host === 'api.fail.test')).toMatchObject({ status: 500, pathTemplate: '/v1/jobs' })
      expect(wsRows.find(r => r.host === '$API_URL')).toMatchObject({ pathTemplate: '/v1/users/:id', tool: 'curl' })

      const chatRows = reader.list({ workspaceId: 'thread:proj-1' }).rows
      expect(chatRows).toHaveLength(2)
      expect(chatRows.find(r => r.host === 'docs.example.com')).toMatchObject({
        tool: 'WebFetch', method: 'POST', pathTemplate: '/guide/:id',
        headerNames: ['•••• (Authorization)', 'Accept'], hasBody: true, status: 200
      })
      expect(chatRows.find(r => r.host === 'api.service.test')).toMatchObject({
        agent: 'antigravity', method: 'DELETE', pathTemplate: '/items/:id', status: 204
      })
    } finally {
      db.close()
    }
  })

  test('attachThreadHttpAudit ingests OxeChat tool events once per tool.id with thread actor and workspaceId', () => {
    const db = openInMemoryDatabase()
    try {
      const audit = new HttpAuditLog(db, () => 5000)
      const thread = {
        id: 'thread-abc',
        workspaceId: 'thread:proj-xyz',
        provider: 'claude',
        nativeSessionId: 'sess-1'
      } as Pick<ConversationThread, 'id' | 'workspaceId' | 'provider' | 'nativeSessionId'>

      const events: ThreadEvent[] = [
        { type: 'tool', id: 'toolu_1', name: 'Bash', state: 'running', detail: JSON.stringify({ command: 'curl https://api.chat.test/v1/ping' }), startedAt: 1000 },
        { type: 'tool', id: 'toolu_1', name: 'Tool result', state: 'completed', detail: '', output: 'HTTP/1.1 200 OK\r\n{"ok":true}', completedAt: 1120 },
        { type: 'tool', id: 'toolu_2', name: 'WebFetch', state: 'completed', detail: JSON.stringify({ url: 'https://example.org/docs' }), output: 'HTTP/1.1 200 OK', startedAt: 1200, completedAt: 1300 }
      ]

      let listener: ((id: string) => void) | null = null
      const stop = attachThreadHttpAudit({
        subscribe: (_id, cb) => { listener = cb; return () => { listener = null } },
        readBackgroundSource: () => ({ thread: thread as ConversationThread, events })
      }, audit)

      listener?.('thread-abc')
      // Repeated thread change notifications must deduplicate by tool.id.
      listener?.('thread-abc')
      stop()

      const page = audit.list({ workspaceId: 'thread:proj-xyz', actor: 'thread:thread-abc' })
      expect(page.rows).toHaveLength(2)
      expect(page.rows.find(r => r.host === 'api.chat.test')).toMatchObject({ durationMs: 120, status: 200, agent: 'claude-code' })
      expect(page.rows.find(r => r.host === 'example.org')).toMatchObject({ tool: 'WebFetch', durationMs: 100, status: 200 })

      // Calling ingestThreadToolEvents again with same seen set adds 0.
      const seen = new Set<string>(['thread-abc:toolu_1', 'thread-abc:toolu_2'])
      expect(ingestThreadToolEvents(thread, events, audit, seen)).toBe(0)
    } finally {
      db.close()
    }
  })
})
