import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Design rules for CSS written on the new system: the primitives in src/ui and
 * every CSS Module. Colors, type sizes, radii and layers come from tokens.
 * A deliberate exception (a fixed preview of the other mode) sits between
 * `design-lint-disable` and `design-lint-enable` comments.
 * Legacy stylesheets join this check as they are migrated.
 */
const ROOT = join(__dirname, '..')
/**
 * U4: selected states that still set their own background instead of reading var(--fill-selected) (see the test). 44
 * when U4 landed; C4 moved 22 of them and routed --nav-selected to the role. The 22 left are pressed toggle buttons,
 * editor tabs, the focused pane's header and combined hover rules. This number may only go down.
 */
const LIMIT_SELECTED = 22
/**
 * OXE-48: pixel heights and pixel spacing still written in CSS when the 1.5.2 scale landed. These may only go down.
 * OXE-522 moved the shell's and Settings' spacing that matched a --space-* step onto it: 2013 -> 992.
 */
const LIMIT_PX_HEIGHT = 560
const LIMIT_PX_SPACING = 992
/** CR-15: the only background a [data-ws] selected rule may set besides --fill-selected, a tint of the workspace color (--ws). */
const WORKSPACE_TINT = /^color-mix\(\s*in\s+srgb\s*,\s*var\(--ws\)\s+\d+%\s*,\s*transparent\s*\)$/

function files(dir: string, match: (path: string) => boolean): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name)
    return entry.isDirectory() ? files(path, match) : match(path) ? [path] : []
  })
}

// Use one source snapshot for all rules in this suite, including the button and icon counts.
const sources = new Map(files(join(ROOT, 'src'), path => /\.(tsx|css)$/.test(path))
  .map(path => [path, readFileSync(path, 'utf8')] as const))
function sourceText(path: string): string {
  return sources.get(path) ?? readFileSync(path, 'utf8')
}

const RULES: Array<{ name: string; pattern: RegExp }> = [
  { name: 'color literal (use a --surface/--text/--border/--intent token)', pattern: /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|oklch)\(/i },
  { name: 'pixel font size (use --fs-*)', pattern: /font-size:\s*[\d.]+px/ },
  { name: 'numeric z-index (use --layer-*)', pattern: /z-index:\s*-?\d/ },
  { name: '!important', pattern: /!important/ },
  { name: 'pixel radius (use --radius-*)', pattern: /border-radius:\s*(?:[3-9]|\d\d+)px/ }
]

const COLOR_LITERAL = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|oklch)\(/i
const NON_RGB_COLOR_LITERAL = /#[0-9a-f]{3,8}\b|\b(?:hsla?|oklch)\(/i

/** True when an rgb()/rgba() argument list is a neutral gray/black/white (R === G === B). */
function isNeutralRgb(args: string): boolean {
  const match = /^\s*(\d+(?:\.\d+)?)\s*(?:,|\s)\s*(\d+(?:\.\d+)?)\s*(?:,|\s)\s*(\d+(?:\.\d+)?)\b/.exec(args)
  if (!match) return false
  const [r, g, b] = [Number(match[1]), Number(match[2]), Number(match[3])]
  return r === g && g === b
}

/** True when a legacy CSS line carries a disallowed color literal (neutral shadows remain allowed). */
export function hasDisallowedLegacyColor(text: string): boolean {
  if (!COLOR_LITERAL.test(text)) return false
  if (!/shadow|--elevation/.test(text)) return true
  if (NON_RGB_COLOR_LITERAL.test(text)) return true
  const rgbs = [...text.matchAll(/\brgba?\(([^)]+)\)/gi)]
  return rgbs.length === 0 || rgbs.some(match => !isNeutralRgb(match[1]))
}

