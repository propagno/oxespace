import React from 'react'
import { AgentPasteHost } from './components/Review/AgentPasteHost'
import ReactDOM from 'react-dom/client'
// Obsidian Minimal typography, bundled so it loads offline: Inter (variable weight) for interface and display,
// IBM Plex Mono for code.
import '@fontsource-variable/inter'
import '@fontsource/ibm-plex-mono/400.css'
import '@fontsource/ibm-plex-mono/500.css'
import { App } from './App'
import { ShortcutGuideHost } from './components/Keyboard/ShortcutGuideHost'
import { TerminalFocusHost } from './components/Keyboard/TerminalFocusHost'
import { ReportProblemHost } from './components/Diagnostics/ReportProblemHost'
import { AboutHost } from './components/About/AboutHost'
import { ChannelsHost } from './components/Channels/ChannelsHost'
import { WhatsNewHost } from './components/Updates/whatsNew'
import { ApprovalsHost } from './components/Approvals/ApprovalsHost'
import { StartupInteractiveMark } from './lib/startupTiming'
import { ErrorBoundary } from './components/common/ErrorBoundary'
import { TooltipProvider } from './ui'
import { installRendererErrorReporting } from './lib/rendererErrorsBoot'
import { applyColorScheme, applyMode, applySurfaceStyle, resolveMode } from './design/mode'
import { initI18n } from './i18n'
import { installCloseGuard } from './lib/closeGuard'
import { startChunks } from './app/codeSidebar'
import { applyMotion, resolveMotion } from './design/motion'
import { useSettingsStore } from './store/settings.store'
// Layer order and the base reset load before every other stylesheet.
import './styles/reset.css'
import './styles.css'
// Workspace color (A8): [data-ws] maps to the --ws tokens.
import './design/workspace-color.css'

// Navigation through static module evaluation. The resource entries provide
// actual script fetch times separately. Never log URLs or the user's locale.
const entryAt = performance.now()
function startupMeasure(name: string, start: number, end = performance.now()): void {
  try { performance.measure('oxe:' + name, { start, end }) } catch { /* diagnostics are optional */ }
}

function duringStartup<T>(phase: 'i18n' | 'service-readiness' | 'view-chunks', run: () => Promise<T>): Promise<T> {
  const start = performance.now()
  return run().finally(() => startupMeasure(phase, start))
}

startupMeasure('navigation-to-entry', 0, entryAt)

// Crashes nothing caught reach the incident journal, as names and a stack hash only.
installRendererErrorReporting()
// Apply the saved light/dark, surface preset, color scheme and motion choices before the first paint, so the window never flashes.
// Zustand already hydrated these preferences synchronously from oxe-settings.
const { appearance, surfaceStyle, colorScheme, motion } = useSettingsStore.getState()
applyMode(resolveMode(appearance))
applySurfaceStyle(surfaceStyle)
applyColorScheme(colorScheme)
applyMotion(resolveMotion(motion))
// Lets the frameless title bar reserve room for macOS traffic lights.
document.documentElement.dataset.platform = /Mac/i.test(navigator.platform) ? 'darwin' : /Win/i.test(navigator.platform) ? 'win32' : 'linux'

// Before anything renders: main asks the window before it closes, and a window that never answers is closed anyway.
installCloseGuard()

/**
 * T87: main could not open the database; ask before anything renders, so the normal interface never mounts empty.
 * Only the first packaged page can load before the database opens. Its window
 * stays hidden until services are ready. Never treat a slow migration as success.
 * Keep the existing fallback for older bridges and ordinary windows.
 */
function startupFailure(): Promise<import('../shared/types/app').StartupFailure | null> {
  const app = window.oxe?.app
  const answer = app?.startupFailure?.() ?? Promise.resolve(null)
  if (app?.waitForStartup) return answer
  return Promise.race([
    answer.catch(() => null),
    new Promise<null>(resolve => { setTimeout(() => resolve(null), 1_500) })
  ])
}

/** The screen's own chunk failed to load: the reason still shows, as plain text. */
function plainFailure(failure: import('../shared/types/app').StartupFailure): void {
  const root = document.getElementById('root') as HTMLElement
  const box = document.createElement('main')
  box.setAttribute('role', 'alert')
  box.style.cssText = 'padding:48px 24px;font:14px system-ui;white-space:pre-wrap;-webkit-app-region:drag'
  box.textContent = `OXESpace could not open its data (${failure.code}).\n\n${failure.message}\n\nBackups: ${failure.backupsPath}`
  root.replaceChildren(box)
}

// The interface language loads before the first render, so no text flashes in the other language; with it, the start view's
// own chunks (OxeCode's sidebar, OXE-546), so the first frame never waits on them.
void Promise.all([
  duringStartup('i18n', () => initI18n().catch(error => console.error('[i18n] could not start the translator', error))),
  duringStartup('service-readiness', startupFailure),
  duringStartup('view-chunks', startChunks)
]).then(async ([, failure]) => {
  if (failure) {
    try {
      const { StartupFailureScreen } = await import('./components/Startup/StartupFailureScreen')
      ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(<StartupFailureScreen failure={failure} />)
    } catch { plainFailure(failure) }
    return
  }
  startupMeasure('entry-to-render', entryAt)
  ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
    <React.StrictMode>
      <TooltipProvider>
        {/* A crash anywhere above the views' own boundaries shows OXESpace's message, never a blank window. */}
        <ErrorBoundary id="root" page label="OXESpace"><App /></ErrorBoundary>
        {/* OXE-366: each global host has a boundary of its own. A crash in one draws nothing in its place and goes to
            the incident journal; the app and the other hosts stay on screen. */}
        <ErrorBoundary id="host" component="AgentPasteHost" fallback={null}><AgentPasteHost /></ErrorBoundary>
        <ErrorBoundary id="host" component="ShortcutGuideHost" fallback={null}><ShortcutGuideHost /></ErrorBoundary>
        <ErrorBoundary id="host" component="TerminalFocusHost" fallback={null}><TerminalFocusHost /></ErrorBoundary>
        <ErrorBoundary id="host" component="ReportProblemHost" fallback={null}><ReportProblemHost /></ErrorBoundary>
        <ErrorBoundary id="host" component="AboutHost" fallback={null}><AboutHost /></ErrorBoundary>
        <ErrorBoundary id="host" component="ChannelsHost" fallback={null}><ChannelsHost /></ErrorBoundary>
        <ErrorBoundary id="host" component="WhatsNewHost" fallback={null}><WhatsNewHost /></ErrorBoundary>
        {/* Approval requests from main, in the window instead of a native dialog (F18). Its window loads at idle. */}
        <ErrorBoundary id="approvals" component="ApprovalsHost" fallback={null}><ApprovalsHost /></ErrorBoundary>
        <StartupInteractiveMark />
      </TooltipProvider>
    </React.StrictMode>
  )
}).catch(error => console.error('[startup] the first screen could not load', error))
