// OXE-523 CA-1: Mermaid diagrams in OxeChat are drawn with the Obsidian Minimal roles of the active mode, scheme and
// surface (Mermaid's `base` theme + themeVariables), and a change of any of the three draws again.
import { afterEach, describe, expect, test, vi } from 'vitest'

const initialize = vi.fn()
vi.mock('mermaid', () => ({ default: { initialize, parse: vi.fn(async () => true), render: vi.fn(async () => ({ svg: '<svg><g /></svg>' })) } }))

const ROLES = ['--surface-base', '--surface-raised', '--surface-sunken', '--tx-primary', '--tx-secondary', '--bd-strong', '--bd-default']
function setRoles(values: string[]): void {
  ROLES.forEach((name, index) => document.documentElement.style.setProperty(name, values[index]))
}

afterEach(() => {
  for (const name of ROLES) document.documentElement.style.removeProperty(name)
  initialize.mockClear()
})

describe('OXE-523 · Mermaid on the Obsidian Minimal roles', () => {
  test('draws diagrams with the Minimal roles of the active scheme and surface', async () => {
    const { drawDiagram } = await import('../../src/components/Threads/ThreadMermaid')
    // Nord, dark mode, default surface.
    setRoles(['#2e3440', '#3b4252', '#272c36', '#eceff4', '#d8dee9', '#616e88', '#4c566a'])
    await expect(drawDiagram('graph TD; A-->B', 'dark|nord|default')).resolves.toContain('<svg')
    expect(initialize).toHaveBeenLastCalledWith(expect.objectContaining({
      securityLevel: 'strict', htmlLabels: false, startOnLoad: false, theme: 'base',
      themeVariables: expect.objectContaining({ darkMode: true, background: '#2e3440', primaryColor: '#3b4252', primaryTextColor: '#eceff4', primaryBorderColor: '#616e88', lineColor: '#d8dee9', clusterBkg: '#272c36' })
    }))
    // The same theme does not configure Mermaid again.
    await drawDiagram('graph TD; B-->C', 'dark|nord|default')
    expect(initialize).toHaveBeenCalledTimes(1)
    // True Black (pure surface): a new theme, new roles.
    setRoles(['#000000', '#111111', '#000000', '#d8d8d8', '#b5b5b5', '#454545', '#303030'])
    await drawDiagram('graph TD; A-->B', 'dark|nord|pure')
    expect(initialize).toHaveBeenCalledTimes(2)
    expect(initialize).toHaveBeenLastCalledWith(expect.objectContaining({ theme: 'base', themeVariables: expect.objectContaining({ background: '#000000', primaryColor: '#111111' }) }))
  })

  test('without the tokens (no stylesheet), Mermaid keeps its own light or dark theme', async () => {
    const { drawDiagram } = await import('../../src/components/Threads/ThreadMermaid')
    await drawDiagram('graph TD; A-->B', 'light|default|default')
    expect(initialize).toHaveBeenLastCalledWith(expect.objectContaining({ theme: 'neutral' }))
    expect(initialize.mock.lastCall?.[0]).not.toHaveProperty('themeVariables')
  })
})
