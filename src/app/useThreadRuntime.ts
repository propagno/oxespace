import { useCallback, useEffect, useRef } from 'react'
import { useThreadStore } from '../store/thread.store'
import { syncThreadChanges } from './threadChangeSync'

/** Start on confirmed navigation, so IPC overlaps the first render. Direct
 * opens and restored sessions use the same subscription via the effect. */
export function useThreadRuntime(opened: boolean): () => void {
  const stop = useRef<(() => void) | null>(null)
  const start = useCallback(() => {
    if (stop.current) return
    const stopSync = syncThreadChanges()
    const unsubscribeAccounts = window.oxe?.agentAccount?.onChanged(status => {
      void import('../store/account.store').then(({ useAccountStore }) => useAccountStore.getState().changed(status))
    })
    stop.current = () => { stopSync(); unsubscribeAccounts?.() }
    const store = useThreadStore.getState()
    void store.load()
    if (store.projects.length === 0) void store.loadProjects()
  }, [])
  useEffect(() => {
    if (opened) start()
  }, [opened, start])
  useEffect(() => () => { stop.current?.(); stop.current = null }, [])
  return start
}
