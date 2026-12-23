import type { DiscoveredPaneSession, PaneSessionDiscoveryInput } from './pane-session-resolver'

// The typed-command tracker is small and eager; terminal.service.ts takes it from here with the lazy discovery.
export { TerminalTypedCommandTracker } from './pane-command-line'

/**
 * OXE-505 · The in-loop session discovery (Claude, Codex and Antigravity readers) loads on first use, not with the main
 * entry. The app looks for sessions in a worker (OXE-548) and never loads it; without the worker, a pane started with an
 * agent waits for it, and a status read before it has arrived finds no discovered session yet.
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

/** Runs `start` after the discovery has loaded when `needed` (an agent pane without the worker), at once otherwise. */
export function afterPaneDiscovery<T>(needed: boolean, start: () => Promise<T>): Promise<T> {
  return needed && !paneDiscovery ? loadPaneDiscovery().catch(() => undefined).then(start) : start()
}

/** The in-loop discovery: what it finds once loaded; before that it starts loading and finds nothing. */
export function discoverPaneSessionInLoop(input: PaneSessionDiscoveryInput): DiscoveredPaneSession | null {
  if (!paneDiscovery) { void loadPaneDiscovery(); return null }
  return paneDiscovery.discoverPaneProviderSession(input)
}
