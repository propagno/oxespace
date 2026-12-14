import { writeFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { launchApp, openDemoWorkspace } from './helpers/launch'
import { installThreadFixtures, openThreadWithState, registerThreadProject } from './helpers/thread-fixtures'

type Probe = Record<'enter' | 'ipc' | 'user' | 'first' | 'streamFrame' | 'end' | 'chunks' | 'typed', number> &
  { frames: number[]; waits: number[]; arrivals: number[]; markers: string[] }
type ProbeWindow = Window & { chatProbe: Probe; firstDelivery: Promise<void> }

// The first frame containing the marker is a proxy for presentation, not a GPU timestamp.
test('OxeChat conversation from Enter through live IPC to visible frames', async () => {
  test.skip(process.env.OXE_CHAT_BENCH !== '1', 'Opt-in Electron benchmark')
  test.setTimeout(180_000)
  const { app, page, workspaceRoot } = await launchApp({ realClock: true })
  try {
    await installThreadFixtures(app, workspaceRoot)
    await openDemoWorkspace(page, workspaceRoot)
    await registerThreadProject(app, page, workspaceRoot)
    await openThreadWithState(app, page, workspaceRoot, 'conversation')
    await page.locator('.thread-message-assistant').first().waitFor()
    await page.bringToFront()
    await app.evaluate(({ ipcMain }) => {
      const apply = (globalThis as unknown as { applyThreadState: (state: unknown) => void }).applyThreadState
      ipcMain.removeHandler('thread:send')
      ipcMain.handle('thread:send', (event, threadId: string, text: string) => {
        const id = 'reply-' + text
        const answer = { type: 'message', role: 'assistant', id, text: '' }
        const events = [{ type: 'message', role: 'user', id: text, text }, answer]
        // Publish immutable snapshots. The actual stream makes the first
        // answer available immediately, then persists deltas every 80 ms.
        const update = (status: string) => apply({ status, title: 'Local benchmark', events: events.map(row => ({ ...row })) })
        update('running')
        const chunks = ['Resposta' + text, ...Array.from({ length: 20 }, (_, i) => ' item' + i),
          '\n\n```ts\n', 'const n = 42\n', '```\n\n', 'Fim' + text]
        let at = 0
        let published = 0
        const timer = setInterval(() => {
          if (event.sender.isDestroyed()) { clearInterval(timer); return }
          const part = chunks.shift()!
          event.sender.send('thread:stream', { threadId, chunks: [{ id, at, text: part }] })
          at += part.length
          answer.text += part
          const now = performance.now()
          if (!published || now - published >= 80) {
            published = now
            update('running')
          }
          if (!chunks.length) {
            clearInterval(timer)
            setTimeout(() => update('idle'), 300)
          }
        }, 24)
      })
    })
    const composer = page.locator('[data-ui="composer"] textarea:visible').last()
    const samples: number[][] = []
    const waits: number[] = []
    const arrivals: number[] = []
    const frameGaps: number[] = []
    const runs = Number(process.env.OXE_CHAT_RUNS ?? 10)
    expect(Number.isInteger(runs) && runs > 0 && runs <= 100).toBe(true)
    for (let i = 0; i <= runs; i++) {
      const prompt = 'Probe' + i + 'X'
      await composer.fill(prompt)
      await page.evaluate(key => {
        const state: Probe = { enter: 0, user: 0, ipc: 0, first: 0, streamFrame: 0, end: 0, frames: [], chunks: 0, waits: [], arrivals: [], typed: 0, markers: [] }
        const pending = new Map<string, number>()
        let last = 0
        let delivered!: () => void
        const firstDelivery = new Promise<void>(resolve => { delivered = resolve })
        Object.assign(window, { chatProbe: state, firstDelivery })
        const stop = window.oxe.thread!.onStream!(event => {
          for (const chunk of event.chunks) {
            if (chunk.id !== 'reply-' + key) continue
            const now = performance.now()
            if (!state.ipc) { state.ipc = now; delivered() }
            if (last) state.arrivals.push(now - last)
            last = now
            // Track unambiguous text markers only. Markdown fences need not appear in the DOM.
            if (chunk.text.startsWith(' item')) pending.set(chunk.text.trim(), now)
            state.chunks++
            if (chunk.text === 'Fim' + key) stop()
          }
        })
        let previous = ''
        const visible = (selector: string, marker: string) => {
          const element = Array.from(document.querySelectorAll(selector)).reverse().find(el => el.textContent?.includes(marker))
          if (!element) return ''
          const rect = element.getBoundingClientRect()
          return rect.width && rect.bottom > 0 && rect.top < innerHeight ? element.textContent! : ''
        }
        const read = () => {
          const now = performance.now()
          if (!state.user && visible('.thread-message-user', key)) state.user = now
          const body = visible('.thread-message-assistant', 'Resposta' + key)
          // A snapshot read can win the race with the stream notification.
          // Preserve the actual first frame and measure the first frame showing
          // the streamed prefix after its receipt separately, even if unchanged.
          if (body && state.ipc) state.streamFrame ||= now
          if (body && body !== previous) {
            state.first ||= now
            state.frames.push(now)
            previous = body
            // textContent concatenates the last paragraph and the code
            // block without whitespace. Match whole numeric IDs even when
            // the first observed frame already contains the adjacent block.
            state.markers = body.match(/\bitem\d+/g) ?? []
            if (body.includes('Fim' + key)) state.end = now
          }
          if (body && pending.size) {
            for (const [marker, arrived] of pending) {
              if (state.markers.includes(marker)) {
                state.waits.push(now - arrived)
                pending.delete(marker)
              }
            }
          }
          if (!state.end && now - state.enter < 8000) requestAnimationFrame(read)
        }
        window.addEventListener('keydown', () => {
          state.enter = performance.now()
          window.addEventListener('keydown', function onKey(event) {
            if (event.key !== 'x' || !(event.target instanceof HTMLTextAreaElement)) return
            window.removeEventListener('keydown', onKey, true)
            const field = event.target
            const started = performance.now()
            // A frame can run between keydown and Chromium committing the input.
            // Keep keydown as time zero and require a visible draft before stream end.
            field.addEventListener('input', () => {
              requestAnimationFrame(() => {
                if (field.isConnected && field.value === 'x' && !state.end) state.typed = performance.now() - started
              })
            }, { once: true })
          }, true)
          requestAnimationFrame(read)
        }, { capture: true, once: true })
      }, prompt)
      await composer.press('Enter')
      // Start typing on delivery. Waiting for paint first can consume the
      // entire stream on a delayed renderer, before the keystroke is sent.
      // waitForFunction normally polls on animation frames. Signal the driver
      // directly from the matching IPC callback, without consuming a paint.
      await page.waitForFunction(async () => {
        await (window as unknown as ProbeWindow).firstDelivery
        return true
      }, undefined, { timeout: 8000, polling: 5 })
      // Stream IPC can precede the send acknowledgement and snapshot refresh.
      // press() can silently drop keys while the textarea is disabled.
      await expect(composer).toBeEditable()
      await composer.press('x')
      await page.waitForFunction(() => (window as unknown as ProbeWindow).chatProbe.end, undefined, { timeout: 9000 })
      const s = await page.evaluate(() => (window as unknown as ProbeWindow).chatProbe)
      expect(s.chunks).toBe(25)
      expect(s.markers).toEqual(Array.from({ length: 20 }, (_, index) => 'item' + index))
      expect(s.waits).toHaveLength(20)
      await expect(composer).toHaveValue('x')
      expect(s.typed, 'Draft frame during stream, run ' + i + ', stream duration ' + (s.end - s.first)).toBeGreaterThan(0)
      expect(s.user).toBeGreaterThanOrEqual(s.enter)
      expect(s.ipc).toBeGreaterThanOrEqual(s.enter)
      expect(s.first).toBeGreaterThanOrEqual(s.enter)
      expect(s.streamFrame).toBeGreaterThanOrEqual(s.ipc)
      expect(s.streamFrame).toBeGreaterThanOrEqual(s.first)
      expect(s.streamFrame).toBeLessThanOrEqual(s.end)
      expect(s.frames.length).toBeGreaterThan(1)
      const gaps = s.frames.slice(1).map((t, index) => t - s.frames[index])
      if (i) {
        samples.push([s.user - s.enter, s.ipc - s.enter, s.streamFrame - s.ipc, s.first - s.enter, Math.max(...gaps), s.end - s.enter, s.typed, Math.max(0, s.ipc - s.first)])
        waits.push(...s.waits)
        arrivals.push(...s.arrivals)
        frameGaps.push(...gaps)
      }
      await page.waitForTimeout(500)
    }
    const columns = ['enter-user', 'enter-ipc', 'ipc-frame', 'enter-frame', 'worst-gap', 'enter-end', 'typing', 'snapshot-lead']
    const metrics = columns.map((label, index) => ({ label, times: samples.map(row => row[index]) }))
    metrics.push({ label: 'ipc-item-frame', times: waits }, { label: 'ipc-gap', times: arrivals }, { label: 'frame-gap', times: frameGaps })
    if (process.env.OXE_CHAT_REPORT === '1') {
      writeFileSync('reports/chat-samples.json', JSON.stringify({
        probe: 2, commit: process.env.GITHUB_SHA, platform: process.platform, arch: process.arch,
        warmups: 1, runs, unit: 'ms', metrics
      }))
    }
    for (const { label, times } of metrics) {
      times.sort((a, b) => a - b)
      const p = (q: number) => times[Math.ceil(times.length * q) - 1].toFixed(1)
      console.log(label, 'n', times.length, 'p50', p(0.5), 'p95', p(0.95), 'p99', p(0.99), 'max', p(1), 'ms')
    }
  } finally {
    await app.close()
  }
})
