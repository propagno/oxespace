import { useEffect, useId, useRef, useState, type RefObject } from 'react'
import { Copy, Eye, FilePenLine, FileCode2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { ThreadSnapshot } from '../../../shared/types/thread'
import { useThreadStore } from '../../store/thread.store'
import { Button, Dialog, Select, copyText } from '../../ui'
import { MAX_DRAFT_LENGTH } from '../../utils/threadDrafts'
import { ClaudeArtifactCard } from './ClaudeArtifactCard'
import { readGallery, type ArtifactVersion, type GalleryItem } from './claudeArtifactGalleryModel'
import { ThreadHtmlPreview } from './ThreadHtmlPreview'
import { MermaidDiagram } from './ThreadMermaid'
import './ThreadMarkdown.css'
import styles from './ClaudeArtifactGallery.module.css'

function LocalArtifact({ version }: { version: Exclude<ArtifactVersion, { kind: 'link' }> }) {
  const { t } = useTranslation('thread')
  const [open, setOpen] = useState(false)
  const sourceOnly = version.kind === 'html' && version.code.length > 100_000
  return <>
    <div className={styles.meta}>
      <FileCode2 size={15} aria-hidden="true" />
      {t('gallery.local')} · {version.kind === 'html' ? 'HTML' : 'Mermaid'}
    </div>
    {!version.name && <code className={styles.excerpt}>{version.code.trim().slice(0, 100)}</code>}
    <div className={styles.actions}>
      <Button size="sm" icon={<Eye size={14} aria-hidden="true" />} aria-expanded={open} onClick={() => setOpen(!open)}>
        {sourceOnly ? t('gallery.source') : open ? t('gallery.hide') : t('gallery.open')}
      </Button>
      {/* The expanded diagram already provides a copy control. */}
      {(!open || version.kind !== 'mermaid') && <Button size="sm" variant="ghost" icon={<Copy size={14} aria-hidden="true" />}
        onClick={() => void copyText(version.code, t('gallery.source'), t('markdown.copied'))}>
        {t('markdown.copyCode')}
      </Button>}
    </div>
    {open && (sourceOnly ? <pre className={styles.source} tabIndex={0}>{version.code}</pre>
      : version.kind === 'html' ? <ThreadHtmlPreview code={version.code} label={t('markdown.htmlPreview')} />
        : <MermaidDiagram code={version.code} />)}
  </>
}

function ArtifactRow({ item, threadId, hint, onClose, onDraft }: {
  item: GalleryItem
  threadId: string
  hint: string
  onClose: () => void
  onDraft: () => void
}) {
  const { t } = useTranslation('thread')
  const [index, setIndex] = useState(item.versions.length - 1)
  const [error, setError] = useState<'tooLong' | 'duplicate'>()
  const current = item.versions[index]
  const title = useId()
  const draft = () => {
    const prompt = current.kind === 'link'
      ? t('gallery.update', { url: current.url })
      : t('gallery.updateLocal', { name: item.name, number: index + 1, start: current.code.trim().slice(0, 100) })
    // Read at activation time. Another view may have edited this conversation since the gallery opened.
    const store = useThreadStore.getState()
    const previous = store.drafts[threadId] ?? ''
    if (previous.includes(prompt.trimEnd())) return setError('duplicate')
    const next = previous ? `${previous}\n\n${prompt}` : prompt
    if (next.length > MAX_DRAFT_LENGTH) return setError('tooLong')
    store.setDraft(threadId, next)
    onDraft()
  }

  return <article className={styles.row} aria-labelledby={title}>
    <div className={styles.heading}>
      <h3 id={title}><bdi>{item.name}</bdi></h3>
      {item.versions.length > 1 && <Select
        aria-label={t('gallery.choose', { name: item.name })}
        value={index}
        onChange={event => { setIndex(Number(event.target.value)); setError(undefined) }}
        options={item.versions.map((version, i) => ({
          value: String(i),
          label: version.kind === 'link'
            ? [t('gallery.link', { number: i + 1 }), version.version && t('gallery.version', { number: version.version })].filter(Boolean).join(' · ')
            : t('gallery.version', { number: i + 1 })
        }))}
      />}
    </div>
    {current.kind === 'link'
      ? <ClaudeArtifactCard url={current.url} label={current.label} threadId={threadId} onPreview={onClose} />
      : <LocalArtifact key={index} version={current} />}
    <div className={styles.actions}>
      <Button size="sm" aria-describedby={hint} icon={<FilePenLine size={14} aria-hidden="true" />} onClick={draft}>
        {t('gallery.draft')}
      </Button>
    </div>
    {error && <div role="alert" className={styles.error}>{t(`gallery.${error}`)}</div>}
  </article>
}

export function ClaudeArtifactGallery({ snapshot, trigger, onClose }: {
  snapshot: ThreadSnapshot
  trigger: RefObject<HTMLButtonElement | null>
  onClose: () => void
}) {
  const { t } = useTranslation('thread')
  const hint = useId()
  const drafted = useRef(false)
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<Awaited<ReturnType<typeof readGallery>>>()
  useEffect(() => {
    const controller = new AbortController()
    // Defer until mounted, including React's development remount.
    const timer = setTimeout(() => {
      void readGallery(snapshot, window.oxe?.thread?.history, controller.signal).then(data => {
        if (!controller.signal.aborted) setResult(data)
      })
    }, 0)
    return () => { clearTimeout(timer); controller.abort() }
  }, [snapshot, attempt])

  const returnFocus = () => {
    const button = trigger.current
    const composer = drafted.current && button?.closest('.thread-view')?.querySelector<HTMLTextAreaElement>('[data-thread-composer]')
    if (!composer || composer.disabled) return button
    composer.setSelectionRange(composer.value.length, composer.value.length)
    return composer
  }
  return <Dialog title={t('gallery.title')} description={t('gallery.description')} size="lg" toasts
    onClose={onClose} returnFocusTo={returnFocus}>
    {!result && <div role="status">{t('gallery.loading')}</div>}
    {result?.partial && <div className={styles.actions}>
      <div className={styles.error} role="alert">{t('gallery.partial')}</div>
      <Button size="sm" onClick={() => { setResult(undefined); setAttempt(value => value + 1) }}>{t('gallery.retry')}</Button>
    </div>}
    {result && !result.partial && !result.items.length && <div role="status">{t('gallery.empty')}</div>}
    {result && result.items.length > 0 && <>
      <p className={styles.meta} id={hint}>{t('gallery.draftHint')}</p>
      {result.items.map((item, i) => <ArtifactRow key={i} item={item} threadId={snapshot.thread.id} hint={hint}
        onClose={onClose} onDraft={() => { drafted.current = true; onClose() }} />)}
    </>}
  </Dialog>
}
