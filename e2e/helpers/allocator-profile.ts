import type { ElectronApplication, Page } from '@playwright/test'

const counters = new Set([
  'malloc', 'malloc/allocated_objects', 'malloc/metadata_fragmentation_caches', 'malloc/partitions',
  'malloc/partitions/allocator', 'malloc/partitions/original', 'malloc/win_heap', 'shared_memory', 'sqlite',
  'site_storage', 'leveldatabase', 'gpu', 'cc', 'v8', 'v8/utility/heap', 'v8/utility/malloc', 'v8/utility/global_handles'
])

// Take a short, explicitly triggered Chromium allocator dump. Keep aggregate
// counters only. Parent and child allocators can overlap, never add them up.
export async function sampleAllocators(app: ElectronApplication, page: Page) {
  const main = await app.evaluate(() => {
    const v8 = process.getBuiltinModule('node:v8')
    const usage = process.memoryUsage()
    const heap = v8.getHeapStatistics()
    return { pid: process.pid, buffers: usage.arrayBuffers, external: usage.external,
      physical: heap.total_physical_size, malloced: heap.malloced_memory,
      contexts: heap.number_of_native_contexts, handles: process.getActiveResourcesInfo().length,
      ...v8.getHeapCodeStatistics() }
  })
  const session = await page.context().newCDPSession(page)
  const bytes: Record<string, number> = {}
  session.on('Tracing.dataCollected', ({ value }) => {
    // CDP types represent arbitrary trace payloads as a string map.
    for (const item of value) {
      const event = item as unknown as { pid: number; args?: { dumps?: { allocators?: Record<string, unknown> } } }
      if (event.pid !== main.pid || !event.args?.dumps?.allocators) continue
      for (const [name, data] of Object.entries(event.args.dumps.allocators)) {
        if (!counters.has(name)) continue
        const { attrs } = data as { attrs?: { size?: { units?: string; value?: string } } }
        if (attrs?.size?.units === 'bytes' && attrs.size.value) bytes[name] = parseInt(attrs.size.value, 16)
      }
    }
  })
  try {
    await session.send('Tracing.start', {
      categories: '-*,disabled-by-default-memory-infra', transferMode: 'ReportEvents'
    })
    const dump = await session.send('Tracing.requestMemoryDump', { levelOfDetail: 'detailed' })
    const done = new Promise<boolean>(resolve => session.once('Tracing.tracingComplete', e => resolve(e.dataLossOccurred)))
    await session.send('Tracing.end')
    if (await done || !dump.success || !Object.keys(bytes).length) throw Error('Missing main process allocator dump')
    const { pid: _pid, ...runtime } = main
    return { main: runtime, bytes }
  } finally { await session.detach() }
}
