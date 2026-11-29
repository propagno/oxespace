import { expect, test, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { launchReal, quitReal, realProfile } from './real-app'

/**
 * PERF-K (OXE-515, OXE-517, OXE-519, OXE-520): an OxeChat turn from send to finished, measured on the REAL app with
 * stand-in `codex` and `claude` executables (no account, no paid run). They behave where the turn's latency comes from:
 * - the account check takes 2 s for Codex (`account/read`) and 0.3 s for Claude (`auth status`);
 * - catalog discovery (`model/list`, `skills/list`, Claude `initialize` with --no-session-persistence) takes 2 s;
 * - Codex's config model (gpt-6-astra) is not in the account's catalog, which marks no default; a turn on it fails;
 * - text streams at one token every 25 ms; the turn's end event follows the last token at once;
 * - Stop: Codex answers `turn/interrupt` and ends the turn 700 ms later, Claude ends it 150 ms later.
 * Every stand-in event is logged with Date.now(); the window samples every animation frame. Diagnostic: it reports
 * numbers (test-results/perf-k-*.json, PERF-K lines) and checks the lane's targets softly.
 * On Windows the app launches only an .exe: each stand-in is a small C# shim (csc, .NET Framework) that runs node.
 */
const STAND_IN = String.raw`
const fs = require('fs'), path = require('path'), crypto = require('crypto')
const dir = __dirname, agent = path.basename(__filename).replace(/\.js$/, '')
const cfg = JSON.parse(fs.readFileSync(path.join(dir, 'lanek.json'), 'utf8'))
const args = process.argv.slice(2)
const log = entry => fs.appendFileSync(path.join(dir, 'lanek-log.jsonl'), JSON.stringify({ agent, pid: process.pid, at: Date.now(), ...entry }) + '\n')
const out = value => process.stdout.write(JSON.stringify(value) + '\n')
log({ event: 'start', args: args.slice(0, 4).join(' ') })
if (args[0] === '--version' || args[0] === '-v') { process.stdout.write(agent === 'claude' ? '2.1.0 (Claude Code)\n' : 'codex-cli 9.9.9\n'); process.exit(0) }
const label = text => { const match = /turn-([A-Za-z0-9]+)/.exec(text); return match ? match[1] : 'x' }
const lines = handle => {
  let buffer = ''
  process.stdin.on('data', data => {
    buffer += data
    for (let i; (i = buffer.indexOf('\n')) >= 0;) { const line = buffer.slice(0, i); buffer = buffer.slice(i + 1); if (line.trim()) handle(JSON.parse(line)) }
  })
  process.stdin.on('end', () => process.exit(0))
}
const CATALOG = ['gpt-6-luna', 'gpt-5.6-terra', 'gpt-5.6-luna']
function codex() {
  if (!args.includes('app-server')) process.exit(0)
  const threadId = 'stand-in-' + crypto.randomUUID()
  let started = false, live = null, turns = 0
  const reply = (id, result) => out({ id, result })
  const notify = (method, params) => out({ method, params: { threadId, ...params } })
  const stream = (turnId, name, count) => {
    const itemId = 'msg-' + turnId
    notify('turn/started', { turn: { id: turnId } })
    notify('item/started', { turnId, item: { id: itemId, type: 'agentMessage', text: '' } })
    let i = 0, text = ''
    const step = () => {
      if (live?.turnId !== turnId) return
      if (i >= count) {
        notify('item/completed', { turnId, item: { id: itemId, type: 'agentMessage', text } })
        log({ event: 'end', turn: name })
        notify('turn/completed', { turn: { id: turnId, status: 'completed' } })
        live = null
        return
      }
      const token = 'T' + name + 'x' + i + ' '
      text += token
      log({ event: 'token', turn: name, i })
      notify('item/agentMessage/delta', { turnId, itemId, delta: token })
      i++
      live.timer = setTimeout(step, cfg.tokenMs)
    }
    live = { turnId, name, timer: setTimeout(step, cfg.tokenMs) }
  }
  lines(message => {
    if (!message.method || message.id === undefined) return
    const params = message.params || {}
    if (message.method === 'initialize') return reply(message.id, { serverInfo: { name: 'codex', version: '9.9.9' }, userAgent: 'stand-in/9.9.9' })
    if (message.method === 'account/read') return setTimeout(() => reply(message.id, { account: { type: 'chatgpt', email: 'stand-in@example.com', planType: 'pro' } }), cfg.codexAccountMs)
    if (message.method === 'model/list') return setTimeout(() => reply(message.id, { data: CATALOG.map(id => ({ id, model: id, displayName: id, supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'medium' }], defaultReasoningEffort: 'medium' })) }), started ? cfg.sessionModelListMs : cfg.discoveryMs)
    if (message.method === 'skills/list') return setTimeout(() => reply(message.id, { data: [] }), cfg.discoveryMs)
    if (message.method === 'thread/start' || message.method === 'thread/resume') { started = true; return reply(message.id, { thread: { id: threadId }, model: 'gpt-6-astra', reasoningEffort: 'medium' }) }
    if (message.method === 'turn/start') {
      const turnId = 'turn-' + (++turns), name = label(JSON.stringify(params.input)), model = params.model || 'gpt-6-astra'
      log({ event: 'turn', turn: name, model })
      reply(message.id, { turn: { id: turnId } })
      if (!CATALOG.includes(model)) {
        const error = { message: 'The model ' + model + ' does not exist or you do not have access to it.' }
        log({ event: 'failed', turn: name, model })
        notify('error', { turnId, error })
        notify('turn/completed', { turn: { id: turnId, status: 'failed', error } })
        return
      }
      return stream(turnId, name, /long/.test(JSON.stringify(params.input)) ? cfg.longTokens : cfg.tokens)
    }
    if (message.method === 'turn/interrupt') {
      const stopping = live
      log({ event: 'interrupt', turn: stopping?.name })
      if (stopping) { clearTimeout(stopping.timer); live = null }
      return setTimeout(() => { reply(message.id, {}); if (stopping) { log({ event: 'stopped', turn: stopping.name }); notify('turn/completed', { turn: { id: stopping.turnId, status: 'interrupted' } }) } }, cfg.codexAbortMs)
    }
    reply(message.id, {})
  })
}
function claude() {
  if (args[0] === 'auth' && args[1] === 'status') { setTimeout(() => { process.stdout.write(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'max', email: 'stand-in@example.com' })); process.exit(0) }, cfg.claudeAccountMs); return }
  if (!args.includes('--print')) process.exit(0)
  const discovery = args.includes('--no-session-persistence')
  const at = flag => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : undefined }
  const session = at('--session-id') || at('--resume') || crypto.randomUUID()
  let live = null
  const result = (subtype, text) => out({ type: 'result', subtype, is_error: subtype !== 'success', result: text, session_id: session, total_cost_usd: 0, usage: { input_tokens: 0, output_tokens: 0 } })
  const turn = (name, count) => {
    const id = 'msg_' + crypto.randomUUID().replace(/-/g, '')
    out({ type: 'system', subtype: 'init', session_id: session, cwd: process.cwd(), tools: [], mcp_servers: [], model: 'claude-stand-in', claude_code_version: '2.1.0' })
    out({ type: 'stream_event', session_id: session, event: { type: 'message_start', message: { id } } })
    out({ type: 'stream_event', session_id: session, event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } })
    let i = 0, text = ''
    const step = () => {
      if (live?.id !== id) return
      if (i >= count) {
        out({ type: 'stream_event', session_id: session, event: { type: 'content_block_stop', index: 0 } })
        out({ type: 'assistant', session_id: session, message: { id, role: 'assistant', content: [{ type: 'text', text }] } })
        log({ event: 'end', turn: name })
        result('success', text)
        live = null
        return
      }
      const token = 'T' + name + 'x' + i + ' '
      text += token
      log({ event: 'token', turn: name, i })
      out({ type: 'stream_event', session_id: session, event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: token } } })
      i++
      live.timer = setTimeout(step, cfg.tokenMs)
    }
    live = { id, name, timer: setTimeout(step, cfg.tokenMs) }
  }
  lines(message => {
    if (message.type === 'control_request') {
      const subtype = message.request && message.request.subtype
      const answer = response => out({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id, response } })
      if (subtype === 'initialize') return setTimeout(() => answer({ commands: [{ name: 'review', description: 'Review the change' }], models: [{ value: 'default', displayName: 'Default', description: 'Default model' }] }), discovery ? cfg.discoveryMs : 0)
      if (subtype === 'interrupt') {
        const stopping = live
        log({ event: 'interrupt', turn: stopping?.name })
        answer({})
        if (stopping) { clearTimeout(stopping.timer); live = null; setTimeout(() => { log({ event: 'stopped', turn: stopping.name }); result('error_during_execution', '') }, cfg.claudeAbortMs) }
        return
      }
      return answer({})
    }
    if (message.type === 'user' && !live) { const text = JSON.stringify(message.message); log({ event: 'turn', turn: label(text) }); turn(label(text), /long/.test(text) ? cfg.longTokens : cfg.tokens) }
  })
}
if (agent === 'codex') codex(); else claude()
`

/** C# shim: <name>.exe runs node <name>.js with the same arguments, pumping stdio both ways. */
const SHIM = String.raw`
using System; using System.Diagnostics; using System.IO; using System.Text; using System.Threading;
class Shim {
  static string Quote(string arg) {
    if (arg.Length > 0 && arg.IndexOfAny(new[] { ' ', '\t', '\n', '\v', '"' }) < 0) return arg;
    var sb = new StringBuilder("\"");
    for (int i = 0; i < arg.Length; i++) {
      int slashes = 0;
      while (i < arg.Length && arg[i] == '\\') { slashes++; i++; }
      if (i == arg.Length) { sb.Append('\\', slashes * 2); break; }
      if (arg[i] == '"') { sb.Append('\\', slashes * 2 + 1); sb.Append('"'); } else { sb.Append('\\', slashes); sb.Append(arg[i]); }
    }
    return sb.Append('"').ToString();
  }
  static void Pump(Stream from, Stream to, bool closeTarget) {
    var buffer = new byte[65536]; int read;
    try { while ((read = from.Read(buffer, 0, buffer.Length)) > 0) { to.Write(buffer, 0, read); to.Flush(); } } catch { }
    if (closeTarget) try { to.Close(); } catch { }
  }
  static int Main(string[] args) {
    string self = Process.GetCurrentProcess().MainModule.FileName;
    string node = File.ReadAllText(Path.ChangeExtension(self, ".node")).Trim();
    var line = new StringBuilder(Quote(Path.ChangeExtension(self, ".js")));
    foreach (var arg in args) line.Append(' ').Append(Quote(arg));
    var info = new ProcessStartInfo(node, line.ToString()) { UseShellExecute = false, RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true, CreateNoWindow = true };
    var child = Process.Start(info);
    var output = new Thread(() => Pump(child.StandardOutput.BaseStream, Console.OpenStandardOutput(), false));
    var error = new Thread(() => Pump(child.StandardError.BaseStream, Console.OpenStandardError(), false));
    var input = new Thread(() => Pump(Console.OpenStandardInput(), child.StandardInput.BaseStream, true)) { IsBackground = true };
    output.Start(); error.Start(); input.Start();
    child.WaitForExit(); output.Join(); error.Join();
    return child.ExitCode;
  }
}
`

const CONFIG = { codexAccountMs: 2000, claudeAccountMs: 300, discoveryMs: 2000, sessionModelListMs: 300, tokenMs: 25, tokens: 60, longTokens: 400, codexAbortMs: 700, claudeAbortMs: 150 }

function standIns(root: string): { bin: string; log: () => Array<Record<string, unknown> & { event: string; at: number; agent: string; turn?: string; i?: number }> } {
  const bin = join(root, 'bin'); mkdirSync(bin, { recursive: true })
  writeFileSync(join(bin, 'lanek.json'), JSON.stringify(CONFIG))
  if (process.platform === 'win32') {
    const csc = ['Framework64', 'Framework'].map(dir => join(process.env.WINDIR ?? 'C:\\Windows', 'Microsoft.NET', dir, 'v4.0.30319', 'csc.exe')).find(path => existsSync(path))
    if (!csc) throw new Error('csc.exe (.NET Framework 4) is needed to build the stand-in shims')
    const source = join(root, 'shim.cs'); writeFileSync(source, SHIM)
    execFileSync(csc, ['/nologo', '/target:exe', `/out:${join(bin, 'codex.exe')}`, source], { stdio: 'pipe' })
    copyFileSync(join(bin, 'codex.exe'), join(bin, 'claude.exe'))
    for (const agent of ['codex', 'claude']) { writeFileSync(join(bin, `${agent}.js`), STAND_IN); writeFileSync(join(bin, `${agent}.node`), process.execPath) }
  } else {
    for (const agent of ['codex', 'claude']) { const file = join(bin, agent); writeFileSync(file, `#!/usr/bin/env node\n${STAND_IN}`); chmodSync(file, 0o755) }
  }
  const file = join(bin, 'lanek-log.jsonl')
  return { bin, log: () => existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : [] }
}

/** window.oxe.<group>.<fn>(...args), timed in the window. */
const timed = <T>(page: Page, path: string, ...args: unknown[]): Promise<{ ms: number; value: T }> => page.evaluate(async ([p, a]) => {
  const [group, fn] = (p as string).split('.')
  const api = (window as unknown as { oxe: Record<string, Record<string, (...x: unknown[]) => Promise<unknown>>> }).oxe
  const started = performance.now(); const value = await api[group][fn](...(a as unknown[]))
  return { ms: Math.round(performance.now() - started), value }
}, [path, args] as const) as Promise<{ ms: number; value: T }>
const oxe = async <T>(page: Page, path: string, ...args: unknown[]): Promise<T> => (await timed<T>(page, path, ...args)).value

type Frame = { at: number; stop: boolean; disabled: boolean | null; user: boolean; max: number; notice: boolean; failed: boolean }
/** Samples the window every animation frame: running (Stop shown), composer, the prompt on screen, the latest token. */
async function installSampler(page: Page): Promise<void> {
  await page.evaluate(() => {
    type K = { on: boolean; label: string; prompt: string; frames: unknown[]; t0: number; stopAt: number; long: { start: number; duration: number }[]; shift: number }
    const w = window as unknown as { __k: K }
    if (w.__k) return
    const k: K = w.__k = { on: false, label: '', prompt: '', frames: [], t0: 0, stopAt: 0, long: [], shift: 0 }
    window.addEventListener('keydown', event => { if (event.key === 'Enter' && (event.target as HTMLElement)?.dataset?.threadComposer === 'true') k.t0 = Date.now() }, true)
    window.addEventListener('pointerdown', event => { if ((event.target as HTMLElement)?.closest?.('.thread-stop')) k.stopAt = Date.now() }, true)
    try { new PerformanceObserver(list => { if (k.on) for (const entry of list.getEntries()) k.long.push({ start: performance.timeOrigin + entry.startTime, duration: entry.duration }) }).observe({ type: 'longtask' }) } catch { /* not supported */ }
    try { new PerformanceObserver(list => { if (k.on) for (const entry of list.getEntries() as unknown as { value: number; hadRecentInput: boolean }[]) if (!entry.hadRecentInput) k.shift += entry.value }).observe({ type: 'layout-shift' }) } catch { /* not supported */ }
    const frame = (): void => {
      if (k.on) {
        const composer = [...document.querySelectorAll<HTMLTextAreaElement>('textarea[data-thread-composer="true"]')].find(element => element.offsetParent !== null)
        const assistants = document.querySelectorAll('.thread-message-assistant')
        const text = assistants.length ? assistants[assistants.length - 1].textContent ?? '' : ''
        let max = -1
        for (const match of text.matchAll(new RegExp(`T${k.label}x(\\d+)`, 'g'))) max = Math.max(max, Number(match[1]))
        const body = document.body.textContent ?? ''
        k.frames.push({ at: Date.now(), stop: Boolean(document.querySelector('.thread-stop')), disabled: composer ? composer.disabled : null,
          user: [...document.querySelectorAll('.thread-message-user')].some(element => (element.textContent ?? '').includes(k.prompt)), max,
          notice: body.includes('is not available on this account'), failed: body.includes('not available for your account') || body.includes('does not exist or you do not have access') })
      }
      requestAnimationFrame(frame)
    }
    requestAnimationFrame(frame)
  })
}
const median = (values: number[]): number | null => { const sorted = values.filter(Number.isFinite).sort((a, b) => a - b); return sorted.length ? sorted[Math.floor((sorted.length - 1) / 2)] : null }
const p95 = (values: number[]): number | null => { const sorted = values.filter(Number.isFinite).sort((a, b) => a - b); return sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)] : null }

