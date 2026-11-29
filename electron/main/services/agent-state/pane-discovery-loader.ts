/**
 * OXE-505 · The on-disk session discovery (Claude, Codex and Antigravity readers) loads on first use, not with the main
 * entry: a pane started with an agent waits for it; a status read before it has arrived finds no discovered session yet.
 */
let paneDiscovery: typeof import('./pane-session-resolver') | null = null
let paneDiscoveryLoading: Promise<unknown> | null = null

export function loadPaneDiscovery(): Promise<unknown> {
  return paneDiscoveryLoading ??= import('./pane-session-resolver').then(m => { paneDiscovery = m }, () => { paneDiscoveryLoading = null })
}

/** The discovery module once loaded, or null while it has not arrived. */
export function loadedPaneDiscovery(): typeof import('./pane-session-resolver') | null {
  return paneDiscovery
}
