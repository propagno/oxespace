import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import DOMPurify from 'dompurify'
import { Check, Code2, Copy, Download, Maximize2, Workflow, ZoomIn, ZoomOut } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { currentColorScheme, currentMode, currentSurfaceStyle, onColorSchemeChange, onModeChange, onSurfaceStyleChange } from '../../design/mode'
import { Button, Dialog, IconButton } from '../../ui'
import { toast } from '../../ui/Toast'

type Mermaid = typeof import('mermaid').default
let mermaid: Mermaid | null = null
let loadingMermaid: Promise<Mermaid> | null = null
let configuredFor: DiagramTheme | null = null

/** What a drawing depends on (OXE-523): the mode, the Obsidian Minimal color scheme and the surface preset. */
type DiagramTheme = string
const themeOf = (): DiagramTheme => `${currentMode()}|${currentColorScheme()}|${currentSurfaceStyle()}`
const HEX = /^#[0-9a-f]{6}$/i

/**
 * Mermaid's `base` theme painted with the Minimal roles the document resolved for the active mode, scheme and surface:
 * nodes on the raised surface with a strong border, clusters and notes sunken, lines and labels in the text roles.
 * Null when the tokens are not there (a test without the stylesheet): then Mermaid's own light or dark theme draws.
 */
function minimalThemeVariables(dark: boolean): Record<string, string | boolean> | null {
  const style = getComputedStyle(document.documentElement)
  const role = (name: string): string => style.getPropertyValue(name).trim()
  const surface = role('--surface-base'), raised = role('--surface-raised'), sunken = role('--surface-sunken')
  const text = role('--tx-primary'), secondary = role('--tx-secondary'), strong = role('--bd-strong'), border = role('--bd-default')
  if (![surface, raised, sunken, text, secondary, strong, border].every(value => HEX.test(value))) return null
  return {
    darkMode: dark, background: surface, textColor: text, titleColor: text, lineColor: secondary,
    primaryColor: raised, primaryTextColor: text, primaryBorderColor: strong, mainBkg: raised, nodeBorder: strong,
    secondaryColor: sunken, secondaryTextColor: text, secondaryBorderColor: border,
    tertiaryColor: sunken, tertiaryTextColor: text, tertiaryBorderColor: border,
    clusterBkg: sunken, clusterBorder: border, edgeLabelBackground: surface,
    noteBkgColor: sunken, noteTextColor: text, noteBorderColor: border,
    actorBkg: raised, actorBorder: strong, actorTextColor: text, signalColor: secondary, signalTextColor: text,
    labelBoxBkgColor: raised, labelBoxBorderColor: strong, labelTextColor: text, loopTextColor: text,
    activationBkgColor: sunken, activationBorderColor: strong
  }
}
let sequence = 0
/** One drawing at a time: the library keeps one configuration and measures in the page. */
let queue: Promise<unknown> = Promise.resolve()

/** Above this the text is shown as code: a diagram that large is not one a person reads. */
export const MAX_DIAGRAM_CHARS = 20_000
const SETTLE_MS = 250
/**
 * The last drawings, by theme (mode, scheme, surface) and text (bounded LRU): a block that is built again (the list of messages is windowed,
 * a conversation is reopened) shows its drawing at once instead of its code and then its drawing.
 */
const drawings = new Map<string, string>()
export const MAX_MERMAID_SVG_CACHE = 40
const drawingKey = (code: string, theme: DiagramTheme): string => `${theme}\u0000${code}`
function readDrawing(code: string, theme: DiagramTheme): string | undefined {
  const key = drawingKey(code, theme)
  const hit = drawings.get(key)
  if (hit === undefined) return undefined
  // Refresh LRU recency on hit so frequently scrolled-past diagrams stay hot.
  drawings.delete(key)
  drawings.set(key, hit)
  return hit
}
function remember(code: string, theme: DiagramTheme, svg: string): void {
  const key = drawingKey(code, theme)
  drawings.delete(key)
  drawings.set(key, svg)
  for (const oldest of drawings.keys()) { if (drawings.size <= MAX_MERMAID_SVG_CACHE) break; drawings.delete(oldest) }
}
/** Clears the in-memory Mermaid SVG LRU cache (for deterministic unit tests). */
export function clearMermaidSvgCacheForTest(): void {
  drawings.clear()
}

