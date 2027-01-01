import { describe, expect, it } from 'vitest'
import type { ConversationThread } from '../shared/types/thread'
import { groupWork } from '../src/components/Threads/ThreadWorkCenter'

const row = (id: string, status: ConversationThread['status'], updatedAt: number, projectId = 'app') =>
  ({ id, projectId, status, updatedAt, title: 'Flow ' + id, provider: 'codex' }) as ConversationThread

describe('Session overview', () => {
  const rows = [row('old', 'running', 10), row('new', 'running', 20), row('review', 'approval', 5),
    row('hidden', 'running', 50, 'secret'), { ...row('closed', 'running', 80), archived: true }, row('missing', 'idle', 90, 'missing')]
  const search = (query: string) => groupWork(rows, t => t.projectId === 'missing' ? undefined : 'Demo', ['secret'], query)
  it('prioritizes decisions, then recent work, without exposing hidden, archived or missing projects', () => {
    expect(search('').map(g => [g.kind, g.items.map(i => i.id)])).toEqual([['attention', ['review']], ['running', ['new', 'old']]])
    expect(rows[0].id).toBe('old')
  })
  it('searches titles, projects and providers within visible sessions', () => {
    expect(search(' NEW ')[0].items.map(i => i.id)).toEqual(['new'])
    expect(search('demo')).toEqual(search('codex'))
    expect(search('hidden')).toEqual([])
    const accented = [{ ...row('pt', 'running', 1), title: 'Validar compilação' }]
    const project = () => 'Revisão'
    expect(groupWork(accented, project, [], 'compilacao')[0].items).toEqual(accented)
    expect(groupWork(accented, project, [], 'revisao')[0].items).toEqual(accented)
    expect(groupWork(accented, project, ['app'], 'revisao')).toEqual([])
  })
})

it('counts only the last known version of a conversation and hides missing origins', () => {
  const current = row('same', 'approval', 20)
  const groups = groupWork([current, row('same', 'running', 5), row('empty', 'approval', 3),
    row('gone', 'running', 1), { ...row('gone', 'idle', 2), archived: true }],
  item => item.id === 'empty' ? '  ' : 'Demo', [], '')
  expect(groups).toEqual([{ kind: 'attention', items: [current] }])
})
