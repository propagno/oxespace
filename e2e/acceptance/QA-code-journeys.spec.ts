/**
 * QA-CODE · Visual QA of OxeCode for 1.6.3 (branch qa-visual-code, never merged into main).
 *
 * Uses the app like a heavy user and records everything: a video per journey (Electron recordVideo), a screenshot per
 * step, and `[QA]` lines in test-results/qa-code/results.txt. Runs on CI through manual-ops.yml `acceptance`.
 *
 * Agents are Node stand-ins on PATH (no account, no paid call): `claude` draws an Ink-like normal-buffer screen (long
 * scrollback, tables, box drawing, accents, a prompt box) and lays every line out for its width (`W<cols>|`), redrawing
 * on resize; it records a transcript once a message is sent, as Claude Code does. `codex` draws an alternate-screen
 * frame (`HEAD <cols>x<rows>`). Shell panes run a static script (1,500 coloured lines, then a table).
 *
 * Oracles after each step, per visible pane:
 *  - glyphs, pixels: the pane as drawn now against the same pane earlier with the same text, size and renderer (any
 *    renderer); and, for WebGL panes, the frame against the same pane after it rebuilds its cell cache (lane P's oracle,
 *    e2e/acceptance/OXE-P-webgl-glyph-atlas.spec.ts on oxe-term-p-atlas);
 *  - width: the TUI's own width tags against xterm's cols, and the xterm screen against its container;
 *  - blank: a pane whose buffer holds text but whose pixels are empty;
 *  - switch frames: per animation frame from the click, hosts shown, panes with no drawn surface.
 */
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { deflateSync, inflateSync } from 'node:zlib'

const RESULTS_DIR = join(process.cwd(), 'test-results', 'qa-code')
const INHERITED = /^(OXESPACE_|AI_MEMORY_)/i
const REF = process.env.PRODUCT_REF ?? 'local'

// ---------------------------------------------------------------------------------------------------------------------
// Stand-ins (serialised with Function.prototype.toString, so they are plain JS)
// ---------------------------------------------------------------------------------------------------------------------

/* eslint-disable */
function claudeStandIn() {
  const fs = require('fs'), path = require('path'), os = require('os')
  const out = process.stdout
  const args = process.argv.slice(2)
  const LOG = process.env.QA_STANDIN_LOG || ''
  const log = (o) => { try { if (LOG) fs.appendFileSync(LOG, JSON.stringify(Object.assign({ t: Date.now(), agent: 'claude', pid: process.pid, cwd: process.cwd() }, o)) + '\n') } catch (e) {} }
  const after = (flag) => { const i = args.indexOf(flag); return i >= 0 ? (args[i + 1] || '') : '' }
  // The app probes the CLI (version, login, MCP): answer like Claude Code does and exit, never draw the TUI for them.
  if (args[0] === '--version' || args[0] === '-v') { out.write('2.0.0 (Claude Code)\n'); process.exit(0) }
  if (args[0] === 'auth') { out.write(JSON.stringify({ loggedIn: false }) + '\n'); process.exit(0) }
  if (args[0] === 'mcp' || args[0] === 'config' || args[0] === 'doctor' || args[0] === 'update') { out.write('\n'); process.exit(0) }
  const sid = after('--session-id') || after('--resume')
  const resumed = args.indexOf('--resume') >= 0
  log({ ev: 'start', args })
  const size = () => { try { const s = out.getWindowSize(); return [s[0] || 80, s[1] || 24] } catch (e) { return [out.columns || 80, out.rows || 24] } }
  const projects = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'))
  const transcript = sid ? path.join(projects, sid + '.jsonl') : ''
  const messages = []
  if (resumed && transcript && fs.existsSync(transcript)) {
    for (const l of fs.readFileSync(transcript, 'utf8').split('\n')) { try { const m = JSON.parse(l); if (m.message && typeof m.message.content === 'string') messages.push(m.message.content) } catch (e) {} }
  }
  const WORDS = 'o agente desenhou esta linha para a largura que o painel tinha quando imprimiu ação não coração é çedilha'.split(' ')
  const wrap = (tag, text, cols) => {
    const lines = []
    let cur = ''
    for (const w of text.split(' ')) {
      const next = cur ? cur + ' ' + w : w
      if (tag.length + next.length > cols - 1 && cur) { lines.push(cur); cur = w } else cur = next
    }
    if (cur) lines.push(cur)
    return lines.map(l => tag + l)
  }
  const turn = (i, cols) => {
    const tag = 'W' + cols + '| '
    const w = cols - tag.length - 1
    if (i % 20 === 0) {
      const cw = Math.max(5, Math.floor((w - 4) / 3))
      const cell = (s) => (s + ' '.repeat(cw)).slice(0, cw)
      const bar = (l, m, r) => l + '─'.repeat(cw) + m + '─'.repeat(cw) + m + '─'.repeat(cw) + r
      return [tag + bar('┌', '┬', '┐'), tag + '│' + cell('OXE-' + i) + '│' + cell('Mergeado ✔') + '│' + cell('verde ●') + '│', tag + bar('├', '┼', '┤'),
        tag + '│' + cell('OXE-' + (i + 1)) + '│' + cell('Em revisão') + '│' + cell('vermelho ✗') + '│', tag + bar('└', '┴', '┘')]
    }
    if (i % 7 === 0) return [tag + '\x1b[38;2;215;119;87m⏺\x1b[0m Read(src/módulo' + i + '.ts)', tag + '  \x1b[2m⎿  Read ' + (i * 13) + ' lines → ok\x1b[0m']
    if (i % 11 === 0) return [tag + '\x1b[1;35m█▓▒░\x1b[0m λ → ∀x∈ℝ ≠ ≤ ≥ ± • … « » ‹ › ⠋⠙⠹⠸ 日本語']
    const text = 'turno ' + i + ': ' + WORDS.slice(i % 5).join(' ') + ' ' + WORDS.slice(0, 6 + (i % 7)).join(' ')
    return wrap(tag, text, cols).map((line, k) => '\x1b[3' + ((i + k) % 6 + 1) + 'm' + line + '\x1b[0m')
  }
  let gen = 0, input = '', ctrlc = 0
  const write = (s) => { for (let i = 0; i < s.length; i += 16384) out.write(s.slice(i, i + 16384)) }
  const render = () => {
    const g = gen++
    const [cols] = size()
    const lines = []
    const tag = 'W' + cols + '| '
    lines.push(tag + '\x1b[38;2;215;119;87m✻\x1b[0m \x1b[1mClaude Code stand-in\x1b[0m · sessão ' + (sid || 'nenhuma').slice(0, 8) + (resumed ? ' (retomada)' : ''))
    for (let i = 1; i <= 260; i++) for (const l of turn(i, cols)) lines.push(l)
    for (const m of messages) { lines.push(tag + '\x1b[1m> ' + m + '\x1b[0m'); lines.push(tag + '\x1b[38;2;215;119;87m⏺\x1b[0m Resposta do stand-in para “' + m + '”') }
    const inner = Math.max(4, cols - 3)
    const pad = (s, n) => (s + ' '.repeat(n)).slice(0, n)
    lines.push('')
    lines.push('\x1b[2m╭' + '─'.repeat(inner) + '╮\x1b[0m')
    lines.push('\x1b[2m│\x1b[0m' + pad(' > ' + input, inner) + '\x1b[2m│\x1b[0m')
    lines.push('\x1b[2m╰' + '─'.repeat(inner) + '╯\x1b[0m')
    lines.push(pad('  ? for shortcuts  ' + tag + 'READY' + g + ' W' + cols + ' CLAUDE-STANDIN', cols - 1))
    write('\x1b[?25l\x1b[?2026h\x1b[2J\x1b[3J\x1b[H' + lines.join('\r\n') + '\x1b[?2026l')
    log({ ev: 'redraw', gen: g, cols })
  }
  let last = size().join('x'), timer = null
  const onSize = () => { const now = size().join('x'); if (now === last) return; last = now; log({ ev: 'winch', size: now }); if (timer) clearTimeout(timer); timer = setTimeout(() => { timer = null; render() }, 60) }
  out.on('resize', onSize)
  setInterval(onSize, 100)
  if (process.stdin.isTTY) process.stdin.setRawMode(true)
  process.stdin.on('data', (d) => {
    const s = d.toString('utf8')
    if (s.charCodeAt(0) === 27) return
    if (s === '\x03') { if (++ctrlc >= 2) process.exit(0); return }
    for (const ch of s) {
      if (ch === '\r') {
        if (input) {
          messages.push(input)
          try { fs.mkdirSync(projects, { recursive: true }); fs.appendFileSync(transcript, JSON.stringify({ type: 'user', sessionId: sid, cwd: process.cwd(), message: { role: 'user', content: input } }) + '\n') } catch (e) {}
          log({ ev: 'message', text: input, transcript })
          input = ''
        }
      } else if (ch === '\x7f' || ch === '\b') input = input.slice(0, -1)
      else if (ch >= ' ') input += ch
    }
    render()
  })
  render()
}

