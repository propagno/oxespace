/**
 * Ctrl+Shift+U and the palette's "next that needs you" (OXE-128) reach the lazily loaded NextAttentionHost through here.
 * The key is bound by the app shell from the first frame, but the host arrives in a later chunk: a press made before it
 * mounts is kept (one, not a count) and answered as soon as it listens, instead of being dropped.
 */
export const NEXT_ATTENTION_EVENT = 'oxe:attention-next'

let listeners = 0
let pending = false

/** Asks for the next one that needs the person: now if the host listens, else as soon as it does. */
export function requestNextAttention(): void {
  if (listeners > 0) window.dispatchEvent(new CustomEvent(NEXT_ATTENTION_EVENT))
  else pending = true
}

/** The host's subscription; a press made before it delivers once, right away. */
export function listenNextAttention(handler: () => void): () => void {
  listeners += 1
  window.addEventListener(NEXT_ATTENTION_EVENT, handler)
  if (pending) { pending = false; handler() }
  return () => { listeners -= 1; window.removeEventListener(NEXT_ATTENTION_EVENT, handler) }
}
