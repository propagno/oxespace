import { evaluateEditedShellCommand, type EditedCommandRisk } from '../../../shared/shellCommandRisk'
import { getActiveThreadShellSlot, threadShellPane } from '../../lib/threadShell'
import { useTerminalStore } from '../../store/terminal.store'
import { useThreadWorkbenchStore } from '../../store/thread-workbench.store'
import { useUIStore } from '../../store/ui.store'
import { useWorkspaceStore } from '../../store/workspace.store'
import { normalizePathForMatch } from '../Terminal/terminalToChat'

/**
 * OXE-539 · "Run in terminal" on a shell code block of an answer. Nothing is written to a terminal before the person
 * confirms, in CodeBlockRunConfirm, the exact command, its risk and where it goes. The risk is the one the approval
 * cards of agent commands use (shared/shellCommandRisk), so the same command reads the same everywhere.
 */
export interface CodeBlockRunRequest {
  threadId: string
  /** The conversation's workspace, where its own terminals live. */
  workspaceId: string
  /** The folder the conversation works in: the OxeCode workspace of the same folder holds the active terminal. */
  workingRoot: string
  command: string
}

export type CodeBlockRunTarget = { kind: 'code'; paneId: string; workspaceId: string; workspaceName: string; paneName: string | null; paneNumber: number } | { kind: 'thread'; paneId: string; workspaceId: string; slot: number }

/** The risk of the command, as an approval card would read it. A critical one waits; one that steers agents is only pasted. */
export function codeBlockRisk(command: string): EditedCommandRisk { return evaluateEditedShellCommand(command) }

/**
 * The active terminal of the OxeCode workspace that works in the conversation's folder: its active pane when that is a
 * terminal, else a running terminal, else its first terminal; null when that workspace has none.
 */
export function oxeCodeTerminal(workingRoot: string): Extract<CodeBlockRunTarget, { kind: 'code' }> | null {
  const folder = normalizePathForMatch(workingRoot)
  if (!folder) return null
  const workspace = useWorkspaceStore.getState().workspaces.find(item => normalizePathForMatch(item.rootPath) === folder)
  if (!workspace) return null
  const terminals = workspace.panes.filter(pane => pane.type === 'terminal')
  const active = useUIStore.getState().activePaneId
  const status = useTerminalStore.getState().getStatus
  const pane = terminals.find(item => item.id === active) ?? terminals.find(item => status(item.id).status === 'running') ?? terminals[0]
  return pane ? { kind: 'code', paneId: pane.id, workspaceId: workspace.id, workspaceName: workspace.name, paneName: pane.displayName, paneNumber: terminals.indexOf(pane) + 1 } : null
}

/** The conversation's own terminal (its active shell slot in the side panel), which starts when needed. */
export function threadTerminal(request: Pick<CodeBlockRunRequest, 'threadId' | 'workspaceId'>): Extract<CodeBlockRunTarget, { kind: 'thread' }> {
  const slot = getActiveThreadShellSlot(request.threadId)
  return { kind: 'thread', paneId: threadShellPane(request.threadId, slot), workspaceId: request.workspaceId, slot }
}

/**
 * Writes the confirmed command to the chosen terminal, once: with the Enter that runs it, or without it (paste), so the
 * person presses Enter there. Lines are sent as a terminal receives typed lines.
 */
export async function sendCodeBlock(threadId: string, target: CodeBlockRunTarget, command: string, run: boolean): Promise<void> {
  const text = command.trim().replace(/\r?\n/g, '\r')
  if (!text) return
  const status = useTerminalStore.getState().getStatus(target.paneId).status
  if (status !== 'running' && status !== 'starting') await window.oxe.terminal.start({ paneId: target.paneId, workspaceId: target.workspaceId })
  await window.oxe.terminal.write({ paneId: target.paneId, data: run ? `${text}\r` : text })
  // The terminal that received it comes forward: the conversation's in its side panel, OxeCode's as the active pane.
  if (target.kind === 'thread') { useTerminalStore.getState().setStatus(target.paneId, 'running'); useThreadWorkbenchStore.getState().setView(threadId, { panel: 'terminal' }) }
  else useUIStore.getState().setActivePane(target.paneId)
}
