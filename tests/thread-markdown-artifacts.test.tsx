import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ThreadMarkdown } from '../src/components/Threads/ThreadMarkdown'
import { openPlaceFile } from '../src/components/Threads/openPlaceFile'

vi.mock('../src/components/Threads/openPlaceFile', () => ({ openPlaceFile: vi.fn() }))
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks() })

it('opens named log and status links only on activation and preserves the originating turn', async () => {
  const resolvePath = vi.fn(async (_id: string, raw: string) => ({
    kind: 'found', path: '/work/' + raw.slice(3), placeId: 'tree', via: 'task-place'
  }))
  vi.stubGlobal('oxe', { thread: { resolvePath } })
  render(<ThreadMarkdown threadId="rust" turnId="t1" text="[Log de acompanhamento](../audit/dist/run%201.log) · [Status](../audit/dist/status.json)" />)
  expect(resolvePath).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('link', { name: 'Log de acompanhamento' }))
  fireEvent.keyDown(screen.getByRole('link', { name: 'Status' }), { key: 'Enter' })
  await waitFor(() => expect(openPlaceFile).toHaveBeenCalledTimes(2))
  for (const file of ['run 1.log', 'status.json']) {
    expect(resolvePath).toHaveBeenCalledWith('rust', '../audit/dist/' + file, { turnId: 't1' })
    expect(openPlaceFile).toHaveBeenCalledWith({ threadId: 'rust', path: '/work/audit/dist/' + file, placeId: 'tree' })
  }
})

it('does not activate network paths, malformed targets or encoded schemes as files', () => {
  render(<ThreadMarkdown threadId="rust" text="[share](//host/share.log) [bad](bad%ZZ.log) [scheme](javascript%3Afile.json)" />)
  expect(screen.queryAllByRole('link')).toHaveLength(0)
})
