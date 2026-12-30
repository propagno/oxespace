import { ProjectMarkdownImage } from './ProjectMarkdownImage'
import { threadTiming } from '../../lib/threadTiming'
import { Children, Suspense, cloneElement, createContext, isValidElement, memo, useContext, useEffect, useMemo, useRef, useState, type ComponentPropsWithoutRef, type ReactElement, type ReactNode } from 'react'
import { Fragment, jsx, jsxs } from 'react/jsx-runtime'
import { toJsxRuntime, type Jsx } from 'hast-util-to-jsx-runtime'
import { defaultUrlTransform, type Components } from 'react-markdown'
import { Check, Copy, Eye, FileCode2, Globe, Info, Lightbulb, MessageSquareWarning, OctagonAlert, Terminal, TriangleAlert, WrapText } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button, ErrorState } from '../../ui'
import { ExternalAnchor } from '../ExternalLinks/ExternalAnchor'
import { ClaudeArtifactCard, claudeArtifactUrl } from './ClaudeArtifactCard'
import { parseExternalUrl } from '../../lib/externalLinks'
import { MarkdownCell, MarkdownTable } from './ThreadMarkdownTable'
import './ThreadMarkdown.css'
import { parseProjectPath } from '../../lib/projectPath'
import { InCodeBlockContext, InlineCode, PathScopeContext } from '../PathMenu/PathLink'
import { PathLink } from './PathLink'
import { inlineImageSource, projectImagePath, windowsFileLink, windowsVisualPath } from './markdownImage'
import { mathOf } from './mathSource'
import { useThreadStore } from '../../store/thread.store'
import type { CodeToken } from './codeHighlight'
import { ThreadCodePages } from './ThreadCodePages'
import type { MediaResolveResult } from '../../../shared/types/media'
import { MEDIA_MENTION_RE, richFenceLanguage, sanitizeThreadHast, type ThreadHastElement, type ThreadHastRoot, type ThreadNodeData } from './threadMarkdownParse'
import { deferRichParse, deferTableParse, getCachedThreadTree, hasRenderWorker, parseThreadMarkdownSync, parseWhileWarming, requestThreadTree } from './threadRenderClient'
import { createStreamingMarkdownSplitter } from './streamingMarkdownBlocks'
import { chunk, lazyFrom } from '../../lib/chunk'
import { detectMediaKind, extractLocalFilePath } from '../Media/mediaTypes'
const MediaCard = lazyFrom(chunk(() => import('../Media/MediaCard')), m => m.MediaCard)
const MediaMentionLink = lazyFrom(chunk(() => import('../Media/MediaMentionLink')), m => m.MediaMentionLink)
import {
  extractLanguageId,
  extractLocalPreviewUrl,
  isDiffLanguage,
  isLocalPreviewUrl,
  isShellLanguage,
  openLocalPreviewUrl,
  prepareShellSnippet,
  ThreadCodeBlockActionsContext,
  type CodeBlockOpenInEditorInput,
  type CodeBlockRunInTerminalInput,
  type ThreadCodeBlockActions
} from './threadCodeBlockActions'

export {
  ThreadCodeBlockActionsContext,
  type CodeBlockOpenInEditorInput,
  type CodeBlockRunInTerminalInput,
  type ThreadCodeBlockActions
}

// Formulas and diagrams are drawn by libraries far larger than this file: each loads only for an answer that has one.
export const THREAD_MATH_CHUNK = chunk(() => import('./ThreadMath'))
export const THREAD_MERMAID_CHUNK = chunk(() => import('./ThreadMermaid'))
const MathView = lazyFrom(THREAD_MATH_CHUNK, module => module.MathView)
const MermaidDiagram = lazyFrom(THREAD_MERMAID_CHUNK, module => module.MermaidDiagram)
const HtmlPreview = lazyFrom(chunk(() => import('./ThreadHtmlPreview')), module => module.ThreadHtmlPreview)

type Highlighter = typeof import('./codeHighlight')
let highlighter: Highlighter | null = null
let loadingHighlighter: Promise<Highlighter> | null = null

/**
 * Fallback code highlighter when a fenced block arrives without precomputed tokens in its hast node data.
 */
function useHighlighter(wanted: boolean): Highlighter | null {
  const [, setLoaded] = useState(0)
  useEffect(() => {
    if (!wanted || highlighter) return
    let live = true
    loadingHighlighter ??= import('./codeHighlight')
    void loadingHighlighter.then(module => { highlighter = module; if (live) setLoaded(value => value + 1) }, () => { loadingHighlighter = null })
    return () => { live = false }
  }, [wanted])
  return wanted ? highlighter : null
}

/** True inside a fenced block only (the block context is also on inside a link, where code stays plain). */
const FencedContext = createContext(false)
/** The answer is still arriving: the latest assistant message of a turn that runs. Diagrams read it and do not call a partial drawing a failure. */
const StreamingContext = createContext(false)
const MediaMentionsContext = createContext<ReadonlyMap<string, MediaResolveResult> | null>(null)

const MAX_MEDIA_MENTIONS_PER_MSG = 40

function extractMediaMentionTargets(text: string): string[] {
  if (!text || !text.includes('.')) return []
  MEDIA_MENTION_RE.lastIndex = 0
  const found: string[] = []
  const seen = new Set<string>()
  let match: RegExpExecArray | null
  while ((match = MEDIA_MENTION_RE.exec(text)) !== null) {
    const raw = match[0]
    const prefix = text.slice(Math.max(0, match.index - 3), match.index)
    if (prefix.endsWith('://') || /^\.{1,2}\./.test(raw)) continue
    if (!seen.has(raw)) {
      seen.add(raw)
      found.push(raw)
      if (found.length >= MAX_MEDIA_MENTIONS_PER_MSG) break
    }
  }
  return found
}

