import { useLayoutEffect, useRef, useState, type ReactElement, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { create } from 'zustand'
import { useOxeQueryStore } from './oxequery.store'

// The sidebar and the workbench are siblings. Keep the mount stable across
// tab changes so an expanded schema, search and scroll position survive.
const useDock = create<{ host: HTMLDivElement | null }>(() => ({ host: null }))
export function setQueryDock(host: HTMLDivElement | null): void { useDock.setState({ host }) }

export function QueryExplorer({ connectionId, children }: { connectionId: string; children: ReactNode }): ReactElement {
  const host = useDock(state => state.host)
  const active = useOxeQueryStore(state => state.activeTab === 'connection:' + connectionId)
  const fallback = useRef<HTMLDivElement>(null)
  const [mount] = useState(() => {
    const element = document.createElement('div')
    element.className = 'oq-explorer'
    return element
  })
  useLayoutEffect(() => {
    const parent = host && active ? host : fallback.current
    parent?.appendChild(mount)
    return () => mount.remove()
  }, [active, host, mount])
  return <><div className="oq-explorer-inline" ref={fallback} />{createPortal(children, mount)}</>
}