function codexStandIn() {
  const fs = require('fs')
  const out = process.stdout
  const LOG = process.env.QA_STANDIN_LOG || ''
  const log = (o) => { try { if (LOG) fs.appendFileSync(LOG, JSON.stringify(Object.assign({ t: Date.now(), agent: 'codex', pid: process.pid, cwd: process.cwd() }, o)) + '\n') } catch (e) {} }
  log({ ev: 'start', args: process.argv.slice(2) })
  const a0 = process.argv[2] || ''
  if (a0 === '--version' || a0 === '-V') { out.write('codex-cli 0.50.0\n'); process.exit(0) }
  if (a0 === 'app-server' || a0 === 'login' || a0 === 'mcp' || a0 === 'exec') { process.exit(1) }
  const size = () => { try { const s = out.getWindowSize(); return [s[0] || 80, s[1] || 24] } catch (e) { return [out.columns || 80, out.rows || 24] } }
  const BODY = ['ação concluída → não há erros ✔', '█▓▒░ barra de progresso ░▒▓█ 100%', 'λ ∀x∈ℝ: f(x) ≠ g(x) ± ε', '• item com acentuação: coração, pão, órgão',
    '│ id │ estado     │ dono  │', '├────┼────────────┼───────┤', '│ 1  │ verde ●    │ codex │', '│ 2  │ vermelho ✗ │ ana   │', 'diff --git a/índice.ts b/índice.ts', '+ const título = "olá"', '- const titulo = "ola"']
  let frame = 0, lastSize = ''
  out.write('\x1b[?1049h\x1b[?25l')
  const draw = () => {
    frame++
    const [cols, rows] = size()
    lastSize = cols + 'x' + rows
    const inner = Math.max(2, cols - 2)
    const fit = (s) => (s + ' '.repeat(inner)).slice(0, inner)
    let s = '\x1b[H\x1b[2J'
    const put = (r, text) => { s += '\x1b[' + r + ';1H' + text }
    put(1, '┌' + '─'.repeat(inner) + '┐')
    put(2, '│\x1b[1;36m' + fit(' CODEX-STANDIN HEAD ' + cols + 'x' + rows + ' frame ' + frame) + '\x1b[0m│')
    put(3, '├' + '─'.repeat(inner) + '┤')
    for (let r = 4; r <= rows - 3; r++) { const k = r - 4; put(r, '│\x1b[3' + (k % 6 + 1) + 'm' + fit(' ' + BODY[k % BODY.length] + ' · linha ' + r) + '\x1b[0m│') }
    put(rows - 2, '├' + '─'.repeat(inner) + '┤')
    put(rows - 1, '│' + fit(' › Pergunte ao Codex · FOOT ' + cols) + '│')
    put(rows, '└' + '─'.repeat(inner) + '┘')
    out.write(s)
    log({ ev: 'redraw', gen: frame, cols, rows })
  }
  draw()
  const onSize = () => { const [c, r] = size(); if (c + 'x' + r !== lastSize) { log({ ev: 'winch', size: c + 'x' + r }); draw() } }
  out.on('resize', onSize)
  setInterval(onSize, 100)
  if (process.stdin.isTTY) process.stdin.setRawMode(true)
  process.stdin.on('data', (d) => { if (d.toString() === '\x03') { out.write('\x1b[?1049l\x1b[?25h'); process.exit(0) } })
}

function shellStatic() {
  const out = process.stdout
  const kinds = ['commit a1b2c3d ação concluída ✔', '● merge ─┬─ main ← oxe-term', '  ├── src/índice.ts', '  └── tests/coração.test.ts', '\x1b[1mERRO\x1b[0m: não encontrado «módulo»']
  const lines = []
  for (let i = 1; i <= 1500; i++) lines.push('\x1b[3' + (i % 7 + 1) + 'm' + String(i).padStart(5) + '\x1b[0m │ ' + kinds[i % kinds.length])
  lines.push('┌──────────┬──────────┬────────┐', '│ pacote   │ versão   │ estado │', '├──────────┼──────────┼────────┤', '│ xterm    │ 6.0.0    │ ✔ ok   │', '│ electron │ 3x       │ ✔ ok   │', '└──────────┴──────────┴────────┘')
  lines.push('SHELL-STATIC pronto · acentuação: ç ã õ é ü')
  out.write('\x1b[?25l' + lines.join('\r\n'))
  process.stdin.resume()
}
/* eslint-enable */

// ---------------------------------------------------------------------------------------------------------------------
// Minimal PNG decode/encode (8-bit RGB/RGBA, non-interlaced: what Chromium writes), so pixels are compared in Node
// ---------------------------------------------------------------------------------------------------------------------

type Img = { w: number; h: number; px: Uint8Array }

function decodePng(buf: Buffer): Img {
  let pos = 8, w = 0, h = 0, colorType = 6
  const idat: Buffer[] = []
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos); const type = buf.toString('latin1', pos + 4, pos + 8)
    const data = buf.subarray(pos + 8, pos + 8 + len)
    if (type === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); colorType = data[9] }
    else if (type === 'IDAT') idat.push(data)
    else if (type === 'IEND') break
    pos += 12 + len
  }
  const bpp = colorType === 2 ? 3 : 4
  const raw = inflateSync(Buffer.concat(idat))
  const stride = w * bpp
  const cur = new Uint8Array(stride), prev = new Uint8Array(stride)
  const px = new Uint8Array(w * h * 4)
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)]
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1))
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? cur[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0
      let v = line[i]
      if (f === 1) v += a
      else if (f === 2) v += b
      else if (f === 3) v += (a + b) >> 1
      else if (f === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c }
      cur[i] = v & 255
    }
    for (let x = 0; x < w; x++) { const o = (y * w + x) * 4; px[o] = cur[x * bpp]; px[o + 1] = cur[x * bpp + 1]; px[o + 2] = cur[x * bpp + 2]; px[o + 3] = bpp === 4 ? cur[x * bpp + 3] : 255 }
    prev.set(cur)
  }
  return { w, h, px }
}

const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0 } return t })()
function crc32(b: Buffer): number { let c = 0xffffffff; for (const x of b) c = CRC[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length)
  const td = Buffer.concat([Buffer.from(type, 'latin1'), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td))
  return Buffer.concat([len, td, crc])
}
function encodePng(img: Img): Buffer {
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(img.w, 0); ihdr.writeUInt32BE(img.h, 4); ihdr[8] = 8; ihdr[9] = 6
  const raw = Buffer.alloc((img.w * 4 + 1) * img.h)
  for (let y = 0; y < img.h; y++) { raw[y * (img.w * 4 + 1)] = 0; Buffer.from(img.px.buffer, img.px.byteOffset + y * img.w * 4, img.w * 4).copy(raw, y * (img.w * 4 + 1) + 1) }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}
function crop(img: Img, x: number, y: number, w: number, h: number): Img {
  x = Math.max(0, Math.round(x)); y = Math.max(0, Math.round(y)); w = Math.max(1, Math.min(Math.round(w), img.w - x)); h = Math.max(1, Math.min(Math.round(h), img.h - y))
  const px = new Uint8Array(w * h * 4)
  for (let r = 0; r < h; r++) px.set(img.px.subarray(((y + r) * img.w + x) * 4, ((y + r) * img.w + x + w) * 4), r * w * 4)
  return { w, h, px }
}
function background(img: Img): number[] {
  const counts = new Map<number, number>()
  const step = Math.max(1, Math.floor((img.w * img.h) / 4000))
  for (let i = 0; i < img.w * img.h; i += step) { const o = i * 4; const k = (img.px[o] << 16) | (img.px[o + 1] << 8) | img.px[o + 2]; counts.set(k, (counts.get(k) ?? 0) + 1) }
  let best = 0, bestN = -1
  for (const [k, n] of counts) if (n > bestN) { best = k; bestN = n }
  return [(best >> 16) & 255, (best >> 8) & 255, best & 255]
}
function inkOf(img: Img, bg: number[]): number {
  let ink = 0
  for (let i = 0; i < img.px.length; i += 4) if (Math.abs(img.px[i] - bg[0]) + Math.abs(img.px[i + 1] - bg[1]) + Math.abs(img.px[i + 2] - bg[2]) > 48) ink++
  return ink
}
function diffOf(a: Img, b: Img, mask?: [number, number]): { diff: number; img: Img } {
  const w = Math.min(a.w, b.w), h = Math.min(a.h, b.h)
  const out: Img = { w: w * 3, h, px: new Uint8Array(w * 3 * h * 4) }
  let diff = 0
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const ia = (y * a.w + x) * 4, ib = (y * b.w + x) * 4
    const masked = mask && y >= mask[0] && y < mask[1]
    const d = Math.abs(a.px[ia] - b.px[ib]) + Math.abs(a.px[ia + 1] - b.px[ib + 1]) + Math.abs(a.px[ia + 2] - b.px[ib + 2])
    const bad = !masked && d > 96
    if (bad) diff++
    const o1 = (y * w * 3 + x) * 4, o2 = o1 + w * 4, o3 = o2 + w * 4
    out.px.set(a.px.subarray(ia, ia + 4), o1); out.px.set(b.px.subarray(ib, ib + 4), o2)
    out.px[o3] = bad ? 255 : 0; out.px[o3 + 1] = 0; out.px[o3 + 2] = bad ? 0 : 40; out.px[o3 + 3] = 255
  }
  return { diff, img: out }
}

// ---------------------------------------------------------------------------------------------------------------------
// In-page probe: finds each pane's xterm (React fiber, as the OXE-540 and lane P specs do) and records switch frames
// ---------------------------------------------------------------------------------------------------------------------

