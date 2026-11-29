// @vitest-environment node
/**
 * OXE-542 · `npm run dev` logged "Uncaught ReferenceError: document is not defined" from the dev server's pre-bundled
 * chunk (node_modules/.vite/deps/chunk-*.js:61, `var element = document.createElement("i")`): the thread render worker
 * imports the markdown deps the dev server pre-bundles for the browser, so decode-named-character-reference came in
 * as its `browser` entry (index.dom.js). The worker died before its first reply and threadRenderClient.ts parsed every
 * answer on the main thread for the rest of the session. The packaged build was not affected: `worker.plugins`
 * resolves the DOM-free entry and scripts/verify-worker-bundle.mjs runs the built worker without `document`.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'

const ROOT = join(__dirname, '..', '..')
const entry = (name: string) => pathToFileURL(join(ROOT, 'node_modules', 'decode-named-character-reference', name)).href

describe('the thread render worker under the dev server', () => {
  it('the browser entry the dev pre-bundle took cannot load without a document (the reported crash)', async () => {
    expect(typeof (globalThis as { document?: unknown }).document).toBe('undefined')
    await expect(import(/* @vite-ignore */ entry('index.dom.js'))).rejects.toThrow(/document is not defined/)
  })

  it('the DOM-free entry decodes character references without a document', async () => {
    const { decodeNamedCharacterReference } = await import(/* @vite-ignore */ entry('index.js')) as { decodeNamedCharacterReference: (value: string) => string | false }
    expect(decodeNamedCharacterReference('amp')).toBe('&')
    expect(decodeNamedCharacterReference('notin')).toBe('∉')
    expect(decodeNamedCharacterReference('nope')).toBe(false)
  })

  it('electron.vite.config.ts aliases it to the DOM-free entry under `electron-vite dev` only, and in worker builds (source text, marked: the config does not load in a test)', () => {
    const config = readFileSync(join(ROOT, 'electron.vite.config.ts'), 'utf8').replace(/\r\n/g, '\n')
    expect(config).toMatch(/const DOM_FREE_CHARACTER_REFERENCE = resolve\(__dirname, 'node_modules\/decode-named-character-reference\/index\.js'\)/)
    const renderer = config.slice(config.indexOf('  renderer: {'))
    const alias = renderer.slice(renderer.indexOf('alias: {'), renderer.indexOf('build: {'))
    expect(alias).toMatch(/\.\.\.\(DEV_SERVER \? \{ 'decode-named-character-reference': DOM_FREE_CHARACTER_REFERENCE \} : \{\}\)/)
    expect(renderer.slice(renderer.indexOf('worker: {'), renderer.indexOf('plugins: [\n      react()'))).toMatch(/return DOM_FREE_CHARACTER_REFERENCE/)
  })
})
