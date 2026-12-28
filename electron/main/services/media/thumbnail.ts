import { app, MessageChannelMain, WebContentsView } from 'electron'
import { join } from 'node:path'
import { readFile } from 'node:fs/promises'
import { perfJournal } from '../perf/perf-journal'

type Thumb = { data: Uint8Array; contentType: string }
let view: WebContentsView | undefined
let idle: NodeJS.Timeout | undefined
let stopped = false
let tail = Promise.resolve()
const jobs = new Map<string, Promise<Thumb | null>>()

function close() {
  clearTimeout(idle)
  if (view && !view.webContents.isDestroyed()) view.webContents.close()
  view = undefined
}

// Isolated, sandboxed decoder receives bytes only. No project paths, URLs or app bridge.
async function resize(bytes: Uint8Array, width: number, type: string) {
  if (!view || view.webContents.isDestroyed()) {
    view = new WebContentsView({ webPreferences: {
      sandbox: true, contextIsolation: true, nodeIntegration: false,
      partition: 'thumbnail-decoder', preload: join(app.getAppPath(), 'out/preload/thumbnail.cjs')
    } })
    view.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    view.webContents.on('will-navigate', event => event.preventDefault())
    await view.webContents.loadURL('data:text/html,' + encodeURIComponent('<meta http-equiv="Content-Security-Policy" content="default-src \'none\'">'))
  }
  const wc = view.webContents
  return new Promise<Thumb | null>((done) => {
    const { port1, port2 } = new MessageChannelMain()
    const finish = (result: Thumb | null) => {
      clearTimeout(timer)
      port1.close()
      done(result)
    }
    const timer = setTimeout(() => { finish(null); close() }, 5000)
    port1.once('message', ({ data }) => {
      finish(data instanceof Uint8Array && data.byteLength ? { data, contentType: type } : null)
    })
    port1.start()
    try { wc.postMessage('thumbnail', { bytes, width, type }, [port2]) }
    catch { finish(null) }
  })
}

export function thumbnail(key: string, file: string, width: number, type: string, signal: AbortSignal) {
  const existing = jobs.get(key)
  if (existing) return existing
  if (stopped || jobs.size >= 32) return Promise.resolve(null)
  const job = tail.then(async () => {
    if (signal.aborted || stopped) return null
    clearTimeout(idle)
    const start = performance.now()
    try {
      const bytes = await readFile(file, { signal })
      if (stopped) return null
      const result = await resize(bytes, width, type)
      perfJournal()?.add(result ? 'media:thumbnail' : 'media:original', performance.now() - start)
      return result
    } catch { close(); return null }
    finally { idle = setTimeout(close, 15000); idle.unref() }
  }).finally(() => jobs.delete(key))
  tail = job.then(() => {})
  jobs.set(key, job)
  return job
}

export function stopThumbnailDecoder() {
  stopped = true
  close()
}
