import type { ChannelMember, ChannelTask } from '../../../../shared/types/channel'

/**
 * C2 · Who gets a message, decided without a model and in this order:
 *  1. @everyone or @todos anywhere, including alongside individual names;
 *  2. all named members in order of first mention;
 *  3. the only open task's member;
 *  4. the only member;
 *  5. with a lead, one call to the lead's model picks (channel-router-model.ts; the lead itself when that fails).
 * With no lead (and none of the above), the message waits for the person to pick one: `channelLeadRequired`.
 * The router only picks members; it never answers.
 */
export type ChannelRoute =
  | { kind: 'members'; memberIds: string[]; reason: 'mention' | 'everyone' | 'typed' | 'open-task' | 'single-member' | 'lead' | 'router' }
  /** No rule decided: ask the router (the lead's model). */
  | { kind: 'router'; leadMemberId: string }
  | { kind: 'none'; code: 'channelLeadRequired' | 'noMembers' }

const LEADING = /^\s*((?:@[A-Za-z0-9][A-Za-z0-9_.-]{0,31}[\s,:]*)+)/
const MENTION = /@([A-Za-z0-9][A-Za-z0-9_.-]{0,31})/g

export function isBroadcastLabel(label: string): boolean {
  return /^(everyone|todos)$/i.test(label)
}

const byLabel = (members: readonly ChannelMember[]) => new Map(members.map(entry => [entry.label.toLowerCase(), entry]))

/** The members a text starts with, in order, without repeats; `everyone` true for a leading @everyone. Unknown names are returned apart. */
export function leadingMentions(text: string, members: readonly ChannelMember[]): { ids: string[]; everyone: boolean; unknown: string[] } {
  const head = LEADING.exec(text)?.[1] ?? ''
  const labels = byLabel(members)
  const ids: string[] = [], unknown: string[] = []
  let everyone = false
  for (const match of head.matchAll(MENTION)) {
    const name = match[1].replace(/[.:,-]+$/, '').toLowerCase()
    if (isBroadcastLabel(name)) { everyone = true; continue }
    const found = labels.get(name)
    if (found) { if (!ids.includes(found.id)) ids.push(found.id) } else unknown.push(match[1])
  }
  return { ids, everyone, unknown }
}

/** @Names typed anywhere: at each @, the longest member name that fits and ends at a word boundary. */
export function typedMentions(text: string, members: readonly ChannelMember[]): string[] {
  const sorted = [...members].sort((a, b) => b.label.length - a.label.length)
  const ids: string[] = []
  for (let at = text.indexOf('@'); at >= 0; at = text.indexOf('@', at + 1)) {
    if (at > 0 && /[\p{L}\p{N}_]/u.test(text[at - 1])) continue // an e-mail address, not a mention
    const rest = text.slice(at + 1, at + 35).toLowerCase()
    const found = sorted.find(entry => rest.startsWith(entry.label.toLowerCase()) && !/^(?:[\p{L}\p{N}_-]|\.[\p{L}\p{N}_])/u.test(rest.slice(entry.label.length)))
    if (found && !ids.includes(found.id)) ids.push(found.id)
  }
  return ids
}

export function routeMessage(text: string, members: readonly ChannelMember[], openTasks: readonly ChannelTask[], leadMemberId: string | null): ChannelRoute {
  if (!members.length) return { kind: 'none', code: 'noMembers' }
  if (/(?:^|[^\p{L}\p{N}_])@(?:everyone|todos)(?![\p{L}\p{N}_-]|\.[\p{L}\p{N}_])/iu.test(text)) {
    return { kind: 'members', memberIds: members.map(entry => entry.id), reason: 'everyone' }
  }
  const leading = leadingMentions(text, members)
  const typed = typedMentions(text, members)
  if (leading.ids.length) return { kind: 'members', memberIds: [...new Set([...leading.ids, ...typed])], reason: 'mention' }
  if (typed.length) return { kind: 'members', memberIds: typed, reason: 'typed' }
  const open = [...new Set(openTasks.filter(entry => entry.state === 'queued' || entry.state === 'running').map(entry => entry.assigneeMemberId))]
  if (open.length === 1 && members.some(entry => entry.id === open[0])) return { kind: 'members', memberIds: open, reason: 'open-task' }
  if (members.length === 1) return { kind: 'members', memberIds: [members[0].id], reason: 'single-member' }
  if (leadMemberId && members.some(entry => entry.id === leadMemberId)) return { kind: 'router', leadMemberId }
  return { kind: 'none', code: 'channelLeadRequired' }
}
