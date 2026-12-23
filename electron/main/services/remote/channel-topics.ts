import { createHash } from 'node:crypto'
import {
  REMOTE_PROTOCOL_VERSION, REMOTE_TEXT_LIMITS,
  type RemoteChannel, type RemoteChannelEvent, type RemoteChannelEvents, type RemoteChannelSnapshot, type RemoteChannelsData
} from '../../../../shared/remote/protocol'
import type { Channel, ChannelEvent, ChannelTask, ChannelView } from '../../../../shared/types/channel'
import type { RemoteTopicFrame, RemoteTopicSource } from './connection'
import type { RemoteDesktop } from './desktop'
import { byteSize, FRAME_BUDGET, pageList } from './frames'
import { clean } from './text'

/**
 * Front C/D2 · Channels on the phone, read-only. `channels` is the list of every workspace's channels (whole list in
 * each event, `enabled: false` while the beta is off); `channel` is one channel's lines, a snapshot of the newest and
 * then what is appended, resumed by `ch.<seq>`. Only names, providers, states and redacted text leave: never a model,
 * account, member thread, root path or task text that was not posted in the channel. The connection already refused
 * a phone that did not list `channels.read`.
 */

type Emit = (frame: RemoteTopicFrame) => void
type Request = Parameters<RemoteTopicSource['open']>[0]

const NAME = 200
const PURPOSE = 500
const CURSOR = /^ch\.(\d{1,15})$/

const digest = (value: string): string => createHash('sha256').update(value).digest('base64url').slice(0, 22)
const running = (task: ChannelTask): boolean => task.state === 'running' || task.state === 'queued'

export function toRemoteChannel(channel: Channel, tasks: readonly ChannelTask[], lastSeq: number, updatedAt: number, roots: readonly string[]): RemoteChannel {
  const busy = new Set(tasks.filter(task => task.state === 'running').map(task => task.assigneeMemberId))
  return {
    id: channel.id, workspaceId: channel.workspaceId,
    name: clean(channel.name, roots, NAME).text || 'Channel', purpose: clean(channel.purpose, roots, PURPOSE).text,
    members: channel.members.map(member => ({ label: clean(member.label, roots, 40).text, provider: member.provider, lead: member.id === channel.leadMemberId, busy: busy.has(member.id) })),
    openTasks: tasks.filter(running).length, lastSeq, updatedAt
  }
}

export function toRemoteChannelEvent(event: ChannelEvent, roots: readonly string[]): RemoteChannelEvent {
  const text = clean(event.text, roots, REMOTE_TEXT_LIMITS.channelText)
  const author = event.author
  return {
    seq: event.seq, kind: event.kind,
    from: author.kind === 'person' ? 'person' : author.kind === 'member' ? 'member' : author.kind === 'agent' ? 'agent' : 'system',
    ...(author.kind === 'member' || author.kind === 'agent' ? { label: clean(author.label, roots, 60).text } : {}),
    text: text.text, ...(text.truncated ? { truncated: true } : {}),
    ...(event.code ? { code: event.code } : {}), createdAt: event.createdAt
  }
}

class Stream {
  private seq = 0
  constructor(private readonly emit: Emit) {}
  snapshot(pages: unknown[], cursor?: string): void {
    pages.forEach((data, index) => {
      const last = index === pages.length - 1
      this.emit({ kind: 'snapshot', seq: ++this.seq, schemaVersion: REMOTE_PROTOCOL_VERSION, data, ...(last && cursor ? { cursor } : {}), ...(pages.length > 1 ? { page: { index, last } } : {}) })
    })
  }
  events(datas: unknown[], cursor?: string): void {
    datas.forEach((data, index) => this.emit({ kind: 'event', seq: ++this.seq, schemaVersion: REMOTE_PROTOCOL_VERSION, data, ...(index === datas.length - 1 && cursor ? { cursor } : {}) }))
  }
}

function debounced(run: () => void, ms: number): { fire(): void; cancel(): void } {
  let timer: ReturnType<typeof setTimeout> | null = null, closed = false
  return {
    fire() { if (timer || closed) return; timer = setTimeout(() => { timer = null; if (!closed) run() }, ms); timer.unref?.() },
    cancel() { closed = true; if (timer) clearTimeout(timer); timer = null }
  }
}

/** Every event after `after`, oldest first, read in the service's pages. */
function since(view: (after: number) => ChannelView, after: number): ChannelEvent[] {
  const out: ChannelEvent[] = []
  let cursor = after
  for (let round = 0; round < 50; round += 1) {
    const page = view(cursor).events
    out.push(...page)
    if (page.length < 200) break
    cursor = page[page.length - 1].seq
  }
  return out
}

/** The channel list. Polled as a fallback; a channel change is heard at once. */
class ChannelsTopic implements RemoteTopicSource {
  constructor(private readonly desktop: RemoteDesktop, private readonly pollMs: number, private readonly debounceMs: number) {}

