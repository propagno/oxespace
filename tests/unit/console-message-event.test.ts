// @vitest-environment node
/**
 * OXE-545 · `npm run dev` printed "(electron) 'console-message' arguments are deprecated". Electron 35+ warns as soon as a
 * `console-message` listener declares more than the event (its `length` > 1), so every listener in main takes the
 * event alone and reads it with readConsoleMessage.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readConsoleMessage } from '../../electron/main/utils/console-message'

const ROOT = join(__dirname, '..', '..')

function mainSources(dir = join(ROOT, 'electron', 'main'), out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) mainSources(path, out)
    else if (/\.ts$/.test(name)) out.push(path)
  }
  return out
}

describe('console-message listeners', () => {
  it('read the Electron 44 event object: the level word becomes the old number, the rest is kept', () => {
    expect(readConsoleMessage({ level: 'error', message: 'Uncaught ReferenceError: x', lineNumber: 61, sourceId: 'http://localhost:5173/a.js' }))
      .toEqual({ level: 3, message: 'Uncaught ReferenceError: x', lineNumber: 61, sourceId: 'http://localhost:5173/a.js' })
    expect(readConsoleMessage({ level: 'warning', message: 'w' }).level).toBe(2)
    expect(readConsoleMessage({ level: 'info', message: 'i' }).level).toBe(1)
    expect(readConsoleMessage({ level: 'debug', message: 'd' }).level).toBe(0)
    expect(readConsoleMessage(undefined)).toEqual({ level: 1, message: '', lineNumber: 0, sourceId: '' })
  })

  it('declare one parameter only, so Electron has no deprecated listener to warn about', () => {
    const listeners: Array<{ file: string; params: string }> = []
    for (const file of mainSources()) {
      const source = readFileSync(file, 'utf8')
      for (const match of source.matchAll(/\.on\(\s*'console-message'\s*,\s*(?:async\s*)?\(([^)]*)\)\s*=>/g)) {
        listeners.push({ file: relative(ROOT, file).replace(/\\/g, '/'), params: match[1] })
      }
    }
    expect(listeners.map(listener => listener.file).sort()).toEqual([
      'electron/main/index.ts',
      'electron/main/services/browser-preview.service.ts',
      'electron/main/services/browser-preview/preview-automation.ts'
    ])
    for (const listener of listeners) expect(listener.params.split(',').filter(param => param.trim()).length, listener.file).toBeLessThanOrEqual(1)
  })
})
