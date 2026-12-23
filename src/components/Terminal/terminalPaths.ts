import type { IDisposable, Terminal } from '@xterm/xterm'
import { attach } from './terminalPathsAttach'

/**
 * F33 · project paths in a terminal pane (Ctrl+click, Ctrl+Shift+click, right click → path menu). The terminal view is
 * itself in a lazy chunk (the workspace surface), off the renderer's entry, so the link provider, the menu and the
 * open-in client come with it statically. A lazy import here resolved after its view, or a test's environment, was
 * gone (OXE-575: EnvironmentTeardownError from the frozen oxe451/a2 test); now nothing of the attach outlives the view.
 */
export function attachTerminalPaths(terminal: Terminal, host: HTMLElement | null, workspaceId: string | undefined): IDisposable {
  if (!host || !workspaceId) return { dispose: () => undefined }
  return attach(terminal, host, workspaceId)
}
