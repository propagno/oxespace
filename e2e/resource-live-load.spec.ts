import { test, expect } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { freemem } from 'node:os'
import { join } from 'node:path'
import { modeButton } from './helpers/modes'
import { launchApp } from './helpers/launch'
import { THREAD_PROVIDERS } from '../shared/threadProviders'

type Probe = typeof globalThis & {
  resourceProbe: { start(): void; finish(): {
    providers: Array<{ id: number; localMs: number; firstDeltaMs: number }>
    monitorMs: number[]; mainMaxDelayMs: number | null
  } }
}

// Explicit opt-in. One synthetic prompt per new thread, no retries.
for (const provider of THREAD_PROVIDERS) {
  test(`resource live load ${provider}`, async () => {
    test.skip(process.env.OXE_RESOURCE_LOAD !== provider, 'Requires an authorized live account')
    test.setTimeout(330_000)
    const count = Number(process.env.OXE_RESOURCE_COUNT)
    if (![1, 2, 4, 8].includes(count)) throw Error('Choose a supported batch size')
    const { app, page, root, workspaceRoot } = await launchApp({
      liveAccount: true, realClock: true, env: { OXE_RESOURCE_LOAD: provider, OXESPACE_E2E_MOCK_NATIVE: '0', OXESPACE_DISABLE_AUTO_UPDATE: '1' }
    })
    try {
      expect(await app.evaluate(({ app }) => [app.getPath('userData'), process.env.OXESPACE_DB_PATH]))
        .toEqual([join(root, 'user-data'), join(root, 'oxespace.sqlite3')])
      execFileSync('git', ['init', '--quiet'], { cwd: workspaceRoot })
      const ids = await page.evaluate(async ({ provider, rootPath, count }) => {
        const api = window.oxe.thread!
        const project = await api.addProject(rootPath)
        const ids = []
        for (let i = 0; i < count; i++) {
          const { thread } = await api.create({ projectId: project.projectId, rootPath, provider, access: 'read-only' })
          if (thread.provider !== provider || thread.rootPath !== rootPath) throw Error('Unexpected project')
          ids.push(thread.id)
        }
        return ids
      }, { provider, rootPath: workspaceRoot, count })
      expect(new Set(ids).size).toBe(count)
      await modeButton(page, 'thread').click({ timeout: 15000 })
      await page.locator(`[data-thread-row="${ids[0]}"] [data-list-item]`).first().click({ timeout: 10000 })
      await page.locator('[data-ui="composer"] textarea:visible').last().waitFor({ timeout: 10000 })
      const minimum = (1500 + 250 * count) * 1024 ** 2
      const deadline = Date.now() + 90_000
      while (freemem() < minimum && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 3000))
      if (freemem() < minimum) throw Error('Insufficient headroom before dispatch')
      await app.evaluate(() => (globalThis as Probe).resourceProbe.start())
      const result = await page.evaluate(async ids => {
        const api = window.oxe.thread!
        const samples: Array<{
          at: number; ageMs: number; queryMs: number; availableMemory: number; memoryBytes: number
          privateResidentBytes?: number; privateCommitBytes?: number; processes: number; partial: boolean
          warming: boolean; cpuPercent: number
          groups: Array<{ kind: string; processes: number; memoryBytes: number; privateResidentBytes?: number }>
        }> = []
        let monitoring = true
        let polls = 0
        let maxQueryMs = 0
        async function monitor(): Promise<void> {
          while (monitoring && performance.now() - start < 180000) {
            const before = performance.now()
            const sample = await window.oxe.diagnostics?.resourceUsage?.()
            const queryMs = Math.round(performance.now() - before)
            maxQueryMs = Math.max(maxQueryMs, queryMs)
            polls++
            if (!sample) throw Error('Resource monitor unavailable')
            const { at, availableMemory, memoryBytes, privateResidentBytes, privateCommitBytes, processes, partial, warming, cpuPercent } = sample
            if (availableMemory < 900 * 1024 ** 2) throw Error('Low system memory')
            if (samples.at(-1)?.at !== at) {
              const groups = sample.groups.map(({ kind, processes, memoryBytes, privateResidentBytes }) =>
                ({ kind, processes, memoryBytes, privateResidentBytes }))
              if (groups.reduce((n, group) => n + group.processes, 0) !== processes) throw Error('Inconsistent PID totals')
              samples.push({ at, ageMs: Date.now() - at, queryMs, availableMemory, memoryBytes, privateResidentBytes,
                privateCommitBytes, processes, partial, warming, cpuPercent, groups })
            }
            await new Promise(resolve => setTimeout(resolve, 550))
          }
        }
        const first = ids.map(() => 0)
        const start = performance.now()
        const stop = api.onStream!(event => {
          const index = ids.indexOf(event.threadId)
          if (index >= 0 && event.chunks.length) first[index] ||= Math.round(performance.now() - start)
        })
        const marker = (i: number) => 'AZUL-' + (100 + i)
        try {
          const sent = Promise.allSettled(ids.map((id, i) => api.send(id,
            'Teste sintético. Não use ferramentas ou arquivos. Responda somente ' + marker(i))))
          const finished = new Map<string, number>()
          const waitForReplies = async (): Promise<void> => {
            while (monitoring && performance.now() - start < 180000) {
              const list = await api.list()
              for (const id of ids) {
                if (finished.has(id) || list.find(row => row.id === id)?.status === 'running') continue
                const snap = await api.read(id)
                if (snap.events.some(e => e.type === 'completed')) finished.set(id, Math.round(performance.now() - start))
              }
              if (finished.size === ids.length) break
              await new Promise(resolve => setTimeout(resolve, 550))
            }
          }
          const sampler = monitor()
          try {
            await Promise.race([waitForReplies(), sampler])
          } finally {
            monitoring = false
          }
          const elapsedMs = Math.round(performance.now() - start)
          await sampler
          if (finished.size !== ids.length) throw Error('Incomplete batch')
          const accepted = (await sent).filter(r => r.status === 'fulfilled').length
          const ok = await Promise.all(ids.map(async (id, i) => {
            const snap = await api.read(id)
            const replies = snap.events.filter(e => e.type === 'message' && e.role === 'assistant')
            const ends = snap.events.filter(e => e.type === 'completed')
            return replies.length === 1 && replies[0].type === 'message' && replies[0].text.trim() === marker(i)
              && ends.length === 1 && ends[0].status === 'completed'
          }))
          return { accepted, ok, first: first.map(value => value || null), observedEndMs: ids.map(id => finished.get(id)), samples, polls, maxQueryMs, elapsedMs }
        } finally { stop() }
      }, ids)
      const timings = await app.evaluate(() => (globalThis as Probe).resourceProbe.finish())
      console.log(JSON.stringify({ provider, count, ...result, timings }))
      expect(result.accepted).toBe(count)
      expect(result.ok).toEqual(ids.map(() => true))
    } finally { await app.close() }
  })
}
