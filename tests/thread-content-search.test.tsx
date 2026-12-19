import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useThreadContentSearch } from '../src/hooks/useThreadContentSearch'

describe('useThreadContentSearch', () => {
  const search = vi.fn()

  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    search.mockReset()
    ;(window as unknown as { oxe: unknown }).oxe = { session: { search } }
  })
  afterEach(() => {
    vi.useRealTimers()
    delete (window as unknown as { oxe?: unknown }).oxe
  })

  it('does not search for short queries', async () => {
    const { result } = renderHook(() => useThreadContentSearch('ab'))
    await act(async () => { await vi.advanceTimersByTimeAsync(600) })
    expect(search).not.toHaveBeenCalled()
    expect(result.current.size).toBe(0)
  })

  it('returns the native session ids whose content matched, after a debounce', async () => {
    search.mockResolvedValue({ hits: [{ sessionId: 's1' }, { sessionId: 's2' }], mode: 'all', indexedSessions: 2, indexing: false })
    const { result } = renderHook(() => useThreadContentSearch('websocket'))
    expect(search).not.toHaveBeenCalled()
    await act(async () => { await vi.advanceTimersByTimeAsync(400) })
    await waitFor(() => expect(result.current.has('s1')).toBe(true))
    expect(result.current.has('s2')).toBe(true)
    expect(search).toHaveBeenCalledWith({ query: 'websocket', limit: 50, progressive: true })
  })

  it('refreshes partial results and stops after completion without another keystroke', async () => {
    search.mockResolvedValueOnce({ hits: [], indexing: true }).mockResolvedValue({ hits: [{ sessionId: 'late' }], indexing: false })
    const { result } = renderHook(() => useThreadContentSearch('caju'))
    await act(async () => { await vi.advanceTimersByTimeAsync(1900) })
    expect(result.current.has('late')).toBe(true)
    expect(search).toHaveBeenCalledTimes(2)
  })

  it('keeps a long indexing pass alive beyond three minutes, but stops on completion', async () => {
    search.mockImplementation(async () => search.mock.calls.length <= 130
      ? { hits: [], indexing: true, indexedSessions: 500 }
      : { hits: [{ sessionId: 'late' }], indexing: false, indexedSessions: 500 })
    const { result, unmount } = renderHook(() => useThreadContentSearch('markerfinal'))
    try {
      await act(async () => { await vi.advanceTimersByTimeAsync(240_000) })
      expect(result.current.has('late')).toBe(true)
      expect(search).toHaveBeenCalledTimes(131)
    } finally { unmount() }
  })

  it('bounds renewal even if the index never announces completion', async () => {
    search.mockResolvedValue({ hits: [], indexing: true, indexedSessions: 500 })
    const { unmount } = renderHook(() => useThreadContentSearch('markerfinal'))
    try {
      await act(async () => { await vi.advanceTimersByTimeAsync(800_000) })
      const calls = search.mock.calls.length
      expect(calls).toBeGreaterThan(130)
      expect(calls).toBeLessThanOrEqual(500)
      await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
      expect(search).toHaveBeenCalledTimes(calls)
    } finally { unmount() }
  })

  it('retains match identity when another index slice returns the same snippets', async () => {
    search.mockResolvedValue({ hits: [{ sessionId: 's1', role: 'user', snippet: '[caju]' }], indexing: true })
    const { result, unmount } = renderHook(() => useThreadContentSearch('caju'))
    await act(async () => { await vi.advanceTimersByTimeAsync(400) })
    const first = result.current
    await act(async () => { await vi.advanceTimersByTimeAsync(400) })
    expect(result.current).toBe(first)
    expect(search).toHaveBeenCalledTimes(2)
    unmount()
  })

  it('discards obsolete hits and stops renewal on unmount', async () => {
    let complete!: (value: unknown) => void
    search.mockReturnValueOnce(new Promise(resolve => { complete = resolve }))
      .mockResolvedValue({ hits: [{ sessionId: 'new' }], indexing: true })
    const { rerender, result, unmount } = renderHook(q => useThreadContentSearch(q), { initialProps: 'prior' })
    await act(async () => { await vi.advanceTimersByTimeAsync(400) })
    rerender('next')
    await act(async () => { await vi.advanceTimersByTimeAsync(400); complete({ hits: [{ sessionId: 'old' }], indexing: true }) })
    expect([...result.current]).toEqual(['new'])
    unmount()
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    expect(search).toHaveBeenCalledTimes(2)
  })

  it('clears matches when the query becomes too short and tolerates a failing index', async () => {
    search.mockResolvedValue({ hits: [{ sessionId: 's1' }], mode: 'all', indexedSessions: 1, indexing: false })
    const { result, rerender } = renderHook(({ q }) => useThreadContentSearch(q), { initialProps: { q: 'websocket' } })
    await act(async () => { await vi.advanceTimersByTimeAsync(400) })
    await waitFor(() => expect(result.current.size).toBe(1))
    rerender({ q: 'we' })
    await waitFor(() => expect(result.current.size).toBe(0))

    search.mockRejectedValue(new Error('index unavailable'))
    rerender({ q: 'reconnect' })
    await act(async () => { await vi.advanceTimersByTimeAsync(400) })
    expect(result.current.size).toBe(0)
  })
})

describe('snippetParts', () => {
  it('splits the index snippet into text and matches', async () => {
    const { snippetParts } = await import('../src/hooks/useThreadContentSearch')
    expect(snippetParts('the [websocket] closes\n  when the [socket] idles')).toEqual([
      { text: 'the ', match: false }, { text: 'websocket', match: true }, { text: ' closes when the ', match: false }, { text: 'socket', match: true }, { text: ' idles', match: false }
    ])
    expect(snippetParts('no match here')).toEqual([{ text: 'no match here', match: false }])
    expect(snippetParts('an empty [] pair')).toEqual([{ text: 'an empty ', match: false }, { text: '[]', match: false }, { text: ' pair', match: false }])
    expect(snippetParts('')).toEqual([])
  })
})
