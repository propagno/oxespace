// OXE-501: main answers git.changedCount from the status it last read and refreshes it behind; the window's hook reads
// once more shortly after each answer, so a file changed on disk shows without another focus (e2e/polish/ag04d).
import { act, cleanup, render, screen } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useChangedFilesCount } from '../../src/hooks/useChangedFilesCount'

afterEach(() => { cleanup(); vi.useRealTimers() })

describe('OXE-501 the changed-files count follows main’s refresh', () => {
  it('reads once more after an answer, and only once', async () => {
    vi.useFakeTimers()
    const answers = [0, 1]
    const changedCount = vi.fn(async () => answers.shift() ?? 1)
    Object.defineProperty(window, 'oxe', { configurable: true, value: { git: { changedCount } } })
    const Show = () => createElement('span', { 'data-testid': 'count' }, String(useChangedFilesCount('/repo-trailing')))
    render(createElement(Show))
    await act(async () => { await vi.advanceTimersByTimeAsync(10) })
    expect(screen.getByTestId('count')).toHaveTextContent('0')
    expect(changedCount).toHaveBeenCalledTimes(1)
    await act(async () => { await vi.advanceTimersByTimeAsync(1_300) })
    expect(screen.getByTestId('count')).toHaveTextContent('1')
    expect(changedCount).toHaveBeenCalledTimes(2)
    // The trailing read does not schedule another one.
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000) })
    expect(changedCount).toHaveBeenCalledTimes(2)
  })

  it('counts the trailing read from the latest answer, so a focus just before it is not lost (e2e/polish/ag04d)', async () => {
    vi.useFakeTimers()
    const answers = [0, 0, 1]
    const changedCount = vi.fn(async () => answers.shift() ?? 1)
    Object.defineProperty(window, 'oxe', { configurable: true, value: { git: { changedCount } } })
    const Show = () => createElement('span', { 'data-testid': 'count' }, String(useChangedFilesCount('/repo-focus')))
    render(createElement(Show))
    await act(async () => { await vi.advanceTimersByTimeAsync(700) })
    await act(async () => { window.dispatchEvent(new Event('focus')); await vi.advanceTimersByTimeAsync(10) })
    expect(changedCount).toHaveBeenCalledTimes(2)
    // The first answer's timer (at 1.2 s) was replaced by the focus answer's (at ~1.9 s).
    await act(async () => { await vi.advanceTimersByTimeAsync(700) })
    expect(changedCount).toHaveBeenCalledTimes(2)
    await act(async () => { await vi.advanceTimersByTimeAsync(700) })
    expect(changedCount).toHaveBeenCalledTimes(3)
    expect(screen.getByTestId('count')).toHaveTextContent('1')
  })

  it('asks nothing more once no reader is left', async () => {
    vi.useFakeTimers()
    const changedCount = vi.fn(async () => 3)
    Object.defineProperty(window, 'oxe', { configurable: true, value: { git: { changedCount } } })
    const Show = () => createElement('span', null, String(useChangedFilesCount('/repo-gone')))
    const view = render(createElement(Show))
    await act(async () => { await vi.advanceTimersByTimeAsync(10) })
    view.unmount()
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000) })
    expect(changedCount).toHaveBeenCalledTimes(1)
  })
})
