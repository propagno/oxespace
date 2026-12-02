import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, test, vi } from 'vitest'
import {
  MASCOT_EYE_STYLES,
  MASCOT_STATES,
  SERGIPE_MASCOT_SHAPES,
  type AgentFaceConfig
} from '../../shared/types/oxe-agents'
import {
  DEFAULT_AGENT_FACE,
  MASCOT_EYE_DARK,
  MASCOT_EYE_LIGHT,
  MASCOT_PALETTE,
  MASCOT_VIEWBOX,
  MascotFacePicker,
  SERGIPE_MASCOTS,
  SergipeMascot,
  contrastRatio,
  mascotEyeInk,
  resolveAgentFace
} from '../../src/components/OxeAgents/mascots'

afterEach(cleanup)

describe('Onda 3 · Sergipe living geometric mascots', () => {
  test('all 9 Sergipe shapes render distinct, valid 48×48 SVG silhouettes with 2 expressive eyes', () => {
    expect(SERGIPE_MASCOT_SHAPES).toHaveLength(9)
    expect(SERGIPE_MASCOTS).toHaveLength(9)

    const seenPaths = new Set<string>()

    for (const def of SERGIPE_MASCOTS) {
      const { container, unmount } = render(
        <SergipeMascot
          face={{ shape: def.id, color: def.defaultColor, eyeStyle: 'curious' }}
          size={48}
          locale="pt-BR"
        />
      )

      const root = container.querySelector('[data-mascot]') as HTMLElement | null
      expect(root, `${def.id} root`).not.toBeNull()
      expect(root?.getAttribute('data-shape')).toBe(def.id)
      expect(root?.getAttribute('role')).toBe('img')
      expect(root?.getAttribute('aria-label')).toBe(def.name['pt-BR'])

      const svg = root?.querySelector('svg')
      expect(svg, `${def.id} svg`).not.toBeNull()
      expect(svg?.getAttribute('viewBox')).toBe(MASCOT_VIEWBOX)
      expect(svg?.getAttribute('width')).toBe('48')
      expect(svg?.getAttribute('height')).toBe('48')

      const silhouette = svg?.querySelector('[data-mascot-silhouette]')
      expect(silhouette, `${def.id} silhouette path`).not.toBeNull()
      const d = silhouette?.getAttribute('d') ?? ''
      expect(d.trim().length, `${def.id} non-empty SVG path`).toBeGreaterThan(20)
      expect(d.startsWith('M'), `${def.id} path starts with moveto`).toBe(true)
      expect(d.endsWith('Z'), `${def.id} path is closed`).toBe(true)
      expect(silhouette?.getAttribute('fill')).toBe(def.defaultColor)
      seenPaths.add(d)

      const eyes = svg?.querySelectorAll('[data-eye]')
      expect(eyes?.length, `${def.id} renders left and right eye`).toBe(2)

      unmount()
    }

    expect(seenPaths.size).toBe(9)
  })

  test('scales cleanly from 16px sidebar icons to 72px hero avatars and supports decorative mode', () => {
    for (const size of [16, 24, 32, 64, 72] as const) {
      const { container, unmount } = render(
        <SergipeMascot face={DEFAULT_AGENT_FACE} size={size} decorative />
      )
      const root = container.querySelector('[data-mascot]') as HTMLElement
      const svg = root.querySelector('svg')!
      expect(root.getAttribute('aria-hidden')).toBe('true')
      expect(root.getAttribute('role')).toBeNull()
      expect(root.style.width).toBe(`${size}px`)
      expect(root.style.height).toBe(`${size}px`)
      expect(Number(svg.getAttribute('width'))).toBe(size)
      expect(Number(svg.getAttribute('height'))).toBe(size)
      unmount()
    }
  })

  test('mascotEyeInk guarantees high WCAG contrast across all 10 Nordeste palette colors and dark custom hues', () => {
    expect(MASCOT_PALETTE).toHaveLength(10)

    for (const swatch of MASCOT_PALETTE) {
      const ink = mascotEyeInk(swatch.hex)
      expect([MASCOT_EYE_DARK, MASCOT_EYE_LIGHT]).toContain(ink)
      expect(
        contrastRatio(swatch.hex, ink),
        `${swatch.hex} (${swatch.name.en}) with ${ink} meets WCAG AA contrast`
      ).toBeGreaterThanOrEqual(4.5)
    }

    // Dark custom backgrounds flip to bright white eyes automatically.
    for (const darkHex of ['#111827', '#1E3A5F', '#4C1D95', '#000000']) {
      const ink = mascotEyeInk(darkHex)
      expect(ink, `${darkHex} selects white eyes`).toBe(MASCOT_EYE_LIGHT)
      expect(contrastRatio(darkHex, ink)).toBeGreaterThanOrEqual(7)
    }

    // Bright custom backgrounds select crisp dark ink.
    for (const lightHex of ['#FDE047', '#FFFFFF', '#A7F3D0']) {
      const ink = mascotEyeInk(lightHex)
      expect(ink, `${lightHex} selects dark ink`).toBe(MASCOT_EYE_DARK)
      expect(contrastRatio(lightHex, ink)).toBeGreaterThanOrEqual(12)
    }
  })

  test('renders all 5 living eye states (idle, thinking, working, needs-you, done)', () => {
    expect(MASCOT_STATES).toEqual(['idle', 'thinking', 'working', 'needs-you', 'done'])

    for (const state of MASCOT_STATES) {
      const { container, unmount } = render(
        <SergipeMascot face={DEFAULT_AGENT_FACE} size={48} state={state} />
      )
      const root = container.querySelector('[data-mascot]') as HTMLElement
      expect(root.getAttribute('data-state')).toBe(state)

      const needsDot = root.querySelector('[data-needs-you-dot="true"]')
      const smileEyes = root.querySelectorAll('[data-eye-mode="smile"]')
      const rectEyes = root.querySelectorAll('rect[data-eye]')

      if (state === 'needs-you') {
        expect(needsDot, 'needs-you renders amber corner dot').not.toBeNull()
        expect(rectEyes).toHaveLength(2)
        expect(smileEyes).toHaveLength(0)
      } else if (state === 'done') {
        expect(needsDot).toBeNull()
        expect(smileEyes, 'done renders happy curved smile arcs').toHaveLength(2)
        expect(rectEyes).toHaveLength(0)
        expect(root.classList.contains('oxe-confirm')).toBe(true)
      } else {
        expect(needsDot).toBeNull()
        expect(rectEyes, `${state} renders pill eyes`).toHaveLength(2)
        expect(smileEyes).toHaveLength(0)
        expect(root.classList.contains('oxe-confirm')).toBe(false)
      }

      unmount()
    }
  })

  test('renders distinct pill geometry across the 4 eye styles and resolves partial faces safely', () => {
    const signatures = new Set<string>()
    for (const eyeStyle of MASCOT_EYE_STYLES) {
      const { container, unmount } = render(
        <SergipeMascot face={{ shape: 'mangaba', color: '#F2B632', eyeStyle }} size={48} />
      )
      const leftEye = container.querySelector('rect[data-eye="left"]')
      expect(leftEye).not.toBeNull()
      signatures.add(
        `${leftEye?.getAttribute('width')}x${leftEye?.getAttribute('height')}:${leftEye?.getAttribute('transform') ?? ''}`
      )
      unmount()
    }
    expect(signatures.size).toBe(4)

    expect(resolveAgentFace({ shape: 'unknown' as AgentFaceConfig['shape'], color: 'not-a-color' })).toEqual(
      DEFAULT_AGENT_FACE
    )
  })
})

