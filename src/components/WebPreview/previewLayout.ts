export const dialogSelector = '[role="dialog"], [role="alertdialog"], dialog[open]'
const overlaySelector = dialogSelector + ', [role="menu"], [role="listbox"], [role="tooltip"], [popover], [data-radix-popper-content-wrapper]'
export const switchSelector = '.workspace-host-hidden, .thread-host-hidden, [hidden][data-preview-background]'
export const overlays = (): Element[] => [...document.querySelectorAll(overlaySelector)]

type Host = {
  element: HTMLElement
  measure: (layers: Element[]) => void
  immediate: () => boolean
}

// One observer per renderer, including when many conversations are parked.
// Every host keeps its own bounds, visibility decision and IPC sequence.
const hosts = new Set<Host>()
let observer: MutationObserver | undefined
let frame: number | undefined
let timer: ReturnType<typeof setTimeout> | undefined

function cancel(): void {
  if (frame !== undefined) cancelAnimationFrame(frame)
  clearTimeout(timer)
  frame = timer = undefined
}

function refresh(): void {
  cancel()
  const layers = overlays()
  for (const host of hosts) host.measure(layers)
}

function schedule(): void {
  if (frame !== undefined || !hosts.size) return
  frame = requestAnimationFrame(refresh)
  // Frames can pause while the window is unfocused after a native dialog.
  timer = setTimeout(refresh, 120)
}

function onMutation(records: MutationRecord[]): void {
  // Hide native views before paint, even when animation frames are suspended.
  for (const record of records) {
    if (record.type === 'attributes') {
      const target = record.target as Element
      if (target.matches(overlaySelector)) return refresh()
      for (const host of hosts) {
        if (target.contains(host.element) && (target.matches(switchSelector + ', [hidden]') || host.immediate())) return refresh()
      }
    } else {
      for (const node of record.addedNodes) {
        if (node instanceof Element && (node.matches(overlaySelector) || node.querySelector(overlaySelector))) return refresh()
      }
    }
  }
  schedule()
}

export function observePreviewLayout(host: Host): () => void {
  hosts.add(host)
  if (!observer) {
    observer = new MutationObserver(onMutation)
    observer.observe(document.body, { childList: true, subtree: true, attributes: true,
      attributeFilter: ['style', 'class', 'aria-hidden', 'hidden', 'role', 'open', 'data-preview-background'] })
    window.addEventListener('resize', schedule)
    window.addEventListener('scroll', schedule, true)
    window.visualViewport?.addEventListener('resize', schedule)
  }
  const resize = new ResizeObserver(schedule)
  resize.observe(host.element)
  return () => {
    resize.disconnect()
    hosts.delete(host)
    if (hosts.size) return
    observer?.disconnect()
    observer = undefined
    cancel()
    window.removeEventListener('resize', schedule)
    window.removeEventListener('scroll', schedule, true)
    window.visualViewport?.removeEventListener('resize', schedule)
  }
}

export { schedule as retryPreviewLayout }
