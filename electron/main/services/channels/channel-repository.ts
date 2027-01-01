import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import type { AppDatabase } from '../../db'
import { CHANNEL_LIMITS, CHANNEL_MEMBER_LABEL, type Channel, type ChannelAccessMode, type ChannelAuthor, type ChannelCreateInput, type ChannelEvent, type ChannelEventKind, type ChannelMember, type ChannelMemberInput, type ChannelNoteCode, type ChannelTask, type ChannelTaskState } from '../../../../shared/types/channel'
import type { ThreadAttachment, ThreadProvider } from '../../../../shared/types/thread'
import { isBroadcastLabel } from './channel-router'

const PROVIDERS: readonly ThreadProvider[] = ['claude', 'codex', 'antigravity']
const ACCESS_MODES: readonly ChannelAccessMode[] = ['read-only', 'ask', 'full']

interface ChannelRow { id: string; workspace_id: string; project_id: string; root_path: string; name: string; purpose: string; access_mode?: ChannelAccessMode | null; lead_member_id: string | null; delegation_project: string | null; created_at: number; archived_at: number | null }
interface MemberRow { id: string; channel_id: string; label: string; provider: ThreadProvider; model: string | null; agent_id?: string | null; agent_slug?: string | null; access_mode?: ChannelAccessMode | null; thread_id: string | null; last_seen_seq: number; created_at: number }
interface EventRow { seq: number; channel_id: string; kind: ChannelEventKind; author_json: string; payload_json: string; created_at: number }
interface TaskRow { id: string; channel_id: string; root_request_seq: number; assignee_member_id: string; parent_task_id: string | null; kind: 'work' | 'reply'; result_posted: number; text: string; author_json: string; state: ChannelTaskState; revision: number; created_at: number; updated_at: number }

export interface EventPayload { text: string; attachments?: ThreadAttachment[]; taskId?: string; memberId?: string; code?: ChannelNoteCode }

const clean = (value: unknown, max: number, field: string): string => {
  if (typeof value !== 'string') throw new Error(`${field} must be text`)
  const text = value.trim()
  if (!text) throw new Error(`${field} is empty`)
  if (text.length > max) throw new Error(`${field} is longer than ${max} characters`)
  return text
}

/** The text of a message or a result: kept as written, bounded. */
export function channelText(value: unknown): string { return clean(value, CHANNEL_LIMITS.maxText, 'Text') }

function access(value: unknown): ChannelAccessMode {
  if (value === undefined) return 'read-only'
  if (!ACCESS_MODES.includes(value as ChannelAccessMode)) throw new Error('Unknown access mode')
  return value as ChannelAccessMode
}

/** Channel permissions are a ceiling, including after a downgrade. */
export function memberAccess(channel: Channel, member: ChannelMember): ChannelAccessMode {
  const ceiling = access(channel.accessMode)
  const requested = member.accessMode === undefined ? ceiling : access(member.accessMode)
  return ACCESS_MODES[Math.min(ACCESS_MODES.indexOf(ceiling), ACCESS_MODES.indexOf(requested))]
}

function member(row: MemberRow): ChannelMember {
  return {
    id: row.id, channelId: row.channel_id, label: row.label, provider: row.provider,
    ...(row.model ? { model: row.model } : {}),
    ...(row.agent_id ? { agentId: row.agent_id } : {}),
    ...(row.agent_slug ? { agentSlug: row.agent_slug } : {}),
    ...(row.access_mode != null ? { accessMode: access(row.access_mode) } : {}),
    ...(row.thread_id ? { threadId: row.thread_id } : {}),
    createdAt: row.created_at
  }
}

function task(row: TaskRow): ChannelTask {
  return { id: row.id, channelId: row.channel_id, rootRequestSeq: row.root_request_seq, assigneeMemberId: row.assignee_member_id, ...(row.parent_task_id ? { parentTaskId: row.parent_task_id } : {}),
    kind: row.kind, resultPosted: row.result_posted === 1, text: row.text, author: JSON.parse(row.author_json) as ChannelAuthor, state: row.state, revision: row.revision, createdAt: row.created_at, updatedAt: row.updated_at }
}

/**
 * C1 · The channel store. Events are append-only (the channel's history is rebuilt from them); members, tasks,
 * receipts and summaries sit beside them. Every write is checked here, whoever calls it.
 */
