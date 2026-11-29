import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { ThreadTimelineWindow } from '../../src/components/Threads/ThreadTimeline'

// OXE-551: a conversation opens at its end, but its virtual window started at the first screen of rows. Those rows
// rendered (their Markdown parsed) in the opening commit for nothing, and the scroll to the end then rendered the last
// ones: on the heavy profile that doubled the cold first switch's longest task.

afterEach(() => { cleanup() })

const rows = Array.from({ length: 600 }, (_, index) => ({ key: String(index) }))

function mountedRows(following: boolean): Set<string> {
  const mounted = new Set<string>()
  const Row = ({ id }: { id: string }) => { mounted.add(id); return <div data-row={id} /> }
  render(<ThreadTimelineWindow rows={rows} scrollRef={{ current: document.createElement('div') }} followingRef={{ current: following }}>
    {row => <Row id={row.key} />}
  </ThreadTimelineWindow>)
  return mounted
}

describe('OXE-551 · the opening window of a long conversation', () => {
  it('following its end, only the last rows render, never the first screen', () => {
    const mounted = mountedRows(true)
    expect(mounted.has('599'), 'the last row renders').toBe(true)
    expect(mounted.has('0'), 'the first row never renders').toBe(false)
    expect(Math.min(...[...mounted].map(Number))).toBeGreaterThan(500)
    expect(mounted.size).toBeLessThanOrEqual(25)
  })

  it('not following (a restored position), the window starts where it did', () => {
    const mounted = mountedRows(false)
    expect(mounted.has('0')).toBe(true)
    expect(mounted.has('599')).toBe(false)
  })

  it('a short conversation that fits one screen renders every row either way', () => {
    const mounted = new Set<string>()
    const Row = ({ id }: { id: string }) => { mounted.add(id); return null }
    render(<ThreadTimelineWindow rows={rows.slice(0, 4)} scrollRef={{ current: document.createElement('div') }} followingRef={{ current: true }}>
      {row => <Row id={row.key} />}
    </ThreadTimelineWindow>)
    expect([...mounted].sort()).toEqual(['0', '1', '2', '3'])
  })
})