test('PERF-K: OxeChat turn with stand-in agents', async () => {
  test.setTimeout(420_000)
  const base = realProfile('perfk', { OXESPACE_LOCALE: 'en-US' })
  const agents = standIns(base.root)
  const pathKey = Object.keys(base.env).find(key => key.toUpperCase() === 'PATH') ?? 'PATH'
  const env: Record<string, string> = { ...base.env }
  for (const key of Object.keys(env)) if (key.toUpperCase() === 'PATH') delete env[key]
  env[pathKey] = `${agents.bin}${delimiter}${base.env[pathKey] ?? process.env.PATH ?? ''}`
  const profile = { ...base, env }
  const results: Record<string, unknown> = { platform: process.platform, config: CONFIG }
  let { app, page } = await launchReal(profile)
  const quiet = () => app.evaluate(({ dialog }) => { dialog.showMessageBox = (() => new Promise(() => undefined)) as typeof dialog.showMessageBox })
  try {
    await quiet()
    const root = profile.repo
    const { projectId } = await oxe<{ projectId: string }>(page, 'thread.addProject', root)
    await oxe(page, 'thread.setNewConversationAccess', 'read-only')
    await page.locator('button[data-app-mode="thread"]').first().click()
    await installSampler(page)

    /** One turn typed in the composer, sampled from Enter until it ended; `stop` presses Stop once text is streaming. */
    const turn = async (id: string, agent: string, name: string, options: { long?: boolean; stop?: boolean } = {}) => {
      const prompt = `turn-${name} ${options.long ? 'long ' : ''}answer`
      await page.evaluate(([label, text]) => { const k = (window as unknown as { __k: { on: boolean; label: string; prompt: string; frames: unknown[]; long: unknown[]; shift: number; t0: number; stopAt: number } }).__k; Object.assign(k, { on: true, label, prompt: text, frames: [], long: [], shift: 0, t0: 0, stopAt: 0 }) }, [name, prompt])
      const composer = page.locator('textarea[data-thread-composer="true"]:visible').first()
      await expect(composer).toBeEnabled({ timeout: 30_000 })
      await composer.fill(prompt)
      await composer.press('Enter')
      const ended = (): boolean => agents.log().some(entry => entry.agent === agent && entry.turn === name && ['end', 'failed', 'stopped'].includes(entry.event))
      if (options.stop) {
        await expect.poll(() => agents.log().filter(entry => entry.agent === agent && entry.turn === name && entry.event === 'token').length, { timeout: 60_000 }).toBeGreaterThan(8)
        await page.waitForFunction(() => (window as unknown as { __k: { frames: Array<{ max: number }> } }).__k.frames.some(frame => frame.max >= 3), undefined, { timeout: 30_000 })
        await page.locator('.thread-stop').first().click()
      }
      await expect.poll(ended, { timeout: 90_000, message: `${agent} turn ${name} ended` }).toBe(true)
      await page.waitForFunction(() => { const frames = (window as unknown as { __k: { frames: Array<{ stop: boolean }> } }).__k.frames; return frames.length > 30 && !frames.slice(-20).some(frame => frame.stop) }, undefined, { timeout: 30_000 }).catch(() => undefined)
      await page.waitForTimeout(400)
      const k = await page.evaluate(() => { const value = (window as unknown as { __k: { on: boolean; frames: Frame[]; t0: number; stopAt: number; long: { start: number; duration: number }[]; shift: number } }).__k; value.on = false; return { frames: value.frames, t0: value.t0, stopAt: value.stopAt, long: value.long, shift: value.shift } })
      const log = agents.log().filter(entry => entry.agent === agent && entry.turn === name)
      const tokens = new Map(log.filter(entry => entry.event === 'token').map(entry => [Number(entry.i), entry.at] as const))
      const end = log.find(entry => entry.event === 'end')?.at, interrupt = log.find(entry => entry.event === 'interrupt')?.at
      const frames = k.frames as Frame[], after = (at: number) => frames.filter(frame => frame.at >= at)
      // Each token's paint: the first frame showing it (or a later one), minus when the stand-in wrote it.
      const paintLatency: number[] = []
      for (const [index, at] of tokens) { const seen = frames.find(frame => frame.max >= index); if (seen) paintLatency.push(seen.at - at) }
      const updates: number[] = []
      frames.forEach((frame, index) => { if (index && frame.max > frames[index - 1].max) updates.push(frame.at) })
      const steps = updates.slice(1).map((at, index) => at - updates[index])
      const firstText = frames.find(frame => frame.max >= 0)?.at
      const userShown = frames.find(frame => frame.user)?.at
      const composerBack = k.t0 ? frames.find((frame, index) => frame.at >= k.t0 && frame.disabled === false && frames.slice(0, index).some(earlier => earlier.at >= k.t0)) : undefined
      const statusClear = end ? after(end).find(frame => !frame.stop)?.at : undefined
      const stopped = k.stopAt ? after(k.stopAt).find(frame => !frame.stop)?.at : undefined
      const metrics = {
        agent, turn: name, outcome: log.some(entry => entry.event === 'failed') ? 'failed' : log.some(entry => entry.event === 'stopped') ? 'stopped' : end ? 'completed' : 'unknown',
        model: log.find(entry => entry.event === 'turn')?.model,
        userShownMs: userShown && k.t0 ? userShown - k.t0 : null,
        composerBackMs: composerBack && k.t0 ? composerBack.at - k.t0 : null,
        firstTextMs: firstText && k.t0 ? firstText - k.t0 : null,
        paintLatencyP50: median(paintLatency), paintLatencyP95: p95(paintLatency),
        updateStepP50: median(steps), updateStepP95: p95(steps), updatesPerSecond: updates.length > 1 ? Math.round(1000 * (updates.length - 1) / (updates.at(-1)! - updates[0])) : null,
        statusClearMs: statusClear && end ? statusClear - end : null,
        stopMs: stopped && k.stopAt ? stopped - k.stopAt : null, stopToAgentMs: interrupt && k.stopAt ? interrupt - k.stopAt : null,
        longTasks: k.long.length, longTaskMs: Math.round(k.long.reduce((sum, task) => sum + task.duration, 0)), layoutShift: Math.round(k.shift * 1000) / 1000,
        fallbackNotice: frames.some(frame => frame.notice), failureShown: frames.some(frame => frame.failed)
      }
      console.log('PERF-K', JSON.stringify(metrics))
      return metrics
    }
    /** What a new conversation reads (models, commands, account), each timed as the window asks for it. */
    const catalogs = async (agent: 'codex' | 'claude') => {
      const created = await timed<{ thread: { id: string } }>(page, 'thread.create', { projectId, rootPath: root, provider: agent })
      const id = created.value.thread.id
      const [models, commands, account] = await Promise.all([timed(page, 'thread.models', id), timed(page, 'thread.commands', id), timed(page, 'agentAccount.read', { provider: agent, workspaceId: `thread:${projectId}`, threadId: id })])
      return { id, createMs: created.ms, modelsMs: models.ms, commandsMs: commands.ms, accountMs: account.ms }
    }
    const open = async (id: string) => {
      await page.evaluate(threadId => window.dispatchEvent(new CustomEvent('oxe:open-thread', { detail: { threadId } })), id)
      await expect(page.locator('textarea[data-thread-composer="true"]:visible').first()).toBeVisible({ timeout: 30_000 })
    }

    for (const agent of ['codex', 'claude'] as const) {
      const cold = await catalogs(agent)
      results[`${agent}.catalogs.cold`] = cold
      console.log('PERF-K', JSON.stringify({ agent, catalogs: 'cold', ...cold }))
      await open(cold.id)
      const turns = [await turn(cold.id, agent, `${agent[0]}1`)]
      // The person's workaround on 1.6.2 (OXE-519): pick a model the account has. Only when the first turn failed.
      if (turns[0].outcome === 'failed') {
        const snapshot = await oxe<{ thread: { configurationRevision?: number } }>(page, 'thread.read', cold.id)
        await oxe(page, 'thread.configure', cold.id, { model: 'gpt-6-luna' }, snapshot.thread.configurationRevision ?? 0)
        turns.push(await turn(cold.id, agent, `${agent[0]}1b`))
      }
      turns.push(await turn(cold.id, agent, `${agent[0]}2`), await turn(cold.id, agent, `${agent[0]}3`))
      turns.push(await turn(cold.id, agent, `${agent[0]}4`, { long: true, stop: true }))
      // thread.send itself, timed in the window (the composer adds its own refresh).
      const sent = await timed(page, 'thread.send', cold.id, `turn-${agent[0]}5 answer`)
      await expect.poll(() => agents.log().some(entry => entry.agent === agent && entry.turn === `${agent[0]}5` && entry.event === 'end'), { timeout: 60_000 }).toBe(true)
      await page.waitForTimeout(600)
      results[`${agent}.turns`] = turns
      results[`${agent}.sendIpcMs`] = sent.ms
      console.log('PERF-K', JSON.stringify({ agent, sendIpcMs: sent.ms }))
    }

    // A new conversation after the app reopened, once the idle warm-up had its moment (OXE-517). The window reopens on
    // the view it remembered, and launchReal waits for OxeCode's "New workspace": leave OxeChat first.
    await page.locator('button[data-app-mode="code"]').first().click()
    await page.waitForTimeout(2_000)
    await quitReal(app)
    ;({ app, page } = await launchReal(profile))
    await quiet()
    await page.locator('button[data-app-mode="thread"]').first().click()
    await page.waitForTimeout(12_000)
    const button = page.getByRole('button', { name: /^New conversation in / }).first()
    await expect(button).toBeVisible({ timeout: 30_000 })
    const handle = await button.elementHandle()
    results.newConversationInteractiveMs = await page.evaluate(element => new Promise<number>(resolve => {
      const started = performance.now()
      ;(element as HTMLElement).click()
      const check = (): void => {
        const area = document.querySelector<HTMLTextAreaElement>('[data-testid="new-conversation"] textarea')
        if (area && !area.disabled && area.offsetParent !== null) resolve(Math.round(performance.now() - started)); else requestAnimationFrame(check)
      }
      requestAnimationFrame(check)
    }), handle)
    for (const agent of ['codex', 'claude'] as const) {
      const warm = await catalogs(agent)
      results[`${agent}.catalogs.afterRestart`] = warm
      console.log('PERF-K', JSON.stringify({ agent, catalogs: 'after-restart', ...warm }))
    }
    console.log('PERF-K', JSON.stringify({ newConversationInteractiveMs: results.newConversationInteractiveMs }))
  } finally {
    mkdirSync(join(process.cwd(), 'test-results'), { recursive: true })
    writeFileSync(join(process.cwd(), 'test-results', `perf-k-${process.platform}.json`), JSON.stringify({ ...results, standIn: agents.log().filter(entry => entry.event !== 'token') }, null, 2))
    await quitReal(app)
  }

  // The lane's targets, checked softly: the numbers above are the result either way.
  type Turn = { outcome: string; composerBackMs: number | null; paintLatencyP50: number | null; statusClearMs: number | null; stopMs: number | null }
  for (const agent of ['codex', 'claude']) {
    const turns = (results[`${agent}.turns`] ?? []) as Turn[]
    expect.soft(turns[0]?.outcome, `${agent}: the first turn of a fresh profile completes`).toBe('completed')
    const warm = turns.filter(value => value.outcome === 'completed').slice(1)
    expect.soft(median(warm.map(value => value.composerBackMs ?? NaN)) ?? Infinity, `${agent}: composer back after send`).toBeLessThanOrEqual(150)
    expect.soft(Number(results[`${agent}.sendIpcMs`]), `${agent}: thread.send answers`).toBeLessThanOrEqual(100)
    expect.soft(median(warm.map(value => value.paintLatencyP50 ?? NaN)) ?? Infinity, `${agent}: token to paint`).toBeLessThanOrEqual(50)
    expect.soft(median(warm.map(value => value.statusClearMs ?? NaN)) ?? Infinity, `${agent}: running clears after the end event`).toBeLessThanOrEqual(300)
    expect.soft(turns.find(value => value.stopMs !== null)?.stopMs ?? Infinity, `${agent}: stop`).toBeLessThanOrEqual(300)
    const afterRestart = results[`${agent}.catalogs.afterRestart`] as { modelsMs: number; commandsMs: number; accountMs: number } | undefined
    expect.soft(Math.max(afterRestart?.modelsMs ?? Infinity, afterRestart?.commandsMs ?? Infinity, afterRestart?.accountMs ?? Infinity), `${agent}: new conversation catalogs`).toBeLessThanOrEqual(300)
  }
  expect.soft(Number(results.newConversationInteractiveMs), 'new conversation composer').toBeLessThanOrEqual(300)
})
