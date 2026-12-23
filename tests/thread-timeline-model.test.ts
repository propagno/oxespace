import { describe, expect, it } from 'vitest'
import type { ThreadEvent } from '../shared/types/thread'
import { buildThreadTimeline, createThreadTimelineBuilder, flattenThreadTimeline, foldFinishedTurns, foldWorkRuns, summarizeThreadEvents } from '../src/components/Threads/threadTimelineModel'
import { turnFoldLabel, turnTimes } from '../src/components/Threads/ThreadTurnFold'
import { computeThreadVirtualRange } from '../src/components/Threads/useThreadVirtualizer'

describe('Thread timeline model', () => {
  it('leaves background shell commands to the Background activity panel and keeps agents in the reply', () => {
    const task = { type: 'subagent', state: 'completed', agents: [], receiverThreadIds: ['b1'] } as const
    const events = [
      { type: 'message', id: 'user-1', role: 'user', text: 'Build' },
      { ...task, id: 'bg-1', action: 'Background command' },
      { ...task, id: 'agent-1', action: 'Background agent' },
      { type: 'message', id: 'answer-1', role: 'assistant', text: 'Done' }
    ] as ThreadEvent[]
    const ids = buildThreadTimeline(events)[0].rows.map(row => (row.event as { id?: string }).id)
    expect(ids).toEqual(['user-1', 'agent-1', 'answer-1'])
  })
  it('builds stable turns, filters protocol events and separates different tool operations', () => {
    const events: ThreadEvent[] = [
      { type: 'session', nativeSessionId: 'native' },
      { type: 'message', id: 'user-1', role: 'user', text: 'Inspect' },
      { type: 'tool', id: 'read-1', name: 'Read', state: 'completed', detail: 'a.ts', turnId: 'turn-1' },
      { type: 'tool', id: 'read-2', name: 'Grep', state: 'completed', detail: 'symbol', turnId: 'turn-1' },
      { type: 'configuration', model: 'model' },
      { type: 'turn-diff', id: 'diff-1', turnId: 'turn-1', files: [{ path: 'a.ts', kind: 'update', source: 'native-patch', state: 'completed' }] },
      { type: 'failure-details', id: 'failure-1', usageUnavailable: true },
      { type: 'message', id: 'answer-1', role: 'assistant', text: 'Done' },
      { type: 'completed', status: 'completed' },
      { type: 'message', id: 'user-2', role: 'user', text: 'Continue' }
    ]

    const timeline = buildThreadTimeline(events)
    expect(timeline.map(turn => turn.id)).toEqual(['user-1', 'user-2'])
    expect(timeline[0].rows).toEqual([
      expect.objectContaining({ key: 'user-1:message:user-1', event: expect.objectContaining({ type: 'message' }) }),
      ...['read-1','read-2'].map(id => expect.objectContaining({ key: 'user-1:activity:' + JSON.stringify(['turn-1',null,null,id]), event: expect.objectContaining({ type: 'activity-group', events: [expect.objectContaining({ id })] }) })),
      expect.objectContaining({ key: 'user-1:message:answer-1', event: expect.objectContaining({ type: 'message' }) }),
      expect.objectContaining({ key: 'user-1:completed', event: expect.objectContaining({ type: 'completed' }) })
    ])
    expect(timeline[1].rows[0].key).toBe('user-2:message:user-2')
    expect(timeline[0].events.some(event => event.type === 'turn-diff')).toBe(true)
    expect(timeline[0].rows.some(row => row.event.type === 'turn-diff' || row.event.type === 'failure-details')).toBe(false)
  })

  it('keeps provider output before the first user message in a deterministic initial turn', () => {
    expect(buildThreadTimeline([{ type: 'message', id: 'welcome', role: 'assistant', text: 'Ready' }])).toMatchObject([
      { id: 'initial', rows: [{ key: 'initial:message:welcome' }] }
    ])
  })

  it('flattens semantic rows and caps a 10k row viewport at 80 mounted items', () => {
    const turns = buildThreadTimeline(Array.from({ length: 5_000 }, (_, index) => [
      { type: 'message', id: `u-${index}`, role: 'user', text: 'Question' } as const,
      { type: 'message', id: `a-${index}`, role: 'assistant', text: 'Answer' } as const
    ]).flat())
    const rows = flattenThreadTimeline(turns)
    expect(rows).toHaveLength(10_000)
    expect(rows[0]).toMatchObject({ turnId: 'u-0', firstInTurn: true, lastInTurn: false })
    expect(rows[1]).toMatchObject({ turnId: 'u-0', firstInTurn: false, lastInTurn: true })
    const sizes = rows.map(() => 100), offsets = rows.map((_, index) => index * 100)
    const range = computeThreadVirtualRange(offsets, sizes, 500_000, 900)
    expect(range.end - range.start).toBeLessThanOrEqual(80)
    expect(range.start).toBeLessThan(5_000)
    expect(range.end).toBeGreaterThan(5_000)
  })
})
it('keeps steering and actionable rows in one turn in all four modes', () => {
  const events: ThreadEvent[] = [
    { type: 'message', id: 'prompt', role: 'user', text: 'run' },
    { type: 'message', id: 'steering', role: 'user', text: 'wait', phase: 'steer' },
    { type: 'approval', id: 'auth', title: 'Check', detail: 'Write' },
    { type: 'tool', id: 'cancel', name: 'Read', state: 'cancelled', detail: 'x' }
  ]
  for (const mode of ['summary', 'normal', 'verbose', 'debug'] as const) {
    const turns = buildThreadTimeline(events, mode)
    expect(turns).toHaveLength(1)
    expect(turns[0].rows.map(row => row.event.type)).toEqual(['message','message','approval','activity-group'])
  }
  expect(summarizeThreadEvents(events).lastPrompt?.id).toBe('prompt')
})

