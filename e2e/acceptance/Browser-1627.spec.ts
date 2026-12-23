// Manual acceptance only. Keep the product specs and their budgets unchanged.
import '../browser-visibility-stress.spec'
import '../browser-preview-performance.spec'

process.env.OXE_BROWSER_STRESS = '1'
process.env.OXE_BROWSER_STRESS_CYCLES = '250'
process.env.OXE_BROWSER_CYCLES = '30'
process.env.OXE_BROWSER_HEAP_METRICS = '1'