/**
 * The diagram as an SVG, or null when the text is not (yet) a diagram Mermaid can read. The text comes from an agent:
 * the strict level turns off clicks and HTML in labels, labels are drawn as SVG text, and what Mermaid wrote is
 * sanitized again before it reaches the page.
 */
export function drawDiagram(code: string, theme: DiagramTheme): Promise<string | null> {
  const run = queue.then(async () => {
    loadingMermaid ??= import('mermaid').then(module => module.default)
    const lib = mermaid ??= await loadingMermaid
    if (configuredFor !== theme) {
      const dark = theme.startsWith('dark')
      const themeVariables = minimalThemeVariables(dark)
      lib.initialize({
        startOnLoad: false,
        securityLevel: 'strict',
        htmlLabels: false,
        suppressErrorRendering: true,
        fontFamily: 'inherit',
        flowchart: { nodeSpacing: 45, rankSpacing: 55, curve: 'basis', padding: 14 },
        ...(themeVariables ? { theme: 'base' as const, themeVariables } : { theme: dark ? 'dark' as const : 'neutral' as const })
      })
      configuredFor = theme
    }
    if (!await lib.parse(code, { suppressErrors: true })) return null
    const { svg } = await lib.render(`oxe-diagram-${++sequence}`, code)
    return DOMPurify.sanitize(svg, { USE_PROFILES: { svg: true, svgFilters: true } })
  }).catch(() => { loadingMermaid = mermaid ? loadingMermaid : null; return null })
  queue = run
  return run
}

/** The drawing's theme, following the mode, the scheme and the surface preset as the person switches them. */
function useDiagramTheme(): DiagramTheme {
  const [theme, setTheme] = useState<DiagramTheme>(themeOf)
  useEffect(() => {
    const update = (): void => setTheme(themeOf())
    const stops = [onModeChange(update), onColorSchemeChange(update), onSurfaceStyleChange(update)]
    return () => { for (const stop of stops) stop() }
  }, [])
  return theme
}

/**
 * A fenced block named `mermaid`, drawn. While the answer is still arriving the text is not a whole diagram yet: the
 * code shows under "Building the diagram…", and the drawing takes its place once the text reads as one. A finished
 * text that never parses keeps the code, with one note above it, whatever was drawn while it streamed. Once drawn, the bar reads Diagram | Code,
 * Enlarge (the same sanitized drawing, larger, in a dialog) and Copy, which copies the code, never the picture.
 */
