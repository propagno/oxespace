// @vitest-environment node
/**
 * OXE-543 · `npm run dev` printed "MaxListenersExceededWarning: 11 before-quit listeners added": nine services each
 * added their own. They share one dispatcher now (electron/main/before-quit.ts); index.ts keeps its quit drain and
 * its cleanup (pinned by storage-flush-on-quit.test.ts), so the app has 3.
 */
import { EventEmitter } from 'node:events'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { on: vi.fn() } }))

const { onceBeforeQuit, onEveryBeforeQuit, resetBeforeQuitForTest } = await import('../../electron/main/before-quit')

const ROOT = join(__dirname, '..', '..')
const event = () => ({ preventDefault: vi.fn() }) as never

afterEach(() => resetBeforeQuitForTest())

describe('the before-quit dispatcher', () => {
  it('adds one listener for every service hook, ahead of the listeners added after it, and runs the hooks in order', () => {
    const app = new EventEmitter()
    const warn = vi.spyOn(process, 'emitWarning')
    const ran: string[] = []
    for (let index = 0; index < 9; index += 1) onceBeforeQuit(() => { ran.push(`service-${index}`) }, app)
    app.on('before-quit', () => { ran.push('index-drain') })
    app.once('before-quit', () => { ran.push('index-cleanup') })
    expect(app.listenerCount('before-quit')).toBe(3)
    app.emit('before-quit', event())
    expect(ran).toEqual([...Array.from({ length: 9 }, (_, index) => `service-${index}`), 'index-drain', 'index-cleanup'])
    expect(warn).not.toHaveBeenCalled()
    warn.mockRestore()
  })

  it('keeps once and every: a once hook runs on the first quit only, an every hook on each quit', () => {
    const app = new EventEmitter()
    const once = vi.fn(), every = vi.fn()
    onceBeforeQuit(once, app)
    onEveryBeforeQuit(every, app)
    const first = event()
    app.emit('before-quit', first)
    app.emit('before-quit', event())
    expect(once).toHaveBeenCalledTimes(1)
    expect(once).toHaveBeenCalledWith(first)
    expect(every).toHaveBeenCalledTimes(2)
  })

  it('a hook that throws or rejects stops neither the next hooks nor the quit drain after them', async () => {
    const app = new EventEmitter()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const after = vi.fn(), drain = vi.fn()
    onceBeforeQuit(() => { throw new Error('boom') }, app)
    onceBeforeQuit(() => Promise.reject(new Error('late')), app)
    onceBeforeQuit(after, app)
    app.on('before-quit', drain)
    expect(() => app.emit('before-quit', event())).not.toThrow()
    await Promise.resolve()
    expect(after).toHaveBeenCalledTimes(1)
    expect(drain).toHaveBeenCalledTimes(1)
    expect(warn).toHaveBeenCalledTimes(2)
    warn.mockRestore()
  })

  it('no main-process module but index.ts and the dispatcher listens to before-quit itself', () => {
    const files: string[] = []
    const walk = (dir: string): void => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name)
        if (statSync(path).isDirectory()) { if (name !== 'e2e') walk(path) } else if (/\.ts$/.test(name)) files.push(path)
      }
    }
    walk(join(ROOT, 'electron', 'main'))
    const listening = files
      .filter(file => /\bapp\.(?:on|once|prependListener|addListener)\(\s*['"]before-quit['"]/.test(readFileSync(file, 'utf8')))
      .map(file => relative(ROOT, file).replace(/\\/g, '/'))
    expect(listening).toEqual(['electron/main/index.ts'])
    const index = readFileSync(join(ROOT, 'electron', 'main', 'index.ts'), 'utf8')
    expect(index.match(/\bapp\.(?:on|once)\(\s*'before-quit'/g)).toHaveLength(2)
  })
})
