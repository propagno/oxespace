import { test, expect } from '@playwright/test'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { launchApp } from './helpers/launch'
import { modeButton } from './helpers/modes'

import type { ChatStage } from '../electron/main/services/conversation/chat-timing'

type MainSample = Partial<Record<ChatStage, number>>
type SampleHost = {
  chatMainSample: MainSample
  chatLaunches: { id: number; sequence: number; stage: string; elapsedMs: number }[]
  chatNativeCounts: Record<string, number>
}

test('OxeChat live Codex conversation in a disposable project', async () => {
  test.skip(process.env.OXE_CHAT_LIVE !== 'codex', 'Uses the signed-in Codex account')
  test.setTimeout(900_000)
  const { app, page, root, workspaceRoot } = await launchApp({
    realClock: true, env: { OXE_CHAT_LIVE: 'codex', OXESPACE_E2E_MOCK_NATIVE: '0', OXESPACE_DISABLE_AUTO_UPDATE: '1' }
  })
  try {
    const paths = await app.evaluate(({ app }) => [app.getPath('userData'), process.env.OXESPACE_DB_PATH])
    expect(paths).toEqual([join(root, 'user-data'), join(root, 'oxespace.sqlite3')])
    execFileSync('git', ['init', '--quiet'], { cwd: workspaceRoot })
    const top = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: workspaceRoot, encoding: 'utf8' })
    expect(realpathSync(top.trim())).toBe(realpathSync(workspaceRoot))
    const dir = join(workspaceRoot, 'chat')
    mkdirSync(dir)
    for (let i = 0; i < 300; i++) writeFileSync(join(workspaceRoot, 'outside-' + i + '.txt'), 'synthetic sibling')
    const id = await page.evaluate(async dir => {
      const api = window.oxe.thread!
      const project = await api.addProject(dir)
      const result = await api.create({ projectId: project.projectId, rootPath: dir, provider: 'codex', access: 'read-only' })
      if (result.thread.provider !== 'codex' || result.thread.rootPath !== dir) throw Error('Unexpected project')
      return result.thread.id
    }, dir)
    await modeButton(page, 'thread').click({ timeout: 15000 })
    await page.locator(`[data-thread-row="${id}"] [data-list-item]`).first().click({ timeout: 10000 })
    const composer = page.locator('[data-ui="composer"] textarea:visible').last()
    await composer.waitFor({ timeout: 10000 })
    console.log('Isolated profile and real Codex conversation ready')
    const sidebar = page.locator(`[data-thread-row="${id}"] [data-list-item]`).first()
    const liveActivity = page.locator('[data-ui="live-activity"]')
    const queue = process.env.OXE_CHAT_QUEUE === '1'
    const prompts = queue ? [
      'Responda com 18 linhas numeradas de uma tabela Markdown sobre frutas fictícias, com nome, cor e sabor. Termine com ALFA-73.'
    ] : [
      'Responda somente com o texto ALFA-73.',
      'Crie uma tabela Markdown de 60 linhas numeradas com nomes de cidades imaginárias e clima. Termine com BETA-74.',
      'Escreva três blocos de código TypeScript, SQL e Rust sobre clima com 10 linhas cada, seguidos por uma síntese da tabela anterior. Termine com GAMA-75.',
      'Retome a primeira resposta da conversa e cite a primeira cidade da tabela, em uma frase. Termine com DELTA-76.'
    ]
    for (const [index, prompt] of prompts.entries()) {
      await composer.fill('Teste sintético. Não use ferramentas nem acesse arquivos. ' + prompt)
      await app.evaluate(() => {
        const host = globalThis as unknown as SampleHost
        host.chatMainSample = {}
        host.chatLaunches = []
        host.chatNativeCounts = {}
      })
      await page.evaluate(threadId => {
        const metric = { start: 0, user: 0, ipc: 0, first: 0, last: 0, chunks: 0, frames: 0, chars: 0, maxGap: 0,
          dom: 0, firstChunk: 0, beforeFrame: 0, blockingMs: 0, maxRaf: 0 }
        let lastTick = 0
        const observer = PerformanceObserver.supportedEntryTypes.includes('longtask')
          ? new PerformanceObserver(list => {
            for (const task of list.getEntries()) {
              if (!metric.ipc) continue
              const overlap = Math.min(task.startTime + task.duration, metric.first || performance.now()) - Math.max(task.startTime, metric.ipc)
              if (overlap > 0) metric.blockingMs += overlap
            }
          }) : undefined
        observer?.observe({ type: 'longtask' })
        const users = () => document.querySelectorAll('.thread-message-user')
        const userCount = users().length
        const output = () => document.querySelectorAll('.thread-message-assistant')
        const count = output().length
        const visible = (element: Element) => {
          const rect = element.getBoundingClientRect()
          return rect.width > 0 && rect.height > 0 && rect.top < innerHeight && rect.bottom > 0 &&
            rect.left < innerWidth && rect.right > 0 && element.checkVisibility({ opacityProperty: true, visibilityProperty: true })
        }
        let previous = ''
        const stop = window.oxe.thread!.onStream!(event => {
          if (event.threadId !== threadId) return
          if (!metric.ipc) {
            metric.ipc = performance.now()
            metric.firstChunk = event.chunks[0]?.text.length ?? 0
            lastTick = metric.ipc
          }
          if (!metric.first) metric.beforeFrame += event.chunks.length
          metric.chunks += event.chunks.length
          for (const chunk of event.chunks) metric.chars += chunk.text.length
        })
        let frame = 0
        const tick = () => {
          if (!metric.user) {
            const rows = users()
            if (rows.length > userCount && visible(rows[userCount])) metric.user = performance.now()
          }
          const messages = output()
          const reply = messages[count]
          if (metric.ipc && !metric.first) {
            const now = performance.now()
            metric.maxRaf = Math.max(metric.maxRaf, now - lastTick)
            lastTick = now
            if (reply?.textContent) metric.dom ||= now
          }
          const text = reply && visible(reply) ? reply.textContent : ''
          if (text && text !== previous) {
            const now = performance.now()
            metric.first ||= now
            if (metric.last) metric.maxGap = Math.max(metric.maxGap, now - metric.last)
            metric.last = now
            metric.frames++
            previous = text
          }
          frame = requestAnimationFrame(tick)
        }
        window.addEventListener('keydown', () => { metric.start = performance.now(); tick() }, { capture: true, once: true })
        Object.assign(window, { finishProbe: () => { cancelAnimationFrame(frame); observer?.disconnect(); stop(); return metric } })
      }, id)
      console.log('Submitting', index + 1)
      await composer.press('Enter')
      if (queue) {
        await expect.poll(() => page.evaluate(async id => (await window.oxe.thread!.list()).find(t => t.id === id)?.status, id),
          { timeout: 30000 }).toBe('running')
        await expect(sidebar).toHaveAttribute('data-status', 'running')
        await expect(liveActivity).toBeVisible()
        await composer.fill('Não use ferramentas. Escreva um bloco TypeScript de 10 linhas sobre frutas. Termine com FILA-83.')
        await composer.press('Enter')
        await expect(page.locator('.thread-queued-row').first()).toBeVisible({ timeout: 10000 })
        console.log('Queue visible during first turn')
      }
      await expect.poll(() => page.evaluate(async ({ id, index }) => {
        const api = window.oxe.thread!
        const summary = (await api.list()).find(t => t.id === id)
        if (!summary || summary.status === 'running') return { ready: false }
        const snap = await api.read(id)
        return { status: snap.thread.status, turns: snap.turns?.length, ready: snap.thread.status !== 'running' &&
          (snap.turns?.length ?? 0) > index && snap.turns?.at(-1)?.status !== 'running' }
      }, { id, index: queue ? 1 : index }), { timeout: 240_000, intervals: [750] }).toMatchObject({ ready: true })
      await page.waitForTimeout(250)
      const result = await page.evaluate(async id => {
        const snap = await window.oxe.thread!.read(id)
        const metric = (window as unknown as { finishProbe: () => Record<string, number> }).finishProbe()
        const done = snap.events.filter(e => e.type === 'completed').at(-1)
        const reply = snap.events.filter(e => e.type === 'message' && e.role === 'assistant').at(-1)
        const text = reply?.type === 'message' ? reply.text : ''
        return { status: done?.status ?? snap.turns?.at(-1)?.status, error: done?.errorCode, model: snap.thread.model,
          userMs: metric.user ? Math.round(metric.user - metric.start) : null,
          ipcToFrameMs: metric.first && metric.ipc ? Math.round(metric.first - metric.ipc) : null,
          ipcMs: metric.ipc ? Math.round(metric.ipc - metric.start) : null,
          frameMs: metric.first ? Math.round(metric.first - metric.start) : null,
          firstChunkChars: metric.firstChunk, chunksBeforeFrame: metric.beforeFrame,
          ipcToDomFrameMs: metric.dom ? Math.round(metric.dom - metric.ipc) : null,
          firstFrameLongTasksMs: Math.round(metric.blockingMs), firstFrameMaxRafMs: Math.round(metric.maxRaf),
          chunks: metric.chunks, frames: metric.frames, gap: Math.round(metric.maxGap), chars: text.length,
          marker: text.match(/(ALFA-73|BETA-74|GAMA-75|DELTA-76|FILA-83)/g)?.at(-1), recall: text.includes('ALFA-73'),
          turns: snap.turns?.map(t => t.status), queue: snap.thread.queue?.length ?? 0,
          firstMarker: snap.events.some(e => e.type === 'message' && e.role === 'assistant' && e.text.includes('ALFA-73')) }
      }, id)
      const { main, launches, native } = await app.evaluate(() => {
        const host = globalThis as unknown as SampleHost
        return { main: host.chatMainSample, launches: host.chatLaunches, native: host.chatNativeCounts }
      })
      expect(launches.some(mark => mark.stage === 'persisted')).toBe(true)
      const span = (from: keyof MainSample, to: keyof MainSample) => {
        const a = main[from], b = main[to]
        return a === undefined || b === undefined ? null : Math.round((b - a) * 10) / 10
      }
      const timing = {
        sendAckMs: span('received', 'saved'),
        prepareMs: span('received', 'prepared'),
        recordMs: span('prepared', 'persisted'),
        prerequisitesMs: span('persisted', 'ready'),
        remainingConnectionMs: span('ready', 'connected'),
        adapterSendMs: span('connected', 'turnRequest'),
        runtimeMs: span('received', 'turnRequest'),
        codexWaitMs: span('turnRequest', 'delta'),
        deltaToDispatchMs: span('delta', 'dispatch')
      }
      // Initialization can overlap prerequisites and is absent on adapter reuse.
      console.log(JSON.stringify({ ...result, ...timing, launches, native, handshakeMs: span('initializing', 'initialized'),
        sessionMs: span('initialized', 'session'), reused: main.reused !== undefined,
        checkDoneMs: span('received', 'checked'), briefDoneMs: span('received', 'briefed'),
        gitReadMs: span('gitStart', 'gitRead'), baselineMs: span('persisted', 'baseline') }))
      expect(result.status).toBe('completed')
      await expect(sidebar).toHaveAttribute('data-status', 'completed')
      await expect(liveActivity).toHaveCount(0)
      expect(result.chunks).toBeGreaterThan(0)
      expect(result.frames).toBeGreaterThan(0)
      for (const elapsed of [result.userMs, result.ipcMs, result.frameMs, result.ipcToFrameMs]) {
        expect(elapsed).toBeGreaterThanOrEqual(0)
      }
      for (const elapsed of Object.values(timing)) expect(elapsed).toBeGreaterThanOrEqual(0)
      if (index === 3) expect(result.recall).toBe(true)
      expect(result.marker).toBe(queue ? 'FILA-83' : ['ALFA-73', 'BETA-74', 'GAMA-75', 'DELTA-76'][index])
      if (queue) {
        expect(result.turns).toEqual(['completed', 'completed'])
        expect(result.firstMarker).toBe(true)
        expect(result.queue).toBe(0)
      }
    }
  } finally {
    await app.close()
  }
})
