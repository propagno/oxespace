/**
 * PERF PROBE: the phone link, measured from a headless phone against the REAL app's gateway (real TLS with the pinned
 * certificate, real WebSocket, real topics). Scratch branch only, never merged. It runs on CI through manual-ops.yml
 * `acceptance`. Report only: nothing fails on a number; a step that cannot be measured prints "not measured".
 *
 * The phone is tests/helpers/remote-client.ts (the one the gateway integration tests use): the same wire protocol as
 * the Android app (shared/remote/protocol.ts), without the Kotlin UI. The person's "Accept" on the desktop is clicked
 * through the window API as soon as the prompt appears, so the pairing time is the app's, not a human's.
 *
 * Output: `[REMOTE] <section> | <metric> | median=<v> p95=<v> max=<v> <unit> (n=<k>)` and `[REMOTE-NOTE]` lines in
 * test-results/perf-remote/results.txt.
 */
import { expect, test, type Page } from '@playwright/test'
import { generateKeyPairSync } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { readPairingUri } from '../../shared/remote/protocol'
import { request, TestSocket, type Target } from '../../tests/helpers/remote-client'
import { launchReal, openRepo, quitReal, realProfile } from './real-app'

const RESULTS = join(process.cwd(), 'test-results', 'perf-remote', 'results.txt')

type Unit = 'ms' | 'KB' | 'count'
const samples = new Map<string, { section: string; metric: string; unit: Unit; values: number[] }>()
const notes: string[] = []
function add(section: string, metric: string, unit: Unit, value: number): void {
  if (!Number.isFinite(value)) return
  const key = `${section}|${metric}`
  if (!samples.has(key)) samples.set(key, { section, metric, unit, values: [] })
  samples.get(key)!.values.push(Math.round(value * 10) / 10)
}
function note(line: string): void { notes.push(line); console.log(`[REMOTE-NOTE] ${line}`) }
const q = (values: number[], p: number): number => { const s = [...values].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.max(0, Math.ceil(p * s.length) - 1))] }
async function attempt(what: string, run: () => Promise<void>): Promise<void> {
  try { await run() } catch (error) { note(`${what} | not measured: ${error instanceof Error ? error.message.split('\n')[0].slice(0, 240) : String(error)}`) }
}
function write(): void {
  mkdirSync(dirname(RESULTS), { recursive: true })
  const lines: string[] = []
  for (const s of samples.values()) {
    const v = s.values
    lines.push(v.length === 1 ? `[REMOTE] ${s.section} | ${s.metric} | value=${v[0]} ${s.unit} (n=1)` : `[REMOTE] ${s.section} | ${s.metric} | median=${q(v, 0.5)} p95=${q(v, 0.95)} max=${Math.max(...v)} min=${Math.min(...v)} ${s.unit} (n=${v.length})`)
  }
  for (const l of lines) console.log(l)
  writeFileSync(RESULTS, [...lines, ...notes.map(n => `[REMOTE-NOTE] ${n}`), `[REMOTE-RAW] ${JSON.stringify(Object.fromEntries([...samples].map(([k, s]) => [k, s.values])))}`].join('\n') + '\n')
}

type Frame = Record<string, unknown>
/** Frames until one matches; the others are kept aside for later waits. */
async function waitFrame(socket: TestSocket, match: (f: Frame) => boolean, timeoutMs = 10_000, aside: Frame[] = []): Promise<Frame> {
  const idx = aside.findIndex(match)
  if (idx >= 0) return aside.splice(idx, 1)[0]
  const end = Date.now() + timeoutMs
  for (;;) {
    const left = end - Date.now()
    if (left <= 0) throw new Error('no matching frame arrived')
    const f = await socket.next(left)
    if (match(f)) return f
    aside.push(f)
  }
}
const snapshotEnd = (sub: string) => (f: Frame): boolean => f.subscription === sub && f.type === 'snapshot' && (!f.page || (f.page as { last: boolean }).last)

/** Auto-accepts pairing prompts in the window (the person's click), stamping when each prompt arrived. */
async function armAccept(page: Page): Promise<void> {
  await page.evaluate(() => {
    const scope = window as unknown as { __pairPrompts: number[]; __pairOff?: () => void }
    scope.__pairPrompts = []
    scope.__pairOff?.()
    scope.__pairOff = window.oxe.remote.onChanged(change => {
      if (change.pairing) { scope.__pairPrompts.push(Date.now()); void window.oxe.remote.answerPairing({ promptId: change.pairing.promptId, accept: true }) }
    })
  })
}