/* eslint-disable */
function qaProbe() {
  const w = window as any
  if (w.__qa) return
  const isTerm = (o: any) => !!o && typeof o === 'object' && typeof o.rows === 'number' && typeof o.refresh === 'function' && !!(o.buffer && o.buffer.active)
  const find = (paneId: string): any => {
    const pane = document.querySelector(`[data-testid="terminal-pane"][data-pane-id="${paneId}"]`)
    if (!pane) return null
    const nodes = [pane.querySelector('.xterm'), ...Array.from(pane.querySelectorAll('div')).slice(0, 40)].filter(Boolean) as Element[]
    for (const node of nodes) {
      const key = Object.keys(node).find(k => k.startsWith('__reactFiber$'))
      if (!key) continue
      let fiber = (node as any)[key]
      for (let depth = 0; fiber && depth < 60; depth++) {
        let hook = fiber.memoizedState
        for (let i = 0; hook && typeof hook === 'object' && i < 80; i++) {
          const value = hook.memoizedState
          if (isTerm(value)) return value
          if (value && typeof value === 'object' && isTerm(value.current)) return value.current
          hook = hook.next
        }
        fiber = fiber.return
      }
    }
    return null
  }
  const webglRenderer = (term: any) => { const r = term && term._core && term._core._renderService && term._core._renderService._renderer && term._core._renderService._renderer.value; return r && r._glyphRenderer && r._charAtlas && r._model ? r : null }
  const canvasOf = (paneId: string) => document.querySelector(`[data-testid="terminal-pane"][data-pane-id="${paneId}"] .xterm-screen > canvas:not(.xterm-link-layer)`) as HTMLCanvasElement | null
  const shownHosts = () => Array.from(document.querySelectorAll('.workspace-host')).filter(h => !h.classList.contains('workspace-host-hidden') && h.getBoundingClientRect().width > 0)
  const textOf = (term: any) => { const out: string[] = []; for (let y = 0; y < term.rows; y++) out.push(term.buffer.active.getLine(term.buffer.active.viewportY + y)?.translateToString(true) ?? ''); return out }
  const readFrame = (term: any, canvas: HTMLCanvasElement): Promise<any> => new Promise(resolve => {
    term.refresh(0, term.rows - 1)
    requestAnimationFrame(() => {
      const gl = canvas.getContext('webgl2') as WebGL2RenderingContext | null
      if (!gl || gl.isContextLost()) { resolve(null); return }
      const W = gl.drawingBufferWidth, H = gl.drawingBufferHeight
      const px = new Uint8Array(W * H * 4)
      gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, px)
      resolve({ w: W, h: H, px })
    })
  })
  const staleCells = (r: any) => {
    const cells = r._model.cells, cache = r._charAtlas._cacheMap
    if (!cache) return -1
    let stale = 0
    for (let i = 0; i + 3 < cells.length; i += 4) { const code = cells[i]; if (code < 33 || code > 126) continue; if (!cache.get(code, cells[i + 1], cells[i + 2], cells[i + 3])) stale++ }
    return stale
  }
  w.__qa = {
    hostKey: () => shownHosts().map(h => Array.from(h.querySelectorAll('[data-testid="terminal-pane"]')).map(p => p.getAttribute('data-pane-id')).join('+')).join(','),
    panes: () => {
      const host = shownHosts()[0]
      if (!host) return []
      return Array.from(host.querySelectorAll('[data-testid="terminal-pane"]')).map(pane => {
        const id = pane.getAttribute('data-pane-id') || ''
        const term = find(id)
        const screen = pane.querySelector('.xterm-screen'), xt = pane.querySelector('.xterm')
        const sr = screen ? screen.getBoundingClientRect() : null
        const cr = ((xt && xt.parentElement) || pane).getBoundingClientRect()
        const pr = pane.getBoundingClientRect()
        let rows: string[] = [], cursorRow = -1, cursorHidden = false
        if (term) { rows = textOf(term); const a = term.buffer.active; cursorRow = a.baseY + a.cursorY - a.viewportY; cursorHidden = !!(term._core && term._core.coreService && term._core.coreService.isCursorHidden) }
        const dims = term && term._core && term._core._renderService && term._core._renderService.dimensions
        const cell = dims && dims.css && dims.css.cell
        const renderer = !term ? 'none' : webglRenderer(term) ? 'webgl' : pane.querySelector('.xterm-rows') ? 'dom' : 'other'
        const container = pane.closest('[data-testid="pane-container"]')
        const badge = container?.querySelector('[data-testid="pane-resume-marker"]')
        const header = ((container?.querySelector('.pane-header')?.textContent) ?? '').trim().slice(0, 80)
        // Covered: the screen's centre belongs to another element (a maximized pane, a dialog, a popover).
        let covered = true
        if (sr && sr.width > 2 && sr.height > 2) { const hit = document.elementFromPoint(sr.x + sr.width / 2, sr.y + sr.height / 2); covered = !hit || !pane.contains(hit) }
        return { id, found: !!term, cols: term ? term.cols : 0, rowsN: term ? term.rows : 0, rows, cursorRow, cursorHidden, renderer,
          screen: sr ? { x: sr.x, y: sr.y, w: sr.width, h: sr.height } : null, container: { x: cr.x, y: cr.y, w: cr.width, h: cr.height },
          pane: { x: pr.x, y: pr.y, w: pr.width, h: pr.height }, cellW: cell ? cell.width : 0, cellH: cell ? cell.height : 0,
          resume: badge ? `${badge.getAttribute('data-outcome') ?? ''}:${(badge.textContent ?? '').trim()}` : '', header, covered }
      })
    },
    atlas: async (paneIds: string[]) => {
      const entries = paneIds.map(paneId => ({ paneId, term: find(paneId), canvas: canvasOf(paneId) }))
      const before = new Map<string, any>()
      for (const e of entries) { const r = e.term ? webglRenderer(e.term) : null; if (!e.term || !r || !e.canvas) continue; before.set(e.paneId, { frame: await readFrame(e.term, e.canvas), stale: staleCells(r), text: textOf(e.term).join('\n') }) }
      const results: any[] = []
      for (const e of entries) {
        const r = e.term ? webglRenderer(e.term) : null, b = before.get(e.paneId)
        if (!e.term || !r || !e.canvas || !b) { results.push({ paneId: e.paneId, state: e.term ? 'dom' : 'missing', stale: 0, diff: 0, ink: 0 }); continue }
        r._clearModel(true)
        await new Promise(res => requestAnimationFrame(() => res(undefined)))
        const ref = await readFrame(e.term, e.canvas)
        if (!b.frame || !ref || b.frame.w !== ref.w || b.frame.h !== ref.h) { results.push({ paneId: e.paneId, state: 'unreadable', stale: b.stale, diff: 0, ink: 0 }); continue }
        if (textOf(e.term).join('\n') !== b.text) { results.push({ paneId: e.paneId, state: 'changed', stale: b.stale, diff: 0, ink: 0 }); continue }
        const a = b.frame.px, c = ref.px, bg = (ref.w * ref.h - 1) * 4
        let diff = 0, ink = 0
        for (let i = 0; i < c.length; i += 4) {
          if (Math.abs(c[i] - c[bg]) + Math.abs(c[i + 1] - c[bg + 1]) + Math.abs(c[i + 2] - c[bg + 2]) > 48) ink++
          if (Math.abs(a[i] - c[i]) > 32 || Math.abs(a[i + 1] - c[i + 1]) > 32 || Math.abs(a[i + 2] - c[i + 2]) > 32) diff++
        }
        results.push({ paneId: e.paneId, state: 'webgl', stale: b.stale, diff, ink })
      }
      return results
    },
    webglCount: () => document.querySelectorAll('.xterm-screen > canvas:not(.xterm-link-layer)').length,
    /** Samples every animation frame for `ms`: shown hosts, their panes, panes with no drawn surface, skeletons. */
    arm: (ms: number) => {
      const rec: any = { t0: performance.now(), frames: [] }
      w.__qaRec = rec
      const end = rec.t0 + ms
      const tick = () => {
        const hosts = shownHosts()
        const host = hosts[0]
        let panes = 0, blank = 0
        if (host) for (const p of Array.from(host.querySelectorAll('[data-testid="terminal-pane"]'))) {
          panes++
          const s = p.querySelector('.xterm-screen'); const r = s ? s.getBoundingClientRect() : null
          const canvas = !!(s && s.querySelector('canvas:not(.xterm-link-layer)'))
          const dom = ((p.querySelector('.xterm-rows')?.textContent) ?? '').trim().length > 0
          if (!r || r.width < 2 || r.height < 2 || (!canvas && !dom)) blank++
        }
        const key = host ? Array.from(host.querySelectorAll('[data-testid="terminal-pane"]')).map(p => p.getAttribute('data-pane-id')).join('+') : ''
        rec.frames.push({ t: Math.round(performance.now() - rec.t0), hosts: hosts.length, key, panes, blank, skeleton: !!document.querySelector('[data-skeleton]') })
        if (performance.now() < end) requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    },
    report: () => w.__qaRec,
    toasts: () => Array.from(document.querySelectorAll('[role=status],[role=alert]')).map(n => (n.textContent ?? '').trim().slice(0, 140)).filter(Boolean),
    focus: () => {
      const el = document.activeElement as HTMLElement | null
      if (!el || el === document.body) return { where: 'body', ring: false }
      const cs = getComputedStyle(el)
      const ring = (cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0) || (cs.boxShadow !== 'none' && cs.boxShadow !== '')
      const r = el.getBoundingClientRect()
      return { where: `${el.tagName.toLowerCase()}${el.getAttribute('data-testid') ? '#' + el.getAttribute('data-testid') : ''}${el.getAttribute('aria-label') ? '[' + el.getAttribute('aria-label') + ']' : ''}${el.closest('.xterm') ? '(xterm)' : ''}`.slice(0, 120), ring, visible: r.width > 0 && r.height > 0 }
    }
  }
}
/* eslint-enable */

// ---------------------------------------------------------------------------------------------------------------------
// Session: app, log, findings
// ---------------------------------------------------------------------------------------------------------------------

type PaneInfo = { id: string; found: boolean; cols: number; rowsN: number; rows: string[]; cursorRow: number; cursorHidden: boolean; renderer: string
  screen: { x: number; y: number; w: number; h: number } | null; container: { x: number; y: number; w: number; h: number }; pane: { x: number; y: number; w: number; h: number }
  cellW: number; cellH: number; resume: string; header: string; covered: boolean }
