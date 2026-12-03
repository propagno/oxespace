/**
 * Silky native Chromium View Transitions for theme/mode switches and spatial morphs.
 * - Click-originated theme switches expand in a liquid circular clip-path wave from the cursor.
 * - Keyboard-originated switches fall back to a crisp eased cross-fade.
 * - Reduced motion (`data-motion='reduce'`) or unsupported runtimes apply synchronously.
 */
export interface ThemeTransitionOrigin {
  x: number
  y: number
}

type ClickLike = ThemeTransitionOrigin | { clientX: number; clientY: number }

function resolveOrigin(origin?: ClickLike | null): ThemeTransitionOrigin | null {
  if (!origin) return null
  if ('x' in origin && Number.isFinite(origin.x) && Number.isFinite(origin.y)) {
    return { x: origin.x, y: origin.y }
  }
  if ('clientX' in origin && Number.isFinite(origin.clientX) && Number.isFinite(origin.clientY)) {
    if (origin.clientX === 0 && origin.clientY === 0) return null
    return { x: origin.clientX, y: origin.clientY }
  }
  return null
}

export function runThemeTransition(apply: () => void, origin?: ClickLike | null): void {
  if (typeof document === 'undefined') {
    apply()
    return
  }
  const root = document.documentElement
  const reduced = root.dataset.motion === 'reduce'
  const start = document.startViewTransition?.bind(document)
  if (reduced || typeof start !== 'function') {
    apply()
    return
  }
  const point = resolveOrigin(origin)
  const canRadial = point !== null && typeof root.animate === 'function' && typeof window !== 'undefined'
  if (canRadial) root.dataset.themeWipe = 'radial'
  try {
    const vt = start(apply)
    if (canRadial && vt?.ready) {
      const radius = Math.hypot(
        Math.max(point.x, window.innerWidth - point.x),
        Math.max(point.y, window.innerHeight - point.y)
      )
      void vt.ready.then(() => {
        root.animate(
          { clipPath: [`circle(0px at ${point.x}px ${point.y}px)`, `circle(${radius}px at ${point.x}px ${point.y}px)`] },
          { duration: 520, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', pseudoElement: '::view-transition-new(root)' }
        )
      }).catch(() => undefined)
      void vt.finished?.finally(() => {
        delete root.dataset.themeWipe
      })
    } else if (canRadial) {
      delete root.dataset.themeWipe
    }
  } catch {
    delete root.dataset.themeWipe
    apply()
  }
}

/** Named spatial View Transition (e.g., New Conversation composer docking into an active thread). */
export function runSpatialTransition(apply: () => void): void {
  runThemeTransition(apply)
}
