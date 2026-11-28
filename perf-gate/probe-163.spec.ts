/**
 * PERF-163 probes in the release gate (.github/workflows/manual-ops.yml operation=perf-gate): copied into each measured
 * ref's e2e/ as e2e/perf-gate-probe.spec.ts, next to e2e/perf/probe-163.ts; never run from here. The probes, what they
 * measure and their output lines are described in e2e/perf/probe-163.ts.
 */
import { registerProbe163 } from './perf/probe-163'

registerProbe163()
