/**
 * PERF-163 probes on the built app (manual-ops.yml operation=acceptance, spec_ref and product_ref perf-probe/1.6.3).
 * Report only: nothing fails on a number. The probes are in e2e/perf/probe-163.ts.
 */
import { registerProbe163 } from '../perf/probe-163'

registerProbe163()
