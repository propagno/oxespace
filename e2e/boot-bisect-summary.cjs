// OXE-505 boot bisect (diagnostic only): reads the [BOOT] lines of one or more results files (one per runner) and prints,
// per ref, the median over rounds (a round = the mean of that visit's measured launches; the worst round of each ref by
// `interactive` dropped, as the gate does) and Δ vs the first ref with a bootstrap CI95 of the difference of medians.
// Usage: node boot-bisect-summary.cjs results-1.txt [results-2.txt …]   (several files: one table each, then pooled)
const fs = require('fs')
const KEYS = ['interactive', 'appReady', 'ipcHandlers', 'wcStart', 'wcDur', 'readyToShow', 'rStart', 'rDomInteractive', 'firstPaint', 'rMark', 'ipcLag']

function parse(file, tag) {
  const visits = new Map() // ref -> Map(round -> [{k: v}])
  const order = []
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const m = /\[BOOT\] ref=(\S+) round=(\d+) launch=\d+ (.*)$/.exec(line)
    if (!m || /failed/.test(m[3])) continue
    const [, ref, round, rest] = m
    const values = Object.fromEntries(rest.trim().split(/\s+/).map(kv => kv.split('=')).map(([k, v]) => [k, Number(v)]))
    if (!visits.has(ref)) { visits.set(ref, new Map()); order.push(ref) }
    const rounds = visits.get(ref)
    const key = `${tag}:${round}`
    if (!rounds.has(key)) rounds.set(key, [])
    rounds.get(key).push(values)
  }
  return { visits, order }
}

const median = xs => { const s = [...xs].sort((a, b) => a - b); const n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : NaN }
let seed = 42
const rand = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 }
const resample = xs => xs.map(() => xs[Math.floor(rand() * xs.length)])
const ci = (f, n = 4000) => { const out = []; for (let i = 0; i < n; i++) out.push(f()); out.sort((a, b) => a - b); return [out[Math.floor(n * 0.025)], out[Math.floor(n * 0.975)]] }
const r1 = x => (Math.round(x * 10) / 10).toFixed(1)
const sign = x => (x >= 0 ? '+' : '') + r1(x)

function rows(visits, ref) {
  const perRound = [...visits.get(ref).values()].map(launches => Object.fromEntries(KEYS.map(k => [k, launches.reduce((s, v) => s + v[k], 0) / launches.length])))
  if (perRound.length > 2) {
    let worst = 0
    perRound.forEach((row, i) => { if (row.interactive > perRound[worst].interactive) worst = i })
    perRound.splice(worst, 1)
  }
  return perRound
}

function table(title, visits, order) {
  const base = order[0]
  const baseRows = rows(visits, base)
  console.log(`\n## ${title}\n`)
  console.log(`Δ vs \`${base}\`, bootstrap CI95 of the difference of medians; n = rounds kept (worst dropped).\n`)
  console.log('| ref | n | interactive | Δ interactive [CI95] | ' + KEYS.slice(1).map(k => `Δ ${k}`).join(' | ') + ' |')
  console.log('|---|---|---|---|' + KEYS.slice(1).map(() => '---').join('|') + '|')
  for (const ref of order) {
    const xs = rows(visits, ref)
    const cells = KEYS.map(k => {
      const a = xs.map(r => r[k]).filter(Number.isFinite), b = baseRows.map(r => r[k]).filter(Number.isFinite)
      if (!a.length || !b.length) return 'n/a'
      const d = median(a) - median(b)
      if (k !== 'interactive') return sign(d)
      const [lo, hi] = ci(() => median(resample(a)) - median(resample(b)))
      return `${sign(d)} [${sign(lo)}, ${sign(hi)}]`
    })
    console.log(`| ${ref} | ${xs.length} | ${r1(median(xs.map(r => r.interactive)))} | ${cells.join(' | ')} |`)
  }
  console.log('\nAbsolute medians (ms since main process start):\n')
  console.log('| ref | ' + KEYS.join(' | ') + ' |')
  console.log('|---|' + KEYS.map(() => '---').join('|') + '|')
  for (const ref of order) {
    const xs = rows(visits, ref)
    console.log(`| ${ref} | ${KEYS.map(k => r1(median(xs.map(r => r[k]).filter(Number.isFinite)))).join(' | ')} |`)
  }
}

const files = process.argv.slice(2)
const pooled = new Map(), pooledOrder = []
files.forEach((file, i) => {
  const { visits, order } = parse(file, `f${i}`)
  table(`${file}`, visits, order)
  for (const ref of order) {
    if (!pooled.has(ref)) { pooled.set(ref, new Map()); pooledOrder.push(ref) }
    for (const [round, launches] of visits.get(ref)) pooled.get(ref).set(round, launches)
  }
})
if (files.length > 1) table('Pooled over the files', pooled, pooledOrder)
