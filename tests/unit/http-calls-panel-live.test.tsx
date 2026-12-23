import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { HttpCallsPanel } from '../../src/components/HttpCalls/HttpCallsPanel'
import type { HttpAuditPage } from '../../shared/types/http-audit'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('Item 13 · HttpCallsPanel live subscription and Refresh button', () => {
  test('reloads live when httpAudit.onChanged fires for the active workspace and via the Refresh button', async () => {
    let listener: ((event: { workspaceId: string }) => void) | null = null
    const off = vi.fn()
    const pages: HttpAuditPage[] = [
      { rows: [], cursor: null, hosts: [] },
      {
        rows: [{
          id: 1, at: Date.now(), actor: { kind: 'thread', id: 't-1', name: 'Chat', gone: false },
          workspaceId: 'ws-1', agent: 'claude-code', sourceKind: 'hook', tool: 'WebFetch', method: 'GET',
          scheme: 'https', host: 'api.example.com', port: 443, pathTemplate: '/v1/status', queryKeys: [],
          headerNames: [], hasBody: false, bodyBytes: null, status: 200, durationMs: 42,
          insecure: false, plainHttpExternal: false, commandRedacted: 'GET https://api.example.com/v1/status',
          outputTruncated: false, production: false
        }],
        cursor: null,
        hosts: [{ host: 'api.example.com', count: 1, production: false }]
      }
    ]
    let callIdx = 0
    const list = vi.fn(async () => pages[Math.min(callIdx++, pages.length - 1)])
    const onChanged = vi.fn((cb: (event: { workspaceId: string }) => void) => {
      listener = cb
      return off
    })
    Object.assign(window, { oxe: { ...(window as unknown as { oxe?: object }).oxe, httpAudit: { list, onChanged } } })

    const { unmount } = render(<HttpCallsPanel workspaceId="ws-1" />)
    expect(await screen.findByText(/No HTTP calls yet/i)).toBeInTheDocument()
    expect(onChanged).toHaveBeenCalledTimes(1)

    // Unrelated workspace event should not refetch.
    await act(async () => { listener?.({ workspaceId: 'ws-other' }) })
    expect(list).toHaveBeenCalledTimes(1)

    // Matching workspace event triggers live reload.
    await act(async () => { listener?.({ workspaceId: 'ws-1' }) })
    expect(await screen.findByRole('heading', { name: 'api.example.com' })).toBeInTheDocument()
    expect(list).toHaveBeenCalledTimes(2)

    // Clicking Refresh button triggers another fetch.
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    await waitFor(() => expect(list).toHaveBeenCalledTimes(3))

    unmount()
    expect(off).toHaveBeenCalledTimes(1)
  })
})