export function violations(css: string): Array<{ line: number; rule: string; text: string }> {
  const found: Array<{ line: number; rule: string; text: string }> = []
  let disabled = false
  css.split(/\r?\n/).forEach((text, index) => {
    if (text.includes('design-lint-disable')) disabled = true
    if (text.includes('design-lint-enable')) { disabled = false; return }
    if (disabled) return
    const code = text.replace(/\/\*.*?\*\//g, '')
    for (const rule of RULES) if (rule.pattern.test(code)) found.push({ line: index + 1, rule: rule.name, text: text.trim() })
  })
  return found
}

describe('design lint', () => {
  it('catches literal values and respects the exemption markers', () => {
    expect(violations('.a { color: #fff; font-size: 12px; z-index: 3; border-radius: 6px; }').map(item => item.rule)).toHaveLength(4)
    expect(violations('.a { color: var(--tx-primary); border-radius: 50%; z-index: var(--layer-modal); }')).toEqual([])
    expect(violations('/* design-lint-disable */\n.a { color: #fff; }\n/* design-lint-enable */\n.b { color: red; }')).toEqual([])
  })

  it('new CSS (src/ui and CSS Modules) uses tokens only', () => {
    const targets = files(join(ROOT, 'src'), path => path.endsWith('.module.css'))
    expect(targets.length).toBeGreaterThan(0)
    const report = targets.flatMap(path => violations(sourceText(path)).map(item => `${relative(ROOT, path)}:${item.line} ${item.rule} — ${item.text}`))
    expect(report).toEqual([])
  })

  describe('legacy stylesheets', () => {
    const legacy = files(join(ROOT, 'src'), path => path.endsWith('.css') && !path.endsWith('.module.css') && !/tokens\.generated/.test(path))
    const stripComments = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, match => match.replace(/[^\n]/g, ''))
    const lines = (path: string): string[] => stripComments(sourceText(path)).split(/\r?\n/)

    it('never pins a color scheme; the mode comes from the tokens', () => {
      const report = legacy.flatMap(path => lines(path).flatMap((text, index) => /color-scheme:\s*dark/.test(text) ? [`${relative(ROOT, path)}:${index + 1}`] : []))
      expect(report).toEqual([])
    })

    it('has no color literal outside neutral shadows', () => {
      expect(hasDisallowedLegacyColor('box-shadow: 0 0 0 3px rgba(35, 139, 255, 0.38);')).toBe(true)
      expect(hasDisallowedLegacyColor('box-shadow: 0 0 0 2px #238bff;')).toBe(true)
      expect(hasDisallowedLegacyColor('box-shadow: 0 12px 28px rgb(0 0 0 / 45%);')).toBe(false)
      expect(hasDisallowedLegacyColor('box-shadow: 0 1px 2px rgba(255, 255, 255, 0.08);')).toBe(false)
      const report = legacy.flatMap(path => lines(path).flatMap((text, index) =>
        hasDisallowedLegacyColor(text) ? [`${relative(ROOT, path)}:${index + 1} ${text.trim()}`] : []))
      expect(report).toEqual([])
    })

    it('does not add !important (ratchet: lower the number as they are removed)', () => {
      const count = legacy.reduce((sum, path) => sum + lines(path).filter(text => text.includes('!important')).length, 0)
      expect(count).toBeLessThanOrEqual(59)
    })

    it('stacks with the --layer-* scale, never a bare z-index number', () => {
      const report = legacy.flatMap(path => lines(path).flatMap((text, index) => /z-index:\s*-?\d/.test(text) ? [`${relative(ROOT, path)}:${index + 1} ${text.trim()}`] : []))
      expect(report).toEqual([])
    })
  })

  /**
   * Empty, loading and failed states come from src/ui (EmptyState, Skeleton, LoadingState, Spinner, ErrorState), so
   * every screen shows them the same way. These count what is still hand-made: lower each number as a screen moves
   * to the primitives; never raise it.
   */
  describe('states use the shared primitives (ratchet)', () => {
    const tsx = files(join(ROOT, 'src'), path => path.endsWith('.tsx') && !path.includes(`${join('src', 'ui')}`))
    const css = files(join(ROOT, 'src'), path => path.endsWith('.css') && !/tokens\.generated/.test(path))
    const count = (paths: string[], pattern: RegExp): number => paths.reduce((sum, path) => sum + (sourceText(path).match(pattern)?.length ?? 0), 0)

    it('hand-made spinners (lucide Loader2) do not grow; use <Spinner>', () => {
      expect(count(tsx, /<Loader2\b/g)).toBeLessThanOrEqual(0)
    })
    it('the app declares its signature keyframes only in src/styles/motion.css (docs/design/motion.md)', () => {
      const declared = css.flatMap(path => [...sourceText(path).matchAll(/@keyframes\s+([\w:()-]+)/g)].map(match => `${relative(ROOT, path)} ${match[1]}`))
      expect(declared.map(entry => entry.replace(/\\/g, '/'))).toEqual([
        'src/styles/motion.css oxe-spin',
        'src/styles/motion.css oxe-shimmer',
        'src/styles/motion.css oxe-pulse',
        'src/styles/motion.css oxe-cactus-breathe',
        'src/styles/motion.css oxe-cactus-wave',
        'src/styles/motion.css oxe-text-shimmer',
        'src/styles/motion.css oxe-settle-in',
        'src/styles/motion.css oxe-flash-highlight'
      ])
    })
    it('the keyframes animate only what the compositor moves cheaply: transform, scale, opacity and a background position', () => {
      const motion = readFileSync(join(ROOT, 'src', 'styles', 'motion.css'), 'utf8')
      const properties = [...motion.matchAll(/@keyframes[^{]+\{([^@]*?)\}\s*\}/g)].flatMap(match => [...match[1].matchAll(/([\w-]+)\s*:/g)].map(property => property[1]))
      expect(properties.length).toBeGreaterThan(0)
      expect(properties.filter(property => !['transform', 'scale', 'opacity', 'background-position'].includes(property))).toEqual([])
    })
    it('hand-made empty-state classes do not grow; use <EmptyState>', () => {
      expect(count(tsx, /className="[^"]*-empty\b[^"]*"/g)).toBeLessThanOrEqual(0)
    })
    /**
     * 1.5.2 scale (OXE-48, docs/design/brand.md › Scale): heights come from --control-*, --bar-* and --row-*, spacing
     * from --space-*. These count the declarations that still hold a pixel value (comments ignored). Measured on main
     * when the scale landed; each area's redesign (BRD-01..07) lowers them. Never raise them.
     */
    const declarations = (pattern: RegExp): number => css.reduce((sum, path) => sum + sourceText(path)
      .replace(/\/\*[\s\S]*?\*\//g, '').split(/\r?\n/).filter(text => pattern.test(text)).length, 0)
    it('heights in pixels do not grow; use --control-*, --bar-* or --row-* (1.5.2 scale)', () => {
      expect(declarations(/(^|[\s;{])(min-|max-)?(height|block-size):\s*[^;{}]*\b\d*\.?\d+px/)).toBeLessThanOrEqual(LIMIT_PX_HEIGHT)
    })
    it('spacing in pixels does not grow; use --space-* (1.5.2 scale)', () => {
      expect(declarations(/(^|[\s;{])(padding|margin|gap|row-gap|column-gap)(-[a-z-]+)?:\s*[^;{}]*(^|[\s(,:])[1-9]\d*(\.\d+)?px/)).toBeLessThanOrEqual(LIMIT_PX_SPACING)
    })
    it('labels are not uppercased by CSS; use <SectionLabel> (U3, X2). The rest go as each area is redesigned', () => {
      // 63 before U3, which moved the audit's screens (D-03); 42 when the 1.5.2 scale landed. Lower it as areas move, never raise it.
      expect(count(css, /text-transform:\s*uppercase/g)).toBeLessThanOrEqual(42)
    })
    it('dialogs restyled with className do not grow; the box is the primitive\'s, its size is `size` (U1)', () => {
      // Each <Dialog …> tag is read to its end, skipping what is inside braces, so an arrow in a prop does not end it.
      const restyled = tsx.flatMap(path => {
        const source = sourceText(path)
        return [...source.matchAll(/<Dialog\b/g)].flatMap(match => {
          let depth = 0, quote: string | null = null, attributes = ''
          for (let index = match.index + '<Dialog'.length; index < source.length; index++) {
            const char = source[index]
            if (quote) { if (char === quote && source[index - 1] !== '\\') quote = null; continue }
            if (char === '"' || char === "'" || char === '`') { quote = char; continue }
            if (char === '{') depth++
            else if (char === '}') depth--
            else if (char === '>' && depth === 0) break
            else if (depth === 0) attributes += char
          }
          return /\sclassName=/.test(attributes) ? [relative(ROOT, path)] : []
        })
      })
      // U5a/U5b/U5c move these to the primitive; lower the number as they go.
      expect(restyled.length).toBeLessThanOrEqual(27)
    })
    it('a selected row, tab, list item or tree node reads var(--fill-selected) (U4, X7); the others do not grow', () => {
      // Selection, by selector: aria-selected, aria-current, a checked input, data-state active, .selected, .is-selected,
      // .active. Not counted: an indicator drawn by a pseudo-element, forced-colors mode, and a status shown in an
      // intent color (a filter of failed runs is not a selection). Lower the number as areas move; never raise it.
      const SELECTED = /\[aria-selected=['"]?true['"]?\]|\[aria-current(=['"]?(page|true)['"]?)?\]|\[data-state=['"]?(active|checked|on)['"]?\]|\.(?:is-)?selected(?![\w-])|\.(?:is-)?active(?![\w-])|:checked/
      const own = css.filter(path => !/forced-colors\.css$/.test(path)).flatMap(path => {
        const source = sourceText(path).replace(/\/\*[\s\S]*?\*\//g, '')
        return [...source.matchAll(/([^{}]+)\{([^}]*)\}/g)].flatMap(([, selector, body]) => {
          if (!SELECTED.test(selector) || /::?(?:before|after)(?![\w-])/.test(selector)) return []
          const background = /(?:^|;)\s*background(?:-color)?\s*:\s*([^;]+)/.exec(body)?.[1].trim()
          if (!background || /var\(--(fill-selected|nav-selected)/.test(background) || /--intent-|^(transparent|none|inherit)$/.test(background)) return []
          // CR-15: the active workspace card's tint of its own color (CR-05) is a sanctioned selection, but only as
          // color-mix(in srgb, var(--ws) N%, transparent) on a selector whose every part carries [data-ws].
          const sanctionedTint = WORKSPACE_TINT.test(background) && selector.split(',').every(part => /\[data-ws\]/.test(part))
          return sanctionedTint ? [] : [`${relative(ROOT, path)} ${selector.trim()}`]
        })
      })
      expect(own.length).toBeLessThanOrEqual(LIMIT_SELECTED)
    })
    it('raw <button> outside the primitives does not grow; use <Button> or <IconButton> (FE-M-03)', () => {
      // OXE-149 (CA-5): 500 on main at 14/11, 498 after BRD-01 chrome, 494 after the BRD-01 tree (OXE-60), 485 after the
      // workspace bar and the collapsed rail moved to Button/IconButton (OXE-63, BRD-03), 484 with main at 15/11 (one raw button fewer there); lower it as screens move to the primitives, never raise it.
      // OXE-215: the SchemaTree row actions are src/ui IconButtons, 480 with this change.
      // OXE-214 + OXE-215 together (ContainerPicker and the SchemaTree actions on the primitives): 478.
      // Promote PR of OXE-229: the count on main after this task, 477.
      // This PR, merged with main: the count on main after this task, 466.
      // OXE-84 (#884 after main): the nine panels on DockPanel, 442.
      // OXE-85 (F6 T35, short ordered menus): 429.
      // OXE-100 (#908 after main): the nine Settings sections, 428.
      // OXE-166 (#906 after #908): the OxeChat sidebar, 416.
      // OXE-265 (#963): .mcp-builtin-notice dismiss button migrated to IconButton, 415.
      // OXE-36 (#991): WebPreviewPanel browserbar + DevServerMenu migrated to src/ui Button/IconButton, 405.
      // OXE-167 (F5 T3+T4+T8 after #991), 403.
      // OXE-46 (#1005 after main): 402.
      // OXE-28 (#1004 after main): 391.
      // OXE-161 (#1009 after main): 359.
      // OXE-167 + OXE-172 (#1023 after #1025 and #1081, the union): 352.
      // OXE-305, OXE-311 and OXE-312 (one PR, on #1140): 342.
      // OXE-375 (#1176 after main): 339.
      // OXE-168 (F5 T15): the opening's starters are src/ui Buttons, 338.
      // OXE-169 (F5 T17): the chat header's Mais ações, the timeline's Load earlier and the three turn actions (Copy code,
      // Quote in reply, Copy final response; CR-62's chat-column measure) are src/ui primitives, 333.
      // OXE-152 (Part A: A2 requests/approvals, A3 changes/review, A4 timeline rows, A6 project terminal/commands): 264.
      // OXE-152 (Part B: A1 composer/configuration, A5 conversation frame, A7 src/components/Threads at zero): 223.
      // WorkspaceBackgroundPanel migrated to DockPanel + IconButton: 221; further cleanup: 219.
      // HunkOpenMenu uses Menu and compact Settings uses Select.
      expect(count(tsx, /<button\b/g)).toBeLessThanOrEqual(210)
    })
    it('alerts outside the primitives do not grow; use <ErrorState> or a field error', () => {
      expect(count(tsx, /role="alert"/g)).toBeLessThanOrEqual(0)
    })
    it('CSS modules time motion with the --duration tokens; fixed timings do not grow', () => {
      const modules = files(join(ROOT, 'src'), path => path.endsWith('.module.css'))
      const fixed = modules.reduce((sum, path) => sum + sourceText(path).split(/\r?\n/)
        .filter(text => /(transition|animation)[^;]*\d+m?s\b/.test(text) && !text.includes('var(--duration')).length, 0)
      expect(fixed).toBeLessThanOrEqual(0)
    })
    it('legacy stylesheets time motion with the tokens too (only the reduced-motion reset in base.css is fixed)', () => {
      const legacy = css.filter(path => !path.endsWith('.module.css'))
      const fixed = legacy.flatMap(path => sourceText(path).split(/\r?\n/)
        .filter(text => /(transition|animation)[^;]*\d+m?s\b/.test(text) && !text.includes('var(--duration')).map(text => `${relative(ROOT, path)}: ${text.trim()}`))
      expect(fixed.length).toBeLessThanOrEqual(2)
    })
    it('reduced motion is read from data-motion, so the Motion setting can override the operating system', () => {
      // o splash pinta antes de qualquer script, sem data-motion; a preferência do sistema é o único sinal ali (OXE-207)
      const report = css.flatMap(path => relative(ROOT, path).replace(/\\/g, '/') !== 'src/styles/splash.css' && /prefers-reduced-motion/.test(sourceText(path)) ? [relative(ROOT, path)] : [])
      expect(report).toEqual([])
    })
  })
})