  private capture(): { cursor: string; data: RemoteChannelsData } {
    const host = this.desktop.channels?.() ?? null
    if (!host) return { cursor: 'chs.off', data: { enabled: false, channels: [] } }
    const roots = this.desktop.roots()
    const channels: RemoteChannel[] = []
    for (const workspace of this.desktop.workspaces()) {
      for (const channel of host.list(workspace.id)) {
        if (channel.archivedAt) continue
        const view = host.read(channel.id)
        const last = view.events[view.events.length - 1]
        channels.push(toRemoteChannel(channel, view.tasks, last?.seq ?? 0, last?.createdAt ?? channel.createdAt, roots))
      }
    }
    channels.sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id))
    return { cursor: `chs.${digest(JSON.stringify(channels))}`, data: { enabled: true, channels } }
  }

  open(request: Request, emit: Emit): { close(): void } | null {
    if (request.target !== undefined) return null
    const stream = new Stream(emit)
    // A phone that resumes with the list it already holds gets nothing until it changes; otherwise the whole list.
    let sentCursor: string | undefined = request.cursor
    let opened = false
    const push = (): void => {
      const state = this.capture()
      if (state.cursor === sentCursor) { opened = true; return }
      const pages = pageList(state.data.channels, chunk => ({ enabled: state.data.enabled, channels: chunk } satisfies RemoteChannelsData))
      if (!opened || pages.length > 1) stream.snapshot(pages, state.cursor)
      else stream.events(pages, state.cursor)
      opened = true
      sentCursor = state.cursor
    }
    push()
    const trigger = debounced(() => { try { push() } catch { /* the next change tries again */ } }, this.debounceMs)
    const timer = setInterval(() => trigger.fire(), this.pollMs * 5)
    timer.unref?.()
    const stop = this.desktop.channels?.()?.onChanged(() => trigger.fire())
    return { close() { trigger.cancel(); clearInterval(timer); stop?.() } }
  }
}

/** One channel's lines. Not found while the beta is off, for an unknown, archived or other channel id. */
class ChannelTopic implements RemoteTopicSource {
  constructor(private readonly desktop: RemoteDesktop, private readonly debounceMs: number) {}

  open(request: Request, emit: Emit): { close(): void } | null {
    const host = this.desktop.channels?.() ?? null
    const id = request.target
    if (!host || !id) return null
    let view: ChannelView
    try { view = host.read(id) } catch { return null }
    if (view.channel.archivedAt) return null
    const stream = new Stream(emit)
    const roots = () => this.desktop.roots()
    const resumed = request.cursor ? CURSOR.exec(request.cursor) : null
    const known = resumed ? Number(resumed[1]) : null
    let lastSeq = view.events[view.events.length - 1]?.seq ?? 0
    if (known !== null && known <= lastSeq) {
      const missed = since(after => host.read(id, after), known)
      const pages = pageList(missed.map(event => toRemoteChannelEvent(event, roots())), chunk => ({ events: chunk } satisfies RemoteChannelEvents))
      if (missed.length) stream.events(pages, `ch.${lastSeq}`)
    } else {
      const all = view.events.map(event => toRemoteChannelEvent(event, roots()))
      let shown = all.slice(-REMOTE_TEXT_LIMITS.channelPage)
      const header = { id: view.channel.id, name: clean(view.channel.name, roots(), NAME).text || 'Channel', purpose: clean(view.channel.purpose, roots(), PURPOSE).text }
      // One frame: the oldest lines go first until the snapshot fits.
      while (shown.length > 1 && byteSize({ channel: header, events: shown, hasMore: true }) > FRAME_BUDGET) shown = shown.slice(1)
      stream.snapshot([{ channel: header, events: shown, hasMore: shown.length < all.length || all.length >= 200 } satisfies RemoteChannelSnapshot], `ch.${lastSeq}`)
    }
    const push = (): void => {
      const fresh = since(after => host.read(id, after), lastSeq)
      if (!fresh.length) return
      lastSeq = fresh[fresh.length - 1].seq
      stream.events(pageList(fresh.map(event => toRemoteChannelEvent(event, roots())), chunk => ({ events: chunk } satisfies RemoteChannelEvents)), `ch.${lastSeq}`)
    }
    const trigger = debounced(() => { try { push() } catch { /* the next change tries again */ } }, this.debounceMs)
    const stop = host.onChanged(changed => { if (changed === id) trigger.fire() })
    return { close() { trigger.cancel(); stop() } }
  }
}

export function createChannelTopics(desktop: RemoteDesktop, pollMs: number, debounceMs: number): { channels: RemoteTopicSource; channel: RemoteTopicSource } {
  return { channels: new ChannelsTopic(desktop, pollMs, debounceMs), channel: new ChannelTopic(desktop, debounceMs) }
}