it('bounds exploration by agent, operation count and time even after a successful turn', () => {
  const reads: ThreadEvent[] = Array.from({ length: 53 }, (_, i) => ({
    type: 'tool', id: String(i), name: 'Read', detail: 'a', state: 'completed', agentId: i === 52 ? 'two' : 'one', startedAt: i < 51 ? i : 6000
  }))
  const turns = buildThreadTimeline([...reads, { type: 'completed', status: 'completed' }], 'normal')
  expect(turns[0].rows.flatMap(r => r.event.type === 'activity-group' ? [r.event.events.length] : [])).toEqual([50,1,1,1])
  expect(foldFinishedTurns(turns, new Set())[0]).toBe(turns[0])
})

describe('folding finished turns', () => {
  const tool = (id: string): ThreadEvent => ({ type: 'tool', id, name: 'Read', state: 'completed', detail: id, turnId: 't' })
  const turn = (prompt: string, middle: ThreadEvent[], end: ThreadEvent[]): ThreadEvent[] => [
    { type: 'message', id: prompt, role: 'user', text: prompt }, ...middle, ...end
  ]
  const keysOf = (events: ThreadEvent[], expanded: string[] = [], unresolved: string[] = []): string[] =>
    flattenThreadTimeline(foldFinishedTurns(buildThreadTimeline(events, 'normal'), new Set(expanded), new Set(unresolved))).map(row => row.key)
  const plan: ThreadEvent = { type: 'plan', id: 'plan-1', steps: [{ label: 'Read', status: 'completed' }] }
  const draft: ThreadEvent = { type: 'message', id: 'draft', role: 'assistant', text: 'Looking' }
  const answer: ThreadEvent = { type: 'message', id: 'answer', role: 'assistant', text: 'Done' }

  it('keeps the plan between its action segments', () => {
    const keys = keysOf(turn('ask', [draft, tool('a'), plan, tool('b')], [answer, { type: 'completed', status: 'completed' }]))
    expect(keys).toEqual(['ask:message:ask', 'ask:message:draft', 'ask:activity:["t",null,null,"a"]', 'ask:plan:plan-1', 'ask:activity:["t",null,null,"b"]', 'ask:message:answer', 'ask:completed'])
  })

  it('shows every row again, after the fold line, once the turn is opened', () => {
    const keys = keysOf(turn('ask', [draft, tool('a'), tool('b')], [answer, { type: 'completed', status: 'completed' }]), ['ask'])
    expect(keys.slice(0, 3)).toEqual(['ask:message:ask', 'ask:message:draft', 'ask:turn-fold'])
    expect(keys).toContain('ask:activity:["t",null,null,"a"]')
    expect(keys).toContain('ask:message:answer')
  })

  it('preserves failed actions and their causal order', () => {
    const failed: ThreadEvent = { type: 'tool', id: 'bad', name: 'Bash', state: 'failed', detail: 'npm test', exitCode: 1, turnId: 't' }
    const exitOnly: ThreadEvent = { type: 'tool', id: 'exit', name: 'Bash', state: 'completed', detail: 'npm run lint', exitCode: 2, turnId: 't' }
    const folded = foldFinishedTurns(buildThreadTimeline(turn('ask', [tool('a'), failed, tool('b'), exitOnly], [answer, { type: 'completed', status: 'completed' }]), 'normal'), new Set())
    const rows = folded[0].rows
    expect(rows.some(row => row.event.type === 'turn-fold')).toBe(false)
    const outside = rows.flatMap(row => row.event.type === 'activity-group' ? row.event.events.map(event => event.id) : [])
    expect(outside).toEqual(['a','bad','b','exit'])
    expect(rows.at(-2)?.event).toMatchObject({ type: 'message', id: 'answer' })
  })

  it('preserves per-segment pills between intermediate commentary messages even after the turn finishes', () => {
    const cmd = (id: string, state: 'completed' | 'failed' = 'completed'): ThreadEvent => ({ type: 'tool', id, name: 'Bash', state, detail: `cmd ${id}`, turnId: 't' })
    const thought = (id: string, ms: number): ThreadEvent => ({ type: 'reasoning', id, text: 'Thinking', startedAt: 0, completedAt: ms })
    const events = turn('ask', [
      thought('th-0', 3_000),
      { type: 'message', id: 'm1', role: 'assistant', text: 'First commentary.' },
      tool('r1'),
      cmd('c1', 'failed'),
      { type: 'message', id: 'm2', role: 'assistant', text: 'Recovered and continuing.' },
      cmd('c2')
    ], [answer, { type: 'completed', status: 'completed' }])
    const rows = foldWorkRuns(foldFinishedTurns(buildThreadTimeline(events, 'normal'), new Set()), new Set())[0].rows
    expect(rows.map(r => r.event.type === 'message' ? r.event.id : r.event.type)).toEqual([
      'ask', 'turn-fold', 'm1', 'turn-fold', 'm2', 'turn-fold', 'answer', 'completed'
    ])
    const folds = rows.flatMap(r => r.event.type === 'turn-fold' ? [r.event] : [])
    expect(turnFoldLabel(folds[0].steps, folds[0].work)).toBe('Thought 3s')
    expect(folds[1].work).toMatchObject([{ id: 'r1' }, { id: 'c1', state: 'failed' }])
    expect(turnFoldLabel(folds[1].steps, folds[1].work)).toContain('1 failed')
    expect(turnFoldLabel(folds[2].steps, folds[2].work)).toBe('1 action · 1 command')
  })

  it('omits redundant "N other actions" when every action in a fold is uncategorized', () => {
    const otherTools: ThreadEvent[] = [
      { type: 'tool', id: 'o1', name: 'Tool result', state: 'completed', detail: '' },
      { type: 'tool', id: 'o2', name: 'Tool result', state: 'completed', detail: '' }
    ]
    expect(turnFoldLabel(2, otherTools)).toBe('2 actions')
  })

  it('deduplicates Agent spawn echoes by tool id even after subagent prompt text diverges', () => {
    const events: ThreadEvent[] = [
      { type: 'message', id: 'u1', role: 'user', text: 'Explore' },
      { type: 'tool', id: 'toolu_1', name: 'Agent', state: 'completed', detail: JSON.stringify({ description: 'OXESpace agents & providers' }) },
      { type: 'subagent', id: 'claude-tool:s1:toolu_1', action: 'Background agent', state: 'running', receiverThreadIds: ['task-1'], agents: [{ threadId: 'task-1', status: 'running' }], prompt: 'Searching for providers...' },
      { type: 'message', id: 'a1', role: 'assistant', text: 'Running in parallel.' }
    ]
    const rowTypes = buildThreadTimeline(events, 'normal')[0].rows.map(r => r.event.type)
    expect(rowTypes).toEqual(['message', 'subagent', 'message'])
  })

  it('names what the fold holds, after the count of actions (OXE-529)', () => {
    const work: ThreadEvent[] = [
      { type: 'reasoning', id: 'th', text: 'Plan', startedAt: 0, completedAt: 6_000 },
      { type: 'tool', id: 'r', name: 'Read', state: 'completed', detail: 'a.ts' },
      { type: 'tool', id: 'c', name: 'Bash', state: 'completed', detail: 'npm test' }
    ]
    expect(turnFoldLabel(2, work)).toBe('2 actions · Thought 6s · 1 command · 1 read')
    expect(turnFoldLabel(1, work.slice(1, 2))).toBe('1 action · 1 read')
  })

  it('leaves failed, interrupted, running and short turns open, and any turn with an unresolved request', () => {
    const work = [draft, tool('a'), plan]
    const has = (keys: string[]): boolean => keys.some(key => key.endsWith(':turn-fold'))
    expect(has(keysOf(turn('f', work, [answer, { type: 'completed', status: 'failed', error: 'x' }])))).toBe(false)
    expect(has(keysOf(turn('i', work, [answer, { type: 'completed', status: 'interrupted' }])))).toBe(false)
    expect(has(keysOf(turn('r', work, [answer])))).toBe(false)
    expect(has(keysOf(turn('s', [tool('a')], [answer, { type: 'completed', status: 'completed' }])))).toBe(false)
    const request: ThreadEvent = { type: 'request', id: 'q', request: { id: 'q', nativeId: 'q', nativeMethod: 'm', kind: 'question', title: 'Which?', generation: 1, createdAt: 1, state: 'pending' } }
    expect(has(keysOf(turn('q', [...work, request], [answer, { type: 'completed', status: 'completed' }]), [], ['q']))).toBe(false)
  })

  it('counts each action of a group as a step and names the duration', () => {
    const folded = foldFinishedTurns(buildThreadTimeline(turn('ask', [draft, tool('a'), tool('b'), tool('c')], [answer, { type: 'completed', status: 'completed' }]), 'normal'), new Set())
    const fold = folded[0].rows.find(row => row.event.type === 'turn-fold')!.event as { steps: number }
    expect(fold.steps).toBe(3)
    // The fold names what it opens; the turn's closing line says how it ended and for how long.
    expect(turnFoldLabel(4)).toBe('4 actions')
    expect(turnFoldLabel(1)).toBe('1 action')
  })

  it('folds a thought away with the work but does not count it as a step', () => {
    const thought: ThreadEvent = { type: 'reasoning', id: 'think', text: 'Plan the change', startedAt: 0, completedAt: 1_000 }
    const folded = foldFinishedTurns(buildThreadTimeline(turn('ask', [thought, tool('a'), tool('b')], [answer, { type: 'completed', status: 'completed' }]), 'normal'), new Set())
    expect(folded[0].rows.some(row => row.event.type === 'reasoning')).toBe(false)
    expect((folded[0].rows.find(row => row.event.type === 'turn-fold')!.event as { steps: number }).steps).toBe(2)
  })

  it('encapsulates only completed intermediate thoughts and tools during an active running turn while keeping currently-running tools visible', () => {
    const thought1: ThreadEvent = { type: 'reasoning', id: 'th-1', text: 'Inspecting files', startedAt: 0, completedAt: 2_000 }
    const thought2: ThreadEvent = { type: 'reasoning', id: 'th-2', text: 'Checking command output', startedAt: 3_000, completedAt: 5_000 }
    const cmd: ThreadEvent = { type: 'tool', id: 'cmd-1', name: 'Bash', state: 'completed', detail: 'git status', turnId: 't' }
    const failedTool: ThreadEvent = { type: 'tool', id: 'cmd-bad', name: 'Bash', state: 'failed', detail: 'npm run lint', exitCode: 1, turnId: 't' }
    const runningTool: ThreadEvent = { type: 'tool', id: 'cmd-2', name: 'Bash', state: 'running', detail: 'npm test', turnId: 't' }
    const folded = foldWorkRuns(
      foldFinishedTurns(
        buildThreadTimeline(turn('live', [thought1, tool('r-1'), thought2, cmd, failedTool, runningTool], []), 'normal'),
        new Set()
      ),
      new Set()
    )
    const rows = folded[0].rows
    const fold = rows.find(row => row.event.type === 'turn-fold')?.event
    expect(fold?.type).toBe('turn-fold')
    if (fold?.type === 'turn-fold') {
      expect(turnFoldLabel(fold.steps, fold.work)).toContain('1 failed')
      expect(fold.work).toContainEqual(failedTool)
    }
    expect(rows.some(row => row.event.type === 'reasoning')).toBe(false)
    // Only the active retry remains outside the fold.
    const visibleToolIds = rows.flatMap(row =>
      row.event.type === 'activity-group'
        ? row.event.events.map(e => e.id)
        : row.event.type === 'tool'
          ? [row.event.id]
          : []
    )
    expect(visibleToolIds).toEqual(['cmd-2'])
  })

  it('folds a single merged activity-group of 2+ completed tools and splits mixed completed prefixes from running/failed tools', () => {
    const cmd: ThreadEvent = { type: 'tool', id: 'cmd-1', name: 'Bash', state: 'completed', detail: 'git status', turnId: 't' }
    const runningTool: ThreadEvent = { type: 'tool', id: 'run-1', name: 'Bash', state: 'running', detail: 'npm test', turnId: 't' }
    const folded = foldWorkRuns(
      buildThreadTimeline(turn('mixed', [tool('r1'), cmd, tool('r2'), runningTool], []), 'normal'),
      new Set()
    )
    const rows = folded[0].rows
    expect(rows.map(row => row.event.type)).toEqual(['message', 'turn-fold', 'activity-group'])
    const fold = rows[1].event
    expect(fold.type === 'turn-fold' && fold.steps).toBe(3)
    const visible = rows[2].event
    expect(visible.type === 'activity-group' && visible.events.map(e => e.id)).toEqual(['run-1'])

    // Pure explore prefixes (Read/Grep/Glob/LS only) stay as an activity-group so ExploreGroup renders its own collapsed summary.
    const pureExplore = foldWorkRuns(
      buildThreadTimeline(turn('explore', [tool('r1'), tool('r2'), tool('r3'), runningTool], []), 'normal'),
      new Set()
    )
    expect(pureExplore[0].rows.map(row => row.event.type)).toEqual(['message', 'activity-group', 'activity-group'])
  })

  it('disambiguates duplicate flattened row keys so imported threads with colliding native ids never emit React duplicate-key warnings', () => {
    const events: ThreadEvent[] = [
      { type: 'message', id: 'native:step-31', role: 'user', text: 'First' },
      { type: 'message', id: 'native:step-31', role: 'assistant', text: 'Reply 1' },
      { type: 'message', id: 'native:step-31', role: 'user', text: 'Second' }
    ]
    const items = flattenThreadTimeline(buildThreadTimeline(events, 'normal'))
    const keys = items.map(item => item.key)
    expect(new Set(keys).size).toBe(keys.length)
    expect(keys).toEqual(['native:step-31:message:native:step-31', 'native:step-31:message:native:step-31#2', 'native:step-31:message:native:step-31#3'])
  })

  it('keeps <task-notification> inside the active turn and folds it into turn-fold instead of rendering loose inline notices', () => {
    const notice: ThreadEvent = {
      type: 'message',
      id: 'notice-1',
      role: 'user',
      text: '<task-notification><task-id>t1</task-id><status>completed</status><summary>Background command "npm test" completed (exit code 0)</summary></task-notification>'
    }
    const events = turn('ask', [tool('r1'), tool('r2'), notice], [answer, { type: 'completed', status: 'completed' }])
    const timeline = buildThreadTimeline(events, 'normal')
    expect(timeline).toHaveLength(1)
    expect(timeline[0].id).toBe('ask')

    const folded = foldFinishedTurns(timeline, new Set())
    const rows = folded[0].rows
    expect(rows.some(row => row.event.type === 'message' && row.event.id === 'notice-1')).toBe(false)
    const fold = rows.find(row => row.event.type === 'turn-fold')?.event
    expect(fold?.type).toBe('turn-fold')
    if (fold?.type === 'turn-fold') {
      expect(turnFoldLabel(fold.steps, fold.work)).toBe('2 actions · 2 reads · 1 background task')
    }

    // Expanding the fold restores the task notification for inspection.
    const expanded = foldFinishedTurns(timeline, new Set(['ask']))
    expect(expanded[0].rows.some(row => row.event.type === 'message' && row.event.id === 'notice-1')).toBe(true)

    // Also folds inside active/uncompleted turns via foldWorkRuns.
    const runningTurn = foldWorkRuns(buildThreadTimeline([
      { type: 'message', id: 'live-ask', role: 'user', text: 'Run checks' },
      notice,
      { type: 'message', id: 'live-ans', role: 'assistant', text: 'Checks finished.' }
    ], 'normal'), new Set())
    expect(runningTurn).toHaveLength(1)
    expect(runningTurn[0].rows.map(row => row.event.type)).toEqual(['message', 'turn-fold', 'message'])
  })

  it('leaves the time spent waiting for the person out of the turn duration, counting overlaps once', () => {
    const turn = { id: 'ask', sequence: 1, status: 'completed' as const, startedAt: 0, completedAt: 100_000, configuration: {} as never }
    const request = (id: string, createdAt: number, resolvedAt?: number): ThreadEvent => ({ type: 'request', id, request: { id, nativeId: id, nativeMethod: 'x', kind: 'approval', title: 'Allow', generation: 0, createdAt, state: resolvedAt ? 'resolved' : 'pending', ...(resolvedAt ? { resolvedAt } : {}) } } as ThreadEvent)
    const events: ThreadEvent[] = [
      request('a', 10_000, 40_000),
      request('b', 30_000, 50_000),
      request('c', 70_000),
      { type: 'request-resolved', id: 'c', state: 'resolved', resolvedAt: 80_000 }
    ]
    expect(turnTimes(turn, events)).toEqual({ totalMs: 100_000, waitedMs: 50_000, workedMs: 50_000 })
    expect(turnFoldLabel(3)).toBe('3 actions')
    // A request never answered is a wait until the turn ended.
    expect(turnTimes(turn, [request('d', 90_000)])?.waitedMs).toBe(10_000)
    expect(turnTimes({ ...turn, completedAt: undefined })).toBeUndefined()
  })
})

