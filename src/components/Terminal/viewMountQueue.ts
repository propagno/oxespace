import { flushSync } from 'react-dom'

/**
 * OXE-503 · Terminal views that mount again because their workspace came back into the mounted set (the visited
 * workspaces' LRU had unmounted it; its shells kept running). Mounting a view costs a new xterm, a forced layout of the
 * whole window to measure the font, the DOM renderer and a WebGL context: 50–90 ms per pane on CI. Inside the click
 * that opened the workspace, a 2-pane workspace took 160–175 ms and a 4-pane one 320 ms before the window could paint.
 *
 * Each queued mount waits for the switch to paint (a frame, then a task) and runs in a task of its own, one view per
 * task: `flushSync` commits it and its effects there, so two views never share a task and input between them is handled.
 */
interface Job { mount: () => void; cancelled: boolean }

const jobs: Job[] = []
let draining = false

function next(): void {
  const job = jobs.shift()
  if (!job) { draining = false; return }
  if (!job.cancelled) {
    try { flushSync(job.mount) } catch (error) { console.error('[OXESpace] a terminal view could not mount', error) }
  }
  setTimeout(next, 0)
}

/** Queues `mount` (a state update that renders the view); returns the cancel, for a view that unmounts first. */
export function queueViewMount(mount: () => void): () => void {
  const job: Job = { mount, cancelled: false }
  jobs.push(job)
  if (!draining) {
    draining = true
    // A window that is not painting (minimized) has no frames: the queue starts after 100 ms anyway.
    let started = false
    const start = (): void => { if (!started) { started = true; setTimeout(next, 0) } }
    requestAnimationFrame(start)
    setTimeout(start, 100)
  }
  return () => { job.cancelled = true }
}