type Finding = { journey: string; step: string; kind: string; pane: string; detail: string; file: string }

const T0 = Date.now()
const allLines: string[] = []
const findings: Finding[] = []

class Session {
  app!: ElectronApplication
  page!: Page
  shot = 0
  base = new Map<string, Img>()
  consoleErrors: string[] = []
  seenToasts = new Set<string>()
  constructor(readonly name: string, readonly root: string, readonly env: Record<string, string>, readonly size: { width: number; height: number }) {}

  log(line: string): void { const out = `[QA] ${this.name} ${line} t=+${((Date.now() - T0) / 1000).toFixed(1)}s`; allLines.push(out); console.log(out) }
  find(journey: string, step: string, kind: string, pane: string, detail: string, file = ''): void {
    findings.push({ journey, step, kind, pane, detail, file }); this.log(`FINDING ${journey} ${step} ${kind} pane=${pane} ${detail} ${file}`)
  }
  out(name: string): string { return test.info().outputPath(name) }

  async launch(label: string): Promise<void> {
    // Playwright's recordVideo never let the Electron page finish initialising (addInitScript / waitForLoadState hung,
    // runs 46290183538 and 46295058116): the video is a CDP screencast started once the page has loaded (startFrames).
    this.app = await electron.launch({ args: [join(process.cwd(), 'e2e', 'electron-main.cjs')], env: this.env })
    this.page = await this.app.firstWindow()
    // No action may wait out the whole test: a missing control fails its step in 20 s and the journey reports it.
    this.page.setDefaultTimeout(20_000)
    this.page.on('console', m => { if (m.type() === 'error' || /task queue exceeded|WebGL|context lost/i.test(m.text())) { const t = `${m.type()}: ${m.text().slice(0, 200)}`; this.consoleErrors.push(t); if (this.consoleErrors.length <= 40) this.log(`console ${t}`) } })
    this.page.on('pageerror', e => { const t = `pageerror: ${e.message.slice(0, 200)}`; this.consoleErrors.push(t); this.log(t) })
    await this.page.waitForLoadState('load', { timeout: 30_000 }).catch(e => this.log(`load state not reached: ${String(e).slice(0, 120)}`))
    await this.app.evaluate(({ BrowserWindow }, s) => { const w = BrowserWindow.getAllWindows()[0]; w.setSize(s.width, s.height); w.center() }, this.size)
    await this.page.getByTestId('btn-new-workspace').first().waitFor({ timeout: 60_000 })
    await this.page.evaluate(qaProbe)
    await this.startFrames(label).catch(e => this.log(`screencast not started: ${String(e).slice(0, 160)}`))
  }

