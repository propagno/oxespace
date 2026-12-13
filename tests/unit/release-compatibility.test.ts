// @vitest-environment node
import { readFileSync, writeFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { TOOL_REGISTRY } from '../../electron/main/mcp-internal/tool-registry'
import { MCP_TOOL_GROUPS } from '../../electron/main/services/conversation/thread-mcp'
import { FORBIDDEN_CAPABILITIES } from '../../shared/mcp-coverage'
import { CodexConversationAdapter, type ConversationTransport } from '../../electron/main/services/conversation/codex-conversation'
import { ClaudeConversationAdapter } from '../../electron/main/services/conversation/claude-conversation'
import { AntigravityConversationAdapter } from '../../electron/main/services/conversation/antigravity-conversation'
import { assertAdapterConformance } from '../thread-adapter-conformance'
import { eventContracts } from '../fixtures/thread-contracts'
import { tokensCss } from '../../src/design/tokens/css'
import { COLOR_SCHEMES } from '../../src/design/tokens/schemes'
import { reduceThreadEvent } from '../../electron/main/services/conversation/kernel/event-reducer'
import { createThreadEventEnvelope, canTransitionThreadOperation } from '../../electron/main/services/conversation/thread-event-envelope'
import { buildThreadTimeline } from '../../src/components/Threads/threadTimelineModel'
import type { ThreadEvent, ThreadProvider, ThreadSnapshot } from '../../shared/types/thread'

const transport = (): ConversationTransport & { endInput(): void } => ({
  write() {}, onData() {}, onClose() {}, async close() {}, endInput() {}
})

const providers = {
  codex: new CodexConversationAdapter(transport()),
  claude: new ClaudeConversationAdapter(() => transport()),
  antigravity: new AntigravityConversationAdapter(() => transport())
}

// Strip prose only from schema keywords. A property actually called "description" is a real argument.
type Schema = Record<string, unknown>
function shape(schema: Schema): Schema {
  const out = { ...schema }
  delete out.description
  delete out.title
  if (out.properties) {
    out.properties = Object.fromEntries(Object.entries(out.properties as Record<string, Schema>)
      .map(([key, child]) => [key, shape(child)]))
  }
  if (out.items && typeof out.items === 'object' && !Array.isArray(out.items)) out.items = shape(out.items as Schema)
  return out
}

function contract() {
  const tools = TOOL_REGISTRY.map(({ descriptor, requiresWorkspace, outputLimit }) => ({
    name: descriptor.name,
    workspace: requiresWorkspace,
    annotations: descriptor.annotations ?? null,
    limit: outputLimit ?? null,
    groups: Object.entries(MCP_TOOL_GROUPS).filter(([, members]) => (members as readonly string[]).includes(descriptor.name)).map(([name]) => name).sort(),
    schema: shape(descriptor.inputSchema)
  })).sort((a, b) => a.name.localeCompare(b.name, 'en'))
  const adapters = Object.entries(providers).map(([name, adapter]) => ({
    name: name as keyof typeof providers,
    transport: adapter.evidence.transport,
    supported: Object.entries(adapter.capabilities).filter(([, supported]) => supported === true).map(([key]) => key).sort()
  }))
  const css = tokensCss()
  return {
    tools,
    adapters,
    events: eventContracts(readFileSync('shared/types/thread.ts', 'utf8')),
    forbidden: [...FORBIDDEN_CAPABILITIES].sort(),
    schemes: [...COLOR_SCHEMES].sort(),
    tokens: [...new Set([...css.matchAll(/^\s*(--[\w-]+):/gm)].map(match => match[1]))].sort()
  }
}

const current = contract()
const fixture = 'tests/fixtures/release-contracts.json'
// Run only from a clean, reviewed release checkout. Never overwrite the protected reference in place.
if (process.env.OXESPACE_EXPORT_CONTRACTS === '1' && !process.env.CI) {
  const tools = current.tools.map(tool => '    ' + JSON.stringify(tool)).join(',\n')
  const metadata = JSON.stringify({ ...current, tools: undefined }, null, 2)
  writeFileSync('release-contracts.next.json', metadata.slice(0, -2) + ',\n  "tools": [\n' + tools + '\n  ]\n}\n', { flag: 'wx' })
}
const previous = JSON.parse(readFileSync(fixture, 'utf8')) as ReturnType<typeof contract>

// Unknown schema keywords stay exact. Only extensions proven compatible here are accepted.
function verifySchema(before: Schema, after: Schema, path: string): void {
  const { properties: oldProps, required: oldRequired, enum: oldValues, items: oldItems, ...oldKeywords } = before
  const { properties: props, required, enum: values, items, ...keywords } = after
  expect(keywords, path).toEqual(oldKeywords)
  if (oldItems && items && typeof oldItems === 'object' && typeof items === 'object') {
    verifySchema(oldItems as Schema, items as Schema, path + '[]')
  } else expect(items, path).toEqual(oldItems)
  expect((required as string[] | undefined ?? []).filter(key => !(oldRequired as string[] | undefined ?? []).includes(key)), path).toEqual([])
  if (values) {
    expect(oldValues, path).toBeDefined()
    expect(values, path).toEqual(expect.arrayContaining(oldValues as unknown[]))
  }
  for (const [name, prior] of Object.entries(oldProps as Record<string, Schema> | undefined ?? {})) {
    const next = (props as Record<string, Schema> | undefined)?.[name]
    expect(next, path + '.' + name).toBeDefined()
    verifySchema(prior, next!, path + '.' + name)
  }
}

describe('Published MCP contracts', () => {
  it('retains every tool, workspace boundary, annotation, group and response limit', () => {
    const tools = new Map(current.tools.map(tool => [tool.name, tool]))
    expect(tools.size).toBe(current.tools.length)
    expect(previous.tools.length).toBeGreaterThan(0)
    for (const { schema, ...prior } of previous.tools) {
      const actual = tools.get(prior.name)
      expect(actual, prior.name).toBeDefined()
      const { schema: next, ...rest } = actual!
      expect(rest, prior.name).toEqual(prior)
      verifySchema(schema, next, prior.name)
    }
    expect(current.forbidden).toEqual(expect.arrayContaining(previous.forbidden))
  })

  it('allows optional input and enum extensions but rejects incompatible edits', () => {
    const base = { type: 'object', properties: { choice: { type: 'string', enum: ['a', 'b'] } } }
    const props = { choice: { type: 'string', enum: ['a', 'b', 'c'] }, extra: { type: 'number' } }
    verifySchema(base, { ...base, properties: props }, 'tool')
    for (const change of [
      { properties: props, required: ['extra'] },
      { properties: {} },
      { properties: { choice: { type: 'number' } } },
      { properties: { choice: { type: 'string', enum: ['b'] } } },
      { additionalProperties: false }
    ]) expect(() => verifySchema(base, { ...base, ...change }, 'tool')).toThrow()
  })
})

function replay(provider: ThreadProvider) {
  const state = {
    thread: { id: 't', workspaceId: 'w', projectId: 'p', rootPath: '/demo', provider, nativeSessionId: null, title: 'Sample', pinned: false, status: 'running', createdAt: 0, updatedAt: 0 },
    events: [{ type: 'message', id: 'turn', role: 'user', text: 'Inspect' }],
    turns: [{ id: 'turn', operationId: 'op', sequence: 1, status: 'running', configuration: {} }]
  } as ThreadSnapshot
  const events: ThreadEvent[] = [
    { type: 'tool', id: 'read', name: 'Read', state: 'running', detail: 'a.ts' },
    { type: 'tool', id: 'read', name: 'Tool result', state: 'completed', detail: '', output: 'ok' },
    { type: 'tool', id: 'read', name: 'Read', state: 'running', detail: 'a.ts' },
    { type: 'tool', id: 'read-next', name: 'Read', state: 'completed', detail: 'b.ts' },
    { type: 'delta', id: 'reply', text: 'Do' },
    { type: 'delta', id: 'reply', text: 'ne' },
    { type: 'completed', status: 'completed' }
  ]
  for (const [sequence, payload] of events.entries()) {
    const envelope = createThreadEventEnvelope({
      payload, sequence, generation: 1, createdAt: 100, threadId: 't', operationId: 'op', turnId: 'turn', eventId: 'e' + sequence
    })
    expect(JSON.parse(JSON.stringify(envelope))).toEqual({
      schemaVersion: 2, sequence, generation: 1, eventId: 'e' + sequence, createdAt: 100, updatedAt: 100, threadId: 't', operationId: 'op', turnId: 'turn', payload
    })
    reduceThreadEvent(state, envelope.payload, {
      now: () => 100, pendingRequestCount: () => 0, invalidated: [], needsCheckpoint: false, needsVerifiedDiff: false
    })
  }
  return {
    status: state.thread.status,
    turn: state.turns?.[0]?.status,
    tools: state.events.filter(event => event.type === 'tool').map(({ id, state }) => [id, state]),
    rows: buildThreadTimeline(state.events, 'normal')[0].rows.map(({ event }) =>
      event.type === 'activity-group' ? event.events.map(item => item.type) : event.type === 'message' ? event.text : event.type)
  }
}

describe('Published provider, event and presentation contracts', () => {
  it('reads every prior event variant, envelope and nested field without requiring new input', () => {
    for (const [name, schema] of Object.entries(previous.events)) {
      expect(current.events, name).toHaveProperty(name)
      verifySchema(schema, current.events[name], name)
    }
  })

  for (const prior of previous.adapters) {
    it('preserves capabilities and deterministic replay for ' + prior.name, () => {
      const adapter = providers[prior.name]
      assertAdapterConformance(prior.name, adapter)
      const now = current.adapters.find(item => item.name === prior.name)
      expect(now?.transport).toBe(prior.transport)
      expect(now?.supported).toEqual(expect.arrayContaining(prior.supported))
      const first = replay(prior.name)
      expect(first).toEqual({
        status: 'idle', turn: 'completed', tools: [['read', 'completed'], ['read-next', 'completed']],
        rows: ['Inspect', ['tool', 'tool'], 'Done', 'completed']
      })
      expect(replay(prior.name)).toEqual(first)
    })
  }

  it('does not reopen a terminal operation for a delayed provider signal', () => {
    for (const status of ['completed', 'cancelled', 'failed', 'unknown'] as const) {
      expect(canTransitionThreadOperation(status, 'running')).toBe(false)
    }
  })
})

describe('Published design API', () => {
  it('preserves every theme identifier and CSS custom property and regenerates the same stylesheet', () => {
    expect(current.schemes).toEqual(expect.arrayContaining(previous.schemes))
    expect(current.tokens).toEqual(expect.arrayContaining(previous.tokens))
    expect(readFileSync('src/styles/tokens.generated.css', 'utf8').replace(/\r\n/g, '\n')).toBe(tokensCss())
  })
})
