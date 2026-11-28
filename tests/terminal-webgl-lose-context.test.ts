// OXE-499 · Releasing a pane's WebGL renderer gives its context back at once instead of leaving it to the collector.
import { describe, expect, test, vi } from 'vitest'
import { loseWebglContexts } from '../src/components/Terminal/webglPool'

const canvas = (context: () => unknown): HTMLCanvasElement => ({ getContext: context }) as unknown as HTMLCanvasElement

describe('OXE-499 · WebGL contexts released with the renderer', () => {
  test('only the WebGL canvas of the screen loses its context; a 2D layer and a lost context are left alone', () => {
    const loseContext = vi.fn()
    const webgl = canvas(() => ({ isContextLost: () => false, getExtension: (name: string) => (name === 'WEBGL_lose_context' ? { loseContext } : null) }))
    const layer2d = canvas(() => null)
    const alreadyLost = canvas(() => ({ isContextLost: () => true, getExtension: () => ({ loseContext }) }))
    expect(loseWebglContexts([webgl, layer2d, alreadyLost])).toBe(1)
    expect(loseContext).toHaveBeenCalledTimes(1)
  })

  test('a canvas that throws is skipped and the others still lose their context', () => {
    const loseContext = vi.fn()
    const broken = canvas(() => { throw new Error('gone') })
    const webgl = canvas(() => ({ isContextLost: () => false, getExtension: () => ({ loseContext }) }))
    expect(loseWebglContexts([broken, webgl])).toBe(1)
    expect(loseContext).toHaveBeenCalledTimes(1)
  })
})