  burstUntil = 0
  frames = 0
  /** The journey's video: every composited frame during a burst (transitions), else at most 2 per second. */
  async startFrames(label: string): Promise<void> {
    const dir = this.out(`frames-${label}`)
    mkdirSync(dir, { recursive: true })
    const cdp = await this.page.context().newCDPSession(this.page)
    let seq = 0, last = 0
    cdp.on('Page.screencastFrame', (f: { data: string; sessionId: number }) => {
      cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => undefined)
      const now = Date.now()
      if (this.frames >= 2_500 || (now >= this.burstUntil && now - last < 500)) return
      last = now; this.frames++
      try { writeFileSync(join(dir, `${String(now - T0).padStart(8, '0')}-${String(++seq).padStart(5, '0')}.jpg`), Buffer.from(f.data, 'base64')) } catch { /* disk */ }
    })
    await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 55, maxWidth: 1280, maxHeight: 900, everyNthFrame: 1 })
    this.log(`screencast ${label} on: ${dir}`)
  }
  burst(ms = 1_800): void { this.burstUntil = Math.max(this.burstUntil, Date.now() + ms) }

  async setAppearance(mode: 'light' | 'dark'): Promise<void> {
    await this.page.evaluate((mode) => {
      let saved: { state?: Record<string, unknown>; version?: number } = {}
      try { saved = JSON.parse(localStorage.getItem('oxe-settings') ?? '{}') } catch { /* fresh */ }
      localStorage.setItem('oxe-settings', JSON.stringify({ state: { ...(saved.state ?? {}), appearance: mode }, version: saved.version ?? 11 }))
    }, mode)
    await this.page.reload()
    await this.page.waitForLoadState('load', { timeout: 60_000 })
    await this.page.getByTestId('btn-new-workspace').first().waitFor({ timeout: 60_000 })
    await this.page.evaluate(qaProbe)
    this.log(`appearance=${mode} data-mode=${await this.page.evaluate(() => document.documentElement.dataset.mode)}`)
  }

  async close(): Promise<void> {
    const pid = this.app.process().pid
    await Promise.race([this.app.close().catch(() => undefined), new Promise(resolve => setTimeout(resolve, 20_000))])
    if (!pid) return
    try { process.kill(pid, 0) } catch { return }
    try { if (process.platform === 'win32') execFileSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' }); else process.kill(pid, 'SIGKILL') } catch { /* gone */ }
  }

  shown() { return this.page.locator('.workspace-host:not(.workspace-host-hidden)') }

  async dismissStrayDialogs(step: string): Promise<void> {
    const dialogs = this.page.getByRole('dialog')
    for (let i = 0; i < 3; i++) {
      if (!(await dialogs.first().isVisible().catch(() => false))) return
      const title = ((await dialogs.first().textContent().catch(() => '')) ?? '').trim().slice(0, 120)
      this.log(`stray dialog at ${step}: ${JSON.stringify(title)}`)
      await this.screenshot(`dialog-${step}`)
      await this.page.keyboard.press('Escape')
      await this.page.waitForTimeout(400)
    }
  }

  async createWorkspace(name: string, panes: number, agents: { claude?: number; codex?: number } = {}): Promise<void> {
    const dir = join(this.root, name)
    mkdirSync(dir, { recursive: true })
    seedRepo(dir)
    const page = this.page
    const t = Date.now()
    await page.getByTestId('btn-new-workspace').first().click()
    await page.getByTestId('wizard-dir-input').fill(dir)
    await page.getByTestId(`wizard-layout-card-${panes}`).click()
    for (let i = 0; i < (agents.claude ?? 0); i++) await page.getByTestId('agent-inc-builtin-agent-claude').click()
    for (let i = 0; i < (agents.codex ?? 0); i++) await page.getByTestId('agent-inc-builtin-agent-codex').click()
    await page.getByTestId('wizard-launch-btn').click()
    await expect(this.shown().getByTestId('terminal-pane')).toHaveCount(panes, { timeout: 60_000 })
    this.log(`workspace ${name} panes=${panes} agents=${JSON.stringify(agents)} created in ${Date.now() - t}ms`)
    await page.waitForTimeout(2_500)
    await this.dismissStrayDialogs(`create-${name}`)
    await this.fillShells()
  }

  /** Runs the static script in every shown shell pane that has no stand-in content yet. */
  async fillShells(): Promise<void> {
    const panes = await this.panes()
    for (const p of panes) {
      const text = p.rows.join('\n')
      // Only plain shell panes ("Terminal N"): an agent pane may not have drawn yet, and typing there sends a message.
      if (!/^Terminal\b/.test(p.header) || /READY\d+ W|CODEX-STANDIN|SHELL-STATIC|Claude Code stand-in/.test(text)) continue
      await this.page.evaluate(({ paneId, data }) => (window as unknown as { oxe: { terminal: { write: (a: { paneId: string; data: string }) => Promise<void> } } }).oxe.terminal.write({ paneId, data }),
        { paneId: p.id, data: `node "${join(this.root, 'shell-static.cjs')}"\r` })
    }
    await this.page.waitForTimeout(2_000)
  }

  /** The probe lives on the page: installed again after any reload (idempotent). */
  async probe(): Promise<void> { await this.page.evaluate(qaProbe) }
  async panes(): Promise<PaneInfo[]> { await this.probe(); return await this.page.evaluate(() => (window as unknown as { __qa: { panes: () => PaneInfo[] } }).__qa.panes()) }

  async select(name: string, how: 'click' | 'keyboard' = 'click'): Promise<void> {
    const item = this.page.getByTestId('sidebar-workspace-item').filter({ hasText: name }).getByTestId('sidebar-workspace-select')
    if (how === 'click') await item.click({ timeout: 5_000 })
    else { await item.focus(); await this.page.keyboard.press('Enter') }
  }

  async screenshot(step: string): Promise<{ file: string; buf: Buffer }> {
    const file = this.out(`${String(++this.shot).padStart(3, '0')}-${step.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 70)}.png`)
    const buf = await this.page.screenshot({ path: file })
    return { file, buf }
  }

  /** Every oracle on the shown panes. Returns the number of defects seen at this step. */
  async check(journey: string, step: string, opts: { settleMs?: number } = {}): Promise<number> {
    if (opts.settleMs) await this.page.waitForTimeout(opts.settleMs)
    const panes = await this.panes()
    const { file, buf } = await this.screenshot(`${journey}-${step}`)
    const img = decodePng(buf)
    const scale = img.w / (await this.page.evaluate(() => window.innerWidth))
    let bad = 0
    for (const p of panes) {
      const short = p.id.slice(0, 8)
      const text = p.rows.join('\n')
      const kind = /READY\d+ W\d+|CLAUDE-STA|Claude Code stand-in/.test(text) ? 'claude' : /CODEX-STANDIN/.test(text) ? 'codex' : /SHELL-STATIC|│ pacote/.test(text) ? 'static' : 'shell'
      if (p.covered && p.screen) { this.log(`${journey} ${step} pane=${short} covered (maximized neighbour, dialog or popover): not compared`); continue }
      if (!p.found || !p.screen) { this.log(`${journey} ${step} pane=${short} not-found screen=${!!p.screen}`); if (p.pane.w > 20) { bad++; this.find(journey, step, 'no-terminal', short, `pane ${Math.round(p.pane.w)}x${Math.round(p.pane.h)} without an xterm`, file) } continue }
      // Width: the TUI's own tags, and the xterm screen against its container.
      let tagStale = 0, tags = 0
      if (kind === 'claude') { for (const r of p.rows) { const m = /W(\d+)\|/.exec(r); if (m) { tags++; if (Number(m[1]) !== p.cols) tagStale++ } } }
      if (kind === 'codex') { const m = /HEAD (\d+)x(\d+)/.exec(text); if (m) { tags++; if (Number(m[1]) !== p.cols || Number(m[2]) !== p.rowsN) tagStale++ } }
      const slack = p.container.w - p.screen.w
      const geoBad = p.cellW > 0 && (slack < -2 || slack > 3 * p.cellW + 24)
      // Pixels.
      const c = crop(img, p.screen.x * scale, p.screen.y * scale, p.screen.w * scale, p.screen.h * scale)
      const bg = background(c)
      const ink = inkOf(c, bg)
      const nonEmpty = p.rows.filter(r => r.trim()).length
      const blank = nonEmpty >= 3 && ink < c.w * c.h * 0.002
      const key = `${p.id}|${p.cols}x${p.rowsN}|${p.renderer}|${text}`
      let diff = -1
      const prev = this.base.get(key)
      if (prev && prev.w === c.w && prev.h === c.h) {
        const rowH = c.h / Math.max(1, p.rowsN)
        const mask: [number, number] | undefined = !p.cursorHidden && p.cursorRow >= 0 ? [Math.floor(p.cursorRow * rowH) - 1, Math.ceil((p.cursorRow + 1) * rowH) + 1] : undefined
        const d = diffOf(prev, c, mask)
        diff = d.diff
        if (diff > 60 && diff > ink * 0.02) {
          const dfile = this.out(`glyph-diff-${journey}-${step}-${short}.png`.replace(/[^a-zA-Z0-9_.-]+/g, '_'))
          writeFileSync(dfile, encodePng(d.img))
          bad++; this.find(journey, step, 'pixels-changed', short, `kind=${kind} renderer=${p.renderer} diff=${diff}px ink=${ink}px (same text, size, renderer as the baseline)`, dfile)
        }
      } else if (!blank && !tagStale && !geoBad) this.base.set(key, c)
      if (tagStale) { bad++; this.find(journey, step, 'stale-width', short, `kind=${kind} tags=${tags} stale=${tagStale} cols=${p.cols}`, file) }
      if (geoBad) { bad++; this.find(journey, step, 'screen-vs-container', short, `kind=${kind} screen=${Math.round(p.screen.w)} container=${Math.round(p.container.w)} cell=${p.cellW.toFixed(1)}`, file) }
      if (blank) { bad++; this.find(journey, step, 'blank-pane', short, `kind=${kind} renderer=${p.renderer} rows=${nonEmpty} ink=${ink}`, file) }
      if (p.resume) this.log(`${journey} ${step} pane=${short} resume-marker=${p.resume}`)
      this.log(`${journey} ${step} pane=${short} kind=${kind} r=${p.renderer} ${p.cols}x${p.rowsN} screen=${Math.round(p.screen.w)}/${Math.round(p.container.w)} tags=${tags}/${tagStale} ink=${ink} diff=${diff} blank=${blank}`)
    }
    // Lane P's WebGL oracle: the frame against the same pane rebuilt from the current atlas.
    const atlas = await this.page.evaluate((ids) => (window as unknown as { __qa: { atlas: (ids: string[]) => Promise<Array<{ paneId: string; state: string; stale: number; diff: number; ink: number }>> } }).__qa.atlas(ids), panes.map(p => p.id)).catch(e => { this.log(`atlas probe failed: ${String(e).slice(0, 120)}`); return [] })
    for (const r of atlas) {
      const corrupt = r.state === 'webgl' && (r.stale > 0 || (r.diff > 40 && r.diff > r.ink * 0.01))
      if (corrupt) { bad++; this.find(journey, step, 'glyph-atlas', r.paneId.slice(0, 8), `stale-cells=${r.stale} diff=${r.diff} ink=${r.ink}`, file) }
    }
    const webgl = await this.page.evaluate(() => (window as unknown as { __qa: { webglCount: () => number } }).__qa.webglCount())
    this.log(`${journey} ${step} panes=${panes.length} webgl-canvases=${webgl} atlas=${atlas.map(r => `${r.paneId.slice(0, 4)}:${r.state}/${r.stale}/${r.diff}`).join(' ')} defects=${bad} shot=${file}`)
    for (const t of await this.page.evaluate(() => (window as unknown as { __qa: { toasts: () => string[] } }).__qa.toasts())) if (!this.seenToasts.has(t)) { this.seenToasts.add(t); this.log(`${journey} ${step} toast: ${JSON.stringify(t)}`) }
    return bad
  }

  /** A switch with the frame recorder on: how long until the new host is drawn, and frames that showed nothing. */
  async measured(journey: string, step: string, action: () => Promise<void>, windowMs = 1_500): Promise<void> {
    await this.probe()
    const before = await this.page.evaluate(() => (window as unknown as { __qa: { hostKey: () => string } }).__qa.hostKey())
    await this.page.evaluate((ms) => (window as unknown as { __qa: { arm: (ms: number) => void } }).__qa.arm(ms), windowMs)
    this.burst(windowMs + 300)
    await action()
    await this.page.waitForTimeout(windowMs + 100)
    const rec = await this.page.evaluate(() => (window as unknown as { __qa: { report: () => { frames: Array<{ t: number; hosts: number; key: string; panes: number; blank: number; skeleton: boolean }> } } }).__qa.report())
    const frames = rec.frames
    const finalKey = frames.at(-1)?.key ?? ''
    const firstNew = frames.findIndex(f => f.key === finalKey && f.key !== before)
    let settled = -1
    for (let i = frames.length - 1; i >= 0; i--) { if (frames[i].key === finalKey && frames[i].blank === 0 && frames[i].hosts === 1) settled = frames[i].t; else break }
    const noHost = firstNew >= 0 ? frames.slice(firstNew).filter(f => f.hosts === 0).length : 0, twoHosts = frames.filter(f => f.hosts > 1).length
    const blankAfterShown = firstNew >= 0 ? frames.slice(firstNew).filter(f => f.blank > 0).length : 0
    const skeleton = frames.filter(f => f.skeleton).length
    this.log(`${journey} ${step} switch frames=${frames.length} new-host-at=${firstNew >= 0 ? frames[firstNew].t : 'none'}ms settled-at=${settled}ms no-host=${noHost} two-hosts=${twoHosts} blank-pane-frames=${blankAfterShown} skeleton=${skeleton}`)
    if (blankAfterShown > 2) this.find(journey, step, 'blank-frames-on-switch', '-', `${blankAfterShown} frames with a pane that has no drawn surface after the new workspace showed (settled at ${settled}ms)`)
    if (noHost > 2 && finalKey) this.find(journey, step, 'empty-frames-on-switch', '-', `${noHost} frames with no workspace shown`)
  }

  /** Polls until every shown TUI pane is at its width (tags) or `timeout`; returns ms, or -1. */
  async widthSettles(timeout = 10_000): Promise<number> {
    const t = Date.now()
    while (Date.now() - t < timeout) {
      const panes = await this.panes()
      const ok = panes.every(p => {
        const text = p.rows.join('\n')
        if (/CODEX-STANDIN/.test(text)) { const m = /HEAD (\d+)x(\d+)/.exec(text); return !!m && Number(m[1]) === p.cols }
        if (/READY\d+ W\d+|CLAUDE-STA|Claude Code stand-in/.test(text)) { const tags = p.rows.map(r => /W(\d+)\|/.exec(r)).filter(Boolean) as RegExpExecArray[]; return tags.length >= 3 && tags.every(m => Number(m[1]) === p.cols) && new RegExp(`READY\\d+ W${p.cols}\\b`).test(text) }
        return true
      })
      if (ok) return Date.now() - t
      await this.page.waitForTimeout(100)
    }
    return -1
  }

  async paneMenu(paneId: string, item: string | RegExp): Promise<void> {
    const container = this.shown().locator(`[data-testid="pane-container"][data-pane-id="${paneId}"]`)
    await container.getByRole('button', { name: 'More pane actions' }).click()
    await expect(this.page.getByTestId('pane-actions-menu')).toBeVisible()
    if (item === 'close') {
      await this.page.getByTestId('pane-actions-menu').locator('.pane-actions-popover-item.danger').click()
      await this.page.waitForTimeout(400)
      const dialog = this.page.getByRole('dialog').first()
      if (await dialog.isVisible().catch(() => false)) {
        this.log(`close pane ${paneId.slice(0, 8)} asked: ${JSON.stringify(((await dialog.textContent()) ?? '').trim().slice(0, 140))}`)
        await this.screenshot(`close-confirm-${paneId.slice(0, 8)}`)
        await dialog.getByRole('button', { name: /^(Close|End|Stop|Fechar|Encerrar)/ }).last().click({ timeout: 3_000 }).catch(() => undefined)
      }
    } else await this.page.getByRole('menuitem', { name: item, exact: typeof item === 'string' }).click()
  }

  async resizeWin(fn: 'narrow' | 'wide' | 'maximize' | 'unmaximize' | 'base', base: { width: number; height: number }): Promise<void> {
    await this.app.evaluate(({ BrowserWindow }, { fn, base }) => {
      const w = BrowserWindow.getAllWindows()[0]
      if (fn === 'maximize') w.maximize()
      else if (fn === 'unmaximize') w.unmaximize()
      else if (fn === 'narrow') w.setSize(Math.max(w.getMinimumSize()[0], 960), 700)
      else if (fn === 'wide') w.setSize(1880, 1000)
      else w.setSize(base.width, base.height)
    }, { fn, base })
  }
}