function MarkdownMediaMention({ target, children }: { target: string; children?: ReactNode }): ReactElement {
  const mentions = useContext(MediaMentionsContext)
  const resolved = mentions?.get(target)
  if (
    resolved?.ok &&
    resolved.mediaUrl &&
    (resolved.kind === 'image' || resolved.kind === 'video' || resolved.kind === 'audio')
  ) {
    return (
      <Suspense fallback={<span>{children}</span>}>
        <MediaMentionLink resolved={resolved}>{children}</MediaMentionLink>
      </Suspense>
    )
  }
  return <span>{children}</span>
}

/** A number, its sign the ASCII one or the typographic minus (−451, −24,5%). */
const NUMERIC_CELL = /^[-+−]?[\d.,]+%?$/

function cellPlain(children: ReactNode): string {
  let out = ''
  Children.forEach(children, child => {
    if (typeof child === 'string' || typeof child === 'number') out += String(child)
    else if (isValidElement(child)) out += cellPlain((child.props as { children?: ReactNode }).children)
  })
  return out.replace(/\s+/g, ' ').trim()
}

/** A task box of the answer: checked or not, and never editable. */
function MarkdownInput({ node: _node, ...props }: ComponentPropsWithoutRef<'input'> & { node?: unknown }): ReactElement {
  if (props.type !== 'checkbox') return <input {...props} />
  const { checked, ...rest } = props
  return <input {...rest} type="checkbox" defaultChecked={Boolean(checked)} disabled />
}

function nodeDataOf(node: unknown): ThreadNodeData | undefined {
  if (!node || typeof node !== 'object') return undefined
  return (node as ThreadHastElement).data
}

function fencedCodeDataOf(preNode: unknown): ThreadNodeData | undefined {
  if (!preNode || typeof preNode !== 'object') return undefined
  const children = (preNode as ThreadHastElement).children
  if (!Array.isArray(children)) return undefined
  const code = children.find((child): child is ThreadHastElement => child.type === 'element' && child.tagName === 'code')
  return code?.data
}

function fencedCodeClassNameOf(preNode: unknown): string | undefined {
  if (!preNode || typeof preNode !== 'object') return undefined
  const children = (preNode as ThreadHastElement).children
  if (!Array.isArray(children)) return undefined
  const code = children.find((child): child is ThreadHastElement => child.type === 'element' && child.tagName === 'code')
  const raw = code?.properties?.className
  if (typeof raw === 'string' && raw.includes('language-')) return raw
  if (Array.isArray(raw)) {
    const joined = raw.filter((item): item is string => typeof item === 'string').join(' ')
    return joined.includes('language-') ? joined : undefined
  }
  return undefined
}

function LocalPreviewChip({ url, threadId }: { url: string; threadId?: string }): ReactElement {
  const { t, i18n } = useTranslation('thread')
  const actions = useContext(ThreadCodeBlockActionsContext)
  const label = t('markdown.openInPreview', {
    defaultValue: i18n.language?.toLowerCase().startsWith('pt') ? 'Abrir na Prévia' : 'Open in Preview'
  })
  return (
    <Button
      variant="ghost"
      size="sm"
      className="thread-local-preview-chip"
      data-ui="open-preview-chip"
      aria-label={`${label} (${url})`}
      title={`${label} · ${url}`}
      onClick={() => {
        if (actions?.onOpenInPreview) void actions.onOpenInPreview(url)
        else openLocalPreviewUrl(url, threadId)
      }}
    >
      <Globe size={11} aria-hidden="true" />
      <span>{label}</span>
    </Button>
  )
}

/** The text of a fenced block, coloured by tokens precomputed in the worker (or fallback highlighter). Copy copies the same characters. */
function FencedCode({ className, text, tokens: precomputed }: { className?: string; text: string; tokens?: CodeToken[] }): ReactElement {
  const diff = isDiffLanguage(extractLanguageId(className))
  const lib = useHighlighter(Boolean(className) && !precomputed && !diff)
  const tokens = useMemo(() => (diff ? null : (precomputed ?? (lib ? lib.highlightCode(text, lib.languageId(className)) : null))), [diff, precomputed, lib, text, className])
  const codeClassName = diff ? [className, 'thread-diff-code'].filter(Boolean).join(' ') : className
  return <code className={codeClassName}><ThreadCodePages text={text} tokens={tokens} diff={diff} /></code>
}

