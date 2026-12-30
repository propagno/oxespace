import { choosePasteTarget, type PasteSource } from './agentPastePicker'
import { useWorkspaceStore } from '../store/workspace.store'
import { i18n } from '../i18n'

/**
 * Wrap multi-line text in bracketed-paste markers so agent CLIs (Claude Code,
 * Codex, PSReadLine) receive it as one pasted block instead of submitting each
 * line. The user reviews it in the prompt and presses Enter to send.
 */
export function asBracketedPaste(text: string): string {
  return `\u001b[200~${text}\u001b[201~`
}

export type TerminalPasteResult = {
  ok: boolean
  message: string
  outcome?: 'cancelled' | 'uncertain' | 'pasted' | 'unavailable'
}

// Pin the PTY incarnation before the user chooses. Never start a spare shell,
// switch to a different pane on focus change, or submit Enter.
export async function pasteIntoAgentTerminal(workspaceId: string, prompt: string, stillCurrent?: () => boolean, source: PasteSource = 'reviewSource'): Promise<TerminalPasteResult> {
  const unavailable = (): TerminalPasteResult => ({ ok: false, outcome: 'unavailable', message: i18n.t('agentPaste.changed', { ns: 'code' }) })
  try {
    const text = prompt.replace(/\r\n?/g, '\n')
    if (!text.trim() || text.length > 65536 || /[\p{Cc}]/u.test(text.replace(/[\t\n]/g, ''))) return unavailable()
    const workspace = () => useWorkspaceStore.getState().workspaces.find(ws => ws.id === workspaceId)
    const panes = () => workspace()?.panes
      .filter(pane => pane.type === 'terminal' && pane.workspaceId === workspaceId) ?? []
    const candidates = panes()
    const project = workspace()
    const active = useWorkspaceStore.getState().activeWorkspaceId
    const identity = (pane: typeof candidates[number]) => JSON.stringify([pane.agentProfileId, pane.agentName, pane.displayName, pane.rootPath])
    if (new Set(candidates.map(item => item.id)).size !== candidates.length) return unavailable()
    if (!candidates.length) return { ok: false, outcome: 'unavailable', message: i18n.t('agentPaste.noTerminal', { ns: 'code' }) }
    const targets = (await Promise.all(candidates.map(async pane => {
      const signature = identity(pane)
      const status = await window.oxe.terminal.status(pane.id)
      if (!status.running || !status.sessionId) return null
      return { paneId: pane.id, sessionId: status.sessionId, signature,
        label: [project?.name, pane.displayName || pane.agentName || 'Terminal'].filter(Boolean).join(' · '),
        path: pane.rootPath || project?.rootPath || undefined }
    }))).filter(target => target !== null)
    if (!targets.length || (stillCurrent && !stillCurrent())) return unavailable()
    const id = await choosePasteTarget(text, targets.map(({ paneId, label, path }) => ({ paneId, label, path })), source)
    if (!id) return { ok: false, outcome: 'cancelled', message: i18n.t('agentPaste.cancelled', { ns: 'code' }) }
    const target = targets.find(item => item.paneId === id)
    if (!target) return unavailable()
    const status = await window.oxe.terminal.status(id)
    const current = panes().find(pane => pane.id === id)
    if (!current || identity(current) !== target.signature || workspace()?.rootPath !== project?.rootPath ||
      active !== useWorkspaceStore.getState().activeWorkspaceId || !status.running || status.sessionId !== target.sessionId ||
      (stillCurrent && !stillCurrent())) return unavailable()
    try {
      await window.oxe.terminal.write({ paneId: id, data: asBracketedPaste(text),
        pasteTarget: { workspaceId, sessionId: target.sessionId } })
    } catch {
      // A lost write acknowledgement cannot prove that the terminal is empty.
      return { ok: false, outcome: 'uncertain', message: i18n.t('agentPaste.uncertain', { ns: 'code' }) }
    }
    return { ok: true, outcome: 'pasted', message: i18n.t('agentPaste.pasted', { ns: 'code' }) }
  } catch { return unavailable() }
}
