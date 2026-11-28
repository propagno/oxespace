import { ipcMain } from 'electron'
import type { SizeLeases } from '../services/terminal/size-lease'
import { IPC_CHANNELS } from '../../../shared/types/ipc'
import {
  parseTerminalAckInput,
  parseTerminalAttachInput,
  parseTerminalDetachInput,
  parseTerminalResizeInput,
  parseTerminalRestartInput,
  parseTerminalStartInput,
  parseTerminalStopInput,
  parseTerminalWriteInput
} from './validation'
import { traceInput } from '../services/terminal/input-trace'
import type { TerminalAttachResult, TerminalDetachResult, TerminalPaneBranch, TerminalQuitBehavior, TerminalStatusResult } from '../../../shared/types/ipc'

export interface TerminalIpcController {
  start(input: ReturnType<typeof parseTerminalStartInput>): Promise<void> | void
  write(input: ReturnType<typeof parseTerminalWriteInput>): Promise<void> | void
  resize(input: ReturnType<typeof parseTerminalResizeInput>): Promise<void> | void
  stop(input: ReturnType<typeof parseTerminalStopInput>): Promise<void> | void
  restart(input: ReturnType<typeof parseTerminalStopInput>): Promise<void> | void
  attach(input: ReturnType<typeof parseTerminalAttachInput>): TerminalAttachResult
  detach(input: ReturnType<typeof parseTerminalDetachInput>): TerminalDetachResult | undefined | void
  ack?(paneId: string, chars: number): void
  status(paneId: string): TerminalStatusResult
  hasSession?(paneId: string): boolean
  /** A18 (T73) · The pane's branch for its header; the window only (mcp-coverage: excluded). */
  branch?(paneId: string): Promise<TerminalPaneBranch | null> | TerminalPaneBranch | null
  /** 1.5.0 · The size a phone holds for the pane, and the person taking it back; the window only (mcp-coverage: excluded). */
  sizes?: Pick<SizeLeases, 'takeBack' | 'get'>
  resumeBypass?(): boolean
  setResumeBypass?(enabled: boolean): boolean
  agentsFullAccess?(): boolean
  setAgentsFullAccess?(enabled: boolean): boolean
  quitBehavior?(): TerminalQuitBehavior
  setQuitBehavior?(mode: TerminalQuitBehavior): TerminalQuitBehavior
}

export function registerTerminalIpc(controller: TerminalIpcController = createPendingTerminalController()): void {
  ipcMain.handle(IPC_CHANNELS.terminal.start, (_event, input: unknown) => controller.start(parseTerminalStartInput(input)))
  ipcMain.handle(IPC_CHANNELS.terminal.write, (_event, input: unknown) => { const parsed = parseTerminalWriteInput(input); traceInput({ k: 'm-write', pane: parsed.paneId, d: parsed.data.slice(0, 16) }); return controller.write(parsed) })
  ipcMain.handle(IPC_CHANNELS.terminal.resize, (_event, input: unknown) => { const parsed = parseTerminalResizeInput(input); traceInput({ k: 'm-resize', pane: parsed.paneId, cols: parsed.cols, rows: parsed.rows }); return controller.resize(parsed) })
  ipcMain.handle(IPC_CHANNELS.terminal.stop, (_event, input: unknown) => controller.stop(parseTerminalStopInput(input)))
  ipcMain.handle(IPC_CHANNELS.terminal.restart, (_event, input: unknown) => controller.restart(parseTerminalRestartInput(input)))
  // attach must stay synchronous inside the handler: it flushes, snapshots and
  // flips the attached flag in one tick so no output is duplicated or lost.
  ipcMain.handle(IPC_CHANNELS.terminal.attach, (_event, input: unknown) => { const parsed = parseTerminalAttachInput(input); const result = controller.attach(parsed); traceInput({ k: 'm-attach', pane: parsed.paneId, since: parsed.sinceSeq ?? null, running: result.running, replay: result.replay.length, truncated: result.truncated }); return result })
  ipcMain.handle(IPC_CHANNELS.terminal.detach, (_event, input: unknown) => { const parsed = parseTerminalDetachInput(input); traceInput({ k: 'm-detach', pane: parsed.paneId, parked: parsed.parked === true }); return controller.detach(parsed) })
  ipcMain.handle(IPC_CHANNELS.terminal.ack, (_event, paneId: unknown, chars: unknown) => {
    const parsed = parseTerminalAckInput(paneId, chars)
    controller.ack?.(parsed.paneId, parsed.chars)
  })
  ipcMain.handle(IPC_CHANNELS.terminal.branch, (_event, paneId: unknown) => controller.branch?.(String(paneId ?? '')) ?? null)
  // Reads a pane's phone size hold; with takeBack, the person ends it first (the phone is refused until it reopens the terminal).
  ipcMain.handle(IPC_CHANNELS.terminal.sizeLease, (_event, paneId: unknown, takeBack?: unknown) => { const id = String(paneId ?? ''); if (takeBack === true) controller.sizes?.takeBack(id); return controller.sizes?.get(id) ?? null })
  ipcMain.handle(IPC_CHANNELS.terminal.status, (_event, paneId: unknown) => controller.status(String(paneId ?? '')))
  // T54 · Only the window changes it; no agent hook or MCP tool reaches these (mcp-coverage: forbidden).
  ipcMain.handle(IPC_CHANNELS.terminal.resumeBypass, () => controller.resumeBypass?.() ?? false)
  ipcMain.handle(IPC_CHANNELS.terminal.setResumeBypass, (_event, enabled: unknown) => {
    if (typeof enabled !== 'boolean') throw new Error('Invalid resume setting')
    return controller.setResumeBypass?.(enabled) ?? false
  })
  // Only the window changes it, like the setting above (mcp-coverage: forbidden).
  ipcMain.handle(IPC_CHANNELS.terminal.agentsFullAccess, () => controller.agentsFullAccess?.() ?? false)
  ipcMain.handle(IPC_CHANNELS.terminal.setAgentsFullAccess, (_event, enabled: unknown) => {
    if (typeof enabled !== 'boolean') throw new Error('Invalid agent access setting')
    return controller.setAgentsFullAccess?.(enabled) ?? false
  })
  ipcMain.handle(IPC_CHANNELS.terminal.quitBehavior, () => controller.quitBehavior?.() ?? 'kill')
  ipcMain.handle(IPC_CHANNELS.terminal.setQuitBehavior, (_event, mode: unknown) => {
    if (mode !== 'detach' && mode !== 'kill') throw new Error('Invalid terminal quit behavior')
    return controller.setQuitBehavior?.(mode) ?? 'kill'
  })
}

export function createPendingTerminalController(): TerminalIpcController {
  const pending = (): never => {
    throw new Error('TerminalManager is not implemented yet; execute T6 before starting terminals')
  }

  return {
    start: pending,
    write: pending,
    resize: pending,
    stop: pending,
    restart: pending,
    attach: pending,
    detach: pending,
    status: pending
  }
}
