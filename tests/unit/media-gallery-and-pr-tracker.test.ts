import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ConversationThread, ThreadEvent } from '../../shared/types/thread'
import { buildAttachmentMediaUrl, buildMediaUrl, resolveMediaTarget } from '../../electron/main/services/media/media-protocol'
import {
  buildThreadMediaGallery,
  buildThreadMediaGalleryAsync,
  clearThreadMediaGalleryCache,
  extractThreadMediaFromEvents
} from '../../electron/main/services/media/thread-media-index'
import {
  extractGitHubPrRefs,
  extractLinkedPrsFromEvents,
  extractLinkedPrsFromEventsAsync,
  mergeLinkedPrs,
  ThreadPrSummaryFetcher,
  GH_MISSING_BACKOFF_MS
} from '../../electron/main/services/pull-request/thread-pr-tracker'

const tempDirs: string[] = []
afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop()!
    try { rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
  }
})

describe('Backend Media Engine (thumbs, turnPaths, gallery) & Thread PR Tracker', () => {
  it('builds thumbnail/preview/attachment oxe-media URLs and resolves bare filenames via turnPaths', () => {
    const root = mkdtempSync(join(tmpdir(), 'oxe-media-engine-'))
    tempDirs.push(root)
    const deepDir = join(root, 'test-results', 'visual-run')
    mkdirSync(deepDir, { recursive: true })
    const pngFile = join(deepDir, '03-new-agent-dark.png')
    writeFileSync(pngFile, Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))

    expect(buildMediaUrl(pngFile, 160)).toContain('&w=160')
    expect(buildAttachmentMediaUrl('t-1', 'a'.repeat(64) + '-12345678', 720)).toBe(
      `oxe-media://attachment/?threadId=t-1&id=${'a'.repeat(64)}-12345678&w=720`
    )

    const resolved = resolveMediaTarget(
      { target: '03-new-agent-dark.png', threadId: 't-1' },
      { searchRoots: [root], allowedRoots: [root], turnPaths: [pngFile] }
    )
    expect(resolved.ok).toBe(true)
    expect(resolved.kind).toBe('image')
    expect(resolved.mediaUrl).toMatch(/^oxe-media:\/\/local\//)
    expect(resolved.thumbUrl).toContain('&w=160')
    expect(resolved.previewUrl).toContain('&w=720')
  })

  it('extracts and deduplicates thread media gallery across user attachments, tools, and plain-text markdown', () => {
    const root = mkdtempSync(join(tmpdir(), 'oxe-gallery-'))
    tempDirs.push(root)
    const shots = join(root, 'shots')
    mkdirSync(shots, { recursive: true })
    const img1 = join(shots, '01-home.png')
    const img2 = join(shots, '02-settings.png')
    writeFileSync(img1, Buffer.from([137, 80, 78, 71]))
    writeFileSync(img2, Buffer.from([137, 80, 78, 71]))

    const attId = `${'b'.repeat(64)}-abcdef12`
    const events: ThreadEvent[] = [
      {
        type: 'message',
        id: 'u1',
        role: 'user',
        text: 'Analise visualmente',
        attachments: [{ id: attId, name: 'print.png', mimeType: 'image/png', bytes: 1024 }]
      },
      {
        type: 'tool',
        id: 'tool-1',
        name: 'Read',
        state: 'completed',
        detail: JSON.stringify({ file_path: img1 }),
        startedAt: 10,
        completedAt: 20
      },
      {
        type: 'message',
        id: 'a1',
        role: 'assistant',
        text: 'Verifiquei 01-home.png e também 02-settings.png (além de fake-inexistente.png).'
      }
    ]

    const extracted = extractThreadMediaFromEvents(events)
    expect(extracted.attachments).toHaveLength(1)
    expect(extracted.toolTargets).toHaveLength(1)
    expect(extracted.markdownTargets.map(m => m.target)).toEqual(['01-home.png', '02-settings.png', 'fake-inexistente.png'])

    const thread = { id: 't-gal', workspaceId: 'ws-1', rootPath: root } as ConversationThread
    const gallery = buildThreadMediaGallery('t-gal', { thread, events }, { searchRoots: [root], allowedRoots: [root] })

    // 1 attachment + 01-home.png (deduped from tool+markdown) + 02-settings.png; fake-inexistente.png ignored
    expect(gallery).toHaveLength(3)
    expect(gallery[0]).toMatchObject({ id: `attachment:${attId}`, source: 'attachment', name: 'print.png' })
    expect(gallery[1]).toMatchObject({ source: 'tool', name: '01-home.png', toolName: 'Read' })
    expect(gallery[2]).toMatchObject({ source: 'markdown', name: '02-settings.png' })
  })

  it('buildThreadMediaGalleryAsync uses custom extract on miss, caches by cacheKey, and invalidates on key change', async () => {
    clearThreadMediaGalleryCache()
    const root = mkdtempSync(join(tmpdir(), 'oxe-gallery-async-'))
    tempDirs.push(root)
    const img1 = join(root, 'a.png')
    const img2 = join(root, 'b.png')
    writeFileSync(img1, Buffer.from([137, 80, 78, 71]))
    writeFileSync(img2, Buffer.from([137, 80, 78, 71]))

    const events1: ThreadEvent[] = [
      { type: 'message', id: 'a1', role: 'assistant', text: 'See a.png' }
    ]
    const events2: ThreadEvent[] = [
      ...events1,
      { type: 'message', id: 'a2', role: 'assistant', text: 'See b.png' }
    ]
    const thread = { id: 't-async', workspaceId: 'ws-1', rootPath: root } as ConversationThread
    const ctx = { searchRoots: [root], allowedRoots: [root] }
    const extract = vi.fn(async (ev: readonly ThreadEvent[]) => extractThreadMediaFromEvents(ev))

    const first = await buildThreadMediaGalleryAsync('t-async', { thread, events: events1 }, ctx, {
      cacheKey: `t-async:1:a1:${root}`,
      extract
    })
    expect(extract).toHaveBeenCalledTimes(1)
    expect(first).toHaveLength(1)
    expect(first[0].name).toBe('a.png')

    // Cache hit with identical cacheKey does not invoke extract again
    const second = await buildThreadMediaGalleryAsync('t-async', { thread, events: events1 }, ctx, {
      cacheKey: `t-async:1:a1:${root}`,
      extract
    })
    expect(extract).toHaveBeenCalledTimes(1)
    expect(second).toBe(first)

    // Changed cacheKey triggers fresh extraction
    const third = await buildThreadMediaGalleryAsync('t-async', { thread, events: events2 }, ctx, {
      cacheKey: `t-async:2:a2:${root}`,
      extract
    })
    expect(extract).toHaveBeenCalledTimes(2)
    expect(third.map(i => i.name)).toEqual(['a.png', 'b.png'])

    clearThreadMediaGalleryCache()
  })

  it('extracts GitHub PR URLs from events, merges without duplicates, and hydrates in a single batched GraphQL query with TTL cache', async () => {
    const refs = extractGitHubPrRefs(
      'Created https://github.com/propagno/oxespace/pull/1323 and closed https://github.com/propagno/oxespace/pull/1322/files.'
    )
    expect(refs).toEqual([
      { repo: 'propagno/oxespace', number: 1323, url: 'https://github.com/propagno/oxespace/pull/1323' },
      { repo: 'propagno/oxespace', number: 1322, url: 'https://github.com/propagno/oxespace/pull/1322' }
    ])

    const events: ThreadEvent[] = [
      {
        type: 'tool',
        id: 't1',
        name: 'Bash',
        state: 'completed',
        detail: 'gh pr create',
        output: 'https://github.com/propagno/oxespace/pull/1323\n'
      },
      {
        type: 'message',
        id: 'a1',
        role: 'assistant',
        text: 'Substituiu https://github.com/propagno/oxespace/pull/1322.'
      }
    ]
    const merged = mergeLinkedPrs(undefined, extractLinkedPrsFromEvents(events))
    expect(merged?.map(p => p.number)).toEqual([1322, 1323])
    // Repeating with same refs returns null (no-op write avoidance)
    expect(mergeLinkedPrs(merged!, refs)).toBeNull()

    let nowMs = 1_000_000
    const runGraphql = vi.fn(async () =>
      JSON.stringify({
        data: {
          repository: {
            pr_1323: { number: 1323, title: 'fix(release): bump cross-spawn', state: 'MERGED', merged: true, isDraft: false, additions: 17, deletions: 10, url: 'https://github.com/propagno/oxespace/pull/1323' },
            pr_1322: { number: 1322, title: 'fix(release): bump cross-spawn', state: 'CLOSED', merged: false, isDraft: false, additions: 17, deletions: 10, url: 'https://github.com/propagno/oxespace/pull/1322' }
          }
        }
      })
    )

    const fetcher = new ThreadPrSummaryFetcher(runGraphql, () => nowMs)
    const first = await fetcher.hydrate(merged!)
    expect(runGraphql).toHaveBeenCalledTimes(1)
    expect(first.find(p => p.number === 1323)).toMatchObject({ state: 'merged', additions: 17, deletions: 10, title: 'fix(release): bump cross-spawn' })
    expect(first.find(p => p.number === 1322)).toMatchObject({ state: 'closed', additions: 17, deletions: 10 })

    // Second call within TTL hits memory cache (0 gh calls)
    nowMs += 30_000
    const second = await fetcher.hydrate(first)
    expect(runGraphql).toHaveBeenCalledTimes(1)
    expect(second[0].title).toBe('fix(release): bump cross-spawn')

    // Offline failure degrades gracefully without throwing
    const offlineFetcher = new ThreadPrSummaryFetcher(async () => { throw new Error('offline') })
    const fallback = await offlineFetcher.hydrate(merged!)
    expect(fallback).toHaveLength(2)
  })

  it('extractLinkedPrsFromEventsAsync falls back to synchronous extractor identically when daemon is unavailable', async () => {
    const events: ThreadEvent[] = [
      {
        type: 'tool',
        id: 't1',
        name: 'Bash',
        state: 'completed',
        detail: 'gh pr view https://github.com/propagno/oxespace/pull/101',
        output: 'Opened https://github.com/propagno/oxespace/pull/102 and duplicate https://github.com/propagno/oxespace/pull/101'
      },
      {
        type: 'message',
        id: 'u1',
        role: 'user',
        text: 'Check https://github.com/propagno/oxespace/pull/999 (user messages are ignored)'
      },
      {
        type: 'message',
        id: 'a1',
        role: 'assistant',
        text: 'Linked https://github.com/propagno/oxespace/pull/103 and https://github.com/Propagno/OXESpace/pull/102.'
      }
    ]

    const syncRefs = extractLinkedPrsFromEvents(events)
    const asyncRefs = await extractLinkedPrsFromEventsAsync(events)
    expect(asyncRefs).toEqual(syncRefs)
    expect(asyncRefs).toEqual([
      { repo: 'propagno/oxespace', number: 101, url: 'https://github.com/propagno/oxespace/pull/101' },
      { repo: 'propagno/oxespace', number: 102, url: 'https://github.com/propagno/oxespace/pull/102' },
      { repo: 'propagno/oxespace', number: 103, url: 'https://github.com/propagno/oxespace/pull/103' }
    ])

    expect(await extractLinkedPrsFromEventsAsync([])).toEqual([])
  })

  it('stops spawning gh for a while once it is not installed, then tries again (1.6.16 hotfix)', async () => {
    let nowMs = 1_000
    const missing = Object.assign(new Error('spawn gh ENOENT'), { code: 'ENOENT' })
    const runGraphql = vi.fn(async () => { throw missing })
    const fetcher = new ThreadPrSummaryFetcher(runGraphql, () => nowMs)
    const prs = [
      { repo: 'a/one', number: 1, url: 'https://github.com/a/one/pull/1' },
      { repo: 'b/two', number: 2, url: 'https://github.com/b/two/pull/2' }
    ]
    expect(await fetcher.hydrate(prs)).toHaveLength(2)
    expect(runGraphql).toHaveBeenCalledTimes(1)
    for (let i = 0; i < 50; i++) { nowMs += 1_000; await fetcher.hydrate(prs) }
    expect(runGraphql).toHaveBeenCalledTimes(1)
    nowMs += GH_MISSING_BACKOFF_MS
    await fetcher.hydrate(prs)
    expect(runGraphql).toHaveBeenCalledTimes(2)
  })
})
