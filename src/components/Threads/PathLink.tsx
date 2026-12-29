import { lazy, Suspense, useContext, useRef, useState, type ReactElement } from 'react'
import { Copy, FileArchive, FileCode, FileSpreadsheet, FileText, FolderOpen } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { AnchoredMenu, Button, IconButton, copyText, type MenuEntry } from '../../ui'
import { PathScopeContext } from '../PathMenu/PathLink'
import { openPathIn } from '../../lib/openIn'
import type { ThreadPathResolution, ThreadPathStep, ThreadPlace } from '../../../shared/types/thread-places'
import { useThreadStore } from '../../store/thread.store'
import { useThreadWorkbenchStore } from '../../store/thread-workbench.store'
import { withPathBreaks } from '../PathMenu/pathBreaks'
import { detectMediaKind, fileBasename, getMediaBridge, type MediaKind } from '../Media/mediaTypes'
import { openPlaceFile, registeredFileRoot } from './openPlaceFile'
import { placeApi, relativeToPlace } from './OutsideFileTab'

const MediaLightbox = lazy(() => import('../Media/MediaLightbox').then(m => ({ default: m.MediaLightbox })))

/** Where a missing path was looked for: the first three steps show, the rest fold into "and N more". */
const FOLD = 3

type Candidate = Extract<ThreadPathResolution, { kind: 'ambiguous' }>['candidates'][number]
type Looked = Extract<ThreadPathResolution, { kind: 'missing' }>['looked']

/** Consecutive steps that looked at the same path read as one line. */
function grouped(looked: Looked): { path: string; steps: ThreadPathStep[] }[] {
  const out: { path: string; steps: ThreadPathStep[] }[] = []
  for (const entry of looked) {
    const last = out.at(-1)
    if (last && last.path === entry.path) last.steps.push(entry.step)
    else out.push({ path: entry.path, steps: [entry.step] })
  }
  return out
}

const withoutLine = (raw: string): string => raw.replace(/:\d+(?::\d+)?$/, '')

/**
 * A16 on screen (DESIGN U4.3): a path the agent named. Activating it asks main where it is (absolute, the turn's cwd,
 * its checkout, the task worktree, the project root, the task's places, sibling worktrees). Found opens it at its
 * line; ambiguous asks which one, each candidate named by its place; missing says where it looked.
 */
