import { agentModeEnabled } from './agentMode'
import type { AppView } from '../keyboard/keybindings'
import { useNavigationPrefs } from '../store/navigation-prefs.store'

const START_VIEW = 'oxe.start-view'

/**
 * OxeChat ('thread') is the cold-start home screen and fallback for removed
 * views ('post', 'pods', 'agora', 'agents'), while valid top-level views
 * ('code' | 'thread' | 'data' | 'agent' when enabled) are respected.
 */
export function initialAppView(remembered: string | null): AppView {
  if (remembered === 'code' || remembered === 'thread' || remembered === 'data' || (remembered === 'agent' && agentModeEnabled)) return remembered
  return 'thread'
}

export function hasRememberedAppView(): boolean {
  try {
    const remembered = localStorage.getItem(START_VIEW)
    return remembered === 'code' || remembered === 'thread' || remembered === 'data' || (remembered === 'agent' && agentModeEnabled)
  } catch {
    return false
  }
}

/**
 * Resolves the initial AppView at window boot. Until first-run has an agent
 * ready or is dismissed (with no remembered view yet), OXESpace opens on
 * first-run ('code'); afterwards it delegates to initialAppView.
 */
export function startAppView(): AppView {
  let remembered: string | null
  try { remembered = localStorage.getItem(START_VIEW) } catch { remembered = null }
  if (remembered === 'code' || remembered === 'thread' || remembered === 'data' || (remembered === 'agent' && agentModeEnabled)) return remembered
  const { firstRun } = useNavigationPrefs.getState()
  const firstRunReady = firstRun.dismissed || (['agents', 'account', 'folder'] as const).every(step => firstRun.done.includes(step))
  if (!firstRunReady && remembered === null) return 'code'
  return initialAppView(remembered)
}

export function rememberAppView(view: AppView): void {
  try { localStorage.setItem(START_VIEW, view) } catch { /* storage unavailable */ }
}
