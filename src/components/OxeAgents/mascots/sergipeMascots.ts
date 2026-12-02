import {
  isMascotEyeStyle,
  isSergipeMascotShape,
  type AgentFaceConfig,
  type SergipeMascotShape
} from '../../../../shared/types/oxe-agents'

export type MascotLocale = 'pt-BR' | 'en'

export interface MascotEyeAnchor {
  cx: number
  cy: number
}

export interface SergipeMascotDefinition {
  id: SergipeMascotShape
  defaultColor: string
  name: Record<MascotLocale, string>
  tag: Record<MascotLocale, string>
  /** Clean 48×48 geometric silhouette path rendered with flat fill. */
  path: string
  /** Expressive pill-eye anchor centers in 48×48 viewBox coordinates. */
  eyes: {
    left: MascotEyeAnchor
    right: MascotEyeAnchor
    /** Optional fine scale multiplier so eyes keep generous margin inside narrower silhouettes. */
    scale?: number
  }
}

export interface MascotColorSwatch {
  hex: string
  name: Record<MascotLocale, string>
}

export const MASCOT_VIEWBOX = '0 0 48 48'
export const MASCOT_EYE_DARK = '#111318' as const
export const MASCOT_EYE_LIGHT = '#FFFFFF' as const

export const SERGIPE_MASCOTS: readonly SergipeMascotDefinition[] = [
  {
    id: 'mandacaru',
    defaultColor: '#14B88A',
    name: { 'pt-BR': 'Mandacaru', en: 'Mandacaru' },
    tag: { 'pt-BR': 'Cacto do sertão', en: 'Caatinga cactus' },
    path: 'M24 6 C30 6 33.5 9.8 33.5 15.5 L33.5 20.5 L35.5 20.5 C36 20.5 36.2 20.2 36.2 19.6 L36.2 15.2 C36.2 12.6 38 11 40.2 11 C42.4 11 44 12.6 44 15.2 L44 22.8 C44 26.8 41.2 29 37 29 L33.5 29 L33.5 35.5 C33.5 40.5 29.8 43 24 43 C18.2 43 14.5 40.5 14.5 35.5 L14.5 33 L11 33 C6.8 33 4 30.8 4 26.8 L4 20.2 C4 17.6 5.6 16 7.8 16 C10 16 11.8 17.6 11.8 20.2 L11.8 24.4 C11.8 25 12 25.3 12.6 25.3 L14.5 25.3 L14.5 15.5 C14.5 9.8 18 6 24 6 Z',
    eyes: { left: { cx: 20, cy: 20.5 }, right: { cx: 28, cy: 20.5 }, scale: 0.92 }
  },
  {
    id: 'chapeu',
    defaultColor: '#D4743B',
    name: { 'pt-BR': 'Chapéu de Couro', en: 'Leather Hat' },
    tag: { 'pt-BR': 'Meia-lua do sertão', en: 'Sertão crescent' },
    path: 'M24 9 C30.5 9 34.5 12.8 36 18.5 C39.2 19.6 42.2 18.6 44.2 17 C45.4 16 46.6 17.2 46 19 C43.5 27.5 36.2 38.5 24 38.5 C11.8 38.5 4.5 27.5 2 19 C1.4 17.2 2.6 16 3.8 17 C5.8 18.6 8.8 19.6 12 18.5 C13.5 12.8 17.5 9 24 9 Z',
    eyes: { left: { cx: 19.5, cy: 25 }, right: { cx: 28.5, cy: 25 } }
  },
  {
    id: 'caranguejo',
    defaultColor: '#FF5E3A',
    name: { 'pt-BR': 'Caranguejo', en: 'Passarela Crab' },
    tag: { 'pt-BR': 'Passarela de Atalaia', en: 'Atalaia boardwalk' },
    path: [
      'M24 18 C33.5 18 40 22.8 40 29 C40 35.2 33.5 40 24 40 C14.5 40 8 35.2 8 29 C8 22.8 14.5 18 24 18 Z',
      'M13.5 21.5 L11.2 17.5 C7.6 16.4 6 12.8 7.5 9.6 C8.4 7.8 10.6 7.5 11.4 9.2 L12.3 11.3 L14.2 9.2 C15.2 8.1 17 8.8 17.2 10.5 C17.6 13.6 16.4 16.5 14.2 17.6 L16.8 21 Z',
      'M34.5 21.5 L36.8 17.5 C40.4 16.4 42 12.8 40.5 9.6 C39.6 7.8 37.4 7.5 36.6 9.2 L35.7 11.3 L33.8 9.2 C32.8 8.1 31 8.8 30.8 10.5 C30.4 13.6 31.6 16.5 33.8 17.6 L31.2 21 Z'
    ].join(' '),
    eyes: { left: { cx: 19.5, cy: 29 }, right: { cx: 28.5, cy: 29 } }
  },
  {
    id: 'mangaba',
    defaultColor: '#F2B632',
    name: { 'pt-BR': 'Mangaba', en: 'Mangaba' },
    tag: { 'pt-BR': 'Fruto símbolo de SE', en: 'Sergipe golden fruit' },
    path: [
      'M24 13.5 C32.8 13.5 39 19.5 39 28 C39 36.2 32.5 42 24 42 C15.5 42 9 36.2 9 28 C9 19.5 15.2 13.5 24 13.5 Z',
      'M24.2 11.2 C24.6 7.2 28.4 5 33.2 5.6 C32.6 9.8 29.2 12 24.2 11.2 Z'
    ].join(' '),
    eyes: { left: { cx: 19.5, cy: 27.5 }, right: { cx: 28.5, cy: 27.5 } }
  },
  {
    id: 'caju',
    defaultColor: '#FF6B1A',
    name: { 'pt-BR': 'Caju', en: 'Cashew' },
    tag: { 'pt-BR': 'Doce do Nordeste', en: 'Nordeste cashew' },
    path: [
      'M24 14.8 C30 14.8 33.2 17.8 35.5 23 C37.8 28.2 38.8 33.5 36.2 38.2 C33.8 42.2 29.2 43.2 24 43.2 C18.8 43.2 14.2 42.2 11.8 38.2 C9.2 33.5 10.2 28.2 12.5 23 C14.8 17.8 18 14.8 24 14.8 Z',
      'M20.5 12.8 C18.2 10.6 18.6 6.8 22 5.5 C25.6 4.1 29.8 6 30.2 9.6 C30.4 11.6 29 13.1 27.2 13.2 C25.8 13.3 25 12 24.4 11 C23.6 9.8 22.2 10.2 22.1 11.5 C22 12.4 21.2 13.4 20.5 12.8 Z'
    ].join(' '),
    eyes: { left: { cx: 19.5, cy: 29.5 }, right: { cx: 28.5, cy: 29.5 } }
  },
  {
    id: 'triangulo',
    defaultColor: '#2589FF',
    name: { 'pt-BR': 'Triângulo', en: 'Forró Triangle' },
    tag: { 'pt-BR': 'Ritmo de São João', en: 'São João rhythm' },
    path: 'M20.2 9.4 C21.9 6.2 26.1 6.2 27.8 9.4 L41.4 34.4 C43.1 37.6 40.8 41.5 37.2 41.5 L10.8 41.5 C7.2 41.5 4.9 37.6 6.6 34.4 Z',
    eyes: { left: { cx: 19.5, cy: 29.5 }, right: { cx: 28.5, cy: 29.5 } }
  },
  {
    id: 'renda',
    defaultColor: '#9B7BFF',
    name: { 'pt-BR': 'Renda Irlandesa', en: 'Irish Lace' },
    tag: { 'pt-BR': 'Divina Pastora · SE', en: 'Divina Pastora craft' },
    path: 'M17.2 12.22 A6.8 6.8 0 0 1 30.8 12.22 A6.8 6.8 0 0 1 37.6 24 A6.8 6.8 0 0 1 30.8 35.78 A6.8 6.8 0 0 1 17.2 35.78 A6.8 6.8 0 0 1 10.4 24 A6.8 6.8 0 0 1 17.2 12.22 Z',
    eyes: { left: { cx: 19.5, cy: 24 }, right: { cx: 28.5, cy: 24 } }
  },
  {
    id: 'velho-chico',
    defaultColor: '#14B8C4',
    name: { 'pt-BR': 'Velho Chico', en: 'Velho Chico' },
    tag: { 'pt-BR': 'Onda de Xingó', en: 'Xingó river wave' },
    path: 'M27.8 5.6 C29 5.2 30 6.4 29.4 7.7 C27.8 11.4 30.2 14.8 33.8 18.2 C37.8 22 39.8 25.8 39.8 30.2 C39.8 37.6 33.2 42.6 24 42.6 C14.8 42.6 8.2 37.6 8.2 30.2 C8.2 23.6 12.4 17.8 18.6 12.6 C21.8 9.9 25 7.4 27.8 5.6 Z',
    eyes: { left: { cx: 19.5, cy: 30 }, right: { cx: 28.5, cy: 30 } }
  },
  {
    id: 'pirambu',
    defaultColor: '#2DD4BF',
    name: { 'pt-BR': 'Tartaruga', en: 'Pirambu Turtle' },
    tag: { 'pt-BR': 'Praia de Pirambu · SE', en: 'Pirambu coast' },
    path: [
      'M24 12 C28.5 12 34.5 15.5 36.2 19.5 C37.4 22.4 37.4 29.6 36.2 32.5 C34.5 36.5 28.5 40 24 40 C19.5 40 13.5 36.5 11.8 32.5 C10.6 29.6 10.6 22.4 11.8 19.5 C13.5 15.5 19.5 12 24 12 Z',
      'M20.6 12.2 C20.4 8.2 21.8 5.8 24 5.8 C26.2 5.8 27.6 8.2 27.4 12.2 Z',
      'M12.8 17.8 C8.6 14.8 5.2 15.6 5.6 18.8 C6 21.6 8.8 23.2 11.6 22.6 Z',
      'M35.2 17.8 C39.4 14.8 42.8 15.6 42.4 18.8 C42 21.6 39.2 23.2 36.4 22.6 Z',
      'M12.2 33 C8.8 34.6 7.4 37.6 9.4 39.4 C11.2 41 14.2 39.4 15.8 36.8 Z',
      'M35.8 33 C39.2 34.6 40.6 37.6 38.6 39.4 C36.8 41 33.8 39.4 32.2 36.8 Z'
    ].join(' '),
    eyes: { left: { cx: 19.5, cy: 26 }, right: { cx: 28.5, cy: 26 } }
  }
] as const

