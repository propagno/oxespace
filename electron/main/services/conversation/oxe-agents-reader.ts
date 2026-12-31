import { setImmediate as yieldLoop } from 'node:timers/promises'
import type { OxeAgentsService, OxePersonalAgentRecord } from './oxe-agents.service'

/** One scan per burst. Keep the existing stamp cache and all containment checks.
 * The slice budget is cooperative. A single agent can take longer than 4 ms. */
export function catalogReader(agents: OxeAgentsService) {
  let pending: Promise<OxePersonalAgentRecord[]> | undefined
  async function read() {
    await yieldLoop()
    for (let attempt = 0; attempt < 3; attempt++) {
      const scan = agents.catalogSteps()
      let deadline = performance.now() + 4
      for (;;) {
        const step = scan.next()
        if (step.done) return step.value
        if (performance.now() < deadline) continue
        // Only compare across yields. Scanning can itself evict invalid entries.
        const before = agents.catalogGeneration
        await yieldLoop()
        if (agents.catalogGeneration !== before) break
        deadline = performance.now() + 4
      }
    }
    throw new Error('Agent catalog changed during scan. Retry.')
  }
  return () => pending ??= read().finally(() => { pending = undefined })
}
