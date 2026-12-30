import { expect, it } from 'vitest'
import { threadBranches } from '../../src/components/Threads/threadBranches'

const session = (id: string, parentThreadId?: string) => ({ id, parentThreadId, createdAt: 1 })
const label = (item: { id: string }, nested: string[]): string => item.id + (nested.length ? '(' + nested.join(',') + ')' : '')

it('keeps three levels in session order and only includes the current group', () => {
  const rows = [session('A'), session('B', 'A'), session('C', 'B'), session('D', 'A')]
  const map = threadBranches(rows, new Map([['A', ['D', 'B']]]))
  expect(map(rows, label)).toEqual(['A(D,B(C))'])
  expect(map(rows.slice(1, 3), label)).toEqual(['B(C)'])
  expect(map([rows[0], rows[0]], label)).toEqual(['A'])
})

it('shows every id once for cycles, missing parents and very deep chains', () => {
  const deep = Array.from({ length: 2000 }, (_, index) => session(String(index), String(index - 1)))
  const rows = [session('A', 'B'), session('B', 'A'), session('C', 'absent'), ...deep]
  const tree = threadBranches(rows, new Map())(rows, label)
  const ids = tree.join(',').split(/[(),]+/).filter(Boolean)
  expect(ids).toHaveLength(rows.length)
  expect(new Set(ids)).toEqual(new Set(rows.map(item => item.id)))
})