export const SERGIPE_MASCOT_MAP: Readonly<Record<SergipeMascotShape, SergipeMascotDefinition>> = Object.fromEntries(
  SERGIPE_MASCOTS.map(item => [item.id, item])
) as Readonly<Record<SergipeMascotShape, SergipeMascotDefinition>>

export const MASCOT_PALETTE: readonly MascotColorSwatch[] = [
  { hex: '#14B88A', name: { 'pt-BR': 'Verde Caatinga', en: 'Caatinga Green' } },
  { hex: '#D4743B', name: { 'pt-BR': 'Terracota', en: 'Terracotta' } },
  { hex: '#FF5E3A', name: { 'pt-BR': 'Coral Atalaia', en: 'Atalaia Coral' } },
  { hex: '#F2B632', name: { 'pt-BR': 'Ouro Mangaba', en: 'Mangaba Gold' } },
  { hex: '#FF6B1A', name: { 'pt-BR': 'Laranja Caju', en: 'Cashew Orange' } },
  { hex: '#2589FF', name: { 'pt-BR': 'Azul Xingó', en: 'Xingó Blue' } },
  { hex: '#9B7BFF', name: { 'pt-BR': 'Lavanda Renda', en: 'Lace Lavender' } },
  { hex: '#14B8C4', name: { 'pt-BR': 'Ciano Litoral', en: 'Coast Cyan' } },
  { hex: '#2DD4BF', name: { 'pt-BR': 'Verde Tamar', en: 'Tamar Teal' } },
  { hex: '#E84B8A', name: { 'pt-BR': 'Rosa Hibisco', en: 'Hibiscus Pink' } }
] as const

