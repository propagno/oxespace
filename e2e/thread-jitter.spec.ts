import { modeButton } from './helpers/modes'
import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { launchApp, openDemoWorkspace, resizeWindow } from './helpers/launch'
import { installThreadFixtures, registerThreadProject, sendOpeningMessage } from './helpers/thread-fixtures'

/**
 * The conversation must stay still while the person types and when a turn
 * finishes. Every frame records how far the end of the conversation is from
 * the bottom of the visible area; while following the conversation it must
 * stay at the bottom (a jump away and back is the "tremble").
 */

const NOW = Date.UTC(2026, 9, 14, 12, 0, 0)
const code = '```ts\n' + Array.from({ length: 8 }, (_, line) => `const value${line} = compute(${line}) // ${'x'.repeat(30)}`).join('\n') + '\n```'

function history(turns: number): unknown[] {
  const events: unknown[] = []
  for (let turn = 0; turn < turns; turn++) {
    events.push({ type: 'message', id: `u${turn}`, role: 'user', text: `Question ${turn}: how should the module ${turn} handle retries?` })
    events.push({ type: 'tool', id: `t${turn}`, name: 'commandExecution', state: 'completed', detail: 'npm test', output: 'ok', exitCode: 0 })
    events.push({ type: 'message', id: `a${turn}`, role: 'assistant', text: `Answer ${turn}.\n\n- First point about retries.\n- Second point with more words so the line wraps on narrower windows.\n\n${code}` })
    events.push({ type: 'completed', status: 'completed' })
  }
  return events
}

async function apply(app: ElectronApplication, state: { status: string; events: unknown[]; extra?: Record<string, unknown> }): Promise<void> {
  await app.evaluate((_context, payload) => { (globalThis as unknown as Record<string, (s: unknown) => void>).applyThreadState(payload) }, { title: 'Retries', provider: 'claude', ...state })
}