export function PathLink({ threadId, raw, turnId, label }: { threadId: string; raw: string; turnId?: string; label?: string }): ReactElement {
  const { t, i18n } = useTranslation('thread')
  const link = useRef<HTMLAnchorElement>(null)
  const busy = useRef(false)
  const scope = useContext(PathScopeContext)
  const [choices, setChoices] = useState<{ label: string; candidate: Candidate; reveal: boolean }[] | null>(null)
  const [missing, setMissing] = useState<Looked | null>(null)
  const [failed, setFailed] = useState(false)
  const [lightbox, setLightbox] = useState<{ kind: MediaKind; mediaUrl: string; name: string; fullPath: string; sizeBytes?: number } | null>(null)

  const kindLabel = (place: ThreadPlace | undefined, placeId: string | null): string => {
    if (placeId === null) return t('pathLink.kind.sibling')
    switch (place?.kind) {
      case 'root': return t('pathLink.kind.root')
      case 'worktree': return t('pathLink.kind.worktree')
      case 'checkout': return t('pathLink.kind.checkout')
      case 'outside': return t('pathLink.kind.outside')
      default: return t('pathLink.kind.place')
    }
  }
  const stepLabel = (step: ThreadPathStep): string => {
    switch (step) {
      case 'absolute': return t('pathLink.step.absolute')
      case 'turn-cwd': return t('pathLink.step.turnCwd')
      case 'checkout-root': return t('pathLink.step.checkoutRoot')
      case 'task-worktree': return t('pathLink.step.taskWorktree')
      case 'project-root': return t('pathLink.step.projectRoot')
      case 'task-place': return t('pathLink.step.taskPlace')
      default: return t('pathLink.step.siblingWorktree')
    }
  }
  const candidateLabel = (places: ThreadPlace[], candidate: Candidate): string => {
    const place = candidate.placeId === null ? undefined : places.find(entry => entry.id === candidate.placeId)
    const path = (place && relativeToPlace(place.path, candidate.path)) ?? withoutLine(raw)
    const label = candidate.via === 'sibling-worktree' ? t('pathLink.kind.sibling') : kindLabel(place, candidate.placeId)
    return t('pathLink.candidate', { place: label, path })
  }

  const openTarget = async ({ path, placeId }: Candidate, reveal: boolean, line?: number): Promise<void> => {
    if (!reveal) return openPlaceFile({ threadId, path, placeId, ...(line !== undefined ? { line } : {}) })
    // Reveal only. Main verifies the root and real path again before opening the folder.
    if (scope) {
      const roots = [...(scope.roots ?? []), scope.rootPath]
      if (placeId && !roots.some(root => relativeToPlace(root, path))) {
        const place = (await placeApi()?.places?.(threadId))?.places.find(item => item.id === placeId)
        if (place?.kind === 'worktree' || place?.kind === 'root') roots.unshift(place.path)
      }
      if (!roots.some(root => relativeToPlace(root, path))) {
        const registered = registeredFileRoot(scope.workspaceId, path)
        if (registered) roots.push(registered)
      }
      for (const rootPath of roots) {
        const relativePath = relativeToPlace(rootPath, path)
        if (relativePath) {
          await openPathIn({ workspaceId: scope.workspaceId, rootPath, relativePath }, 'reveal')
          return
        }
      }
    }
    throw new Error('thread.place.unavailable')
  }
  const activate = async (reveal = false): Promise<void> => {
    if (busy.current) return
    busy.current = true
    setChoices(null); setMissing(null); setFailed(false)
    try {
      const target = withoutLine(raw.trim())
      const mediaKind = detectMediaKind(target)
      const mediaBridge = mediaKind ? getMediaBridge() : undefined
      if (!reveal && mediaKind && mediaBridge?.resolve) {
        const resolved = await mediaBridge.resolve({ target, threadId }).catch(() => null)
        if (resolved?.ok && resolved.mediaUrl && resolved.fullPath) {
          setLightbox({
            kind: mediaKind,
            mediaUrl: resolved.mediaUrl,
            name: resolved.name || fileBasename(resolved.fullPath),
            fullPath: resolved.fullPath,
            sizeBytes: resolved.sizeBytes
          })
          return
        }
      }
      const api = placeApi()
      if (!api?.resolvePath) throw new Error('thread.place.unavailable')
      const result = await api.resolvePath(threadId, raw, turnId ? { turnId } : {})
      if (result.kind === 'found') {
        await openTarget(result, reveal, result.line)
        return
      }
      if (result.kind === 'missing') { setMissing(result.looked); return }
      const places = (api.places ? await api.places(threadId).catch(() => null) : null)?.places ?? []
      setChoices(result.candidates.map(candidate => ({ candidate, label: candidateLabel(places, candidate), reveal })))
    } catch {
      setFailed(true)
    } finally {
      busy.current = false
    }
  }

  const findFile = (): void => { useThreadWorkbenchStore.getState().setView(threadId, { panel: 'search' }) }
  const askAgent = (): void => {
    const store = useThreadStore.getState()
    const draft = store.drafts[threadId] ?? ''
    store.setDraft(threadId, `${draft ? `${draft}\n` : ''}${t('pathLink.askDraft', { path: withoutLine(raw) })}`)
  }
  const items: MenuEntry[] = (choices ?? []).map(({ label, candidate, reveal }) => ({
    label,
    onSelect: () => { setChoices(null); void openTarget(candidate, reveal).catch(() => setFailed(true)) }
  }))

  const display = raw.trim()
  const filename = fileBasename(withoutLine(display))
  const archive = /\.(zip|7z|tar|tar\.gz|tgz|rar)$/i.test(filename)
  const FileIcon = archive ? FileArchive : /\.(csv|tsv)$/i.test(filename) ? FileSpreadsheet : /\.(md|markdown|txt|pdf)$/i.test(filename) ? FileText : FileCode
  const platform = window.oxe?.app?.platform
  const revealLabel = label || archive ? i18n.getFixedT(null, 'common')(platform === 'win32' ? 'openIn.revealWindows' : platform === 'darwin' ? 'openIn.revealMac' : 'openIn.revealLinux') : ''
  const copyLabel = label ? t('outsideFile.copyPath') : ''
  return <span className="thread-path-link">
    <a ref={link} href="#" className="path-link" title={archive ? revealLabel + ' · ' + display : label ? display : undefined} data-file-label={label ? true : undefined}
      onClick={event => { event.preventDefault(); void activate(archive) }}
      onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); void activate(archive) } }}>
      {label && <FileIcon size={14} aria-hidden="true" />}
      {label || <code>{withPathBreaks(display)}</code>}
      {label && !label.includes(filename) && <span aria-hidden="true" className="thread-link-filename">{filename}</span>}
    </a>
    {label && <span className="thread-link-actions">
      <IconButton size="sm" label={copyLabel + ' · ' + filename} title={copyLabel} icon={<Copy size={13} aria-hidden="true" />}
        onClick={() => void copyText(withoutLine(display), t('outsideFile.path'), t('outsideFile.pathCopied'))} />
      {scope && <IconButton size="sm" label={revealLabel + ' · ' + filename} title={revealLabel} icon={<FolderOpen size={13} aria-hidden="true" />}
        onClick={() => void activate(true)} />}
    </span>}
    {label && label !== display && <span className="thread-link-destination" dir="ltr">{display}</span>}
    {choices && <AnchoredMenu open onOpenChange={open => { if (!open) setChoices(null) }} label={t('pathLink.which')} items={items} returnFocus={() => link.current} />}
    {missing && <span className="thread-path-missing" role="status">
      <span>{t('pathLink.missing', { path: raw })}</span>
      {grouped(missing.slice(0, FOLD)).map(entry => <span key={entry.path} className="thread-path-looked">{t('pathLink.lookedAt', { path: entry.path, step: entry.steps.map(stepLabel).join(', ') })}</span>)}
      {missing.length > FOLD && <span>{t('pathLink.more', { count: missing.length - FOLD })}</span>}
      <Button size="sm" variant="ghost" onClick={findFile}>{t('pathLink.findFile')}</Button>
      <Button size="sm" variant="ghost" onClick={askAgent}>{t('pathLink.askAgent')}</Button>
    </span>}
    {failed && <span className="thread-path-missing" role="status">{t('pathLink.failed', { path: raw })}</span>}
    {lightbox && (
      <Suspense fallback={null}>
        <MediaLightbox
          kind={lightbox.kind}
          mediaUrl={lightbox.mediaUrl}
          name={lightbox.name}
          fullPath={lightbox.fullPath}
          sizeBytes={lightbox.sizeBytes}
          onClose={() => setLightbox(null)}
        />
      </Suspense>
    )}
  </span>
}
