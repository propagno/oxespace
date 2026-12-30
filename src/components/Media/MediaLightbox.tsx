import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactElement } from 'react'
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  FolderOpen,
  RotateCcw,
  SkipBack,
  SkipForward,
  X,
  ZoomIn,
  ZoomOut
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { ThreadMediaGalleryItem } from '../../../shared/types/media'
import { Button, IconButton } from '../../ui'
import { ModalRoot, ModalSurface, ModalTitle } from '../../ui/Modal'
import { formatMediaBytes, formatTimecode, getMediaBridge, type MediaKind } from './mediaTypes'
import styles from './Media.module.css'

export interface MediaLightboxProps {
  items?: readonly ThreadMediaGalleryItem[]
  initialIndex?: number
  kind: MediaKind
  mediaUrl: string
  name: string
  fullPath?: string
  sizeBytes?: number
  width?: number
  height?: number
  durationSec?: number
  onClose: () => void
}

const SPEEDS = [0.5, 1, 1.5, 2] as const

function clampIndex(value: number, length: number): number {
  if (length <= 0) return 0
  return Math.max(0, Math.min(length - 1, value))
}

export function MediaLightbox({
  items,
  initialIndex = 0,
  kind,
  mediaUrl,
  name,
  fullPath = '',
  sizeBytes,
  width,
  height,
  durationSec,
  onClose
}: MediaLightboxProps): ReactElement {
  const { t, i18n } = useTranslation('thread')
  const isPt = i18n.language === 'pt-BR'
  const galleryList = items && items.length > 0 ? items : null
  const [index, setIndex] = useState(() => clampIndex(initialIndex, galleryList?.length ?? 1))
  const [zoom, setZoom] = useState(1)
  const [speedIdx, setSpeedIdx] = useState(1)
  const [copiedPath, setCopiedPath] = useState(false)
  const [copiedImage, setCopiedImage] = useState(false)
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const [failedUrl, setFailedUrl] = useState<string | null>(null)
  const opener = useRef(document.activeElement)
  const bridge = getMediaBridge()

  useEffect(() => {
    setIndex(clampIndex(initialIndex, galleryList?.length ?? 1))
  }, [initialIndex, galleryList])

  const activeItem = galleryList ? galleryList[clampIndex(index, galleryList.length)] : null
  const activeKind: MediaKind = activeItem?.kind ?? kind
  const activeMediaUrl = activeItem?.mediaUrl ?? mediaUrl
  const unavailable = failedUrl === activeMediaUrl || !activeMediaUrl
  const previewFailed = (): void => setFailedUrl(activeMediaUrl)
  const activeName = activeItem?.name ?? name
  const activeFullPath = activeItem ? (activeItem.fullPath ?? '') : fullPath
  const activeSizeBytes = activeItem ? activeItem.sizeBytes : sizeBytes
  const activeWidth = activeItem ? undefined : width
  const activeHeight = activeItem ? undefined : height
  const activeDurationSec = activeItem ? undefined : durationSec

  const total = galleryList ? galleryList.length : 1
  const currentIdx = galleryList ? clampIndex(index, galleryList.length) : 0
  const hasGalleryNav = total > 1

  // Reset zoom and transient feedback whenever the active slide changes.
  useEffect(() => {
    setZoom(1)
    setSpeedIdx(1)
    setCopiedPath(false)
    setCopiedImage(false)
  }, [currentIdx, activeMediaUrl])

  // Silently preload adjacent image slides for instant transitions.
  useEffect(() => {
    if (!galleryList || galleryList.length <= 1) return
    const neighbors = [galleryList[currentIdx - 1], galleryList[currentIdx + 1]]
    for (const neighbor of neighbors) {
      if (neighbor?.kind === 'image' && neighbor.mediaUrl) {
        const img = new Image()
        img.src = neighbor.mediaUrl
      }
    }
  }, [galleryList, currentIdx])

  const goPrev = useCallback(() => {
    if (!hasGalleryNav) return
    setIndex(prev => (prev > 0 ? prev - 1 : prev))
  }, [hasGalleryNav])

  const goNext = useCallback(() => {
    if (!hasGalleryNav) return
    setIndex(prev => (prev < total - 1 ? prev + 1 : prev))
  }, [hasGalleryNav, total])

  const zoomIn = useCallback(() => {
    setZoom(z => Math.min(4, +(z + 0.25).toFixed(2)))
  }, [])

  const zoomOut = useCallback(() => {
    setZoom(z => Math.max(0.25, +(z - 0.25).toFixed(2)))
  }, [])

  const resetZoom = useCallback(() => {
    setZoom(1)
  }, [])

  const onKey = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey || event.target instanceof HTMLMediaElement) return
    if (event.key === 'ArrowLeft' && hasGalleryNav) goPrev()
    else if (event.key === 'ArrowRight' && hasGalleryNav) goNext()
    else if (activeKind === 'image' && (event.key === '+' || event.key === '=')) zoomIn()
    else if (activeKind === 'image' && (event.key === '-' || event.key === '_')) zoomOut()
    else if (activeKind === 'image' && event.key === '0') resetZoom()
    else return
    event.preventDefault()
    event.stopPropagation()
  }

  const stepFrame = (deltaFrames: number): void => {
    const el = videoRef.current
    if (!el) return
    el.pause()
    el.currentTime = Math.max(0, Math.min(el.duration || 0, el.currentTime + deltaFrames / 30))
  }

  const cycleSpeed = (): void => {
    const next = (speedIdx + 1) % SPEEDS.length
    setSpeedIdx(next)
    if (videoRef.current) videoRef.current.playbackRate = SPEEDS[next]
  }

  const copyPath = (): void => {
    if (!activeFullPath) return
    void navigator.clipboard?.writeText(activeFullPath).then(() => {
      setCopiedPath(true)
      setTimeout(() => setCopiedPath(false), 1500)
    })
  }

  const metaParts = [
    activeWidth && activeHeight ? `${activeWidth}×${activeHeight}` : null,
    activeDurationSec ? formatTimecode(activeDurationSec) : null,
    formatMediaBytes(activeSizeBytes) || null
  ].filter(Boolean)

  const counterLabel = isPt ? `${currentIdx + 1} de ${total}` : `${currentIdx + 1} of ${total}`

  return <ModalRoot open onOpenChange={open => { if (!open) onClose() }}>
    <ModalSurface
      className={styles.lightboxOverlay}
      scrimClassName={styles.lightboxScrim}
      aria-describedby={undefined}
      onKeyDown={onKey}
      onCloseAutoFocus={event => {
        event.preventDefault()
        if (document.activeElement !== document.body) return
        const target = opener.current
        if (target instanceof HTMLElement && target.isConnected) target.focus({ preventScroll: true })
      }}
      data-testid="media-lightbox"
      onClick={event => { if (event.target === event.currentTarget) onClose() }}
    >
      <header className={styles.lightboxTop}>
        <IconButton ref={closeButton} variant="secondary" label={t('media.close')} icon={<X size={16} />} onClick={onClose} />
        <div className={styles.lightboxTitle}>
          <ModalTitle asChild><strong title={activeFullPath || activeName}>{activeName}</strong></ModalTitle>
          <span>{t(`media.kind.${activeKind}`)}{metaParts.length > 0 && <> · <span>{metaParts.join(' · ')}</span></>}</span>
          {activeFullPath && <details className={styles.lightboxPath} key={activeFullPath}>
            <summary title={activeFullPath} dir="ltr" onKeyDown={event => {
              // Keep Enter inside the disclosure, including when the gallery opened from a composer.
              if (event.key !== 'Enter' || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey || event.nativeEvent.isComposing) return
              event.preventDefault()
              event.stopPropagation()
              if (!event.repeat) event.currentTarget.click()
            }}><bdi>{activeFullPath}</bdi></summary>
          </details>}
        </div>
        <div className={styles.lightboxTools}>
          {!unavailable && activeKind === 'image' && (
            <>
              <IconButton size="sm" label={isPt ? 'Diminuir zoom' : 'Zoom out'} icon={<ZoomOut size={14} />} onClick={zoomOut} disabled={zoom <= 0.25} />
              <span className={styles.zoomValue} aria-live="polite">{Math.round(zoom * 100)}%</span>
              <IconButton size="sm" label={isPt ? 'Aumentar zoom' : 'Zoom in'} icon={<ZoomIn size={14} />} onClick={zoomIn} disabled={zoom >= 4} />
              <IconButton size="sm" label={isPt ? 'Ajustar' : 'Reset zoom'} icon={<RotateCcw size={13} />} onClick={resetZoom} />
            </>
          )}
        </div>
      </header>

      <div className={styles.lightboxBody} onClick={event => { if (event.target === event.currentTarget) onClose() }}>
        {unavailable ? (
          <div className={styles.previewError}>
            <span role="status">{t(activeKind === 'video' ? 'media.videoFailed' : 'media.previewFailed')}</span>
            {activeMediaUrl && <Button variant="secondary" size="sm" onClick={() => {
              closeButton.current?.focus({ preventScroll: true })
              setFailedUrl(null)
            }}>{t('media.retryPreview')}</Button>}
          </div>
        ) : activeKind === 'image' ? (
          <img
            key={activeMediaUrl}
            onError={previewFailed}
            src={activeMediaUrl}
            alt={activeName}
            className={styles.lightboxImage}
            style={{ transform: `scale(${zoom})` }}
            draggable={false}
          />
        ) : activeKind === 'video' ? (
          <video key={activeMediaUrl} onError={previewFailed} aria-label={activeName} ref={videoRef} src={activeMediaUrl} controls autoPlay className={styles.lightboxVideo} />
        ) : (
          <audio key={activeMediaUrl} onError={previewFailed} aria-label={activeName} src={activeMediaUrl} controls autoPlay className={styles.audioPlayer} />
        )}
      </div>

      <footer className={styles.lightboxBottom}>
        <div className={styles.lightboxBottomLeft}>
          {!unavailable && activeKind === 'video' && (
            <div className={styles.videoControls}>
              <Button variant="ghost" size="sm" icon={<SkipBack size={13} />} onClick={() => stepFrame(-1)}>
                -1 frame
              </Button>
              <Button variant="ghost" size="sm" icon={<SkipForward size={13} />} onClick={() => stepFrame(1)}>
                +1 frame
              </Button>
              <Button variant="ghost" size="sm" onClick={cycleSpeed}>
                {`${SPEEDS[speedIdx]}x`}
              </Button>
            </div>
          )}
        </div>

        <div className={styles.lightboxNav} data-testid="media-lightbox-nav">
          {hasGalleryNav && (
            <>
              <IconButton
                size="sm"
                label={isPt ? 'Anterior' : 'Previous'}
                icon={<ChevronLeft size={16} />}
                disabled={currentIdx <= 0}
                onClick={goPrev}
              />
              <span className={styles.lightboxCounter} data-testid="media-lightbox-counter">
                {counterLabel}
              </span>
              <IconButton
                size="sm"
                label={t('media.next')}
                icon={<ChevronRight size={16} />}
                disabled={currentIdx >= total - 1}
                onClick={goNext}
              />
            </>
          )}
        </div>

        <div className={styles.lightboxBottomRight}>
          {activeFullPath && (
            <div className={styles.lightboxTools}>
              <Button variant="ghost" size="sm" icon={copiedPath ? <Check size={13} /> : <Copy size={13} />} onClick={copyPath}>
                {copiedPath ? (isPt ? 'Copiado' : 'Copied') : (isPt ? 'Copiar caminho' : 'Copy path')}
              </Button>
              {activeKind === 'image' && bridge?.copyImage && (
                <Button
                  variant="ghost"
                  size="sm"
                  icon={copiedImage ? <Check size={13} /> : <Copy size={13} />}
                  onClick={() => {
                    void Promise.resolve(bridge.copyImage!(activeFullPath)).then(ok => {
                      if (ok !== false) {
                        setCopiedImage(true)
                        setTimeout(() => setCopiedImage(false), 1500)
                      }
                    })
                  }}
                >
                  {copiedImage ? (isPt ? 'Imagem copiada' : 'Image copied') : (isPt ? 'Copiar imagem' : 'Copy image')}
                </Button>
              )}
              {bridge?.revealInFolder && (
                <Button variant="ghost" size="sm" icon={<FolderOpen size={13} />} onClick={() => void bridge.revealInFolder!(activeFullPath)}>
                  {isPt ? 'Mostrar na pasta' : 'Reveal in folder'}
                </Button>
              )}
              {bridge?.saveAs && (
                <Button variant="ghost" size="sm" icon={<Download size={13} />} onClick={() => void bridge.saveAs!(activeFullPath)}>
                  {isPt ? 'Salvar como' : 'Save as'}
                </Button>
              )}
              {bridge?.openExternal && (
                <Button variant="ghost" size="sm" icon={<ExternalLink size={13} />} onClick={() => void bridge.openExternal!(activeFullPath)}>
                  {t('media.openExternal')}
                </Button>
              )}
            </div>
          )}
        </div>
      </footer>
    </ModalSurface>
  </ModalRoot>
}