async function startSampling(page: Page): Promise<void> {
  await page.evaluate(() => {
    const timeline = document.querySelector<HTMLElement>('.thread-timeline')!
    const samples: number[] = []
    const w = window as unknown as { __jitter: { samples: number[]; stop: boolean } }
    w.__jitter = { samples, stop: false }
    const tick = () => {
      if (w.__jitter.stop) return
      samples.push(Math.round(timeline.scrollHeight - timeline.scrollTop - timeline.clientHeight))
      ;(w.__jitter as unknown as { detail: string[] }).detail ??= []
      ;(w.__jitter as unknown as { detail: string[] }).detail.push(`${Math.round(timeline.scrollHeight - timeline.scrollTop - timeline.clientHeight)}|h${timeline.clientHeight}|sh${timeline.scrollHeight}|st${Math.round(timeline.scrollTop)}|ta${document.querySelector('textarea[data-thread-composer]')?.clientHeight}`)
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
}

async function stopSampling(page: Page): Promise<number[]> {
  const { samples, detail } = await page.evaluate(() => { const w = window as unknown as { __jitter: { samples: number[]; stop: boolean; detail?: string[] } }; w.__jitter.stop = true; return { samples: w.__jitter.samples, detail: w.__jitter.detail ?? [] } })
  // Every frame's geometry is printed when one frame left the bottom (OXE-494), so a CI failure carries its own diagnosis.
  if (process.env.JITTER_DEBUG || samples.some(distance => distance > 1)) console.log('jitter-detail', detail.join(' '))
  return samples
}

test('the conversation stays at the bottom while typing and when a turn finishes', async () => {
  test.setTimeout(180_000)
  const { app, page, workspaceRoot } = await launchApp({ appearance: 'dark' })
  try {
    await resizeWindow(app, 1280, 800)
    await installThreadFixtures(app, workspaceRoot)
    await openDemoWorkspace(page, workspaceRoot)
    await registerThreadProject(app, page, workspaceRoot)
    await modeButton(page, 'thread').click()
    await page.getByRole('button', { name: 'New conversation in repo' }).click()
    await sendOpeningMessage(app, page)
    await page.locator('.thread-timeline').waitFor()
    const base = history(30)
    await apply(app, { status: 'idle', events: base })
    await expect(page.locator('.thread-view')).toContainText('Answer 29.')
    await page.waitForTimeout(800)

    // Typing, including new lines that grow the composer.
    const composer = page.locator('textarea[data-thread-composer="true"]')
    await composer.click()
    await startSampling(page)
    for (const word of ['Please', 'check', 'the', 'retry', 'logic', 'again']) {
      await composer.pressSequentially(`${word} `, { delay: 25 })
      await page.keyboard.press('Shift+Enter')
    }
    await page.waitForTimeout(400)
    const typing = await stopSampling(page)
    await composer.fill('')

    // A running turn, streaming text, then the final answer and the turn folding.
    const prompt = { type: 'message', id: 'u-live', role: 'user', text: 'Add jitter to the retries.' }
    const turns = [{ id: 'turn-live', nativeId: 'n', sequence: 1, startedAt: NOW, status: 'running', configuration: {} }]
    await apply(app, { status: 'running', events: [...base, prompt], extra: { turns, connection: { state: 'connected', attempt: 0, changedAt: NOW, lastNativeSignalAt: NOW } } })
    await page.waitForTimeout(500)
    await startSampling(page)
    const live: unknown[] = [prompt]
    for (let step = 0; step < 6; step++) {
      live.push({ type: 'tool', id: `live-tool-${step}`, name: 'commandExecution', state: 'completed', detail: `npm test -- part ${step}`, output: 'ok', exitCode: 0 })
      await apply(app, { status: 'running', events: [...base, ...live], extra: { turns } })
      await page.waitForTimeout(120)
    }
    await apply(app, { status: 'idle', events: [...base, ...live, { type: 'message', id: 'a-live', role: 'assistant', text: `Done: retries now back off with jitter.\n\n${code}` }, { type: 'completed', status: 'completed' }], extra: { turns: [{ ...turns[0], status: 'completed' }], lastTurnStatus: 'completed' } })
    await page.waitForTimeout(800)
    const finishing = await stopSampling(page)

    // At rest, with the composer at its tallest, nothing may keep moving: the virtual rows once fed back a new
    // size on every frame and the conversation shook forever.
    await page.locator('textarea[data-thread-composer="true"]').fill(Array.from({ length: 12 }, (_, line) => `line ${line}`).join('\n'))
    await page.waitForTimeout(500)
    const heights = await page.locator('.thread-timeline').evaluate(async element => {
      const values = new Set<number>()
      for (let frame = 0; frame < 60; frame++) { await new Promise(resolve => requestAnimationFrame(resolve)); values.add(element.scrollHeight * 100000 + Math.round(element.scrollTop)) }
      return values.size
    })
    expect(heights).toBe(1)

    const away = (samples: number[]) => samples.filter(distance => distance > 1)
    console.log('jitter', { typing: { frames: typing.length, away: away(typing) }, finishing: { frames: finishing.length, away: away(finishing) } })
    expect(away(typing)).toEqual([])
    expect(away(finishing)).toEqual([])
  } finally {
    await app.close()
  }
})


for (const [locale, appearance, width] of [['en', 'dark', 1280], ['pt-BR', 'light', 1040]] as const) {
  test(`a sent prompt stays mounted across a delayed snapshot and delivery acknowledgement (${locale}, ${appearance})`, async () => {
    test.setTimeout(120_000)
    const { app, page, workspaceRoot } = await launchApp({ appearance, locale })
    try {
      await resizeWindow(app, width, 800)
      await installThreadFixtures(app, workspaceRoot)
      await openDemoWorkspace(page, workspaceRoot)
      await registerThreadProject(app, page, workspaceRoot)
      await modeButton(page, 'thread').click()
      await page.getByRole('button', { name: locale === 'pt-BR' ? 'Nova conversa em repo' : 'New conversation in repo' }).click()
      await sendOpeningMessage(app, page)
      const base = history(30)
      await apply(app, { status: 'idle', events: base })
      await expect(page.locator('.thread-view')).toContainText('Answer 29.')
      const composer = page.locator('textarea[data-thread-composer="true"]')
      const text = 'Check the final retry and report the outcome.'
      await composer.click()
      await page.evaluate((marker) => {
        const state = { input: [] as number[], frames: [] as number[][], stop: false }
        Object.assign(window, { sendFrames: state })
        const box = document.querySelector('textarea[data-thread-composer]')!
        box.addEventListener('input', () => {
          const start = performance.now()
          requestAnimationFrame(() => state.input.push(performance.now() - start))
        })
        box.addEventListener('keydown', event => {
          if ((event as KeyboardEvent).key !== 'Enter') return
          const start = performance.now()
          let first: Element | undefined
          const tick = () => {
            if (state.stop || performance.now() - start > 12000) return
            const matches = [...document.querySelectorAll('.thread-message-user')].filter(el => el.textContent?.includes(marker))
            const el = matches[0]
            first ??= el
            const rect = el?.getBoundingClientRect()
            const area = document.querySelector('.thread-timeline')!.getBoundingClientRect()
            state.frames.push([performance.now() - start, matches.length, rect?.top ?? -1,
              Number(el === first), Number(!!rect && rect.bottom > area.top && rect.top < area.bottom)])
            requestAnimationFrame(tick)
          }
          requestAnimationFrame(tick)
        }, { capture: true })
      }, text)
      await composer.pressSequentially(text, { delay: 20 })
      await expect(composer).toHaveValue(text)
      await app.evaluate(({ ipcMain }) => {
        ipcMain.removeHandler('thread:send')
        ipcMain.handle('thread:send', async (_e, _id, value) => {
          ;(globalThis as unknown as { e2eThreadSends: string[] }).e2eThreadSends.push(value)
          await new Promise(resolve => setTimeout(resolve, 350))
        })
      })
      await composer.press('Enter')
      await expect(page.locator('.thread-message-user').filter({ hasText: text })).toHaveCount(1)
      // IPC success can precede the updated history. Hold the stale read for several frames.
      await page.waitForTimeout(600)
      const prompt = { type: 'message', role: 'user', id: 'u-test', text }
      const startedAt = Date.now()
      const send = async (state: string) => app.evaluate((_ctx, payload) => {
        ;(globalThis as unknown as { applyThreadState: (value: unknown) => void }).applyThreadState(payload)
      }, { status: 'running', title: 'Retries', provider: 'claude', events: [...base, prompt],
        deliveries: { 'u-test': { state, updatedAt: Date.now() } },
        turns: [{ id: 'u-test', sequence: 31, startedAt, status: 'running', configuration: {} }] })
      await send('sending')
      const delivery = page.locator('.thread-delivery-note.is-sending')
      await expect(delivery).toBeVisible()
      await page.waitForTimeout(320)
      await send('delivered')
      await expect(delivery).toHaveCount(0)
      await page.waitForTimeout(400)
      const { input, frames } = await page.evaluate(() => {
        const state = (window as unknown as { sendFrames: { input: number[]; frames: number[][]; stop: boolean } }).sendFrames
        state.stop = true
        return state
      })
      const shown = frames.slice(frames.findIndex(f => f[4]))
      const positions = shown.filter(f => f[4]).map(f => f[2])
      const drift = Math.max(...positions) - Math.min(...positions)
      console.log('send-frames', JSON.stringify({ locale, width, inputCount: input.length, inputFrameP95: input.sort((a,b) => a-b)[Math.ceil(input.length * .95)-1],
        submitFrame: shown[0]?.[0], drift, missing: shown.filter(f => !f[4]).length, frames: shown.length,
        positions: [...new Set(positions)].slice(0, 12) }))
      expect(input.length).toBeGreaterThan(20)
      expect(shown.length).toBeGreaterThan(5)
      expect(shown.filter(f => f[1] !== 1 || !f[4])).toEqual([])
      expect(shown.every(f => f[3])).toBe(true)
      expect(drift).toBeLessThanOrEqual(2)
      expect(await app.evaluate(() => (globalThis as unknown as { e2eThreadSends: string[] }).e2eThreadSends)).toEqual(['Start', text])

      await page.screenshot({ path: test.info().outputPath('sent.png') })

      // Sending while reading an older answer must not forcibly resume tail-follow.
      await apply(app, { status: 'idle', events: [...base, prompt, { type: 'completed', status: 'completed' }] })
      await expect(page.locator('.thread-live-activity')).toHaveCount(0)
      const timeline = page.locator('.thread-timeline')
      await timeline.hover()
      await page.mouse.wheel(0, -720)
      const distance = () => timeline.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight)
      await expect.poll(distance).toBeGreaterThan(400)
      await composer.fill('Keep my reading position.')
      const anchor = await timeline.evaluate(el => {
        const top = el.getBoundingClientRect().top
        const row = [...el.querySelectorAll<HTMLElement>('[data-thread-row]')].find(item => item.getBoundingClientRect().bottom > top + 50)!
        return { key: row.dataset.threadRow, y: row.getBoundingClientRect().top }
      })
      await composer.press('Enter')
      await expect(composer).toHaveValue('')
      const second = { ...prompt, id: 'u-next', text: 'Keep my reading position.' }
      await apply(app, { status: 'running', events: [...base, prompt, { type: 'completed', status: 'completed' }, second] })
      await expect(page.locator('.thread-live-activity')).toBeVisible()
      await page.waitForTimeout(600)
      const y = await timeline.evaluate((el, key) => [...el.querySelectorAll<HTMLElement>('[data-thread-row]')]
        .find(item => item.dataset.threadRow === key)?.getBoundingClientRect().top, anchor.key)
      expect(y).toBeDefined()
      console.log('reading-anchor', JSON.stringify({ locale, drift: Math.abs(y! - anchor.y) }))
      expect(Math.abs(y! - anchor.y)).toBeLessThanOrEqual(2)
      expect(await distance()).toBeGreaterThan(400)
    } finally {
      await app.close()
    }
  })
}
