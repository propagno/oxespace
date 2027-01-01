/** Non-color scales: one source for spacing, type, shape, layers and motion. */

export const FONT = {
  display: "'Inter Variable', 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Ubuntu', 'Cantarell', system-ui, sans-serif",
  ui: "'Inter Variable', 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Ubuntu', 'Cantarell', system-ui, sans-serif",
  mono: "'IBM Plex Mono', 'Cascadia Code', 'JetBrains Mono', 'Consolas', 'DejaVu Sans Mono', ui-monospace, monospace"
} as const

/** Neutral 100% width for Inter typography (retires condensed Instrument Sans stretch while preserving token contracts). */
export const STRETCH = { display: '100%', title: '100%' } as const

/**
 * Spacing in 4px steps, plus the two half steps dense controls need (2 and 6). The 1.5.2 scale uses 2, 4, 6, 8, 12,
 * 16, 24, 32 and 48; 20 and 40 stay only for layouts already built on them (docs/design/brand.md › Scale).
 */
export const SPACE = { 0: '0px', '0-5': '2px', 1: '4px', '1-5': '6px', 2: '8px', '2-5': '10px', 3: '12px', 4: '16px', 5: '20px', 6: '24px', 8: '32px', 10: '40px', 12: '48px' } as const

/**
 * Bar heights (1.5.2): the status bar; pane, panel and tab bars; the title bar and the sidebar and view headers, which
 * sit side by side and so match. Comfortable density adds 4px to the bars that hold controls.
 */
export const BAR = { compact: { sm: 24, md: 32, lg: 36 }, comfortable: { sm: 24, md: 36, lg: 40 } } as const

/** List rows (1.5.2): every one-line row (sidebar, menu, tree, Settings nav), and a two-line row that carries state. */
export const ROW = { compact: { 1: 28, 2: 44 }, comfortable: { 1: 32, 2: 48 } } as const

/** Type sizes for compact density; comfortable adds one pixel to each step up to `lg`. */
export const TEXT = { '2xs': 11, xs: 12, sm: 13, md: 14, lg: 16, xl: 20, display: 28 } as const
export const WEIGHT = { regular: 400, medium: 500, semibold: 600, bold: 700 } as const
export const LEADING = { tight: 1.25, snug: 1.4, normal: 1.55 } as const

export const RADIUS = { sm: '4px', md: '6px', lg: '8px', xl: '12px', full: '999px' } as const

// Semantic shapes stay independent of hit areas, logo geometry and editor cells.
// sm = nested corners, md = list rows, lg = prompts, xl = composer.
export const DESKTOP_RADII = {
  default: {
    compact:     { sm: 4, md: 6, lg: 8, xl: 12, control: 8, panel: 12, menu: 12, dialog: 18 },
    comfortable: { sm: 4, md: 8, lg: 10, xl: 16, control: 10, panel: 16, menu: 16, dialog: 22 }
  },
  mandacaru: {
    compact:     { sm: 4, md: 6, lg: 12, xl: 16, control: 8, panel: 12, menu: 12, dialog: 18 },
    comfortable: { sm: 6, md: 8, lg: 14, xl: 20, control: 10, panel: 16, menu: 16, dialog: 22 }
  },
  xingo: {
    compact:     { sm: 3, md: 5, lg: 7, xl: 10, control: 6, panel: 8, menu: 8, dialog: 12 },
    comfortable: { sm: 4, md: 6, lg: 9, xl: 12, control: 8, panel: 10, menu: 10, dialog: 14 }
  },
  terracota: {
    compact:     { sm: 6, md: 9, lg: 14, xl: 20, control: 10, panel: 16, menu: 16, dialog: 22 },
    comfortable: { sm: 8, md: 12, lg: 18, xl: 24, control: 12, panel: 20, menu: 18, dialog: 24 }
  },
  atalaia: {
    compact:     { sm: 4, md: 7, lg: 12, xl: 18, control: 9, panel: 14, menu: 14, dialog: 20 },
    comfortable: { sm: 6, md: 9, lg: 14, xl: 20, control: 11, panel: 18, menu: 16, dialog: 22 }
  },
  xilogravura: {
    compact:     { sm: 1, md: 2, lg: 2, xl: 3, control: 2, panel: 3, menu: 3, dialog: 4 },
    comfortable: { sm: 2, md: 3, lg: 4, xl: 5, control: 3, panel: 4, menu: 4, dialog: 6 }
  }
} as const

// Phone roles are generated as dp in OxeRadius. The base scale is shared.
export const MOBILE_RADII = { control: 12, group: 16, prompt: 16, composer: 20, sheet: 24 } as const

/** Control heights per density. */
export const CONTROL = { compact: { sm: 24, md: 28, lg: 32 }, comfortable: { sm: 28, md: 32, lg: 36 } } as const

/**
 * The smallest pointer target in either density (WCAG 2.2 SC 2.5.8). A glyph may be drawn smaller (a checkbox box, a
 * colour dot) when the control around it is at least this big.
 */
export const TARGET_MIN = 24

/** Fixed chrome sizes other surfaces keep clear of: the toast stack sits above the status bar. */
export const CHROME = { 'statusbar-height': '24px', 'measure-chat': '1080px', 'measure-prose': '44rem',
  'chat-body-size': '15px', 'chat-body-leading': '1.55',
  'chat-prompt-fill': 'color-mix(in srgb, var(--tx-primary) 5%, var(--surface-canvas))' } as const

/** Named layers; nothing else sets a z-index. */
export const LAYER = { raised: 1, sticky: 10, dropdown: 100, overlay: 200, modal: 300, toast: 400, tooltip: 500 } as const

/**
 * Motion (docs/design/motion.md). Transitions use fast/base/slow and collapse to 0ms when motion is
 * reduced; motion-shift, the distance something travels as it enters, drops to 0 so only opacity changes.
 * Loops (spin, pulse, shimmer, blink) keep their own durations; the one spin slows down instead of
 * stopping, so a busy indicator never reads as a hang.
 */
export const MOTION = {
  'duration-fast': '120ms', 'duration-base': '200ms', 'duration-slow': '320ms', 'duration-hold': '1200ms',
  'duration-spin': '800ms', 'duration-pulse': '1.6s', 'duration-shimmer': '1.4s', 'duration-blink': '1.1s',
  'motion-shift': '6px',
  'ease-standard': 'cubic-bezier(0.2, 0, 0, 1)', 'ease-emphasized': 'cubic-bezier(0.3, 0, 0, 1.2)',
  'ease-out': 'cubic-bezier(0.23, 1, 0.32, 1)', 'ease-in-out': 'cubic-bezier(0.77, 0, 0.175, 1)',
  'ease-drawer': 'cubic-bezier(0.32, 0.72, 0, 1)', 'ease-linear': 'linear'
} as const

/** What reduced motion changes: transitions become instant, nothing travels, and the spinner turns slowly. */
export const REDUCED_MOTION = { 'duration-fast': '0ms', 'duration-base': '0ms', 'duration-slow': '0ms', 'duration-spin': '2.4s', 'motion-shift': '0px' } as const