function seedRepo(dir: string): void {
  try {
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir })
    mkdirSync(join(dir, 'src'), { recursive: true })
    writeFileSync(join(dir, 'README.md'), '# Projeto QA\n\nAcentuação: ação, coração.\n\nTODO: revisar o terminal\n')
    writeFileSync(join(dir, 'src', 'index.ts'), 'export const título = "olá"\n// TODO: largura do painel\nexport function soma(a: number, b: number) { return a + b }\n')
    execFileSync('git', ['add', '.'], { cwd: dir })
    execFileSync('git', ['-c', 'user.email=qa@example.invalid', '-c', 'user.name=qa', 'commit', '-q', '-m', 'init'], { cwd: dir })
    writeFileSync(join(dir, 'src', 'index.ts'), 'export const título = "olá mundo"\n// TODO: largura do painel\nexport function soma(a: number, b: number) { return a + b }\nexport const novo = 1\n')
    writeFileSync(join(dir, 'novo.txt'), 'arquivo novo\n')
  } catch { /* git missing: the panels show an empty state */ }
}

function setupProfile(prefix: string): { root: string; env: Record<string, string> } {
  const link = join(process.cwd(), 'e2e', 'out')
  if (!existsSync(link)) { try { symlinkSync(join(process.cwd(), 'out'), link, 'junction') } catch { /* exists */ } }
  const root = mkdtempSync(join(tmpdir(), `qa-code-${prefix}-`))
  const bin = join(root, 'bin'); mkdirSync(bin)
  writeFileSync(join(root, 'claude-standin.cjs'), `(${claudeStandIn.toString()})()\n`)
  writeFileSync(join(root, 'codex-standin.cjs'), `(${codexStandIn.toString()})()\n`)
  writeFileSync(join(root, 'shell-static.cjs'), `(${shellStatic.toString()})()\n`)
  for (const agent of ['claude', 'codex']) {
    writeFileSync(join(bin, `${agent}.cmd`), `@echo off\r\nnode "${join(root, `${agent}-standin.cjs`)}" %*\r\n`)
    writeFileSync(join(bin, agent), `#!/bin/sh\nexec node "${join(root, `${agent}-standin.cjs`)}" "$@"\n`, { mode: 0o755 })
  }
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined && !INHERITED.test(key)) env[key] = value
  const pathKey = Object.keys(env).find(k => k.toUpperCase() === 'PATH') ?? 'PATH'
  env[pathKey] = `${bin}${delimiter}${env[pathKey] ?? ''}`
  Object.assign(env, {
    OXESPACE_DISABLE_SINGLE_INSTANCE: '1', OXESPACE_E2E_MOCK_NATIVE: '0', OXESPACE_DB_PATH: join(root, 'oxespace.sqlite3'), OXESPACE_LOCALE: 'en-US',
    CLAUDE_CONFIG_DIR: join(root, 'claude-home'), CODEX_HOME: join(root, 'codex-home'), GIT_CEILING_DIRECTORIES: root,
    ANTHROPIC_API_KEY: '', OPENAI_API_KEY: '', QA_STANDIN_LOG: join(root, 'standin.log')
  })
  mkdirSync(env.CLAUDE_CONFIG_DIR, { recursive: true }); mkdirSync(env.CODEX_HOME, { recursive: true })
  return { root, env }
}

function flush(name: string, s: Session | null): void {
  mkdirSync(RESULTS_DIR, { recursive: true })
  appendFileSync(join(RESULTS_DIR, 'results.txt'), `${allLines.join('\n')}\n`)
  allLines.length = 0
  const mine = findings.filter(f => f.journey.startsWith(name))
  appendFileSync(join(RESULTS_DIR, 'findings.jsonl'), mine.map(f => JSON.stringify({ ref: REF, platform: process.platform, test: name, ...f })).join('\n') + (mine.length ? '\n' : ''))
  if (s) {
    const log = join(s.root, 'standin.log')
    if (existsSync(log)) appendFileSync(join(RESULTS_DIR, `standin-${name}.log`), readFileSync(log, 'utf8'))
    if (s.consoleErrors.length) appendFileSync(join(RESULTS_DIR, `console-${name}.txt`), `${s.consoleErrors.join('\n')}\n`)
  }
}

// The four-workspace layout (journey 1): 12 panes mixing shells and agent TUIs.
const LAYOUT: Array<{ name: string; panes: number; agents: { claude?: number; codex?: number } }> = [
  { name: 'qa-alfa', panes: 2, agents: { claude: 1 } },
  { name: 'qa-bravo', panes: 4, agents: { claude: 1, codex: 1 } },
  { name: 'qa-charlie', panes: 2, agents: { codex: 1, claude: 1 } },
  { name: 'qa-delta', panes: 4, agents: { claude: 2 } }
]

// ---------------------------------------------------------------------------------------------------------------------
// Journeys 1–5, per appearance and window width
// ---------------------------------------------------------------------------------------------------------------------

for (const variant of [
  { name: 'dark-wide', mode: 'dark' as const, size: { width: 1600, height: 900 }, full: true },
  { name: 'light-narrow', mode: 'light' as const, size: { width: 1180, height: 780 }, full: false }
]) {
  test(`QA-code J1-J5 ${variant.name}`, async () => {
    // The job has 45 min for setup, build and all four tests: the light/narrow pass is a shorter round.
    test.setTimeout((variant.full ? 12 : 9) * 60_000)
    const { root, env } = setupProfile(variant.name)
    const s = new Session(variant.name, root, env, variant.size)
    const J = (n: string) => `${variant.name}/${n}`
    try {
      await s.launch('main')
      await s.setAppearance(variant.mode)
      s.log(`ref=${REF} platform=${process.platform} window=${variant.size.width}x${variant.size.height}`)

      // J1 · Boot to four workspaces of 2–4 panes.
      for (const ws of LAYOUT) await s.createWorkspace(ws.name, ws.panes, ws.agents)
      for (const ws of LAYOUT) { await s.select(ws.name); await s.check(J('J1'), `boot-${ws.name}`, { settleMs: 1_200 }) }

      // J2 · 20 switches: click and keyboard, with a check after each; then a burst of rapid switches.
      const order = ['qa-bravo', 'qa-alfa', 'qa-delta', 'qa-charlie', 'qa-alfa', 'qa-bravo', 'qa-delta', 'qa-alfa', 'qa-charlie', 'qa-bravo', 'qa-delta', 'qa-charlie']
      for (const [i, name] of order.slice(0, variant.full ? order.length : 6).entries()) {
        const how = i % 2 === 0 ? 'click' as const : 'keyboard' as const
        await s.measured(J('J2'), `switch-${i + 1}-${how}-${name}`, () => s.select(name, how), 1_200)
        await s.check(J('J2'), `switch-${i + 1}-${how}-${name}`)
      }
      s.burst(3_500)
      for (const name of ['qa-alfa', 'qa-delta', 'qa-bravo', 'qa-charlie', 'qa-alfa', 'qa-bravo', 'qa-delta', 'qa-alfa']) { await s.select(name); await s.page.waitForTimeout(150) }
      await s.check(J('J2'), 'burst-end-qa-alfa', { settleMs: 1_200 })
      for (const ws of LAYOUT) { await s.select(ws.name); await s.check(J('J2'), `after-burst-${ws.name}`, { settleMs: 900 }) }

      // J3 · 10 OxeCode ↔ OxeChat round trips (mode buttons and Ctrl+1/Ctrl+2), dwell 0.9 s or 2.6 s.
      for (let trip = 1; trip <= (variant.full ? 10 : 5); trip++) {
        const name = LAYOUT[trip % LAYOUT.length].name
        await s.select(name)
        await s.page.waitForTimeout(500)
        s.burst(1_200)
        if (trip % 2) await s.page.locator('button[data-app-mode="thread"]').first().click()
        else { await s.page.locator('button[data-app-mode="code"]').first().focus(); await s.page.keyboard.press('Control+2') }
        await s.page.waitForTimeout(trip % 3 === 0 ? 2_600 : 900)
        if (trip === 1) await s.screenshot(`${J('J3')}-oxechat`)
        await s.measured(J('J3'), `trip-${trip}-${name}`, async () => {
          if (trip % 2) await s.page.locator('button[data-app-mode="code"]').first().click()
          else await s.page.keyboard.press('Control+1')
        }, 1_500)
        await s.check(J('J3'), `trip-${trip}-${name}`)
      }
      for (const ws of LAYOUT) { await s.select(ws.name); await s.check(J('J3'), `after-trips-${ws.name}`, { settleMs: 900 }) }

      // J4 · Split, close, maximize/restore, splitters, window sizes, on the agent workspace qa-alfa (claude + shell).
      await s.select('qa-alfa'); await s.page.waitForTimeout(800)
      const agentPane = (await s.panes()).find(p => /READY\d+ W\d+|CLAUDE-STA|Claude Code stand-in/.test(p.rows.join('\n')))?.id ?? (await s.panes())[0].id
      const step = async (name: string, action: () => Promise<void>): Promise<void> => {
        const t = Date.now()
        s.burst(2_500)
        await action()
        const ms = await s.widthSettles()
        s.log(`${J('J4')} ${name} tui-width-correct=${ms < 0 ? '>10000' : ms}ms (from the action, ${Date.now() - t}ms total)`)
        if (ms < 0 || ms > 2_000) s.find(J('J4'), name, 'slow-tui-redraw', agentPane.slice(0, 8), `agent TUI showed its new width ${ms < 0 ? 'never (10 s)' : `after ${ms} ms`}`)
        await s.check(J('J4'), name, { settleMs: 400 })
      }
      if (variant.full) {
      await step('split-right', () => s.paneMenu(agentPane, 'Split pane right'))
      await s.fillShells()
      const third = (await s.panes()).map(p => p.id).filter(id => id !== agentPane).at(-1) ?? ''
      await step('split-down', () => s.paneMenu(third, 'Split pane down'))
      await s.fillShells()
      for (const [i, id] of (await s.panes()).map(p => p.id).filter(id => id !== agentPane).slice(1).entries()) await step(`close-${i + 1}`, () => s.paneMenu(id, 'close'))
      const container = s.shown().locator(`[data-testid="pane-container"][data-pane-id="${agentPane}"]`)
      await step('maximize', () => container.getByRole('button', { name: 'Maximize pane' }).click())
      await step('restore', () => s.shown().getByRole('button', { name: 'Restore pane' }).first().click())
      const handle = s.shown().locator('[role="separator"][aria-orientation="vertical"]').first()
      if (await handle.isVisible().catch(() => false)) {
        for (const dx of [-220, 360, -140]) {
          await step(`drag-splitter-${dx}`, async () => {
            const box = (await handle.boundingBox())!
            const x = box.x + box.width / 2, y = box.y + box.height / 2
            await s.page.mouse.move(x, y); await s.page.mouse.down(); await s.page.mouse.move(x + dx, y, { steps: 8 }); await s.page.mouse.up()
          })
        }
      } else s.log(`${J('J4')} no vertical splitter visible`)
      }
      for (const fn of ['narrow', 'wide', 'maximize', 'unmaximize', 'base'] as const) await step(`window-${fn}`, () => s.resizeWin(fn, variant.size))

      // J5 · Eight panes in one workspace (20 in all, past the 14 WebGL contexts), then hide and show them.
      await s.createWorkspace('qa-echo8', 8, { claude: 2, codex: 1 })
      await s.check(J('J5'), 'echo8-open', { settleMs: 1_500 })
      for (const [i, name] of ['qa-alfa', 'qa-echo8', 'qa-delta', 'qa-echo8', 'qa-bravo', 'qa-echo8'].slice(0, variant.full ? 6 : 4).entries()) {
        await s.measured(J('J5'), `hide-show-${i + 1}-${name}`, () => s.select(name), 1_500)
        await s.check(J('J5'), `hide-show-${i + 1}-${name}`)
      }
      await s.page.locator('button[data-app-mode="thread"]').first().click(); await s.page.waitForTimeout(2_600)
      await s.measured(J('J5'), 'echo8-chat-trip', () => s.page.locator('button[data-app-mode="code"]').first().click(), 1_500)
      await s.check(J('J5'), 'echo8-after-chat-trip')
      const echoPanes = await s.panes()
      const c8 = s.shown().locator(`[data-testid="pane-container"][data-pane-id="${echoPanes[0].id}"]`)
      await c8.getByRole('button', { name: 'Maximize pane' }).click(); await s.check(J('J5'), 'echo8-maximized', { settleMs: 1_000 })
      await s.shown().getByRole('button', { name: 'Restore pane' }).first().click(); await s.check(J('J5'), 'echo8-restored', { settleMs: 1_000 })
      for (const ws of LAYOUT) { await s.select(ws.name); await s.check(J('J5'), `after-echo8-${ws.name}`, { settleMs: 900 }) }
    } finally {
      s.log(`SUMMARY findings=${findings.filter(f => f.journey.startsWith(variant.name)).length} console-errors=${s.consoleErrors.length}`)
      await s.close().catch(() => undefined)
      flush(variant.name, s)
      rmSync(root, { recursive: true, force: true, maxRetries: 3 })
    }
  })
}