export class ChannelRepository {
  constructor(private readonly db: AppDatabase, private readonly now: () => number = Date.now) {}

  list(workspaceId: string): Channel[] {
    const rows = this.db.prepare('SELECT * FROM channels WHERE workspace_id = ? AND archived_at IS NULL ORDER BY created_at').all(workspaceId) as ChannelRow[]
    return rows.map(row => this.channelOf(row))
  }

  listAll(): Channel[] {
    const rows = this.db.prepare('SELECT * FROM channels WHERE archived_at IS NULL ORDER BY created_at').all() as ChannelRow[]
    return rows.map(row => this.channelOf(row))
  }

  get(id: string): Channel {
    const row = this.db.prepare('SELECT * FROM channels WHERE id = ?').get(id) as ChannelRow | undefined
    if (!row) throw new Error('Channel not found')
    return this.channelOf(row)
  }

  create(input: ChannelCreateInput): Channel {
    const workspaceId = input.workspaceId ? clean(input.workspaceId, 200, 'Workspace') : 'personal'
    const rootPath = input.rootPath ? clean(input.rootPath, 4096, 'Project folder') : homedir()
    const projectId = input.projectId ? clean(input.projectId, 200, 'Project') : workspaceId
    if (projectId.startsWith('oxeagent:')) throw new Error('Personal agent projects cannot host channels')
    const name = clean(input.name, CHANNEL_LIMITS.maxNameLength, 'Name')
    const purpose = input.purpose === undefined || input.purpose === '' ? '' : clean(input.purpose, CHANNEL_LIMITS.maxPurposeLength, 'Purpose')
    const accessMode = access(input.accessMode)
    const id = randomUUID()
    this.db.prepare('INSERT INTO channels (id, workspace_id, project_id, root_path, name, purpose, access_mode, lead_member_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)')
      .run(id, workspaceId, projectId, rootPath, name, purpose, accessMode, this.now())
    return this.get(id)
  }

  update(id: string, input: { name?: string; purpose?: string; accessMode?: ChannelAccessMode }): Channel {
    const current = this.get(id)
    const name = input.name === undefined ? current.name : clean(input.name, CHANNEL_LIMITS.maxNameLength, 'Name')
    const purpose = input.purpose === undefined ? current.purpose : input.purpose.trim() ? clean(input.purpose, CHANNEL_LIMITS.maxPurposeLength, 'Purpose') : ''
    const accessMode = access(input.accessMode === undefined ? current.accessMode : input.accessMode)
    this.db.prepare('UPDATE channels SET name = ?, purpose = ?, access_mode = ? WHERE id = ?').run(name, purpose, accessMode, id)
    return this.get(id)
  }

  archive(id: string): void { this.get(id); this.db.prepare('UPDATE channels SET archived_at = ? WHERE id = ?').run(this.now(), id) }

  delete(id: string): void {
    this.get(id)
    if (this.tasks(id).some(entry => entry.state === 'running' || entry.state === 'queued')) throw new Error('This channel is working; cancel active tasks first')
    this.db.prepare('DELETE FROM channels WHERE id = ?').run(id)
  }

