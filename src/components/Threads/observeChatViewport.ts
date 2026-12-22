// One observer per window for code decoration and local project thumbnails.
const listeners = new Map<Element, (shown: boolean) => void>()
let observer: IntersectionObserver | undefined

export function observeChatViewport(node: Element, notify: (visible: boolean) => void): () => void {
  observer ??= new IntersectionObserver(entries => {
    for (const entry of entries) listeners.get(entry.target)?.(entry.isIntersecting)
  }, { rootMargin: '600px 0px' })
  listeners.set(node, notify)
  observer.observe(node)
  return () => {
    observer?.unobserve(node)
    listeners.delete(node)
    if (!listeners.size) {
      observer?.disconnect()
      observer = undefined
    }
  }
}
