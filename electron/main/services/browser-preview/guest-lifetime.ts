import type { BrowserWindow, WebContentsView } from 'electron'
import type { DebuggerLease } from './debugger-broker'
import { previewOperations } from './preview-operations'
import { parkDocument } from './background-access'
import type { LoginWatch } from './session-login'

export interface BrowserTab {
  loginWatch?: LoginWatch
  window: BrowserWindow
  view: WebContentsView
  ownerKey: string
  workspaceId: string
  threadId?: string
  tabId: string
  allowExternal: boolean
  agentAccess: boolean
  /** With agent access on, the agent is told to check this page after edits. */
  autoVerify: boolean
  visible: boolean
  /** Hidden by a workspace switch, never by a dialog. */
  backgroundActive?: boolean
  requestedUrl?: string
  sequence?: number
  lease: string
  defaultUserAgent?: string
  emulationLease?: DebuggerLease
}

export function isWindowPresented(window: BrowserWindow): boolean {
  return !window.isDestroyed?.() && !window.isMinimized?.() && window.isVisible?.() !== false
}

/** A visible view can stay mounted when Windows minimizes or hides its parent. */
export function isPresented(tab: BrowserTab): boolean {
  return tab.visible && isWindowPresented(tab.window)
}

export function watchPresentation(window: BrowserWindow, tabs: ReadonlyMap<string, BrowserTab>): void {
  const invalidate = () => {
    for (const tab of tabs.values()) {
      if (tab.window === window) previewOperations.invalidate(tab.view.webContents)
    }
  }
  window.on?.('minimize', invalidate)
  window.on?.('hide', invalidate)
  window.on?.('restore', invalidate)
  window.on?.('show', invalidate)
}

/** Remove the tab from the service first so late events cannot resurrect it. */
export function disposeGuest(tab: BrowserTab, windowClosed: boolean): void {
  tab.loginWatch?.navigation()
  const guest = tab.view.webContents
  tab.visible = false
  tab.backgroundActive = false
  previewOperations.invalidate(guest, true)
  const lease = tab.emulationLease
  tab.emulationLease = undefined
  try {
    lease?.release()
    if (!windowClosed) tab.window.contentView.removeChildView(tab.view)
  } finally {
    if (!guest.isDestroyed()) guest.close()
  }
}

/** A renderer unmount releases a lease. An explicit tab close has no lease
 * and always disposes the guest, even when it was already parked. */
export class ParkedTabs {
  // Background observation is bounded independently from the ordinary MRU.
  // A passive preview must not evict an agent's live document.
  private readonly observed = new Set<string>()
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()

  constructor(
    private readonly tabs: ReadonlyMap<string, BrowserTab>,
    private readonly close: (tab: BrowserTab) => void,
    private readonly endSession: (owner: string) => void
  ) {}

  has(key: string): boolean {
    return this.timers.has(key)
  }

  cancel(key: string): void {
    clearTimeout(this.timers.get(key))
    this.timers.delete(key)
    this.observed.delete(key)
  }

  release(key: string, tab: BrowserTab, lease?: string, observe = false): boolean {
    if (lease && (lease !== tab.lease || this.has(key))) return true
    this.cancel(key)
    if (!lease || !tab.threadId || tab.window.isDestroyed() || tab.view.webContents.isDestroyed()) return false
    tab.visible = false
    tab.backgroundActive = observe && tab.agentAccess
    if (tab.backgroundActive) this.observed.add(key)
    else {
      tab.agentAccess = false
      tab.loginWatch?.enable(false)
    }
    tab.view.setVisible(false)
    parkDocument(tab)
    if (![...this.tabs.values()].some(other => other.ownerKey === tab.ownerKey && other.agentAccess)) {
      this.endSession(tab.ownerKey)
    }

    const timer = setTimeout(() => {
      if (this.timers.get(key) !== timer) return
      this.cancel(key)
      if (this.tabs.get(key) === tab && lease === tab.lease) this.close(tab)
    }, (tab.backgroundActive ? 15 : 10) * 60_000)
    this.timers.set(key, timer)
    const queue = [...this.timers.keys()].filter(id => this.observed.has(id) === tab.backgroundActive)
    if (queue.length > (tab.backgroundActive ? 5 : 4)) {
      const victim = this.tabs.get(queue[0])
      if (victim) this.close(victim)
    }
    return true
  }
}