  addMember(channelId: string, input: ChannelMemberInput): Channel {
    const channel = this.get(channelId)
    if (channel.archivedAt !== undefined) throw new Error('This channel is archived')
    if (channel.members.length >= CHANNEL_LIMITS.maxMembers) throw new Error(`A channel has at most ${CHANNEL_LIMITS.maxMembers} members`)
    const label = typeof input.label === 'string' ? input.label.trim() : ''
    if (!CHANNEL_MEMBER_LABEL.test(label) || isBroadcastLabel(label)) throw new Error('A member name has 1–32 letters, digits, _, . or - and cannot be "everyone" or "todos"')
    if (channel.members.some(entry => entry.label.toLowerCase() === label.toLowerCase())) throw new Error('Another member has this name')
    if (!input.provider || !PROVIDERS.includes(input.provider)) throw new Error('Unknown provider')
    const model = input.model === undefined || input.model === '' ? null : clean(input.model, 200, 'Model')
    const agentId = input.agentId ? clean(input.agentId, 200, 'Agent') : null
    const agentSlug = input.agentSlug ? clean(input.agentSlug, 100, 'Agent slug') : null
    if (agentId && channel.members.some(entry => entry.agentId === agentId)) throw new Error('Agent already belongs to this channel')
    const accessMode = input.accessMode === undefined ? null : access(input.accessMode)
    if (accessMode && ACCESS_MODES.indexOf(accessMode) > ACCESS_MODES.indexOf(access(channel.accessMode))) {
      throw new Error('Member access exceeds channel access')
    }
    const id = randomUUID()
    this.db.prepare('INSERT INTO channel_members (id, channel_id, label, provider, model, agent_id, agent_slug, access_mode, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, channelId, label, input.provider, model, agentId, agentSlug, accessMode, this.now())
    // The first member leads until the person picks another.
    if (!channel.leadMemberId) this.db.prepare('UPDATE channels SET lead_member_id = ? WHERE id = ?').run(id, channelId)
    return this.get(channelId)
  }

  removeMember(channelId: string, memberId: string): Channel {
    const channel = this.get(channelId)
    if (!channel.members.some(entry => entry.id === memberId)) throw new Error('Member not found')
    if (this.tasks(channelId).some(entry => entry.assigneeMemberId === memberId && (entry.state === 'running' || entry.state === 'queued'))) throw new Error('This member is working; cancel its task first')
    this.db.prepare('DELETE FROM channel_members WHERE id = ? AND channel_id = ?').run(memberId, channelId)
    if (channel.leadMemberId === memberId) this.db.prepare('UPDATE channels SET lead_member_id = NULL WHERE id = ?').run(channelId)
    return this.get(channelId)
  }

  setLead(channelId: string, memberId: string | null): Channel {
    const channel = this.get(channelId)
    if (memberId !== null && !channel.members.some(entry => entry.id === memberId)) throw new Error('Member not found')
    this.db.prepare('UPDATE channels SET lead_member_id = ? WHERE id = ?').run(memberId, channelId)
    return this.get(channelId)
  }

  laneOwner(threadId: string): ChannelMember | undefined {
    const rows = this.db.prepare('SELECT * FROM channel_members WHERE thread_id = ? LIMIT 2').all(threadId) as MemberRow[]
    if (rows.length > 1) throw new Error('Shared channel conversation')
    return rows[0] ? member(rows[0]) : undefined
  }

  bindThread(memberId: string, threadId: string): void {
    const owner = this.laneOwner(threadId)
    if (owner && owner.id !== memberId) throw new Error('Conversation belongs to another member')
    if (!this.db.prepare('UPDATE channel_members SET thread_id = ? WHERE id = ?').run(threadId, memberId).changes) throw new Error('Member not found')
  }

  saveRuntime(member: ChannelMember, provider: ThreadProvider, model?: string): void {
    if (!PROVIDERS.includes(provider)) throw new Error('Unknown provider')
    const selected = model === undefined || model === '' ? null : clean(model, 200, 'Model')
    const updated = this.db.prepare('UPDATE channel_members SET provider = ?, model = ? WHERE channel_id = ? AND id = ? AND agent_id = ? AND thread_id = ?')
      .run(provider, selected, member.channelId, member.id, member.agentId, member.threadId)
    if (!updated.changes) throw new Error('Channel member changed')
  }

  lastSeen(memberId: string): number { return (this.db.prepare('SELECT last_seen_seq FROM channel_members WHERE id = ?').get(memberId) as { last_seen_seq: number } | undefined)?.last_seen_seq ?? 0 }
  markSeen(memberId: string, seq: number): void { this.db.prepare('UPDATE channel_members SET last_seen_seq = MAX(last_seen_seq, ?) WHERE id = ?').run(seq, memberId) }

  append(channelId: string, kind: ChannelEventKind, author: ChannelAuthor, payload: EventPayload): ChannelEvent {
    const createdAt = this.now()
    const info = this.db.prepare('INSERT INTO channel_events (channel_id, kind, author_json, payload_json, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(channelId, kind, JSON.stringify(author), JSON.stringify(payload), createdAt)
    return { seq: Number(info.lastInsertRowid), channelId, kind, author, text: payload.text, ...(payload.attachments?.length ? { attachments: payload.attachments } : {}), ...(payload.taskId ? { taskId: payload.taskId } : {}), ...(payload.memberId ? { memberId: payload.memberId } : {}), ...(payload.code ? { code: payload.code } : {}), createdAt }
  }

  /** Events after `after`, oldest first, at most `limit`. Replaying them rebuilds the channel's history. */
  events(channelId: string, after = 0, limit: number = CHANNEL_LIMITS.pageSize): ChannelEvent[] {
    const rows = this.db.prepare('SELECT * FROM channel_events WHERE channel_id = ? AND seq > ? ORDER BY seq LIMIT ?').all(channelId, after, limit) as EventRow[]
    return rows.map(row => {
      const payload = JSON.parse(row.payload_json) as EventPayload
      return { seq: row.seq, channelId: row.channel_id, kind: row.kind, author: JSON.parse(row.author_json) as ChannelAuthor, text: payload.text,
        ...(payload.attachments?.length ? { attachments: payload.attachments } : {}),
        ...(payload.taskId ? { taskId: payload.taskId } : {}), ...(payload.memberId ? { memberId: payload.memberId } : {}), ...(payload.code ? { code: payload.code } : {}), createdAt: row.created_at }
    })
  }

  /** The newest events, oldest first (what the window shows on open). */
  latest(channelId: string, limit: number = CHANNEL_LIMITS.pageSize): ChannelEvent[] {
    const row = this.db.prepare('SELECT seq FROM channel_events WHERE channel_id = ? ORDER BY seq DESC LIMIT 1 OFFSET ?').get(channelId, limit) as { seq: number } | undefined
    return this.events(channelId, row?.seq ?? 0, limit)
  }

  createTask(input: { channelId: string; rootRequestSeq: number; assigneeMemberId: string; parentTaskId?: string; kind?: 'work' | 'reply'; text: string; author: ChannelAuthor }): ChannelTask {
    const id = randomUUID(), at = this.now()
    this.db.prepare('INSERT INTO channel_tasks (id, channel_id, root_request_seq, assignee_member_id, parent_task_id, kind, text, author_json, state, revision, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)')
      .run(id, input.channelId, input.rootRequestSeq, input.assigneeMemberId, input.parentTaskId ?? null, input.kind ?? 'work', input.text, JSON.stringify(input.author), 'queued', at, at)
    return this.task(id)
  }

  task(id: string): ChannelTask {
    const row = this.db.prepare('SELECT * FROM channel_tasks WHERE id = ?').get(id) as TaskRow | undefined
    if (!row) throw new Error('Task not found')
    return task(row)
  }

  tasks(channelId: string): ChannelTask[] {
    return (this.db.prepare('SELECT * FROM channel_tasks WHERE channel_id = ? ORDER BY created_at, rowid').all(channelId) as TaskRow[]).map(task)
  }

  /** Moves a task on, only from the state the caller read (so two writers cannot both finish one task). */
  setTaskState(id: string, from: readonly ChannelTaskState[], to: ChannelTaskState): ChannelTask | null {
    const placeholders = from.map(() => '?').join(', ')
    const info = this.db.prepare(`UPDATE channel_tasks SET state = ?, revision = revision + 1, updated_at = ? WHERE id = ? AND state IN (${placeholders})`).run(to, this.now(), id, ...from)
    return info.changes ? this.task(id) : null
  }

  markResultPosted(id: string): void { this.db.prepare('UPDATE channel_tasks SET result_posted = 1 WHERE id = ?').run(id) }

  /** The member's task running in this conversation, if any (a lane calling the channel tools). */
  runningTaskOf(threadId: string): { channel: Channel; member: ChannelMember; task: ChannelTask } | null {
    const row = this.db.prepare(`SELECT t.id AS task_id, m.channel_id FROM channel_members m JOIN channel_tasks t ON t.assignee_member_id = m.id
      WHERE m.thread_id = ? AND t.state = 'running' ORDER BY t.updated_at DESC LIMIT 1`).get(threadId) as { task_id: string; channel_id: string } | undefined
    if (!row) return null
    const channel = this.get(row.channel_id), task = this.task(row.task_id)
    const member = channel.members.find(entry => entry.id === task.assigneeMemberId)
    return member ? { channel, member, task } : null
  }

  /** Whether this conversation is a channel member's lane (it gets the channel work tools). */
  isLane(threadId: string): boolean { return Boolean(this.db.prepare('SELECT 1 FROM channel_members WHERE thread_id = ? LIMIT 1').get(threadId)) }

  setDelegationProject(id: string, project: string | null): void { this.db.prepare('UPDATE channels SET delegation_project = ? WHERE id = ?').run(project, id) }
  delegationProject(id: string): string | null { return (this.db.prepare('SELECT delegation_project FROM channels WHERE id = ?').get(id) as { delegation_project: string | null } | undefined)?.delegation_project ?? null }

  /** Running channel tasks, in every channel or in the channels of one delegation project. */
  runningCount(project?: string): number {
    const row = project === undefined
      ? this.db.prepare("SELECT COUNT(*) AS count FROM channel_tasks WHERE state = 'running'").get()
      : this.db.prepare("SELECT COUNT(*) AS count FROM channel_tasks t JOIN channels c ON c.id = t.channel_id WHERE t.state = 'running' AND c.delegation_project = ?").get(project)
    return (row as { count: number }).count
  }

  helper(channelId: string, purpose: 'router' | 'summary', provider: string, model: string): string | null {
    return (this.db.prepare('SELECT thread_id FROM channel_helpers WHERE channel_id = ? AND purpose = ? AND provider = ? AND model = ?').get(channelId, purpose, provider, model) as { thread_id: string } | undefined)?.thread_id ?? null
  }

  saveHelper(channelId: string, purpose: 'router' | 'summary', provider: string, model: string, threadId: string): void {
    this.db.prepare('INSERT OR REPLACE INTO channel_helpers (channel_id, purpose, provider, model, thread_id) VALUES (?, ?, ?, ?, ?)').run(channelId, purpose, provider, model, threadId)
  }

  /** On start: work that was running when the app closed is interrupted, never run again on its own. */
  interruptAll(): ChannelTask[] {
    const rows = this.db.prepare("SELECT * FROM channel_tasks WHERE state IN ('queued', 'running')").all() as TaskRow[]
    const done: ChannelTask[] = []
    for (const row of rows) { const next = this.setTaskState(row.id, ['queued', 'running'], 'interrupted'); if (next) done.push(next) }
    return done
  }

  /** The result of an operation already done under this id, or null; `record` keeps the first one. */
  receipt<T>(operationId: string): T | null {
    const row = this.db.prepare('SELECT result_json FROM channel_command_receipts WHERE operation_id = ?').get(operationId) as { result_json: string } | undefined
    return row ? JSON.parse(row.result_json) as T : null
  }

  record(operationId: string, channelId: string, value: unknown): void {
    this.db.prepare('INSERT OR IGNORE INTO channel_command_receipts (operation_id, channel_id, result_json, created_at) VALUES (?, ?, ?, ?)').run(operationId, channelId, JSON.stringify(value), this.now())
  }

  replaceReceipt(operationId: string, value: unknown): void {
    this.db.prepare('UPDATE channel_command_receipts SET result_json = ? WHERE operation_id = ?').run(JSON.stringify(value), operationId)
  }

  summary(channelId: string, memberId: string): { version: number; uptoSeq: number; text: string } | null {
    const row = this.db.prepare('SELECT version, upto_seq, text FROM channel_summaries WHERE channel_id = ? AND member_id = ?').get(channelId, memberId) as { version: number; upto_seq: number; text: string } | undefined
    return row ? { version: row.version, uptoSeq: row.upto_seq, text: row.text } : null
  }

  saveSummary(channelId: string, memberId: string, uptoSeq: number, text: string): void {
    this.db.prepare(`INSERT INTO channel_summaries (channel_id, member_id, version, upto_seq, text) VALUES (?, ?, 1, ?, ?)
      ON CONFLICT(channel_id, member_id) DO UPDATE SET version = version + 1, upto_seq = excluded.upto_seq, text = excluded.text`).run(channelId, memberId, uptoSeq, text)
  }

  private channelOf(row: ChannelRow): Channel {
    const members = (this.db.prepare('SELECT * FROM channel_members WHERE channel_id = ? ORDER BY created_at, rowid').all(row.id) as MemberRow[]).map(member)
    return { id: row.id, workspaceId: row.workspace_id, projectId: row.project_id, rootPath: row.root_path, name: row.name, purpose: row.purpose,
      accessMode: access(row.access_mode ?? undefined),
      leadMemberId: row.lead_member_id, createdAt: row.created_at, ...(row.archived_at != null ? { archivedAt: row.archived_at } : {}), members }
  }
}
