/** Keep provider-generated context and attachment paths out of imported chat text.
 * This also runs when rendering older imports, whose events were saved verbatim. */
export function formatNativeUserText(text: string): string {
  return text
    .replace(/<oxespace-project-brief>[\s\S]*?<\/oxespace-project-brief>/gi, '')
    .replace(/<environment_context>([\s\S]*?)<\/environment_context>\s*/gi, (block, body: string) =>
      /<(?:current_date|cwd|shell|timezone|filesystem|workspace_roots|permission_profile)\b/i.test(body) ? '' : block)
    .replace(/<image\s+name=\[([^\]\r\n]{1,80})\]\s+path="[^"\r\n]{1,2048}">\s*<\/image>/gi, (_match, name: string) => `[${name} attached]`)
    .trim()
}

/**
 * Claude Code tells the model a background task ended with a `<task-notification>` it adds to the
 * conversation as a user message. It is the agent's own bookkeeping, not something the person wrote:
 * it is shown as a note and never names the conversation.
 */
export function taskNotification(text: string): { status: string; summary: string } | null {
  if (!/^\s*<task-notification>[\s\S]*<\/task-notification>\s*$/i.test(text)) return null
  const field = (name: string) => new RegExp(String.raw`<${name}>([\s\S]*?)</${name}>`, 'i').exec(text)?.[1]?.replace(/\s+/g, ' ').trim() ?? ''
  return { status: field('status') || 'finished', summary: field('summary') }
}

/** The provider's task status, as one of the interface's words (OXE-558): never the provider's raw English. */
export type TaskNoticeState = 'completed' | 'failed' | 'stopped' | 'finished'

export function taskNoticeState(status: string): TaskNoticeState {
  const value = status.trim().toLowerCase()
  if (['completed', 'complete', 'success', 'succeeded', 'done'].includes(value)) return 'completed'
  if (['failed', 'failure', 'error', 'errored'].includes(value)) return 'failed'
  if (['killed', 'stopped', 'cancelled', 'canceled', 'interrupted', 'aborted'].includes(value)) return 'stopped'
  return 'finished'
}

/** The provider's id of the task a `<task-notification>` is about, to name it by the task's own description. */
export function taskNotificationId(text: string): string | undefined {
  return /<task-id>\s*([^<\s]{1,200})\s*<\/task-id>/i.exec(text)?.[1]
}
