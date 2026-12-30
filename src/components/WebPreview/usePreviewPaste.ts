import { useCallback, useLayoutEffect, useRef } from 'react'
import { pasteIntoAgentTerminal } from '../../lib/sendToAgent'

/** A pending picker belongs to one browser tab and one immutable selection. */
export function usePreviewPaste(workspaceId: string, tabId: string | null, url: string | null, selection: unknown) {
  const revision = useRef(0)
  const invalidate = useCallback(() => { revision.current++ }, [])
  useLayoutEffect(() => invalidate, [invalidate, workspaceId, tabId, url, selection])
  return useCallback(async (prompt: string, notify: (message: string) => void, clear: () => void) => {
    const version = revision.current
    const current = () => revision.current === version
    const result = await pasteIntoAgentTerminal(workspaceId, prompt, current, 'browserSource')
    if (!current()) return
    notify(result.message)
    if (result.ok) clear()
  }, [workspaceId])
}