// ---------------------------------------------------------------------------------------------------------------------
// Journey 6 · Restart with the same profile: session restore, badges and toasts
// ---------------------------------------------------------------------------------------------------------------------

test('QA-code J6 restart', async () => {
  test.setTimeout(6 * 60_000)
  const { root, env } = setupProfile('restart')
  const s = new Session('restart', root, env, { width: 1500, height: 900 })
  try {
    await s.launch('first')
    await s.setAppearance('dark')
    await s.createWorkspace('qa-alfa', 4, { claude: 2, codex: 1 })
    await s.createWorkspace('qa-bravo', 2, { claude: 1 })
    await s.select('qa-alfa'); await s.page.waitForTimeout(1_000)
    // The first Claude pane gets a message (Claude Code then writes the transcript); the second is never used.
    const claudes = (await s.panes()).filter(p => /READY\d+ W\d+|CLAUDE-STA|Claude Code stand-in/.test(p.rows.join('\n')))
    s.log(`J6 claude panes in qa-alfa: ${claudes.map(p => p.id.slice(0, 8)).join(',')}`)
    if (claudes[0]) {
      await s.shown().locator(`[data-testid="terminal-pane"][data-pane-id="${claudes[0].id}"] .xterm`).click()
      await s.page.keyboard.type('olá, teste de retomada', { delay: 20 })
      await s.page.keyboard.press('Enter')
      await s.page.waitForTimeout(1_500)
    }
    await s.check('restart/J6', 'before-quit', { settleMs: 500 })
    await s.close()
    await new Promise(resolve => setTimeout(resolve, 2_000))

    s.base.clear()
    const t = Date.now()
    await s.launch('second')
    await s.page.locator('.workspace-host:not(.workspace-host-hidden) [data-testid="terminal-pane"]').first().waitFor({ timeout: 60_000 }).catch(() => undefined)
    s.log(`J6 relaunch to first pane ${Date.now() - t}ms`)
    // Toasts and badges as they come in during the first seconds.
    let waited = 0
    for (const at of [500, 1_500, 3_000, 6_000]) {
      await s.page.waitForTimeout(at - waited); waited = at
      const toasts = await s.page.evaluate(() => (window as unknown as { __qa: { toasts: () => string[] } }).__qa.toasts())
      const badges = await s.page.locator('[data-testid="pane-resume-marker"]').evaluateAll(n => n.map(x => `${x.getAttribute('data-outcome')}:${(x.textContent ?? '').trim()}`))
      s.log(`J6 +${at}ms toasts=${JSON.stringify(toasts)} badges=${JSON.stringify(badges)}`)
      await s.screenshot(`restart-J6-after-${at}ms`)
    }
    for (const name of ['qa-alfa', 'qa-bravo']) {
      await s.select(name)
      await s.check('restart/J6', `restored-${name}`, { settleMs: 1_500 })
      const panes = await s.panes()
      for (const p of panes) {
        const kind = /READY\d+ W\d+|CLAUDE-STA|Claude Code stand-in/.test(p.rows.join('\n')) ? 'claude' : /CODEX-STANDIN/.test(p.rows.join('\n')) ? 'codex' : 'shell'
        const resumedText = /\(retomada\)/.test(p.rows.join('\n'))
        s.log(`J6 ${name} pane=${p.id.slice(0, 8)} kind=${kind} badge=${p.resume || 'none'} resumed-banner=${resumedText}`)
        if (kind === 'claude' && /notResumed/.test(p.resume)) s.find('restart/J6', `restored-${name}`, 'not-resumed-badge', p.id.slice(0, 8), `Claude pane marked ${p.resume} after a plain restart (message sent: ${claudes[0]?.id === p.id})`)
      }
    }
    const log = existsSync(join(root, 'standin.log')) ? readFileSync(join(root, 'standin.log'), 'utf8').split('\n').filter(l => l.includes('"start"')) : []
    s.log(`J6 stand-in starts: ${log.map(l => { const o = JSON.parse(l) as { agent: string; args: string[] }; return `${o.agent} ${o.args.join(' ')}` }).join(' || ')}`)
  } finally {
    await s.close().catch(() => undefined)
    flush('restart', s)
    rmSync(root, { recursive: true, force: true, maxRetries: 3 })
  }
})

// ---------------------------------------------------------------------------------------------------------------------
// Journeys 7–8 · Side surfaces and keyboard-only navigation
// ---------------------------------------------------------------------------------------------------------------------