export function MermaidDiagram({ code, streaming = false }: { code: string; streaming?: boolean }): ReactElement {
  const { t } = useTranslation('thread')
  const theme = useDiagramTheme()
  const [drawn, setDrawn] = useState<{ code: string; theme: DiagramTheme; svg: string } | null>(() => { const svg = readDrawing(code, theme); return svg ? { code, theme, svg } : null })
  // The text that could not be drawn, not a flag: the verdict on one text never counts for the next.
  const [unreadable, setUnreadable] = useState<string | null>(null)
  const [showCode, setShowCode] = useState(false)
  const [copied, setCopied] = useState(false)
  const [enlarged, setEnlarged] = useState(false)
  const enlargeButton = useRef<HTMLButtonElement>(null)
  // The switch shows one word each (Diagram | Code); its accessible names say what a press does and hold that word.
  const labelId = useId()
  useEffect(() => {
    if (code.length > MAX_DIAGRAM_CHARS || !code.trim()) { setUnreadable(code); return }
    const known = readDrawing(code, theme)
    if (known) { setUnreadable(null); setDrawn(current => current?.code === code && current.theme === theme ? current : { code, theme, svg: known }); return }
    setUnreadable(null)
    let live = true
    // The text changes many times a second while it streams: draw once it has been still for a moment.
    const timer = setTimeout(() => {
      void drawDiagram(code, theme).then(svg => {
        if (!live) return
        if (!svg) { setUnreadable(code); return }
        setUnreadable(null)
        remember(code, theme, svg)
        setDrawn({ code, theme, svg })
      })
    }, SETTLE_MS)
    return () => { live = false; clearTimeout(timer) }
  }, [code, theme])
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 2000)
    return () => clearTimeout(timer)
  }, [copied])
  // A drawing of an earlier text stays while the newer text may still become readable; once a finished text failed,
  // only its own drawing may show. A drawing of another theme (mode, scheme or surface), never.
  const failed = !streaming && unreadable === code
  const svg = drawn && drawn.theme === theme && (!failed || drawn.code === code) ? drawn.svg : null
  const diagram = svg !== null && !showCode
  const cannot = failed && svg === null
  const pendingRender = !diagram && !showCode && !cannot
  const diagramState = diagram ? 'ready' : pendingRender ? 'building' : cannot ? 'failed' : 'code'
  return <div className="thread-code-block thread-diagram-block" data-testid="thread-diagram" data-state={diagramState}>
    {cannot && <p className="thread-diagram-note" role="note">{t('markdown.diagramFailed')}</p>}
    <div className="thread-code-toolbar">
      {svg !== null
        ? <span className="thread-diagram-switch">
          <span id={`${labelId}-diagram`} hidden>{t('markdown.showDiagram')}</span>
          <span id={`${labelId}-code`} hidden>{t('markdown.showCode')}</span>
          <Button variant="ghost" size="sm" aria-pressed={!showCode} aria-labelledby={`${labelId}-diagram`} onClick={() => setShowCode(false)} icon={<Workflow size={12} aria-hidden="true" />}>{t('markdown.diagram')}</Button>
          <Button variant="ghost" size="sm" aria-pressed={showCode} aria-labelledby={`${labelId}-code`} onClick={() => setShowCode(true)} icon={<Code2 size={12} aria-hidden="true" />}>{t('markdown.code')}</Button>
        </span>
        : <span data-testid="thread-code-language"><Workflow size={12} aria-hidden="true" /> {t('markdown.diagram')}</span>}
      {svg !== null && !showCode && <Button variant="secondary" size="sm" ref={enlargeButton} onClick={() => setEnlarged(true)} icon={<Maximize2 size={12} aria-hidden="true" />}>{t('markdown.enlarge')}</Button>}
      <Button variant="ghost" size="sm" aria-label={t('markdown.copyCode')} onClick={() => { void navigator.clipboard.writeText(code).then(() => setCopied(true), () => undefined) }}
        icon={copied ? <Check size={12} className="oxe-confirm" aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}>{copied ? t('markdown.copied') : t('markdown.copy')}</Button>
    </div>
    {diagram
      ? <div className="thread-diagram" role="img" aria-label={t('markdown.diagram')} dangerouslySetInnerHTML={{ __html: svg }} />
      : pendingRender
        ? <div className="thread-diagram-placeholder" data-ui="diagram-placeholder" data-streaming={streaming ? 'true' : 'false'}>
          <p className="thread-diagram-building">{t('markdown.diagramBuilding')}</p>
          <pre className="thread-diagram-code"><code>{code}</code></pre>
        </div>
        : <pre className="thread-diagram-code"><code>{code}</code></pre>}
    {enlarged && svg !== null && <Dialog title={t('markdown.diagram')} size="xl" onClose={() => setEnlarged(false)} returnFocusTo={() => enlargeButton.current}>
      <MermaidEnlarged svg={svg} />
    </Dialog>}
  </div>
}

const ZOOM_STEPS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4]

function download(name: string, blob: Blob): void {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 0)
}

/** The drawing's size in CSS pixels, from its width/height or its viewBox. */
function svgSize(svg: string): { width: number; height: number } {
  const element = new DOMParser().parseFromString(svg, 'image/svg+xml').documentElement
  const box = (element.getAttribute('viewBox') ?? '').split(/[\s,]+/).map(Number)
  // Mermaid writes width="100%" and the real size in the viewBox; a size in percent says nothing here.
  const read = (name: string): number => { const raw = element.getAttribute(name) ?? ''; const value = parseFloat(raw); return raw.trim().endsWith('%') || !Number.isFinite(value) ? 0 : value }
  return { width: box[2] > 0 ? box[2] : read('width') || 800, height: box[3] > 0 ? box[3] : read('height') || 600 }
}