function CodeBlock({ children, language, languageName: precomputedName, filename, rawText, threadId, ...props }: ComponentPropsWithoutRef<'pre'> & { language?: string; languageName?: string | null; filename?: string | null; rawText?: string | null; threadId?: string }) {
  const { t, i18n } = useTranslation('thread')
  const actions = useContext(ThreadCodeBlockActionsContext)
  const langId = extractLanguageId(language)
  const isShell = isShellLanguage(langId)
  const isDiff = isDiffLanguage(langId)
  const streaming = useContext(StreamingContext)
  const [previewHtml, setPreviewHtml] = useState(false)
  const html = !streaming && (langId === 'html' || langId === 'htm') && rawText && rawText.length <= 100_000 ? rawText : null
  const previewLabel = t('markdown.htmlPreview')
  const lib = useHighlighter(Boolean(language) && precomputedName === undefined)
  const name = precomputedName !== undefined ? precomputedName : (lib ? lib.languageName(lib.languageId(language)) : null)
  const localPreviewUrl = useMemo(() => extractLocalPreviewUrl(rawText), [rawText])
  const openInPreviewLabel = t('markdown.openInPreview', {
    defaultValue: i18n.language?.toLowerCase().startsWith('pt') ? 'Abrir na Prévia' : 'Open in Preview'
  })
  const [wrapped, setWrapped] = useState(false)
  const [copied, setCopied] = useState(false)
  const [ran, setRan] = useState(false)
  const [error, setError] = useState(false)

  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 2000)
    return () => clearTimeout(timer)
  }, [copied])

  useEffect(() => {
    if (!ran) return
    const timer = setTimeout(() => setRan(false), 1800)
    return () => clearTimeout(timer)
  }, [ran])

  const readCode = (target: HTMLElement): string => {
    if (typeof rawText === 'string') return rawText
    return (target.closest('.thread-code-block')?.querySelector('code')?.textContent ?? '').replace(/\n$/, '')
  }

  const showRun = isShell && Boolean(actions?.onRunInTerminal)
  const showOpenInEditor = (!isShell || Boolean(filename)) && Boolean(actions?.onOpenInEditor)

  return <div className="thread-code-block" data-wrapped={wrapped ? 'true' : 'false'} data-diff={isDiff ? 'true' : undefined}>
    <div className="thread-code-toolbar">
      {(name || filename) ? <span className="thread-code-meta">
        {name ? <span data-testid="thread-code-language">{name}</span> : null}
        {filename ? <span className="thread-code-filename" data-testid="thread-code-filename" title={filename}>{filename}</span> : null}
      </span> : null}
      <div className="thread-code-actions" role="group" aria-label={t('markdown.codeActions')}>
        {html && <Button size="sm" variant="ghost" className="thread-code-action" aria-pressed={previewHtml}
          icon={<Eye size={12} aria-hidden="true" />} onClick={() => setPreviewHtml(value => !value)}>
          {previewLabel}
        </Button>}
        {localPreviewUrl ? <Button
          variant="ghost"
          size="sm"
          className="thread-code-action thread-code-action-secondary"
          data-ui="open-preview-chip"
          aria-label={`${openInPreviewLabel} (${localPreviewUrl})`}
          title={`${openInPreviewLabel} · ${localPreviewUrl}`}
          onClick={() => {
            if (actions?.onOpenInPreview) void actions.onOpenInPreview(localPreviewUrl)
            else openLocalPreviewUrl(localPreviewUrl, threadId)
          }}
        ><Globe size={12} aria-hidden="true" /><span>{openInPreviewLabel}</span></Button> : null}
        {showRun ? <Button
          variant="ghost"
          size="sm"
          className="thread-code-action thread-code-action-secondary"
          aria-label={t('markdown.runInTerminal')}
          title={t('markdown.runInTerminal')}
          onClick={event => {
            const code = readCode(event.currentTarget)
            const command = prepareShellSnippet(code, langId)
            void Promise.resolve(actions?.onRunInTerminal?.({ code, command, language: langId })).then(() => setRan(true), () => undefined)
          }}
        >{ran ? <Check size={12} className="oxe-confirm" aria-hidden="true" /> : <Terminal size={12} aria-hidden="true" />}<span>{ran ? t('markdown.sentToTerminal') : t('markdown.runInTerminalShort')}</span></Button> : null}
        {showOpenInEditor ? <Button
          variant="ghost"
          size="sm"
          className="thread-code-action thread-code-action-secondary"
          aria-label={t('markdown.openInEditor')}
          title={t('markdown.openInEditor')}
          onClick={event => {
            const code = readCode(event.currentTarget)
            void actions?.onOpenInEditor?.({ code, language: langId, languageName: name ?? null, filename: filename ?? null })
          }}
        ><FileCode2 size={12} aria-hidden="true" /><span>{t('markdown.openInEditorShort')}</span></Button> : null}
        {!(html && previewHtml) && <Button
          variant="ghost"
          size="sm"
          className="thread-code-action thread-code-action-secondary"
          aria-pressed={wrapped}
          aria-label={t('markdown.wrapCode')}
          title={t('markdown.wrapCode')}
          onClick={() => setWrapped(value => !value)}
        ><WrapText size={12} aria-hidden="true" /><span>{t('markdown.wrap')}</span></Button>}
        <Button
          variant="ghost"
          size="sm"
          className="thread-code-action"
          aria-label={t('markdown.copyCode')}
          onClick={async event => {
            const code = readCode(event.currentTarget)
            try { await navigator.clipboard.writeText(code); setCopied(true); setError(false) }
            catch { setError(true); setCopied(false) }
          }}
        >{copied ? <Check size={12} className="oxe-confirm" aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}<span role="status" aria-live="polite">{copied ? t('markdown.copied') : t('markdown.copy')}</span></Button>
      </div>
    </div>
    {html && previewHtml
      ? <Suspense fallback={<pre {...props}>{children}</pre>}><HtmlPreview code={html} label={previewLabel} /></Suspense>
      : <pre {...props}>{children}</pre>}
    {error && <ErrorState compact title={t('markdown.copyFailed')} />}
  </div>
}

/** A path the agent named in inline code: a file name with an extension or a path with a separator, an optional :line[:col]. */
const PATH_MENTION = /^(?:[A-Za-z]:[\\/]|[\\/]|~[\\/]|\.{1,2}[\\/])?(?:[\w.@+-]+[\\/])*[\w.@+-]*\.[A-Za-z0-9]{1,10}(?::\d+(?::\d+)?)?$|^(?:[A-Za-z]:[\\/]|[\\/]|~[\\/]|\.{1,2}[\\/])?(?:[\w.@+-]+[\\/])+[\w.@+-]+(?::\d+(?::\d+)?)?$/
const NON_DRIVE_URI_SCHEME = /^[a-z][a-z0-9+.-]+:/i

