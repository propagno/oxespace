import { describe, expect, it } from 'vitest'
import { BACKGROUND_TRUST_MS, backgroundRunning, backgroundSummary, sessionBackground, liveBackgroundCount, threadActivity } from '../../shared/threadBackground'
import { threadActivityDescription, threadNavigationStatus } from '../../src/components/Threads/threadNavigationStatus'
import type { ConversationThread, ThreadEvent } from '../../shared/types/thread'

const NOW = 1_800_000_000_000
const task = (id: string, state: 'running' | 'completed', startedAt?: number): ThreadEvent => ({ type: 'subagent', id, action: 'Background command', state, receiverThreadIds: [], agents: [], ...(startedAt === undefined ? {} : { startedAt }) })
const thread = (change: Partial<ConversationThread>): ConversationThread => ({ id: 't', workspaceId: 'w', projectId: 'p', rootPath: '/r', provider: 'claude', nativeSessionId: null, title: 'T', pinned: false, status: 'idle', lastTurnStatus: 'completed', createdAt: 0, updatedAt: 0, ...change })

describe('background work in the thread summary', () => {
  it('counts the tasks still running and when the oldest started; finished and stale ones do not count', () => {
    expect(backgroundSummary([task('a', 'running', NOW - 5000), task('b', 'running', NOW - 1000), task('c', 'completed', NOW - 9000)], NOW)).toEqual({ running: 2, since: NOW - 5000 })
    expect(backgroundSummary([task('a', 'running', NOW - BACKGROUND_TRUST_MS - 1)], NOW)).toBeUndefined()
    expect(backgroundSummary([task('a', 'completed', NOW)], NOW)).toBeUndefined()
  })

  it('keeps a finished turn with background work out of "Finished" in the sidebar', () => {
    expect(threadNavigationStatus(thread({ background: { running: 1, since: Date.now() - 1000 } }))).toEqual({ kind: 'running', label: 'Working' })
    expect(threadNavigationStatus(thread({}))).toEqual({ kind: 'completed', label: 'Finished' })
    expect(backgroundRunning(thread({ background: { running: 1, since: Date.now() - BACKGROUND_TRUST_MS - 1 } }))).toBe(false)
    expect(threadNavigationStatus(thread({ status: 'approval', background: { running: 1, since: Date.now() } })).kind).toBe('attention')
  })
})

it('retains the newest sibling and never reports success after an expired snapshot reload', () => {
  const events = [task('a', 'running', NOW - BACKGROUND_TRUST_MS + 1), task('b', 'running', NOW)]
  const original = thread({background: sessionBackground(events, NOW)})
  expect(liveBackgroundCount(original, NOW + 2)).toBe(1)
  expect(threadActivity(original, NOW + 2)).toBe('background')
  const later = NOW + BACKGROUND_TRUST_MS
  expect(threadActivity(original, later)).toBe('unconfirmed')
  expect(threadActivity(thread({background: sessionBackground(events, later)}), later)).toBe('unconfirmed')
  expect(threadActivity(original, later, 1)).toBe('attention')
})

it.each(['interrupted', 'failed'] as const)('keeps a %s outcome beside a living child', status => {
  const state = thread({ status, background: { running: 1, since: Date.now() } })
  expect(threadNavigationStatus(state).kind).toBe('running')
  expect(threadNavigationStatus(state).label).toBe('Working')
  expect(threadActivityDescription(state)).toBe(status === 'failed' ? 'Failed · Working' : 'Stopped · Working')
  expect(threadActivity(state, Date.now(), 1)).toBe('attention')
  expect(threadActivity(state, Date.now() + BACKGROUND_TRUST_MS)).toBe(status)
})
