import { test, expect } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { freemem } from 'node:os'
import { join } from 'node:path'
import { modeButton } from './helpers/modes'
import { conversationProviders, idleWindow, recordIdleWindow, roleCosts, type AgentCostGroup } from './helpers/resource-idle-window'
import { launchResourceApp } from './helpers/resource-live-launch'
import { THREAD_PROVIDERS } from '../shared/threadProviders'

type Probe = typeof globalThis & {
  resourceProbe: { start(): void; finish(): {
    providers: Array<{ id: number; localMs: number; firstDeltaMs: number }>
    launches: Array<{ id: number; sequence: number; stage: string; elapsedMs: number }>
    mainCpuMs: number
    monitorMs: number[]; mainMaxDelayMs: number | null
  } }
}

// Explicit opt-in. A second synthetic prompt requires a separate resume opt-in.
for (const provider of [...THREAD_PROVIDERS, 'codex-claude'] as const) {
  test(`resource live load ${provider}`, async () => {
    test.skip(process.env.OXE_RESOURCE_LOAD !== provider, 'Requires an authorized live account')
    const idle = idleWindow(process.env.OXE_RESOURCE_IDLE_WINDOW)
    const ownerControl = process.env.OXE_RESOURCE_IDLE_WINDOW === 'owner-control'
    const resume = process.env.OXE_RESOURCE_RESUME === '1'
    if (resume && !idle?.ttl) throw Error('Resume requires a suspension window')
    test.setTimeout(330_000 + (idle?.duration ?? 0) + (resume ? 180_000 : 0))
    const count = Number(process.env.OXE_RESOURCE_COUNT)
    const providers = conversationProviders(provider, count)
    const { app, page, root, workspaceRoot, profile } = await launchResourceApp(provider)
    try {
      expect(await app.evaluate(({ app }) => [app.getPath('userData'), process.env.OXESPACE_DB_PATH]))
        .toEqual([profile, join(root, 'oxespace.sqlite3')])
      if (idle) {
        if (process.env.OXE_RESOURCE_IDLE_WINDOW !== 'default') {
          await page.evaluate(ttl => window.oxe.thread!.setIdleSuspendMinutes!(ttl), idle.ttl)
        }
        expect(await page.evaluate(() => window.oxe.thread!.idleSuspendMinutes!())).toBe(idle.ttl)
        if (ownerControl) {
          // Deliberately conflicting policies in this disposable profile only.
          const policy = await page.evaluate(() => window.oxe.diagnostics.agentProcesses!({
            op: 'setPolicy', policy: { idleReaperEnabled: true, idleTtlMinutes: 1 }
          }))
          expect(policy).toMatchObject({ idleReaperEnabled: true, idleTtlMinutes: 1 })
        }
      }
      execFileSync('git', ['init', '--quiet'], { cwd: workspaceRoot })
      const ids = await page.evaluate(async ({ providers, rootPath }) => {
        const api = window.oxe.thread!
        const project = await api.addProject(rootPath)
        const ids = []
        for (const provider of providers) {
          const { thread } = await api.create({ projectId: project.projectId, rootPath, provider, access: 'read-only' })
          if (thread.provider !== provider || thread.rootPath !== rootPath) throw Error('Unexpected project')
          ids.push(thread.id)
        }
        return ids
      }, { providers, rootPath: workspaceRoot })
      expect(new Set(ids).size).toBe(count)
      await modeButton(page, 'thread').click({ timeout: 15000 })
      await page.locator(`[data-thread-row="${ids[0]}"] [data-list-item]`).first().click({ timeout: 10000 })
      await page.locator('[data-ui="composer"] textarea:visible').last().waitFor({ timeout: 10000 })
      const minimum = (1500 + 250 * count) * 1024 ** 2
      const deadline = Date.now() + 90_000
      while (freemem() < minimum && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 3000))
      if (freemem() < minimum) throw Error('Insufficient headroom before dispatch')
      // Control group for first-sample contention. Do not move this probe
      // into application startup or mix its time into the turn measurements.
      const primeMs = process.env.OXE_RESOURCE_PRIME === '1' ? await page.evaluate(async () => {
        const start = performance.now()
        const sample = await window.oxe.diagnostics?.resourceUsage?.()
        if (!sample || sample.availableMemory < 900 * 1024 ** 2) throw Error('Unsafe monitor warmup')
        return performance.now() - start
      }) : undefined
      await app.evaluate(() => (globalThis as Probe).resourceProbe.start())
      const result = await page.evaluate(async ids => {
        const api = window.oxe.thread!
        const samples: Array<{
          at: number; ageMs: number; queryMs: number; availableMemory: number; memoryBytes: number
          privateResidentBytes?: number; privateCommitBytes?: number; processes: number; partial: boolean
          warming: boolean; cpuPercent: number
          groups: AgentCostGroup[]
        }> = []
        const instances = new Map<number, number>()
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
              const groups = sample.groups.map(({ kind, rootPid, threadId, processes, memoryBytes, privateResidentBytes, agentRoles }) => {
                const index = kind === 'agent' && threadId ? ids.indexOf(threadId) : -1
                if (index >= 0 && !instances.has(rootPid)) instances.set(rootPid, instances.size)
                return { kind, conversation: index < 0 ? undefined : index, processes, memoryBytes, privateResidentBytes,
                  instance: index < 0 ? undefined : instances.get(rootPid),
                  agentRoles: agentRoles?.map(({ role, processes, memoryBytes, privateResidentBytes, pssBytes }) =>
                    ({ role, processes, memoryBytes, privateResidentBytes, pssBytes })) }
              })
              if (groups.reduce((n, group) => n + group.processes, 0) !== processes) throw Error('Inconsistent PID totals')
              samples.push({ at, ageMs: Date.now() - at, queryMs, availableMemory, memoryBytes, privateResidentBytes,
                privateCommitBytes, processes, partial, warming, cpuPercent, groups })
            }
            await new Promise(resolve => setTimeout(resolve, 550))
          }
        }
        const first = ids.map(() => 0)
        const start = performance.now()
        // Only the first thread is displayed. A missing stream in a background
        // thread is expected. Check the synthetic reply independently of IPC.
        const visible = { firstTextIpcArrivalMs: null as number | null, replyFrameMs: null as number | null,
          promptFrameMs: null as number | null, firstIpcTransitMs: null as number | null }
        let frame = 0
        const row = (selector: string) => Array.from(document.querySelectorAll<HTMLElement>(selector))
          .find(el => el.textContent?.includes('AZUL-100') && el.getClientRects().length > 0)
        const observer = new MutationObserver(() => {
          if (frame || document.visibilityState !== 'visible') return
          frame = requestAnimationFrame(() => {
            frame = 0
            if (document.visibilityState !== 'visible') return
            if (visible.promptFrameMs === null && row('.thread-message-user')) visible.promptFrameMs = performance.now() - start
            if (row('.thread-message-assistant')) {
              visible.replyFrameMs = performance.now() - start
              observer.disconnect()
            }
          })
        })
        observer.observe(document.body, { subtree: true, childList: true, characterData: true })
        const stop = api.onStream!(event => {
          const index = ids.indexOf(event.threadId)
          if (index >= 0 && event.chunks.length) first[index] ||= Math.round(performance.now() - start)
          if (index === 0 && visible.firstTextIpcArrivalMs === null && event.chunks.some(chunk => chunk.text.length)) {
            const now = performance.now()
            visible.firstTextIpcArrivalMs = now - start
            const ipc = event.sentAt === undefined ? NaN : performance.timeOrigin + now - event.sentAt
            if (ipc >= 0 && ipc < 60_000) visible.firstIpcTransitMs = ipc
          }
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
          return { accepted, ok, visible, first: first.map(value => value || null), observedEndMs: ids.map(id => finished.get(id)), samples, polls, maxQueryMs, elapsedMs }
        } finally { observer.disconnect(); cancelAnimationFrame(frame); stop() }
      }, ids)
      const timings = await app.evaluate(() => (globalThis as Probe).resourceProbe.finish())
      console.log(JSON.stringify({ provider, providers, count, ...result, activeRoleCosts: roleCosts(result.samples), timings: { ...timings, primeMs } }))
      expect(result.accepted).toBe(count)
      expect(result.ok).toEqual(ids.map(() => true))
      expect(timings.launches.some(s => s.stage === 'prepared')).toBe(true)
      expect(timings.launches.some(s => s.stage === 'connected')).toBe(true)
      const started = timings.launches.filter(s => s.stage === 'factoryStart')
      expect(new Set(started.map(s => s.id)).size).toBe(count)
      for (const { id } of started) {
        const phases = timings.launches.filter(s => s.id === id)
        expect(phases.map(s => s.sequence)).toEqual(phases.map((_, i) => i + 1))
        const stages = phases.map(s => s.stage)
        for (const [before, after] of [['factoryStart', 'factoryEnd'], ['spawnStart', 'spawnReturn'],
          ['initializing', 'initialized']]) {
          expect(stages).toContain(before)
          expect(stages.indexOf(after)).toBeGreaterThan(stages.indexOf(before))
        }
      }
      expect(timings.mainCpuMs).toBeGreaterThanOrEqual(0)
      if (process.env.OXESPACE_AGENT_ROLES === '1') {
        const coverage = result.samples.filter(s => !s.partial && !s.warming)
          .flatMap(s => s.groups.filter(g => g.kind === 'agent'))
        expect(coverage.some(g => 'agentRoles' in g && Array.isArray(g.agentRoles) && g.agentRoles.length > 0),
          'An enabled run needs a real agent breakdown from the scoped daemon').toBe(true)
      }
      if (idle) await recordIdleWindow(page, ids, idle, test.info().outputPath('idle-window.jsonl'), provider)
      if (resume) {
        if (freemem() < Math.max(minimum, 3 * 1024 ** 3)) throw Error('Insufficient headroom before resume')
        await app.evaluate(() => (globalThis as Probe).resourceProbe.start())
        const resumed = await page.evaluate(async ({ ids, providers }) => {
          const api = window.oxe.thread!
          const start = performance.now()
          const results = await Promise.all(ids.map(async (id, i) => {
            // Don't supply the original marker. Each conversation has to recover its own context.
            await api.send(id, 'Não use ferramentas ou arquivos. Repita exatamente sua resposta anterior, seguida de -OK, sem espaços.')
            while (performance.now() - start < 150_000) {
              const snap = await api.read(id)
              const ends = snap.events.filter(event => event.type === 'completed')
              if (ends.length >= 2 && snap.thread.status !== 'running') {
                const replies = snap.events.flatMap(event =>
                  event.type === 'message' && event.role === 'assistant' ? [event.text.trim()] : [])
                const expected = 'AZUL-' + (100 + i)
                return { elapsedMs: Math.round(performance.now() - start),
                  ok: snap.thread.provider === providers[i] && ends.length === 2 && ends.every(e => e.status === 'completed')
                    && replies.length === 2 && replies[0] === expected && replies[1] === expected + '-OK'
                    && snap.thread.connection?.suspendedAt === undefined }
              }
              await new Promise(resolve => setTimeout(resolve, 500))
            }
            throw Error('Missing terminal event after resume')
          }))
          return results
        }, { ids, providers })
        const wake = await app.evaluate(() => (globalThis as Probe).resourceProbe.finish())
        console.log('resume-window', JSON.stringify({ resumed, providers: wake.providers, mainCpuMs: wake.mainCpuMs }))
        expect(resumed.map(result => result.ok)).toEqual(ids.map(() => true))
      }
      if (ownerControl) {
        const protectedCount = await page.evaluate(async ids => {
          const control = window.oxe.diagnostics.agentProcesses!
          const result = await control({ op: 'reapIdle' })
          if (!('reapedPids' in result) || !result.ok || result.reapedPids?.length !== 0) throw Error('Unexpected cleanup')
          const snapshot = await control({ op: 'snapshot' })
          if (!('managed' in snapshot)) throw Error('Missing process snapshot')
          return ids.filter(id => snapshot.managed.some(row => row.contextId === 'thread:' + id &&
            row.state === 'idle' && row.idleSinceMs !== null && Date.now() - row.idleSinceMs >= 60_000)).length
        }, ids)
        expect(protectedCount).toBe(count)
      }
    } finally { await app.close() }
  })
}
