import { choosePasteTarget } from './agentPastePicker'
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

// Pin the PTY incarnation before the user chooses. Never start a spare shell,
// switch to a different pane on focus change, or submit Enter.
export async function pasteIntoAgentTerminal(workspaceId: string, prompt: string): Promise<{ ok: boolean; message: string }> {
  const unavailable = () => ({ ok: false, message: i18n.t('agentPaste.changed', { ns: 'code' }) })
  try {
    const text = prompt.replace(/\r\n?/g, '\n')
    if (!text.trim() || text.length > 65536 || /[\p{Cc}]/u.test(text.replace(/[\t\n]/g, ''))) return unavailable()
    const panes = () => useWorkspaceStore.getState().workspaces.find(ws => ws.id === workspaceId)?.panes
      .filter(pane => pane.type === 'terminal' && pane.workspaceId === workspaceId) ?? []
    const candidates = panes()
    if (!candidates.length) return { ok: false, message: i18n.t('agentPaste.noTerminal', { ns: 'code' }) }
    const targets = (await Promise.all(candidates.map(async (pane, index) => {
      const status = await window.oxe.terminal.status(pane.id)
      if (!status.running || !status.sessionId) return null
      return { paneId: pane.id, sessionId: status.sessionId,
        label: [index + 1, pane.displayName || pane.agentName || 'Terminal', pane.rootPath].filter(Boolean).join(' · ') }
    }))).filter(target => target !== null)
    if (!targets.length) return unavailable()
    const id = candidates.length === 1 ? targets[0].paneId
      : await choosePasteTarget(text, targets.map(({ paneId, label }) => ({ paneId, label })))
    if (!id) return { ok: false, message: i18n.t('agentPaste.cancelled', { ns: 'code' }) }
    const target = targets.find(item => item.paneId === id)
    if (!target || !panes().some(pane => pane.id === id)) return unavailable()
    await window.oxe.terminal.write({ paneId: id, data: asBracketedPaste(text),
      pasteTarget: { workspaceId, sessionId: target.sessionId } })
    return { ok: true, message: i18n.t('agentPaste.pasted', { ns: 'code' }) }
  } catch { return unavailable() }
}
