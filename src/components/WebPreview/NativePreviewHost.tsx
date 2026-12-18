import { useEffect, useLayoutEffect, useRef, useState, type ReactElement } from 'react'
import type { BrowserPreviewBounds, BrowserPreviewMount, BrowserPreviewMountResult } from '../../../shared/types/browser-preview'
import { useTranslation } from 'react-i18next'

/** How long a re-measure waits for an animation frame before running anyway. */
const REMEASURE_FALLBACK_MS = 120
/** Minimum spacing between geometry-only bounds IPC reports during resize/scroll bursts. */
const BOUNDS_COALESCE_MS = 48
/** How many refused bounds reports in a row are retried before waiting for the next change. */
const MAX_REFUSED_RETRIES = 5
let layoutSequence = 0

type HostProps = { mount: BrowserPreviewMount; active: boolean; zoom: number; device?: { deviceId: string | null; rotated: boolean } }

export function NativePreviewHost(props: HostProps): ReactElement {
  const { ownerKey, workspaceId, threadId, tabId } = props.mount
  return <LeasedPreview key={JSON.stringify([ownerKey, workspaceId, threadId, tabId])} {...props} />
}

function LeasedPreview({ mount, active, zoom, device }: HostProps): ReactElement {
  const { t } = useTranslation('code')
  const ref = useRef<HTMLDivElement>(null)
  const leasePromise = useRef<Promise<BrowserPreviewMountResult> | null>(null)
  const lastZoom = useRef<string | null>(null)
  const lastDevice = useRef<string | null>(null)
  const [mounted, setMounted] = useState(false)
  const {ownerKey,tabId,url,workspaceId,threadId,allowExternal,agentAccess} = mount
  const deviceId = device?.deviceId ?? null
  const deviceRotated = deviceId === null ? false : device?.rotated === true
  useEffect(() => {
    let cancelled = false
    const promise = window.oxe.browserPreview.mount({ownerKey,tabId,url,workspaceId,threadId,allowExternal,agentAccess})
    leasePromise.current = promise
    void promise.then(() => { if (!cancelled) setMounted(true) }).catch(() => { if (!cancelled) setMounted(false) })
    return () => { cancelled = true }
  },[ownerKey,tabId,url,workspaceId,threadId,allowExternal,agentAccess])
  useEffect(() => () => {
    lastZoom.current = null
    lastDevice.current = null
    const promise = leasePromise.current
    if (promise) void promise.then(({lease}) => window.oxe.browserPreview.close({ownerKey,tabId,lease})).catch(() => {})
  },[ownerKey,tabId])
  useEffect(() => {
    if (!mounted) { lastZoom.current = null; return }
    const signature = `${ownerKey}\0${tabId}\0${zoom}`
    if (lastZoom.current === signature) return
    lastZoom.current = signature
    void window.oxe.browserPreview.setZoom({ownerKey,tabId,zoom}).catch(() => { if (lastZoom.current === signature) lastZoom.current = null })
  },[ownerKey,tabId,zoom,mounted])
  useEffect(() => {
    if (!mounted) { lastDevice.current = null; return }
    if (lastDevice.current === null && deviceId === null && !deviceRotated) return
    const signature = `${ownerKey}\0${tabId}\0${deviceId ?? ''}\0${deviceRotated}`
    if (lastDevice.current === signature) return
    lastDevice.current = signature
    const setDevice = window.oxe?.browserPreview?.setDevice
    if (typeof setDevice !== 'function') return
    void Promise.resolve(setDevice({ ownerKey, tabId, deviceId, rotated: deviceRotated })).catch(() => {
      if (lastDevice.current === signature) lastDevice.current = null
    })
  }, [ownerKey, tabId, deviceId, deviceRotated, mounted])
  useLayoutEffect(() => {
    if (!mounted) return
    const api = window.oxe.browserPreview
    type BoundsPayload = BrowserPreviewBounds
    let disposed = false
    let frame = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    let coalesceTimer: ReturnType<typeof setTimeout> | undefined
    let pendingBounds: BoundsPayload | null = null
    let lastBounds = ''
    let lastVisible: boolean | null = null
    let lastBackground = false
    let lastSentAt = 0
    let refusals = 0
    const boundsSignature = (payload: BoundsPayload): string =>
      `${JSON.stringify(payload)}@${window.innerWidth}x${window.innerHeight}@${window.devicePixelRatio}`
    const flush = (payload: BoundsPayload): void => {
      clearTimeout(coalesceTimer)
      coalesceTimer = undefined
      pendingBounds = null
      const signature = boundsSignature(payload)
      if (signature === lastBounds) return
      lastBounds = signature
      lastVisible = payload.visible
      lastBackground = payload.backgroundActive === true
      lastSentAt = Date.now()
      // A report main refused is not "sent": forget it, so the next measure tries again instead of being deduplicated
      // forever (the preview would stay covered and every agent action on it refused).
      void api.bounds({...payload,sequence:++layoutSequence}).then(() => { refusals = 0 }, () => { if (lastBounds === signature && ++refusals <= MAX_REFUSED_RETRIES) { lastBounds = ''; schedule() } })
    }
    const dialogSelector = '[role="dialog"], [role="alertdialog"], dialog[open]'
    const overlaySelector = dialogSelector + ', [role="menu"], [role="listbox"], [role="tooltip"], [popover], [data-radix-popper-content-wrapper]'
    const switchSelector = '.workspace-host-hidden, .thread-host-hidden, [hidden][data-preview-background]'
    const measure = (): void => {
      if (disposed) return
      if (frame) cancelAnimationFrame(frame)
      frame = 0
      clearTimeout(timer)
      timer = undefined
      const element = ref.current
      if (!element) return
      const rect = element.getBoundingClientRect()
      const panel = element.closest('.web-preview-panel')
      // A switched host can retain its last nonzero rectangle under content-visibility.
      // Only known view switches qualify. Generic hidden ancestors still block access.
      const switched = Boolean(element.closest(switchSelector))
      const hiddenByAncestor = Boolean(element.closest('[hidden]:not([data-preview-background])'))
      const hasZeroRect = !Number.isFinite(rect.width) || !Number.isFinite(rect.height) || rect.width <= 0 || rect.height <= 0
      const covered = [...document.querySelectorAll(overlaySelector)].some(overlay => {
        if (overlay === panel || overlay.contains(element)) return false
        const box = overlay.getBoundingClientRect()
        if (!box.width || overlay.getAttribute('aria-hidden') === 'true') return false
        if (overlay.matches(dialogSelector)) return true
        return box.bottom > rect.top && box.top < rect.bottom && box.right > rect.left && box.left < rect.right
      })
      const elementVisible = !hiddenByAncestor && !hasZeroRect && (typeof element.checkVisibility === 'function' ? element.checkVisibility() : true)
      const viewportWidth = Math.max(0, Math.floor(window.innerWidth))
      const viewportHeight = Math.max(0, Math.floor(window.innerHeight))
      let next: BoundsPayload
      if (!active || switched || covered || !elementVisible || viewportWidth <= 0 || viewportHeight <= 0) {
        const backgroundActive = active && switched && !covered && !hiddenByAncestor
        next = { ownerKey, tabId, x: 0, y: 0, width: 0, height: 0, visible: false, ...(backgroundActive ? { backgroundActive: true } : {}) }
      } else {
        // Clamp and round outgoing coordinates against the viewport so transient frames never exceed window bounds (#243).
        const x = Math.min(viewportWidth, Math.round(Math.max(0, rect.x)))
        const y = Math.min(viewportHeight, Math.round(Math.max(0, rect.y)))
        const maxWidth = Math.max(0, viewportWidth - x)
        const maxHeight = Math.max(0, viewportHeight - y)
        const width = Math.min(Math.round(Math.max(0, Math.min(rect.x + rect.width, viewportWidth) - x)), maxWidth)
        const height = Math.min(Math.round(Math.max(0, Math.min(rect.y + rect.height, viewportHeight) - y)), maxHeight)
        next = width > 0 && height > 0
          ? { ownerKey, tabId, x, y, width, height, visible: true }
          : { ownerKey, tabId, x: 0, y: 0, width: 0, height: 0, visible: false }
      }
      const signature = boundsSignature(next)
      if (signature === lastBounds) {
        clearTimeout(coalesceTimer)
        coalesceTimer = undefined
        pendingBounds = null
        return
      }
      const visibilityChanged = next.visible !== lastVisible || (next.backgroundActive === true) !== lastBackground
      const elapsed = Date.now() - lastSentAt
      if (visibilityChanged || elapsed >= BOUNDS_COALESCE_MS) {
        flush(next)
      } else {
        pendingBounds = next
        if (!coalesceTimer) {
          coalesceTimer = setTimeout(() => {
            coalesceTimer = undefined
            if (pendingBounds) flush(pendingBounds)
          }, BOUNDS_COALESCE_MS - elapsed)
        }
      }
    }
    // A frame, or a short timer when frames are paused (a window without the system's focus, right after a native
    // dialog): a dialog that closed must report the preview visible again, or main keeps it covered (#243).
    const schedule = (): void => { if (disposed || frame || timer) return; frame = requestAnimationFrame(measure); timer = setTimeout(measure, REMEASURE_FALLBACK_MS) }
    // Inactive tabs have no geometry to track. Do not observe chat streaming for each tab.
    if (!active) {
      flush({ ownerKey, tabId, x: 0, y: 0, width: 0, height: 0, visible: false })
      return () => { disposed = true; clearTimeout(timer); if (frame) cancelAnimationFrame(frame) }
    }
    const resize = new ResizeObserver(schedule)
    if (ref.current) resize.observe(ref.current)
    // WebContentsView sits above the renderer. Send visibility loss in the mutation
    // microtask, before the next paint, even if animation frames are suspended.
    const mutation = new MutationObserver(records => {
      const host = ref.current
      if (!host || disposed) return
      const urgent = (lastVisible || lastBackground) && records.some(record => {
        if (record.type === 'attributes') {
          const target = record.target as Element
          return (target.contains(host) && target.matches(switchSelector + ', [hidden]')) ||
            target.matches(overlaySelector)
        }
        return Array.from(record.addedNodes).some(node => node instanceof Element &&
          (node.matches(overlaySelector) || node.querySelector(overlaySelector)))
      })
      if (urgent) measure()
      else schedule()
    })
    mutation.observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:['style','class','aria-hidden','hidden','role','open','data-preview-background']})
    window.addEventListener('resize',schedule)
    window.addEventListener('scroll',schedule,true)
    window.visualViewport?.addEventListener('resize',schedule)
    measure()
    return () => {
      if (lastVisible || lastBackground) flush({ownerKey,tabId,x:0,y:0,width:0,height:0,visible:false})
      disposed = true
      if (frame) cancelAnimationFrame(frame)
      clearTimeout(timer)
      clearTimeout(coalesceTimer)
      pendingBounds = null
      if (lastVisible !== false || lastBackground) void api.bounds({ownerKey,tabId,x:0,y:0,width:0,height:0,visible:false}).catch(() => {})
      resize.disconnect(); mutation.disconnect()
      window.removeEventListener('resize',schedule)
      window.removeEventListener('scroll',schedule,true)
      window.visualViewport?.removeEventListener('resize',schedule)
    }
  },[ownerKey,tabId,active,mounted])
  return <div ref={ref} className="web-preview-native-host" data-testid="browser-preview-native" data-browser-tab-id={tabId} data-workspace-id={workspaceId} data-thread-id={threadId} aria-label={t('preview.page')} />
}
