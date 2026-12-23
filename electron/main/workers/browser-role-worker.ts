import { chromium, type ConnectOverCDPTransport, type Page } from 'playwright-core'

// Only this bundled driver can produce CDP requests. Neither the renderer nor MCP
// receives a port, a Page, a script parameter, or any of the raw protocol traffic.
const port = process.parentPort
const transport: ConnectOverCDPTransport = {
  send: (message) => port.postMessage({ command: message }),
  close: () => process.exit(0)
}
let pagePromise: Promise<Page> | undefined
async function connect() {
  const browser = await chromium.connectOverCDP(transport, { noDefaults: true, timeout: 6000 })
  const pages = browser.contexts().flatMap((context) => context.pages())
  if (pages.length !== 1) throw Error('Unexpected target count')
  return pages[0]
}

type Query = { by?: 'role'|'label'|'text'; role: Parameters<Page['getByRole']>[0]; name: string; condition: 'visible' | 'hidden' | 'enabled' }
async function probe(query: Query) {
  const page = await (pagePromise ??= connect())
  const until = performance.now() + 4000
  do {
    const root = new URL(page.url()).origin
    const frames = page.frames()
    if (frames.length > 32) return { reason: 'scan_limit' }
    let matches = 0
    let enabled = false
    for (const frame of frames) {
      if (frame !== page.mainFrame() && (!frame.url().startsWith('http') || new URL(frame.url()).origin !== root))
        continue
      const locator = query.by === 'label' ? frame.getByLabel(query.name, {exact:true})
        : query.by === 'text' ? frame.getByText(query.name,{exact:true})
        : frame.getByRole(query.role, { name: query.name, exact: true })
      const items = locator.filter({ visible: true })
      const count = await items.count()
      if (!count) continue
      matches += count
      if (matches > 1) return { reason: 'ambiguous_target' }
      const safe = await items.evaluate(
        (el) => {
          for (let n: Element | null = el; n; n = n.parentElement || (n.getRootNode() as ShadowRoot).host) {
            if (
              n.matches(
                'input[type=password],[autocomplete*="password"],[autocomplete="one-time-code"],[autocomplete^="cc-"],[data-private],[data-sensitive]'
              )
            )
              return false
          }
          return true
        },
        undefined,
        { timeout: 500 }
      )
      if (!safe) return { reason: 'not_actionable' }
      enabled = await items.isEnabled({ timeout: 500 })
    }
    if (query.condition === 'hidden' ? !matches : matches === 1 && (query.condition !== 'enabled' || enabled)) {
      return { matched: true }
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
  } while (performance.now() < until)
  return { matched: false }
}
port.on('message', ({ data }) => {
  if (data.event) transport.onmessage?.(data.event)
  else if (data.query)
    void probe(data.query).then(
      (result) => port.postMessage({ id: data.id, result }),
      () => port.postMessage({ id: data.id, result: { reason: 'driver_unavailable' } })
    )
})