describe('Incremental Thread timeline', () => {
  const turnOf = (n: number): ThreadEvent[] => [
    { type: 'message', id: `u-${n}`, role: 'user', text: `Prompt ${n}` },
    { type: 'message', id: `m-${n}`, role: 'assistant', text: 'Looking' },
    { type: 'tool', id: `r-${n}`, name: 'Read', state: 'completed', detail: 'a.ts', turnId: `t-${n}` },
    { type: 'tool', id: `g-${n}`, name: 'Grep', state: 'completed', detail: 'b', turnId: `t-${n}` },
    { type: 'turn-diff', id: `d-${n}`, turnId: `t-${n}`, files: [] },
    { type: 'message', id: `a-${n}`, role: 'assistant', text: `Answer ${n}` },
    { type: 'completed', status: 'completed' }
  ]
  const history = (turns: number): ThreadEvent[] => Array.from({ length: turns }, (_, n) => turnOf(n)).flat()

  it('matches the full build and reuses every turn a streamed append left alone', () => {
    const build = createThreadTimelineBuilder()
    const events = history(3)
    const first = build(events, 'normal')
    expect(first).toEqual(buildThreadTimeline(events, 'normal'))
    // A delta keeps the earlier event objects and appends (store/threadDelta.ts).
    const appended = [...events, { type: 'message', id: 'u-3', role: 'user', text: 'Next' } as ThreadEvent, { type: 'message', id: 'a-3', role: 'assistant', text: 'Streaming' } as ThreadEvent]
    const second = build(appended, 'normal')
    expect(second).toEqual(buildThreadTimeline(appended, 'normal'))
    expect(second.slice(0, 3).every((turn, index) => turn === first[index])).toBe(true)
    // The last turn's answer grows: only that turn is rebuilt.
    const grown = [...appended.slice(0, -1), { type: 'message', id: 'a-3', role: 'assistant', text: 'Streaming more' } as ThreadEvent]
    const third = build(grown, 'normal')
    expect(third).toEqual(buildThreadTimeline(grown, 'normal'))
    expect(third[2]).toBe(second[2])
    expect(third[3]).not.toBe(second[3])
  })

  it('rebuilds turns whose events are new objects, and everything when the view mode changes', () => {
    const build = createThreadTimelineBuilder()
    const events = history(2)
    const first = build(events, 'normal')
    const reread = structuredClone(events)
    const fromReread = build(reread, 'normal')
    expect(fromReread).toEqual(first)
    expect(fromReread[0]).not.toBe(first[0])
    const verbose = build(reread, 'verbose')
    expect(verbose).toEqual(buildThreadTimeline(reread, 'verbose'))
    expect(verbose[0]).not.toBe(fromReread[0])
  })

  it('folds and flattens reused turns to the same objects, and follows a fold being opened', () => {
    const build = createThreadTimelineBuilder()
    const events = history(2)
    const folded = foldFinishedTurns(build(events, 'normal'), new Set())
    const again = foldFinishedTurns(build([...events], 'normal'), new Set())
    expect(again[0]).toBe(folded[0])
    expect(flattenThreadTimeline(again)[0]).toBe(flattenThreadTimeline(folded)[0])
    const opened = foldFinishedTurns(build(events, 'normal'), new Set(['u-0']))
    expect(opened[0]).not.toBe(folded[0])
    expect(opened[0].rows.find(row => row.event.type === 'turn-fold')?.event).toMatchObject({ expanded: true })
    expect(opened).toEqual(foldFinishedTurns(buildThreadTimeline(events, 'normal'), new Set(['u-0'])))
    expect(flattenThreadTimeline(opened)).toEqual(flattenThreadTimeline(foldFinishedTurns(buildThreadTimeline(events, 'normal'), new Set(['u-0']))))
  })

  it('summarizes the last result, message and prompt and the pending requests in one pass', () => {
    const pending = { id: 'q', nativeId: 'q', nativeMethod: 'm', kind: 'approval', title: 'Approve', generation: 1, createdAt: 1, state: 'pending' } as const
    const events = [...history(1), { type: 'request', id: 'q', request: pending }, { type: 'request', id: 'done', request: { ...pending, id: 'done', state: 'resolved' } }] as ThreadEvent[]
    const summary = summarizeThreadEvents(events)
    expect(summary.lastResult).toBe(events[6])
    expect(summary.lastMessage).toBe(events[5])
    expect(summary.lastPrompt).toBe(events[0])
    expect(summary.pendingRequests).toEqual([pending])
    expect(summarizeThreadEvents([])).toEqual({ pendingRequests: [] })

    const withNotice: ThreadEvent[] = [
      { type: 'message', id: 'u-real', role: 'user', text: 'Real prompt' },
      { type: 'message', id: 'u-notice', role: 'user', text: '<task-notification><status>completed</status><summary>Done</summary></task-notification>' }
    ]
    expect(summarizeThreadEvents(withNotice).lastPrompt?.id).toBe('u-real')
  })
})