export const DEFAULT_AGENT_FACE: AgentFaceConfig = {
  shape: 'mandacaru',
  color: '#14B88A',
  eyeStyle: 'curious'
}

export function getSergipeMascot(shape?: SergipeMascotShape | string | null): SergipeMascotDefinition {
  if (isSergipeMascotShape(shape)) return SERGIPE_MASCOT_MAP[shape]
  return SERGIPE_MASCOT_MAP[DEFAULT_AGENT_FACE.shape]
}

function parseHexRgb(hex: string): [number, number, number] | null {
  const cleaned = hex.trim().replace(/^#/, '')
  if (/^[0-9a-f]{3}$/i.test(cleaned)) {
    return [
      parseInt(cleaned[0] + cleaned[0], 16),
      parseInt(cleaned[1] + cleaned[1], 16),
      parseInt(cleaned[2] + cleaned[2], 16)
    ]
  }
  if (/^[0-9a-f]{6}$/i.test(cleaned)) {
    return [
      parseInt(cleaned.slice(0, 2), 16),
      parseInt(cleaned.slice(2, 4), 16),
      parseInt(cleaned.slice(4, 6), 16)
    ]
  }
  return null
}

function linearizeChannel(channel255: number): number {
  const srgb = channel255 / 255
  return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4
}

/** WCAG 2.1 relative luminance in `[0, 1]` for a 3- or 6-digit hex color. */
export function relativeLuminance(hex: string): number {
  const rgb = parseHexRgb(hex)
  if (!rgb) return 0.5
  const [r, g, b] = rgb
  return 0.2126 * linearizeChannel(r) + 0.7152 * linearizeChannel(g) + 0.0722 * linearizeChannel(b)
}

/** WCAG 2.1 contrast ratio between two hex colors in `[1, 21]`. */
export function contrastRatio(hexA: string, hexB: string): number {
  const lumA = relativeLuminance(hexA)
  const lumB = relativeLuminance(hexB)
  const lighter = Math.max(lumA, lumB)
  const darker = Math.min(lumA, lumB)
  return (lighter + 0.05) / (darker + 0.05)
}

/**
 * Selects crisp dark ink (`#111318`) or bright white (`#FFFFFF`) for mascot eyes
 * based on strictly higher WCAG 2.1 contrast against the chosen body color.
 */
export function mascotEyeInk(hex: string): typeof MASCOT_EYE_DARK | typeof MASCOT_EYE_LIGHT {
  const darkContrast = contrastRatio(hex, MASCOT_EYE_DARK)
  const lightContrast = contrastRatio(hex, MASCOT_EYE_LIGHT)
  return darkContrast >= lightContrast ? MASCOT_EYE_DARK : MASCOT_EYE_LIGHT
}

/** Normalizes any partial or unknown face config into a complete, valid `AgentFaceConfig`. */
export function resolveAgentFace(face?: Partial<AgentFaceConfig> | null): AgentFaceConfig {
  const shape = isSergipeMascotShape(face?.shape) ? face.shape : DEFAULT_AGENT_FACE.shape
  const def = SERGIPE_MASCOT_MAP[shape]
  const rawColor = typeof face?.color === 'string' && parseHexRgb(face.color) ? face.color : def.defaultColor
  const eyeStyle = isMascotEyeStyle(face?.eyeStyle) ? face.eyeStyle : DEFAULT_AGENT_FACE.eyeStyle
  return { shape, color: rawColor, eyeStyle }
}