/**
 * The Enlarge dialog's viewer (OXE-379): zoom (buttons, Ctrl+wheel, + − 0), pan by dragging, and the drawing as SVG or
 * PNG. It shows the same sanitized drawing; the PNG is drawn from it at twice its size.
 */
export function MermaidEnlarged({ svg }: { svg: string }): ReactElement {
  const { t } = useTranslation('thread')
  const [step, setStep] = useState(ZOOM_STEPS.indexOf(1))
  const view = useRef<HTMLDivElement>(null)
  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(null)
  const zoom = ZOOM_STEPS[step]
  const natural = useMemo(() => svgSize(svg), [svg])
  // Mermaid caps its drawing with an inline max-width at its own size; here the canvas sets the size, zoomed.
  useLayoutEffect(() => { view.current?.querySelector('svg')?.style.removeProperty('max-width') }, [svg])
  const zoomBy = (delta: number): void => setStep(current => Math.max(0, Math.min(ZOOM_STEPS.length - 1, current + delta)))
  const exportPng = (): void => {
    const { width, height } = natural
    const image = new Image()
    const failed = (): void => { toast({ intent: 'danger', title: t('markdown.exportFailed') }) }
    image.onload = () => {
      const canvas = document.createElement('canvas')
      canvas.width = Math.round(width * 2)
      canvas.height = Math.round(height * 2)
      const context = canvas.getContext('2d')
      if (!context) { failed(); return }
      context.scale(2, 2)
      context.drawImage(image, 0, 0, width, height)
      canvas.toBlob(blob => { if (blob) download('diagram.png', blob); else failed() }, 'image/png')
    }
    image.onerror = failed
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
  }
  return <div className="thread-diagram-viewer">
    <div className="thread-diagram-viewer-toolbar" role="toolbar" aria-label={t('markdown.diagramTools')}>
      <IconButton size="sm" variant="ghost" label={t('markdown.zoomOut')} icon={<ZoomOut size={14} aria-hidden="true" />} disabled={step === 0} onClick={() => zoomBy(-1)} />
      <Button size="sm" variant="ghost" aria-label={t('markdown.zoomReset', { percent: Math.round(zoom * 100) })} onClick={() => setStep(ZOOM_STEPS.indexOf(1))}>{`${Math.round(zoom * 100)}%`}</Button>
      <IconButton size="sm" variant="ghost" label={t('markdown.zoomIn')} icon={<ZoomIn size={14} aria-hidden="true" />} disabled={step === ZOOM_STEPS.length - 1} onClick={() => zoomBy(1)} />
      <span className="thread-diagram-viewer-spacer" />
      <Button size="sm" variant="secondary" icon={<Download size={12} aria-hidden="true" />} onClick={() => download('diagram.svg', new Blob([svg], { type: 'image/svg+xml' }))}>{t('markdown.downloadSvg')}</Button>
      <Button size="sm" variant="secondary" icon={<Download size={12} aria-hidden="true" />} onClick={exportPng}>{t('markdown.downloadPng')}</Button>
    </div>
    <div ref={view} className="thread-diagram thread-diagram-enlarged" role="img" aria-label={t('markdown.diagram')} tabIndex={0} data-zoom={zoom}
      onWheel={event => { if (!event.ctrlKey) return; event.preventDefault(); zoomBy(event.deltaY < 0 ? 1 : -1) }}
      onKeyDown={event => { if (event.key === '+' || event.key === '=') zoomBy(1); else if (event.key === '-') zoomBy(-1); else if (event.key === '0') setStep(ZOOM_STEPS.indexOf(1)) }}
      onPointerDown={event => { const node = view.current; if (!node || event.button !== 0) return; drag.current = { x: event.clientX, y: event.clientY, left: node.scrollLeft, top: node.scrollTop }; node.setPointerCapture?.(event.pointerId) }}
      onPointerMove={event => { const node = view.current, start = drag.current; if (!node || !start) return; node.scrollLeft = start.left - (event.clientX - start.x); node.scrollTop = start.top - (event.clientY - start.y) }}
      onPointerUp={() => { drag.current = null }} onPointerCancel={() => { drag.current = null }}>
      <div className="thread-diagram-canvas" style={{ width: `${Math.round(natural.width * zoom)}px` }} dangerouslySetInnerHTML={{ __html: svg }} />
    </div>
  </div>
}
