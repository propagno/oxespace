/**
 * OXE-511 diagnostic (not an acceptance gate): the gate recheck's "main process RSS growth outside V8's young
 * generation while opening 10 Threads" (e2e/perf-benchmark.spec.ts) is 10.4-10.8 MB on this branch, budget 8.
 * Same flow and same samples, with variants per launch:
 *  - `asgate`: as the benchmark (1.5 s after OxeChat shows, then the settled sample);
 *  - `late`: the "before" sample 6 s after OxeChat shows, once the render worker has started (3 s, then idle);
 *  - `noworker`: globalThis.Worker removed before OxeChat opens, so no render worker ever starts.
 * Each line says when the render worker was created against the two samples. Lines start with [MEM].
 */
import { expect, test } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { killApp, launchApp, THREAD_COUNT, waitForSettledMainMemory } from '../helpers/perf-harness'
import { modeButton } from '../helpers/modes'

const VARIANTS = (process.env.MEM_VARIANTS ?? 'asgate,asgate,asgate,asgate,asgate,noworker').split(',')

test('OXE-511 diagnostic: main process growth while opening 10 Threads', async () => {
  test.setTimeout(900_000)
  for (const [index, variant] of VARIANTS.entries()) {
    const label = `${variant}#${index + 1}`
    const { app, page, pid } = await launchApp({ mockNative: false })
    const repo = join(tmpdir(), `oxe-mem511-${Date.now()}`, 'repo')
    try {
      mkdirSync(repo, { recursive: true })
      await page.getByTestId('btn-new-workspace').waitFor({ state: 'visible' })
      await page.evaluate((noWorker) => {
        const w = window as unknown as { __workerAt: number[]; Worker?: unknown }
        w.__workerAt = []
        if (noWorker) { w.Worker = undefined; return }
        const Original = globalThis.Worker
        class Counted extends Original { constructor(url: string | URL, options?: WorkerOptions) { w.__workerAt.push(Math.round(performance.now())); super(url, options) } }
        (globalThis as unknown as { Worker: unknown }).Worker = Counted
      }, variant === 'noworker')
      const project = await page.evaluate(root => window.oxe.thread!.addProject(root), repo)
      await modeButton(page, 'thread').click()
      await page.locator('.thread-host').waitFor({ state: 'visible' })
      const shownAt = await page.evaluate(() => Math.round(performance.now()))
      await page.waitForTimeout(variant === 'late' ? 6_000 : 1_500)
      const before = await waitForSettledMainMemory(app, page)
      const beforeAt = await page.evaluate(() => Math.round(performance.now()))
      const ids = await page.evaluate(async ({ projectId, count }) => {
        const created: string[] = []
        for (let i = 0; i < count; i++) created.push((await window.oxe.thread!.create({ projectId, provider: 'claude' })).thread.id)
        return created
      }, { projectId: project.projectId, count: THREAD_COUNT })
      expect(new Set(ids).size).toBe(THREAD_COUNT)
      await expect(page.locator('.thread-navigation-item').first()).toBeVisible()
      for (let i = 0; i < THREAD_COUNT; i++) {
        if (await page.locator('.thread-show-more').count()) await page.locator('.thread-show-more').click()
        await page.locator('.thread-navigation-item').nth(i).click()
        await page.locator('.thread-timeline').waitFor()
      }
      await page.waitForTimeout(1_500)
      const after = await waitForSettledMainMemory(app, page)
      const afterAt = await page.evaluate(() => Math.round(performance.now()))
      const workerAt = await page.evaluate(() => (window as unknown as { __workerAt: number[] }).__workerAt)
      const growth = after.rss - before.rss - (after.young - before.young)
      console.log(`[RESULT] memory main growth outside young (${variant}) n=1 median=${growth.toFixed(1)} first=${growth.toFixed(1)}`)
      console.log(`[MEM] ${label} ${JSON.stringify({ growth: Math.round(growth * 10) / 10, rss: [before.rss, after.rss].map(x => Math.round(x * 10) / 10), young: [before.young, after.young].map(x => Math.round(x * 10) / 10),
        shownAt, beforeAt, afterAt, workerAt, workersInWindow: workerAt.filter(t => t > beforeAt - 2_000 && t < afterAt).length, before: before.detail, after: after.detail })}`)
    } catch (error) {
      console.log(`[MEM] ${label} failed ${String(error).split('\n')[0]}`)
    } finally {
      await killApp(app, pid)
    }
  }
})