test('QA-code J7-J8 surfaces and keyboard', async () => {
  test.setTimeout(8 * 60_000)
  const { root, env } = setupProfile('surfaces')
  const s = new Session('surfaces', root, env, { width: 1500, height: 900 })
  const J7 = 'surfaces/J7', J8 = 'surfaces/J8'
  try {
    await s.launch('main')
    await s.setAppearance('light')
    await s.createWorkspace('qa-alfa', 2, { claude: 1 })
    await s.createWorkspace('qa-bravo', 2, {})
    await s.select('qa-alfa'); await s.page.waitForTimeout(800)
    const tabs = s.page.locator('.workspace-host:not(.workspace-host-hidden) .workspace-panel-stack-tablist [role="tab"]')
    const panelsMenu = async (label: string): Promise<void> => {
      if (label === 'Changes' || label === 'Browser') {
        const bar = s.page.locator('[data-ui="panel-group"]').getByRole('button', { name: label === 'Changes' ? /^Changes\b/ : /^Browser$/ }).first()
        if (await bar.isVisible().catch(() => false)) { await bar.click(); return }
      }
      const item = s.page.getByRole('menuitemcheckbox', { name: label, exact: true })
      const trigger = s.page.locator('[data-testid="btn-open-tools"]:visible, [data-ui="panel-group"] button[aria-label="More panels"]:visible').first()
      for (let attempt = 0; attempt < 3; attempt++) { await trigger.click(); if (await item.waitFor({ state: 'visible', timeout: 3_000 }).then(() => true, () => false)) break }
      await item.click()
    }
    for (const label of ['Changes', 'Commit & pull request', 'Files', 'Find in files', 'Worktrees', 'Browser']) {
      try {
        const t = Date.now()
        await panelsMenu(label)
        const tab = tabs.filter({ hasText: label === 'Commit & pull request' ? /Commit/ : label === 'Find in files' ? /Find/ : new RegExp(`^${label}`) }).first()
        const heading = s.page.locator('.workspace-host:not(.workspace-host-hidden)').getByText(label === 'Commit & pull request' ? /^Commit/ : new RegExp(`^${label}$`)).first()
        await Promise.race([tab.waitFor({ state: 'visible', timeout: 8_000 }), heading.waitFor({ state: 'visible', timeout: 8_000 })]).catch(() => undefined)
        const tabMs = Date.now() - t
        await s.screenshot(`${J7}-${label}-first-frame`)
        let busyMs = -1
        for (let i = 0; i < 80; i++) { const busy = await s.page.locator('.workspace-host:not(.workspace-host-hidden) [data-skeleton], .workspace-host:not(.workspace-host-hidden) [aria-busy="true"]').count(); if (!busy) { busyMs = Date.now() - t; break } await s.page.waitForTimeout(100) }
        s.log(`${J7} open ${label}: tab=${tabMs}ms content=${busyMs}ms tabs=${JSON.stringify(await tabs.allTextContents())}`)
        if (tabMs > 1_500 || busyMs > 3_000 || busyMs < 0) s.find(J7, `open-${label}`, 'slow-first-open', '-', `tab ${tabMs}ms, content ${busyMs < 0 ? '>8000' : busyMs}ms`)
        await s.check(J7, `with-${label}`, { settleMs: 600 })
        if (label === 'Files') {
          const tree = s.page.getByRole('tree').first()
          const readme = tree.getByRole('treeitem', { name: /README\.md/ }).first()
          if (await readme.isVisible({ timeout: 3_000 }).catch(() => false)) {
            const t2 = Date.now()
            await readme.click()
            await s.page.locator('.monaco-editor, .markdown-preview, [data-testid$="editor-panel"] h1').first().waitFor({ state: 'visible', timeout: 10_000 }).catch(() => undefined)
            s.log(`${J7} editor open README.md: ${Date.now() - t2}ms`)
            await s.screenshot(`${J7}-editor-open`)
            const closeTab = s.page.getByRole('button', { name: /^Close( tab)?\b.*README|^Close tab\b/ }).first()
            if (await closeTab.isVisible().catch(() => false)) await closeTab.click()
            else s.log(`${J7} no "Close tab" button on the editor tab`)
            await s.page.waitForTimeout(800)
            await s.screenshot(`${J7}-editor-closed`)
            await s.check(J7, 'after-editor-close', { settleMs: 400 })
          } else s.log(`${J7} README.md not visible in the Files tree`)
        }
        if (label === 'Find in files') {
          const input = s.page.locator('.workspace-host:not(.workspace-host-hidden) [data-testid="search-panel"] input').first()
          if (await input.isVisible().catch(() => false)) { await input.fill('TODO'); await s.page.keyboard.press('Enter'); await s.page.waitForTimeout(1_500); await s.screenshot(`${J7}-find-TODO`) }
        }
      } catch (e) { s.log(`${J7} ${label} failed: ${String(e).slice(0, 200)}`); await s.screenshot(`${J7}-${label}-error`) }
    }
    // Switch with panels open, then back: terminals beside the panels.
    await s.select('qa-bravo'); await s.check(J7, 'switch-with-panels-bravo', { settleMs: 900 })
    await s.select('qa-alfa'); await s.check(J7, 'switch-with-panels-alfa', { settleMs: 900 })
    // Command palette.
    try {
      const t = Date.now()
      await s.page.getByRole('button', { name: 'Files & commands' }).first().click()
      await s.page.getByPlaceholder('Search files and commands…').waitFor({ state: 'visible', timeout: 5_000 })
      s.log(`${J7} palette open ${Date.now() - t}ms`)
      await s.page.getByPlaceholder('Search files and commands…').fill('split')
      await s.page.waitForTimeout(500)
      await s.screenshot(`${J7}-palette-split`)
      await s.page.keyboard.press('Escape')
    } catch (e) { s.log(`${J7} palette failed: ${String(e).slice(0, 200)}`) }
    // Settings: every section and its pages.
    try {
      const t = Date.now()
      await s.page.keyboard.press('Control+Comma')
      const nav = s.page.getByRole('navigation', { name: 'Settings categories' })
      await nav.waitFor({ state: 'visible', timeout: 8_000 })
      s.log(`${J7} settings open ${Date.now() - t}ms`)
      const sections = nav.getByRole('button')
      const n = await sections.count()
      for (let i = 0; i < n; i++) {
        const label = ((await sections.nth(i).textContent()) ?? '').trim().slice(0, 30)
        const t2 = Date.now()
        await sections.nth(i).click()
        await s.page.waitForTimeout(500)
        s.log(`${J7} settings section ${i + 1}/${n} ${JSON.stringify(label)} ${Date.now() - t2}ms`)
        await s.screenshot(`${J7}-settings-${i + 1}-${label}`)
        const pages = s.page.getByRole('radiogroup', { name: 'Pages in this section' }).getByRole('radio')
        const pn = await pages.count().catch(() => 0)
        for (let k = 1; k < pn; k++) { await pages.nth(k).click(); await s.page.waitForTimeout(400); await s.screenshot(`${J7}-settings-${i + 1}-${label}-p${k + 1}`) }
      }
      await s.page.keyboard.press('Escape')
      await s.page.waitForTimeout(600)
    } catch (e) { s.log(`${J7} settings failed: ${String(e).slice(0, 200)}`); await s.screenshot(`${J7}-settings-error`) }
    await s.check(J7, 'after-settings', { settleMs: 600 })

    // J8 · Keyboard only, from a terminal.
    await s.shown().locator('[data-testid="terminal-pane"] .xterm').first().click()
    const keyStep = async (name: string, keys: string[], wait = 700): Promise<void> => {
      for (const k of keys) { await s.page.keyboard.press(k); await s.page.waitForTimeout(120) }
      await s.page.waitForTimeout(wait)
      const f = await s.page.evaluate(() => (window as unknown as { __qa: { focus: () => { where: string; ring: boolean; visible?: boolean } } }).__qa.focus())
      s.log(`${J8} ${name} keys=${keys.join(',')} focus=${f.where} ring=${f.ring} visible=${f.visible}`)
      await s.screenshot(`${J8}-${name}`)
      if (f.where === 'body') s.find(J8, name, 'focus-lost', '-', `focus on <body> after ${keys.join(',')}`)
      else if (!f.ring && !/xterm|^input|^textarea/.test(f.where)) s.find(J8, name, 'no-focus-ring', '-', `focus on ${f.where} without a visible ring after ${keys.join(',')}`)
    }
    await keyStep('F6-1', ['F6'])
    await keyStep('F6-2', ['F6'])
    await keyStep('F6-3', ['F6'])
    await keyStep('shift-F6', ['Shift+F6'])
    await keyStep('tab-3', ['Tab', 'Tab', 'Tab'])
    await keyStep('palette-ctrl-k', ['Control+k'])
    await s.page.keyboard.type('>Changes', { delay: 30 }); await s.screenshot(`${J8}-palette-typed`); await keyStep('palette-run-changes', ['Enter'], 1_200)
    if (await s.page.getByPlaceholder(/Ask, run or go to/).first().isVisible().catch(() => false)) { s.log(`${J8} command bar still open after Enter on ">Changes"`); await keyStep('palette-escape', ['Escape'], 600) }
    await s.shown().locator('[data-testid="terminal-pane"] .xterm').first().click(); await keyStep('back-in-terminal-F6', ['F6'], 400)
    await keyStep('files-ctrl-e', ['Control+e'], 1_200)
    await keyStep('search-ctrl-shift-f', ['Control+Shift+F'], 1_200)
    await keyStep('split-right-kbd', ['Control+Shift+Backslash'], 1_500)
    await keyStep('maximize-kbd', ['Control+Shift+Enter'], 1_000)
    await keyStep('restore-kbd', ['Control+Shift+Enter'], 1_000)
    await keyStep('oxechat-ctrl-2', ['Control+2'], 1_500)
    await keyStep('oxecode-ctrl-1', ['Control+1'], 1_500)
    await s.check(J8, 'after-mode-keys', { settleMs: 500 })
    await keyStep('settings-ctrl-comma', ['Control+Comma'], 1_200)
    await keyStep('settings-escape', ['Escape'], 800)
    await keyStep('sidebar-ctrl-b', ['Control+b'], 800)
    await keyStep('sidebar-ctrl-b-again', ['Control+b'], 800)
    await keyStep('help-shortcuts', ['F6', 'Shift+Slash'], 1_000)
    await keyStep('help-escape', ['Escape'], 600)
    await s.check(J8, 'end', { settleMs: 500 })
  } finally {
    await s.close().catch(() => undefined)
    flush('surfaces', s)
    rmSync(root, { recursive: true, force: true, maxRetries: 3 })
  }
})

test.afterAll(() => {
  mkdirSync(RESULTS_DIR, { recursive: true })
  const lines = findings.map(f => `${f.journey} | ${f.step} | ${f.kind} | ${f.pane} | ${f.detail} | ${f.file}`)
  writeFileSync(join(RESULTS_DIR, 'summary.txt'), `ref=${REF} platform=${process.platform} findings=${findings.length}\n${lines.join('\n')}\n`)
  console.log(`[QA-SUMMARY] ref=${REF} platform=${process.platform} findings=${findings.length}`)
})

