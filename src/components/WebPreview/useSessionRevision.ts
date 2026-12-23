import { useCallback, useRef } from 'react'

/** Start a read or supersede outstanding reads when a newer main event arrives.
 * Only call from effects and event handlers. Owner cleanup invalidates pending replies. */
export function useSessionRevision(): () => () => boolean {
  const revision = useRef(0)
  return useCallback(() => {
    const request = ++revision.current
    return () => request === revision.current
  }, [])
}
