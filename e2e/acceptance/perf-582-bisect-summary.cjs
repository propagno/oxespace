// OXE-582 bisect, one runner: reads the interleaved [BISECT] lines (bisect-results.txt) and prints, per ref and metric,
// the median and a bootstrap CI95 of the median, then each ref's Δ against `good` and `bad` (bootstrap CI95 of the
// difference of medians). Diagnostic only.
const fs = require('fs')
const file = process.argv[2]
const lines = fs.readFileSync(file, 'utf8').split('\n')
const data = {}
for (const line of lines) {
  const m = /^\[(\w+) r(\d+)\]\s+(.+?) values=(\[[^\]]*\])/.exec(line)
  if (!m) continue
  const [, ref, , metric, values] = m
  for (const v of JSON.parse(values)) ((data[metric] ??= {})[ref] ??= []).push(v)
}
const median = xs => { const s = [...xs].sort((a, b) => a - b); const n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : NaN }
let seed = 42
const rand = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 }
const resample = xs => xs.map(() => xs[Math.floor(rand() * xs.length)])
const ci = (f, n = 4000) => { const out = []; for (let i = 0; i < n; i++) out.push(f()); out.sort((a, b) => a - b); return [out[Math.floor(n * 0.025)], out[Math.floor(n * 0.975)]] }
const r1 = x => Math.round(x * 10) / 10
for (const [metric, refs] of Object.entries(data)) {
  console.log(`\n## ${metric}`)
  console.log('| ref | n | median | CI95 | Δ vs good [CI95] | Δ vs bad [CI95] |')
  console.log('|---|---|---|---|---|---|')
  for (const [ref, xs] of Object.entries(refs)) {
    const [lo, hi] = ci(() => median(resample(xs)))
    const delta = other => {
      const ys = refs[other]
      if (!ys || other === ref) return '—'
      const d = median(xs) - median(ys)
      const [a, b] = ci(() => median(resample(xs)) - median(resample(ys)))
      return `${d >= 0 ? '+' : ''}${r1(d)} [${r1(a)}, ${r1(b)}]`
    }
    console.log(`| ${ref} | ${xs.length} | ${r1(median(xs))} | [${r1(lo)}, ${r1(hi)}] | ${delta('good')} | ${delta('bad')} |`)
  }
}