test('PERF phone link: pairing, sign-in, round trips, desktop → phone events, reconnect', async () => {
  test.setTimeout(15 * 60_000)
  const profile = realProfile('perfremote', { OXESPACE_LOCALE: 'en-US' })
  const { app, page } = await launchReal(profile)
  try {
    await openRepo(page, profile.repo)

    // ---- Gateway on.
    const t0 = Date.now()
    let status = await page.evaluate(() => window.oxe.remote.setEnabled({ enabled: true }))
    while (!status.listening && Date.now() - t0 < 30_000) { await page.waitForTimeout(100); status = await page.evaluate(() => window.oxe.remote.status()) }
    add('gateway', 'setEnabled → listening', 'ms', Date.now() - t0)
    note(`gateway listening on ${JSON.stringify(status.listening?.addresses ?? [])}:${status.listening?.port ?? '-'}`)
    if (!status.listening) {
      const nets = Object.entries((await import('node:os')).networkInterfaces()).map(([k, v]) => `${k}=${(v ?? []).map(a => a.address).join('/')}`).join(' ')
      note(`gateway status: ${JSON.stringify(status).slice(0, 400)} · interfaces: ${nets}`)
      throw new Error('the gateway never listened')
    }

    // ---- Pairing, 3 phones (each a fresh key): QR offered → POST /pair → desktop prompt → accepted → tokens.
    const phones: Array<{ target: Target; accessToken: string; deviceId: string }> = []
    for (let i = 0; i < 3; i++) {
      await attempt(`pairing ${i}`, async () => {
        await armAccept(page)
        const tq = Date.now()
        const offer = await page.evaluate(() => window.oxe.remote.startPairing())
        add('pairing', 'startPairing → QR offer', 'ms', Date.now() - tq)
        const read = readPairingUri(offer.uri)
        if (!read.ok) throw new Error(`unreadable pairing URI`)
        const target: Target = { host: read.qr.host, port: read.qr.port, fp: read.qr.fp }
        const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
        const publicKey = keys.publicKey.export({ format: 'der', type: 'spki' }).toString('base64url')
        const tp = Date.now()
        const res = await request(target, { body: JSON.stringify({ code: read.qr.code, deviceName: `Perf phone ${i + 1}`, publicKey }) })
        const done = Date.now()
        const prompts = await page.evaluate(() => (window as unknown as { __pairPrompts: number[] }).__pairPrompts)
        if (res.status !== 200) throw new Error(`POST /pair → ${res.status} ${res.text.slice(0, 120)}`)
        add('pairing', 'POST /pair → paired (prompt + accept included)', 'ms', done - tp)
        if (prompts[0]) { add('pairing', 'POST /pair → prompt on the desktop', 'ms', prompts[0] - tp); add('pairing', 'accept → phone gets its tokens', 'ms', done - prompts[0]) }
        const body = res.body as { deviceId: string; accessToken: string }
        phones.push({ target, accessToken: body.accessToken, deviceId: body.deviceId })
      })
    }
    const phone = phones[0]
    if (!phone) throw new Error('no phone paired')

    // ---- Sign-in: TLS + WebSocket upgrade, hello, auth.
    const signIn = async (): Promise<TestSocket> => {
      const a = Date.now()
      const socket = await TestSocket.connect(phone.target)
      const b = Date.now()
      socket.send({ type: 'hello', versions: [1] })
      await waitFrame(socket, f => f.type === 'hello')
      const c = Date.now()
      socket.send({ type: 'auth', id: 'a', accessToken: phone.accessToken })
      const ack = await waitFrame(socket, f => f.id === 'a')
      if (ack.type !== 'ack') throw new Error(`auth → ${JSON.stringify(ack).slice(0, 120)}`)
      const d = Date.now()
      add('sign-in', 'TLS (pinned) + WebSocket upgrade', 'ms', b - a)
      add('sign-in', 'hello → hello', 'ms', c - b)
      add('sign-in', 'auth → ack', 'ms', d - c)
      add('sign-in', 'connect → signed in (total)', 'ms', d - a)
      return socket
    }
    let socket = await signIn()
    for (let i = 0; i < 4; i++) { await attempt('re-sign-in', async () => { const s = await signIn(); s.close() }) }

    // ---- Subscribe → snapshot, per topic, with its size.
    const aside: Frame[] = []
    let n = 0
    const subscribe = async (topic: string, extra: Record<string, unknown> = {}): Promise<{ sub: string; ms: number; bytes: number; snapshot: Frame }> => {
      const id = `s${++n}`
      const a = Date.now()
      socket.send({ type: 'subscribe', id, topic, ...extra })
      const ack = await waitFrame(socket, f => f.id === id, 10_000, aside)
      if (ack.type !== 'ack') throw new Error(`subscribe ${topic} → ${JSON.stringify(ack).slice(0, 160)}`)
      const sub = ack.subscription as string
      let bytes = 0, last: Frame = {}
      for (;;) { const f = await waitFrame(socket, g => g.subscription === sub, 10_000, aside); bytes += JSON.stringify(f).length; last = f; if (snapshotEnd(sub)(f) || f.type === 'event') break }
      return { sub, ms: Date.now() - a, bytes, snapshot: last }
    }
    const unsubscribe = async (sub: string): Promise<void> => { const id = `u${++n}`; socket.send({ type: 'unsubscribe', id, subscription: sub }); await waitFrame(socket, f => f.id === id, 10_000, aside) }
    for (const topic of ['workspaces', 'threads', 'agents', 'jobs', 'pendingRequests']) {
      for (let i = 0; i < 5; i++) {
        await attempt(`subscribe ${topic}`, async () => {
          const r = await subscribe(topic)
          add('subscribe → snapshot', topic, 'ms', r.ms)
          if (i === 0) add('subscribe → snapshot', `${topic}: snapshot size`, 'KB', r.bytes / 1024)
          await unsubscribe(r.sub)
        })
      }
    }

    // ---- Terminal: desktop output → phone, and phone typing → desktop echo.
    const paneId = await page.evaluate(async () => (await window.oxe.workspace.list())[0]?.panes?.[0]?.id ?? '')
    await attempt('terminal topic', async () => {
      if (!paneId) throw new Error('no pane')
      const r = await subscribe('terminal', { target: paneId, snapshotOnly: true })
      add('terminal', 'subscribe → screen snapshot', 'ms', r.ms)
      add('terminal', 'screen snapshot size', 'KB', r.bytes / 1024)
      for (let i = 0; i < 10; i++) {
        const mark = `PERFMARK${i}x${Date.now() % 100000}`
        const a = Date.now()
        await page.evaluate(({ id, mark }) => window.oxe.terminal.write({ paneId: id, data: `echo ${mark}\r` }), { id: paneId, mark })
        let text = ''
        await waitFrame(socket, f => {
          if (f.subscription !== r.sub) return false
          const d = (f.data as { data?: string } | undefined)?.data
          if (typeof d === 'string') text += d
          return text.includes(mark)
        }, 15_000, aside)
        add('terminal', 'desktop writes → output reaches the phone', 'ms', Date.now() - a)
        await page.waitForTimeout(300)
      }
      // Phone types into the pane (the person allowed it on the desktop).
      await page.evaluate((id) => window.oxe.remote.setPhoneWrite({ paneId: id, allowed: true }), paneId)
      for (let i = 0; i < 10; i++) {
        const mark = `PHONEMARK${i}`
        const a = Date.now()
        const echoAt = page.evaluate(({ id, mark }) => new Promise<number>(resolve => {
          let buf = ''
          const off = window.oxe.terminal.onData(id, d => { buf += d.data; if (buf.includes(mark)) { off(); resolve(Date.now()) } })
          setTimeout(() => { off(); resolve(0) }, 15_000)
        }), { id: paneId, mark })
        await page.waitForTimeout(50)
        const b = Date.now()
        const cid = `c${++n}`
        socket.send({ type: 'command', id: cid, command: 'terminal.write', args: { paneId, data: `echo ${mark}\r` } })
        const ack = await waitFrame(socket, f => f.id === cid, 10_000, aside)
        const acked = Date.now()
        const echoed = await echoAt
        if (ack.type !== 'ack') { note(`terminal.write → ${JSON.stringify(ack).slice(0, 160)}`); break }
        add('terminal', 'phone terminal.write → ack', 'ms', acked - b)
        if (echoed) add('terminal', 'phone terminal.write → the desktop pane echoes it', 'ms', echoed - b)
        void a
        await page.waitForTimeout(300)
      }
      await unsubscribe(r.sub)
    })

    // ---- Workspaces topic: a desktop change → event on the phone (rename a workspace).
    await attempt('desktop change → phone event', async () => {
      const r = await subscribe('workspaces')
      for (let i = 0; i < 5; i++) {
        const a = Date.now()
        await page.evaluate(async ({ id, name }) => { await window.oxe.workspace.updatePaneName({ paneId: id, displayName: name }) }, { id: paneId, name: `perf-pane-${i}` })
        await waitFrame(socket, f => f.subscription === r.sub && JSON.stringify(f.data ?? '').includes(`perf-pane-${i}`), 15_000, aside)
        add('desktop → phone', 'pane renamed → event on the phone', 'ms', Date.now() - a)
      }
      await unsubscribe(r.sub)
    })

    // ---- Reconnect: the socket drops; a new one signs in and resumes the workspaces topic.
    for (let i = 0; i < 5; i++) {
      await attempt('reconnect', async () => {
        socket.close()
        await socket.closed
        const a = Date.now()
        socket = await signIn()
        const r = await subscribe('workspaces')
        add('reconnect', 'drop → signed in again + workspaces snapshot', 'ms', Date.now() - a)
        await unsubscribe(r.sub)
      })
    }

    // ---- Several phones at once (the device limit allows a few): all three subscribe to the terminal together.
    await attempt('three phones', async () => {
      const others = await Promise.all(phones.slice(1).map(async p => {
        const s = await TestSocket.connect(p.target)
        s.send({ type: 'hello', versions: [1] }); await waitFrame(s, f => f.type === 'hello')
        s.send({ type: 'auth', id: 'a', accessToken: p.accessToken }); await waitFrame(s, f => f.id === 'a')
        return s
      }))
      note(`${others.length + 1} phones signed in at once`)
      for (const s of others) s.close()
    })

    expect(samples.size, 'something was measured').toBeGreaterThan(0)
    socket.close()
  } finally {
    await page.evaluate(() => window.oxe.remote.setEnabled({ enabled: false })).catch(() => undefined)
    write()
    await quitReal(app)
  }
})