describe('Onda 3 · MascotFacePicker customizer', () => {
  test('renders live 64px preview, 9 shapes, 10 color swatches, and 4 eye pills via Button primitives', () => {
    const onChange = vi.fn()
    const { container } = render(
      <MascotFacePicker value={DEFAULT_AGENT_FACE} onChange={onChange} locale="pt-BR" />
    )

    const previewSvg = container.querySelector('[data-mascot-preview] svg')
    expect(previewSvg?.getAttribute('width')).toBe('64')
    expect(previewSvg?.getAttribute('height')).toBe('64')

    const shapeButtons = container.querySelectorAll('[data-shape-option]')
    const colorButtons = container.querySelectorAll('[data-color-option]')
    const eyeButtons = container.querySelectorAll('[data-eye-option]')

    expect(shapeButtons).toHaveLength(9)
    expect(colorButtons).toHaveLength(10)
    expect(eyeButtons).toHaveLength(4)

    // Every button comes from OXESpace's <Button> primitive (zero raw buttons).
    const allButtons = [...container.querySelectorAll('button')]
    expect(allButtons.length).toBe(1 + 9 + 10 + 4)
    for (const btn of allButtons) {
      expect(['button', 'icon-button']).toContain(btn.getAttribute('data-ui'))
    }

    // Active selections reflect aria-pressed="true".
    expect(container.querySelector('[data-shape-option="mandacaru"]')?.getAttribute('aria-pressed')).toBe('true')
    expect(container.querySelector('[data-color-option="#14B88A"]')?.getAttribute('aria-pressed')).toBe('true')
    expect(container.querySelector('[data-eye-option="curious"]')?.getAttribute('aria-pressed')).toBe('true')
  })

  test('fires onChange cleanly for shape, color, and eye-style selections', () => {
    const onChange = vi.fn()
    const { container } = render(
      <MascotFacePicker value={DEFAULT_AGENT_FACE} onChange={onChange} locale="pt-BR" />
    )

    fireEvent.click(container.querySelector('[data-shape-option="caju"]')!)
    expect(onChange).toHaveBeenLastCalledWith({
      shape: 'caju',
      color: DEFAULT_AGENT_FACE.color,
      eyeStyle: DEFAULT_AGENT_FACE.eyeStyle
    })

    fireEvent.click(container.querySelector('[data-color-option="#2589FF"]')!)
    expect(onChange).toHaveBeenLastCalledWith({
      shape: DEFAULT_AGENT_FACE.shape,
      color: '#2589FF',
      eyeStyle: DEFAULT_AGENT_FACE.eyeStyle
    })

    fireEvent.click(screen.getByRole('button', { name: 'Animado' }))
    expect(onChange).toHaveBeenLastCalledWith({
      shape: DEFAULT_AGENT_FACE.shape,
      color: DEFAULT_AGENT_FACE.color,
      eyeStyle: 'cheerful'
    })
  })

  test('reacts interactively on live preview hover and click state cycling', () => {
    const { container } = render(
      <MascotFacePicker value={DEFAULT_AGENT_FACE} onChange={vi.fn()} locale="en" />
    )

    const trigger = container.querySelector('[data-mascot-preview-trigger]')!
    const getPreviewMascot = () => container.querySelector('[data-mascot-preview] [data-mascot]')!

    expect(getPreviewMascot().getAttribute('data-state')).toBe('idle')

    // Hovering previews a cheerful 'done' smile.
    fireEvent.mouseEnter(trigger)
    expect(getPreviewMascot().getAttribute('data-state')).toBe('done')

    fireEvent.mouseLeave(trigger)
    expect(getPreviewMascot().getAttribute('data-state')).toBe('idle')

    // Clicking cycles through all living states.
    fireEvent.click(trigger)
    expect(getPreviewMascot().getAttribute('data-state')).toBe('thinking')

    fireEvent.click(trigger)
    expect(getPreviewMascot().getAttribute('data-state')).toBe('working')

    fireEvent.click(trigger)
    expect(getPreviewMascot().getAttribute('data-state')).toBe('needs-you')

    fireEvent.click(trigger)
    expect(getPreviewMascot().getAttribute('data-state')).toBe('done')
  })
})
