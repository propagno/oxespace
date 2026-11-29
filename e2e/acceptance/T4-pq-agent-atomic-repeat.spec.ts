// PROOF ONLY (Lane T, OXE-557, CR-T1): races the PQ-07 stand-in agent's answers.json writes against the frozen specs'
// own reader, round after round, with the stub taken verbatim from e2e/polish/pq-07-16.spec.ts. A control round runs the
// pre-CR stub (a plain writeFileSync) and only reports how often the reader saw a half-written file. Removed before merge.
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'

const ROUNDS = 25
const CALLS = 250

function stubFromFrozenSpec(): string {
  const src = readFileSync(join(process.cwd(), 'e2e', 'polish', 'pq-07-16.spec.ts'), 'utf8')
  const start = src.indexOf('const PQ_AGENT = String.raw`')
  expect(start, 'the frozen spec holds the stub').toBeGreaterThan(0)
  const body = src.slice(start + 'const PQ_AGENT = String.raw`'.length)
  return body.slice(0, body.indexOf('`'))
}

/** The pre-CR stub: the same script with the plain, non-atomic write. */
function preCrStub(stub: string): string {
  return stub.replace('save(JSON.stringify(results))', 'fs.writeFileSync(out, JSON.stringify(results))')
}

let server: Server
let port = 0
test.beforeAll(async () => {
  // A quick stand-in for the internal MCP: every call answers at once with a 300-byte text.
  server = createServer((req, res) => { req.resume(); req.on('end', () => { res.end('x'.repeat(300)) }) })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  port = (server.address() as AddressInfo).port
})
test.afterAll(async () => { await new Promise<void>(resolve => server.close(() => resolve())) })

/** Runs the stub once while reading answers.json as the frozen specs do, as often as the event loop allows. */
async function race(stub: string): Promise<{ reads: number; halfWritten: number; final: number; code: number | null }> {
  const root = mkdtempSync(join(tmpdir(), 'oxe-pq-atomic-'))
  const script = join(root, 'agent.js'), plan = join(root, 'plan.json'), out = join(root, 'answers.json')
  writeFileSync(script, stub)
  writeFileSync(plan, JSON.stringify([{ tool: 'oxequery_query', args: {}, times: CALLS }]))
  const child = spawn(process.execPath, [script, out, plan], { stdio: 'ignore', env: { ...process.env, OXESPACE_MCP_PORT: String(port), OXESPACE_MCP_TOKEN: 't' } })
  let done = false
  const exited = new Promise<number | null>(resolve => child.once('exit', code => { done = true; resolve(code) }))
  let reads = 0, halfWritten = 0
  // The frozen specs' reader, verbatim: (pqExists(out) ? JSON.parse(pqReadOut(out, 'utf8')) as string[] : []).
  const answers = () => (existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) as string[] : [])
  while (!done) {
    try { answers(); reads++ } catch { halfWritten++ }
    await new Promise(resolve => setImmediate(resolve))
  }
  const code = await exited
  return { reads, halfWritten, final: answers().length, code }
}

test('control: the pre-CR stub, reported only', async () => {
  let halfWritten = 0, reads = 0
  for (let round = 0; round < 5; round++) { const r = await race(preCrStub(stubFromFrozenSpec())); halfWritten += r.halfWritten; reads += r.reads }
  console.log(`[pq-atomic] ${process.platform} control (plain writeFileSync): ${halfWritten} half-written reads in ${reads + halfWritten}`)
})

for (let round = 1; round <= ROUNDS; round++) {
  test(`round ${round} · the CR-T1 stub never lets the reader see a half-written answers.json`, async () => {
    const r = await race(stubFromFrozenSpec())
    console.log(`[pq-atomic] ${process.platform} round ${round}: ${JSON.stringify(r)}`)
    expect(r.code, 'the stub ended cleanly (a rename it could not make would throw)').toBe(0)
    expect(r.halfWritten, 'reads that saw a half-written file').toBe(0)
    expect(r.final).toBe(CALLS)
    expect(r.reads).toBeGreaterThan(0)
  })
}
