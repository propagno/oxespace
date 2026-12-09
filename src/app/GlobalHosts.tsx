import type { ReactElement } from 'react'
import { ErrorBoundary } from '../components/common/ErrorBoundary'
import { ShortcutGuideHost } from '../components/Keyboard/ShortcutGuideHost'
import { TerminalFocusHost } from '../components/Keyboard/TerminalFocusHost'
import { ReportProblemHost } from '../components/Diagnostics/ReportProblemHost'
import { AboutHost } from '../components/About/AboutHost'
import { ChannelsHost } from '../components/Channels/ChannelsHost'
import { WhatsNewHost } from '../components/Updates/whatsNew'
import { ApprovalsHost } from '../components/Approvals/ApprovalsHost'

/**
 * Global on-demand dialog and shortcut hosts mounted alongside App.
 * Each renders null until triggered by a user action, shortcut, event, or IPC message,
 * so loading them in one lazy chunk keeps the renderer entry lean with zero layout shift.
 */
export function GlobalHosts(): ReactElement {
  return (
    <>
      {/* OXE-366: each global host has a boundary of its own. A crash in one draws nothing in its place and goes to
          the incident journal; the app and the other hosts stay on screen. */}
      <ErrorBoundary id="host" component="ShortcutGuideHost" fallback={null}><ShortcutGuideHost /></ErrorBoundary>
      <ErrorBoundary id="host" component="TerminalFocusHost" fallback={null}><TerminalFocusHost /></ErrorBoundary>
      <ErrorBoundary id="host" component="ReportProblemHost" fallback={null}><ReportProblemHost /></ErrorBoundary>
      <ErrorBoundary id="host" component="AboutHost" fallback={null}><AboutHost /></ErrorBoundary>
      <ErrorBoundary id="host" component="ChannelsHost" fallback={null}><ChannelsHost /></ErrorBoundary>
      <ErrorBoundary id="host" component="WhatsNewHost" fallback={null}><WhatsNewHost /></ErrorBoundary>
      {/* Approval requests from main, in the window instead of a native dialog (F18). Its window loads at idle. */}
      <ErrorBoundary id="approvals" component="ApprovalsHost" fallback={null}><ApprovalsHost /></ErrorBoundary>
    </>
  )
}
