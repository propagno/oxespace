import type { BrowserWindow, WebContentsView } from 'electron'
import type { DebuggerLease } from './debugger-broker'
import { previewOperations } from './preview-operations'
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