/** Markdown references are resolved on activation only, in the scope of the originating turn. */
function relativeFileTarget(href: string): string | null {
  let path: string
  try { path = decodeURIComponent(href) } catch { return null }
  if (!path || path.length > 4096 || /^[\\/]/.test(path) || /[?#%:]/.test(path) || /\p{Cc}/u.test(path)) return null
  return /\.[a-z0-9]{1,10}$/i.test(path) && !detectMediaKind(path) ? path : null
}

export function isPathMention(text: string): boolean {
  const value = text.trim()
  if (!value || value.length > 4096 || /\s/.test(value) || /^[a-z][a-z0-9+.-]*:\/\//i.test(value)) return false
  const withoutPosition = value.replace(/:\d+(?::\d+)?$/, '')
  if (NON_DRIVE_URI_SCHEME.test(withoutPosition)) return false
  if (/^\d+(?:\.\d+)*(?:[a-z]{1,3})?$/i.test(value)) return false
  if (/^\d+(?:\.\d+)?\/\d+(?:\.\d+)?$/.test(value)) return false
  if (/^(?:application|audio|font|image|message|model|multipart|text|video)\/[a-z0-9.+-]+$/i.test(value)) return false
  return PATH_MENTION.test(value)
}

/** The `language-…` class the parser put on the `<code>` of a fenced block, when the fence named one. */
function fenceLanguage(children: ReactNode): string | undefined {
  const code = Children.toArray(children).find(isValidElement)
  const className = code ? (code.props as { className?: unknown }).className : undefined
  return typeof className === 'string' && className.includes('language-') ? className : undefined
}

function textOf(children: ReactNode): string | null {
  return typeof children === 'string' ? children : Array.isArray(children) && children.every(part => typeof part === 'string') ? children.join('') : null
}

/** The text of a fenced block, without the line end the parser leaves after its last line. */
function fenceText(children: ReactNode): string | null {
  const code = Children.toArray(children).find(isValidElement)
  const text = code ? textOf((code.props as { children?: ReactNode }).children) : null
  return text === null ? null : text.replace(/\n$/, '')
}

/**
 * A fenced block: a formula (`math`, which is also what a `$$…$$` of the answer becomes), a diagram (`mermaid`), or
 * code. Uses precomputed language name / KaTeX HTML from the hast node when present.
 */
function Fence({ children, node, threadId }: { children?: ReactNode; node?: unknown; threadId?: string }): ReactElement {
  const streaming = useContext(StreamingContext)
  const language = fenceLanguage(children) ?? fencedCodeClassNameOf(node)
  const kind = richFenceLanguage(language)
  const text = fenceText(children)
  const data = fencedCodeDataOf(node)
  const code = <InCodeBlockContext.Provider value><FencedContext.Provider value><CodeBlock language={language} languageName={data?.threadLanguageName} filename={data?.threadFilename} rawText={text} threadId={threadId}>{children}</CodeBlock></FencedContext.Provider></InCodeBlockContext.Provider>
  if (kind === 'math' && text) return <Suspense fallback={<div className="thread-math thread-math-block thread-math-loading" aria-busy="true" />}><MathView tex={text} display html={data?.threadMathHtml} /></Suspense>
  if (kind === 'mermaid' && text) return <Suspense fallback={<div className="thread-code-block thread-diagram-block" data-ui="diagram-loading" data-state="building"><div className="thread-diagram-placeholder" data-ui="diagram-placeholder"><pre className="thread-diagram-code"><code>{text}</code></pre></div></div>}><MermaidDiagram code={text} streaming={streaming} /></Suspense>
  return code
}

/** Keep the turn-aware editor and path menu for inline project files. Other places use the thread resolver. */
function MarkdownCode({ children, className, node, threadId, turnId }: { children?: ReactNode; className?: string; node?: unknown; threadId?: string; turnId?: string }) {
  const scope = useContext(PathScopeContext)
  const inBlock = useContext(InCodeBlockContext)
  const fenced = useContext(FencedContext)
  const text = textOf(children)
  const data = nodeDataOf(node)
  if (fenced && text !== null) return <FencedCode className={className} text={text} tokens={data?.threadTokens} />
  // An inline formula of the answer, which `protectMath` put in a marked code span.
  const tex = !inBlock && !className && text ? mathOf(text) : null
  if (tex !== null) return <Suspense fallback={<span className="thread-math thread-math-loading" aria-busy="true" />}><MathView tex={tex} html={data?.threadMathHtml} /></Suspense>
  const trimmed = !inBlock && !className && text ? text.trim() : ''
  const artifact = trimmed && claudeArtifactUrl(trimmed)
  if (artifact) return <ClaudeArtifactCard url={artifact} threadId={threadId} />
  if (trimmed && isLocalPreviewUrl(trimmed)) {
    return <span className="thread-local-url-group"><InlineCode className={className}>{children}</InlineCode><LocalPreviewChip url={trimmed} threadId={threadId} /></span>
  }
  if (threadId && !inBlock && !className && text && isPathMention(text)) {
    const roots = scope?.roots?.length ? scope.roots : scope ? [scope.rootPath] : []
    if (!roots.some(root => parseProjectPath(text, root))) {
      return <PathLink threadId={threadId} raw={text.trim()} turnId={turnId} />
    }
  }
  return <InlineCode className={className}>{children}</InlineCode>
}

/**
 * An image in an answer: drawn when the answer carries it (`data:`) or when it is an image file of the conversation's
 * project, read through main. Anything else (an address on the network above all) stays the reference it was.
 */
function MarkdownImage({ src, alt, threadId }: { src?: string; alt?: string; threadId?: string }): ReactElement {
  const { t } = useTranslation('thread')
  const thread = useThreadStore(state => threadId ? state.threads.find(item => item.id === threadId) ?? (state.snapshot?.thread.id === threadId ? state.snapshot.thread : undefined) : undefined)
  // The project the text belongs to: the scope the timeline gives every message (the same one its file links use), or the conversation when it is named.
  const scope = useContext(PathScopeContext)
  const workspaceId = scope?.workspaceId ?? thread?.workspaceId, rootPath = scope?.rootPath ?? thread?.rootPath
  const inline = inlineImageSource(src)
  const windowsFile = windowsVisualPath(src)
  const video = src && rootPath && detectMediaKind(src) === 'video' ? projectImagePath(src, rootPath, true) : null
  const localFile = !inline && src ? windowsFile ?? extractLocalFilePath(src) ?? (video ? rootPath + '/' + video : null) : null
  const localMediaKind = localFile ? detectMediaKind(localFile) : null
  const file = inline || localFile || !rootPath ? null : projectImagePath(src, rootPath)
  if (localFile && localMediaKind) {
    return (
      <Suspense fallback={<span className="thread-markdown-reference" title={localFile}>{alt ? t('markdown.imageAlt', { alt }) : t('markdown.image')}</span>}>
        <MediaCard filePath={localFile} showPreview={localMediaKind !== 'audio'} kind={localMediaKind} label={alt || undefined} threadId={threadId} />
      </Suspense>
    )
  }
  if (inline) return <img className="thread-markdown-image" src={inline} alt={alt ?? ''} loading="lazy" />
  if (file && workspaceId && rootPath) return <ProjectMarkdownImage key={JSON.stringify([workspaceId, rootPath, file])}
    workspaceId={workspaceId} rootPath={rootPath} file={file} alt={alt} />
  return <span className="thread-markdown-reference" title={file ?? undefined}>{alt ? t('markdown.imageAlt', { alt }) : t('markdown.image')}</span>
}

type AlertKind = 'note' | 'tip' | 'important' | 'warning' | 'caution'
/** The first line of a GitHub alert, read in any case as GitHub reads it: `[!NOTE]`, `[!TIP]`, `[!IMPORTANT]`, `[!WARNING]`, `[!CAUTION]`. */
const ALERT_MARKER = /^\[!(note|tip|important|warning|caution)\][ \t]*(?:\r?\n|$)/i
const ALERT_ICONS = { note: Info, tip: Lightbulb, important: MessageSquareWarning, warning: TriangleAlert, caution: OctagonAlert } as const

/**
 * A quote whose first line is one of the five alert markers: its kind and the rest of the quote without the marker.
 * Null for any other quote, which stays a plain quote.
 */
function alertOf(children: ReactNode): { kind: AlertKind; rest: ReactNode[] } | null {
  const parts = Children.toArray(children)
  const index = parts.findIndex(part => typeof part !== 'string' || part.trim() !== '')
  const first = parts[index]
  if (!isValidElement(first) || first.type !== 'p') return null
  const inner = Children.toArray((first.props as { children?: ReactNode }).children)
  const lead = inner[0]
  if (typeof lead !== 'string') return null
  const match = ALERT_MARKER.exec(lead)
  if (!match) return null
  const remaining = [lead.slice(match[0].length), ...inner.slice(1)].filter(part => part !== '')
  const paragraph = remaining.length ? [cloneElement(first, undefined, ...remaining)] : []
  return { kind: match[1].toLowerCase() as AlertKind, rest: [...parts.slice(0, index), ...paragraph, ...parts.slice(index + 1)] }
}

/** A GitHub alert of the answer: a side rule and an icon in the kind's intent, its label, then the rest of the quote. */
function MarkdownAlert({ kind, children }: { kind: AlertKind; children?: ReactNode }): ReactElement {
  const { t } = useTranslation('thread')
  const Icon = ALERT_ICONS[kind]
  return <div className="thread-alert" data-ui="alert" data-kind={kind}>
    <div className="thread-alert-title"><Icon size={14} aria-hidden="true" focusable="false" className="thread-alert-icon" /><span>{t(`markdown.alert.${kind}`)}</span></div>
    {children}
  </div>
}

/** The parser drops every address that is not a web or mail one; inline `data:` images and `file://` local links (handled safely by MediaCard/PathLink via oxe-media://, never emitted as raw file://) are kept. */
function keepInlineImages(url: string, key: string): string {
  if (key === 'src' && inlineImageSource(url)) return url
  if ((key === 'href' || key === 'src') && /^file:\/\//i.test(url.trim())) {
    // Network shares must not become local paths when the file URL is decoded.
    return /^file:\/\/(?:localhost)?\/(?![\\/]|%2f|%5c)/i.test(url) ? url : ''
  }
  if (key === 'href' ? windowsFileLink(url) : key === 'src' && windowsVisualPath(url)) return url
  return defaultUrlTransform(url)
}

const sanitizedTreeCache = new WeakMap<ThreadHastRoot, ThreadHastRoot>()

/** Only link-only paragraphs with a local preview become a card. Keep the original link
 * nodes and order, so path resolution, authorization and keyboard navigation stay intact. */
function groupMediaLinks(paragraph: ThreadHastElement): void {
  if (paragraph.children.length < 2) return
  const rows: ThreadHastElement[] = []
  let hasPreview = false
  for (const child of paragraph.children) {
    if (child.type === 'text') {
      if (!rows.length || !/^\s*[·•|]?\s*$/u.test(child.value)) return
      continue
    }
    if (child.tagName !== 'a' && child.tagName !== 'img') return
    const url = child.tagName === 'img' ? child.properties.src : child.properties.href
    if (typeof url !== 'string' || !url) return
    const kind = detectMediaKind(url)
    const preview = (kind === 'image' || kind === 'video') && !parseExternalUrl(url)
    hasPreview ||= preview
    rows.push({ type: 'element', tagName: 'span', properties: {
      className: preview ? 'thread-media-preview' : 'thread-media-attachment'
    }, children: [child] })
  }
  if (!hasPreview || rows.length < 2 || paragraph.children.at(-1)?.type === 'text') return
  paragraph.properties.className = 'thread-media-bundle'
  paragraph.children = rows
}

function renderHastTree(tree: ThreadHastRoot, components: Components): ReactNode {
  const start = threadTiming && performance.now()
  let safeTree = sanitizedTreeCache.get(tree)
  if (!safeTree) {
    safeTree = sanitizeThreadHast(tree, keepInlineImages)
    for (const block of safeTree.children) {
      if (block.type === 'element' && block.tagName === 'p') groupMediaLinks(block)
    }
    sanitizedTreeCache.set(tree, safeTree)
  }
  const content = toJsxRuntime(safeTree as unknown as Parameters<typeof toJsxRuntime>[0], {
    Fragment,
    components: components as unknown as Parameters<typeof toJsxRuntime>[1]['components'],
    development: false,
    ignoreInvalidStyle: true,
    jsx: jsx as unknown as Jsx,
    jsxs: jsxs as unknown as Jsx,
    passKeys: true,
    passNode: true
  })
  if (start !== undefined) threadTiming?.elapsed('tree', start)
  return content
}

/**
 * `provisional`: a tree this answer already drew for the same text (OXE-511), shown until the worker's (or the
 * cache's) arrives, instead of the plain text: a block that settles while it streams keeps its size.
 */
function SettledMarkdownContent({ text, components, provisional, settled }: { text: string; components: Components; provisional?: ThreadHastRoot; settled?: ThreadHastRoot }): ReactElement {
  const useWorker = hasRenderWorker()
  // While the render worker warms (the opening conversation of a session): parsed at this render (OXE-510).
  const cachedTree = useWorker ? (settled ?? getCachedThreadTree(text) ?? parseWhileWarming(text)) : undefined
  const [workerResult, setWorkerResult] = useState<{ text: string; tree: ThreadHastRoot } | null>(null)
  const syncTree = useMemo(() => (useWorker ? null : parseThreadMarkdownSync(text)), [useWorker, text])

  useEffect(() => {
    if (!useWorker || cachedTree) return
    let live = true
    const cancel = requestThreadTree(text, tree => {
      if (live) setWorkerResult({ text, tree })
    })
    return () => { live = false; cancel() }
  }, [useWorker, cachedTree, text])

  // Keep a completed prefix while the worker catches up with appends.
  // Replacements never reuse the previous message's result.
  const prefix = workerResult && text.startsWith(workerResult.text) && deferRichParse(text)
    ? workerResult.tree : null
  const activeTree = useWorker
    ? (cachedTree ?? (workerResult && workerResult.text === text ? workerResult.tree : null) ?? prefix ?? provisional)
    : syncTree

  const content = useMemo(
    () => (activeTree ? renderHastTree(activeTree, components) : null),
    [activeTree, components]
  )

  return <>{content ?? <p className="thread-markdown-pending">{text}</p>}</>
}

const StableMarkdownBlock = memo(SettledMarkdownContent)

const CLOSED_MATH_BLOCK_RE = /\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\\\([^\n]+?\\\)|```math\b/

const LARGE_TAIL_THRESHOLD = 2_048
const LARGE_TAIL_THROTTLE_MS = 50

/** Throttles synchronous Markdown re-parsing only when a single unclosed tail grows large (e.g. long code block or table). */
function useThrottledStreamingTail(tail: string): string {
  const [visible, setVisible] = useState<string | null>(null)
  const lastAtRef = useRef(0)
  const large = tail.length > LARGE_TAIL_THRESHOLD
  // Only throttle appends to a large block. Reset on a replacement or a block
  // boundary so a new diff cannot flash stale content, even for a single frame.
  const effective = large && visible && tail.startsWith(visible) ? visible : tail
  useEffect(() => {
    if (!large) return
    if (visible === tail) {
      lastAtRef.current = performance.now()
      return
    }
    const elapsed = performance.now() - lastAtRef.current
    const timer = setTimeout(() => setVisible(tail), Math.max(0, LARGE_TAIL_THROTTLE_MS - elapsed))
    return () => clearTimeout(timer)
  }, [tail, large, visible])
  if (!large && visible !== null) setVisible(null)
  if (large && effective === tail && visible !== tail) setVisible(tail)
  return effective
}

// A single table keeps the same mounted tree through completion, including
// when it is too large for the LRU. No second worker pass or pagination reset.
function SingleTable({ text, streaming, components }: { text: string; streaming: boolean; components: Components }) {
  const visible = useThrottledStreamingTail(streaming ? text : '')
  const current = streaming ? visible : text
  // Keep the small table that was already visible when an append crosses
  // the worker threshold. Never label a partial tree as the final answer.
  const inline = streaming && hasRenderWorker() && !deferTableParse(current)
  const [lastInline, setLastInline] = useState('')
  const prefix = inline ? current : lastInline && current.startsWith(lastInline) ? lastInline : ''
  if (prefix !== lastInline) setLastInline(prefix)
  const preview = useMemo(() => prefix ? parseThreadMarkdownSync(prefix) : undefined, [prefix])
  return <StableMarkdownBlock text={current} components={components}
    settled={inline ? preview : undefined} provisional={preview} />
}

function StreamingMarkdownContent({ text, components }: { text: string; components: Components }): ReactElement {
  const [split] = useState(createStreamingMarkdownSplitter)
  const { stableBlocks, activeTail } = useMemo(
    () => threadTiming ? threadTiming.measure('split', () => split(text)) : split(text), [split, text]
  )
  const parsedTail = useThrottledStreamingTail(activeTail)
  const deferred = useMemo(() => deferRichParse(parsedTail), [parsedTail])
  const tailTree = useMemo(() => (parsedTail && !deferred ? parseThreadMarkdownSync(parsedTail) : null), [parsedTail, deferred])
  const tailContent = useMemo(() => (tailTree ? renderHastTree(tailTree, components) : null), [tailTree, components])

  // OXE-511: a block that closes while the answer streams goes to the worker; until its tree arrives it is drawn with
  // the tree it already had, not as plain text (plain → rich changed its size twice: 0.23 → 0.28 turn CLS against
  // v1.6.2). The tail it was a frame ago is that tree; a block that closed within one chunk, never a tail (a heading
  // and its blank line arrive together), is parsed here once, like the tail. Already-closed math blocks also receive
  // an immediate provisional sync tree so raw `\frac` never flashes while waiting for the render worker.
  const drawn = useRef(new Map<string, ThreadHastRoot>())
  const lastTail = useRef<{ text: string; tree: ThreadHastRoot } | null>(null)
  const rendered = useRef(false)
  const worker = hasRenderWorker()
  // The splitter preserves this array while only the open tail changes.
  // Reuse the React children too, avoiding a cache lookup per closed block per token.
  const closed = useMemo(() => {
    threadTiming?.count('stablePasses')
    const retained = new Map<string, ThreadHastRoot>()
    const children = stableBlocks.map((block, index) => {
      let tree: ThreadHastRoot | undefined
      if (worker && !getCachedThreadTree(block)) {
        tree = retained.get(block) ?? drawn.current.get(block)
        if (!tree && lastTail.current && lastTail.current.text.trimEnd() === block.trimEnd()) tree = lastTail.current.tree
        if (!tree && !deferRichParse(block) && (rendered.current || CLOSED_MATH_BLOCK_RE.test(block))) tree = parseThreadMarkdownSync(block)
        if (tree) retained.set(block, tree)
      }
      return <StableMarkdownBlock key={index} text={block} components={components} provisional={tree} />
    })
    return { children, retained }
  }, [stableBlocks, components, worker])
  useEffect(() => {
    drawn.current = closed.retained
    rendered.current = true
    lastTail.current = tailTree ? { text: parsedTail, tree: tailTree } : null
  }, [parsedTail, tailTree, closed])

  return <>
    {closed.children}
    {/* Keyed by the tail's block index (OXE-511): when the tail closes, its DOM goes with it and the next tail is new.
        Unkeyed, React gave the next tail the old tail's paragraph, which moved down by the block it had held (a
        layout shift of 0.007–0.013 per turn although nothing on screen jumped). */}
    {deferred
      ? <StableMarkdownBlock key={stableBlocks.length} text={parsedTail} components={components} />
      : <Fragment key={`tail-${stableBlocks.length}`}>{tailContent}</Fragment>}
  </>
}

/** A completed stream can outlive or exceed the shared LRU. Pass the result directly
 * to the mounted row, avoiding a second worker request and a plain-text frame. */
function useSettledTree(text: string, ask: boolean): ThreadHastRoot | undefined {
  const cached = ask && hasRenderWorker() ? getCachedThreadTree(text) : undefined
  const [arrived, setArrived] = useState<{ text: string; tree: ThreadHastRoot } | null>(null)
  const result = cached ?? (arrived?.text === text ? arrived.tree : undefined)
  useEffect(() => {
    if (!ask || !hasRenderWorker() || result) return
    return requestThreadTree(text, tree => setArrived({ text, tree }))
  }, [ask, result, text])
  return result
}

/**
 * Settled answers parse Markdown, syntax highlight, diffs and KaTeX inside the dedicated render Web Worker and render
 * the sanitized hast tree through React (`hast-util-to-jsx-runtime`). Streaming answers split completed top-level
 * blocks into memoized worker/LRU blocks and defer large tables even in the active tail.
 */
export const ThreadMarkdown = memo(function ThreadMarkdown({ text, threadId, turnId, streaming = false, className }: { text: string; threadId?: string; turnId?: string; streaming?: boolean; className?: string }) {
  const { t } = useTranslation('thread')
  const scope = useContext(PathScopeContext)
  const workspaceId = scope?.workspaceId
  const imageRoot = scope?.roots?.[0] ?? scope?.rootPath
  // Remember a stream in React state, so an abandoned concurrent render
  // cannot change the next committed answer's fallback.
  const [streamed, setStreamed] = useState(streaming)
  if (streaming && !streamed) setStreamed(true)
  const singleTable = useMemo(() => text.startsWith('|') && text.includes('\n|') && !/\n[ \t\r]*\n/.test(text), [text])
  const settledReady = useSettledTree(text, !singleTable && !streaming && streamed)
  // Just finished streaming: the streamed blocks stay until the whole answer's tree is ready (no plain-text frame).
  const asStream = streaming || (streamed && hasRenderWorker() && !settledReady)
  const hasMathSyntax = text.includes('$$') || text.includes('\\[') || text.includes('\\(') || text.includes('```math') || /\$[^\s$]/.test(text)
  useEffect(() => {
    if (hasMathSyntax) void THREAD_MATH_CHUNK.load().catch(() => undefined)
  }, [hasMathSyntax])

  const mentionTargets = useMemo(() => (streaming ? [] : extractMediaMentionTargets(text)), [streaming, text])
  const mentionKey = mentionTargets.join('\0')
  const [resolvedMentions, setResolvedMentions] = useState<ReadonlyMap<string, MediaResolveResult> | null>(null)
  useEffect(() => {
    const resolveBatch = window.oxe?.media?.resolveBatch
    if (!mentionTargets.length || typeof resolveBatch !== 'function') {
      setResolvedMentions(null)
      return
    }
    let live = true
    void resolveBatch({
      targets: mentionTargets,
      ...(threadId ? { threadId } : {}),
      ...(workspaceId ? { workspaceId } : {})
    }).then(
      record => {
        if (!live || !record || typeof record !== 'object') return
        const map = new Map<string, MediaResolveResult>()
        for (const [key, value] of Object.entries(record)) {
          if (value?.ok) map.set(key, value)
        }
        setResolvedMentions(map.size > 0 ? map : null)
      },
      () => {
        if (live) setResolvedMentions(null)
      }
    )
    return () => { live = false }
  }, [mentionKey, threadId, workspaceId])

  // The same functions from one render to the next: a new one each time is, to React, a new kind of element, and
  // every block under it would be thrown away and built again (a diagram would lose its drawing while text streams).
  const components = useMemo<Components>(() => ({
    table: ({ children, node }) => <MarkdownTable node={node} label={t('markdown.table')}>{children}</MarkdownTable>,
    td: ({ children, node }) => <MarkdownCell as="td" node={node}>{children}</MarkdownCell>,
    th: ({ children, node }) => <MarkdownCell as="th" node={node}>{children}</MarkdownCell>,
    input: props => <MarkdownInput {...props} />,
    pre: ({ children, node }) => <Fence node={node} threadId={threadId}>{children}</Fence>,
    // A quote that opens with [!NOTE], [!TIP], [!IMPORTANT], [!WARNING] or [!CAUTION] is a GitHub alert; any other stays a quote.
    blockquote: ({ children }) => {
      const alert = alertOf(children)
      return alert ? <MarkdownAlert kind={alert.kind}>{alert.rest}</MarkdownAlert> : <blockquote>{children}</blockquote>
    },
    // F33/A16: inline code that names a file is a link (PathLink with a conversation, else the path menu link).
    code: ({ children, className, node }) => <MarkdownCode className={className} node={node} threadId={threadId} turnId={turnId}>{children}</MarkdownCode>,
    // Code inside a link stays plain: a path button inside an anchor would be nested interactive content (FRONTEND #470).
    a: ({ href, children }) => {
      const artifact = href && claudeArtifactUrl(href)
      if (artifact) return <ClaudeArtifactCard url={artifact} label={cellPlain(children)} threadId={threadId} />
      if (href && parseExternalUrl(href)) {
        return (
          <InCodeBlockContext.Provider value>
            {isLocalPreviewUrl(href)
              ? <span className="thread-local-url-group"><ExternalAnchor href={href}>{children}</ExternalAnchor><LocalPreviewChip url={href} threadId={threadId} /></span>
              : <ExternalAnchor href={href}>{children}</ExternalAnchor>}
          </InCodeBlockContext.Provider>
        )
      }
      // Anchor project links to this conversation, never search other workspaces by basename.
      const relative = imageRoot && href && !/^(?:[a-z]:|[\\/])/i.test(href) && !href.includes('%25')
        ? projectImagePath(href, imageRoot, true) : null
      if (relative && imageRoot && !/[?#:]/.test(relative)) {
        const path = imageRoot.replace(/[\\/]+$/, '') + '/' + relative
        return (
          <Suspense fallback={<span className="thread-markdown-reference">{children}</span>}>
            <MediaCard filePath={path} kind={detectMediaKind(path) ?? 'image'} label={cellPlain(children)} threadId={threadId} showPreview />
          </Suspense>
        )
      }
      const windowsFile = windowsFileLink(href)
      const localPath = href ? windowsFile ?? extractLocalFilePath(href) : null
      const mediaKind = localPath ? detectMediaKind(localPath) : null
      if (localPath && mediaKind) {
        const label = cellPlain(children)
        return (
          <Suspense fallback={<span className="thread-markdown-reference" title={href}>{children}</span>}>
            <MediaCard filePath={localPath} showPreview={mediaKind !== 'audio'} kind={mediaKind} label={label} threadId={threadId} />
          </Suspense>
        )
      }
      const target = localPath ?? (href && relativeFileTarget(href))
      if (target && threadId) {
        return <PathLink raw={target} threadId={threadId} turnId={turnId} label={cellPlain(children)} />
      }
      return <InCodeBlockContext.Provider value><span className="thread-markdown-reference" title={href}>{children}</span></InCodeBlockContext.Provider>
    },
    img: ({ alt, src }) => <MarkdownImage alt={alt} src={typeof src === 'string' ? src : undefined} threadId={threadId} />,
    span: ({ children, node: _node, ...props }) => {
      const mentionTarget = (props as Record<string, unknown>)['data-media-mention']
      if (typeof mentionTarget === 'string') {
        return <MarkdownMediaMention target={mentionTarget}>{children}</MarkdownMediaMention>
      }
      return <span {...props}>{children}</span>
    }
  }), [t, threadId, turnId, imageRoot])

  return <StreamingContext.Provider value={streaming}>
    <MediaMentionsContext.Provider value={resolvedMentions}>
      <div className={className ? `thread-markdown ${className}` : 'thread-markdown'}>
        {singleTable
          ? <SingleTable text={text} streaming={streaming} components={components} />
          : asStream
            ? <StreamingMarkdownContent text={text} components={components} />
            : <StableMarkdownBlock text={text} components={components} settled={settledReady} />}
      </div>
    </MediaMentionsContext.Provider>
  </StreamingContext.Provider>
})
