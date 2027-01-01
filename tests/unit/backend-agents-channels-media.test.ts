import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { openDatabase } from '../../electron/main/db'
import { ChannelRepository } from '../../electron/main/services/channels/channel-repository'
import { ChannelService } from '../../electron/main/services/channels/channel-application.service'
import type { ChannelLanes } from '../../electron/main/services/channels/channel-lane'
import { classifyMediaKind, mimeTypeForPath, resolveMediaTarget } from '../../electron/main/services/media/media-protocol'
import { AntigravityCreditsService, antigravityCliUsageWindows } from '../../electron/main/services/agentCredits/antigravityCredits.service'

const temps: string[] = []
function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  temps.push(dir)
  return dir
}

afterEach(() => {
  while (temps.length) {
    const dir = temps.pop()!
    try { rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
  }
})

describe('Backend Agents + Channels + Media (§2.1–2.10)', () => {
  it('supports personal OxeAgent members, personal scope, listAll, delete, pauseChain and attachments', async () => {
    const root = tempDir('oxe-ch-backend-')
    const db = openDatabase(join(root, 'app.sqlite3'))
    try {
      const repo = new ChannelRepository(db)
      const sentAttachments: unknown[] = []
      const fakeLanes = {
        ensure: vi.fn(async (_channel, _member, bind) => { bind('thread-1'); return 'thread-1' }),
        helper: vi.fn(async () => 'helper-1'),
        idle: vi.fn(async () => true),
        run: vi.fn(async (_id: string, _text: string, _timeout?: number, attachments?: unknown) => {
          sentAttachments.push(attachments)
          return { status: 'done' as const, text: 'Ok!' }
        }),
        stop: vi.fn(async () => undefined)
      } as unknown as ChannelLanes

      const changed = vi.fn()
      const service = new ChannelService(repo, fakeLanes, {
        changed,
        resolveAgent: (slugOrId: string) => slugOrId === 'oxestudio-revisor-qa' ? {
          id: 'agent-qa-1',
          slug: 'oxestudio-revisor-qa',
          name: 'OxeStudio · Revisor QA',
          role: 'QA Audiovisual',
          provider: 'antigravity',
          model: 'gemini-4-neon',
          face: { shape: 'mandacaru', color: '#10B981', eyeStyle: 'focused' }
        } : null
      })

      // Personal scope channel (no workspaceId required)
      const ch = service.create({ name: 'OxeStudioCrew', purpose: 'Produção de vídeos', accessMode: 'ask' })
      expect(ch.workspaceId).toBe('personal')
      expect(ch.accessMode).toBe('ask')

      // Add member by agentSlug alone: inherits provider, model, label, face
      const withMember = service.addMember(ch.id, { agentSlug: 'oxestudio-revisor-qa' })
      expect(withMember.members).toHaveLength(1)
      expect(withMember.members[0]).toMatchObject({
        label: 'oxestudio-revisor-qa',
        provider: 'antigravity',
        model: 'gemini-4-neon',
        agentId: 'agent-qa-1',
        agentSlug: 'oxestudio-revisor-qa',
        agentName: 'OxeStudio · Revisor QA',
        agentRole: 'QA Audiovisual'
      })

      // listAll includes personal channels
      expect(service.listAll().map(c => c.id)).toContain(ch.id)

      // send with attachments persists & forwards attachments to lane.run
      const res = await service.send(ch.id, {
        text: '@oxestudio-revisor-qa revise esse frame',
        attachments: [{ id: 'att-1', name: 'frame.png', path: join(root, 'frame.png'), mimeType: 'image/png', sizeBytes: 120, kind: 'image' }]
      })
      expect(res.taskIds).toHaveLength(1)
      await service.idle(ch.id)
      expect(sentAttachments[0]).toEqual([expect.objectContaining({ id: 'att-1', name: 'frame.png' })])

      // update accessMode + delete
      const updated = service.update(ch.id, { accessMode: 'full' })
      expect(updated.accessMode).toBe('full')
      service.delete(ch.id)
      expect(service.listAll()).toHaveLength(0)
    } finally {
      db.close()
    }
  })

  it('resolves file:// links, worktree screenshots and blocks out-of-scope paths', () => {
    const base = tempDir('oxe-media-')
    const agentHome = join(base, 'agent-home')
    const worktree = join(base, 'oxespace-v17-agents-ux')
    const outside = join(base, 'secret-outside')
    mkdirSync(agentHome, { recursive: true })
    mkdirSync(join(worktree, 'shots'), { recursive: true })
    mkdirSync(outside, { recursive: true })

    const shotFile = join(worktree, 'shots', '04-channels-empty-redesigned-dark.png')
    const videoFile = join(worktree, 'renders', 'final.mp4')
    const secretFile = join(outside, 'private.png')
    mkdirSync(join(worktree, 'renders'), { recursive: true })
    writeFileSync(shotFile, 'fake-png')
    writeFileSync(videoFile, 'fake-mp4')
    writeFileSync(secretFile, 'secret')

    const ctx = { searchRoots: [agentHome, worktree], allowedRoots: [agentHome, worktree] }

    // Bare filename resolved across worktree/shots even when agentHome is first
    const byBasename = resolveMediaTarget({ target: '04-channels-empty-redesigned-dark.png' }, ctx)
    expect(byBasename.ok).toBe(true)
    expect(byBasename.kind).toBe('image')
    expect(byBasename.mimeType).toBe('image/png')
    expect(byBasename.mediaUrl).toContain('oxe-media://local/?path=')

    // file:// URL for video
    const byFileUrl = resolveMediaTarget({ target: pathToFileURL(videoFile).href }, ctx)
    expect(byFileUrl.ok).toBe(true)
    expect(byFileUrl.kind).toBe('video')
    expect(byFileUrl.mimeType).toBe('video/mp4')

    // Outside allowed roots is strictly blocked
    const blocked = resolveMediaTarget({ target: secretFile }, ctx)
    expect(blocked.ok).toBe(false)
    expect(blocked.reason).toBe('outside-scope')

    // Path traversal is blocked
    const traversal = resolveMediaTarget({ target: '../secret-outside/private.png' }, ctx)
    expect(traversal.ok).toBe(false)

    expect(classifyMediaKind('clip.webm')).toBe('video')
    expect(mimeTypeForPath('voice.wav')).toBe('audio/wav')
  })

  it('reads all 4 Antigravity quota windows (including Gemini Weekly) from agy usage --json', async () => {
    const sample = JSON.stringify({
      status: 'SUCCESS',
      command: {
        name: 'usage',
        data: {
          groups: [
            {
              name: 'Gemini Models',
              buckets: [
                { id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.5669, reset_time: '2026-12-13T00:41:30Z' },
                { id: 'gemini-5h', window: '5h', remaining_fraction: 0.1905, reset_time: '2026-12-08T08:24:31Z' }
              ]
            },
            {
              name: 'Claude and GPT models',
              buckets: [
                { id: '3p-weekly', window: 'weekly', remaining_fraction: 1, reset_time: '1970-01-01T00:00:00Z' },
                { id: '3p-5h', window: '5h', remaining_fraction: 1, reset_time: '1970-01-01T00:00:00Z' }
              ]
            }
          ]
        }
      }
    })
    const windows = antigravityCliUsageWindows(sample)
    expect(windows).toEqual([
      { kind: 'session', group: 'gemini', usedPct: 81, resetsAtMs: Date.parse('2026-12-08T08:24:31Z') },
      { kind: 'weekly', group: 'gemini', usedPct: 43, resetsAtMs: Date.parse('2026-12-13T00:41:30Z') },
      { kind: 'session', group: 'claude-gpt', usedPct: 0, resetsAtMs: null },
      { kind: 'weekly', group: 'claude-gpt', usedPct: 0, resetsAtMs: null }
    ])
    const svc = new AntigravityCreditsService({ cliUsage: async () => sample, now: () => 1796700000000 })
    const snap = await svc.getCredits(true)
    expect(snap.available).toBe(true)
    expect(snap.geminiWeeklyUnavailable).toBeUndefined()
    expect(snap.windows).toHaveLength(4)
    expect(snap.display).toMatchObject({ group: 'gemini', kind: 'weekly', usedPct: 43 })
  })
})
