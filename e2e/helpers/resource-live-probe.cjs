// One isolated batch per application. Record durations only, without message or account data.
// Shared with the packaged launch. Playwright serializes the function itself,
// so it needs to resolve its own builtins and have no module-scoped state.
function installResourceProbe() {
  const { channel } = process.getBuiltinModule('node:diagnostics_channel')
  const { monitorEventLoopDelay } = process.getBuiltinModule('node:perf_hooks')
  const delay = monitorEventLoopDelay({ resolution: 20 })
  const providers = []
  const monitorMs = []
  const launches = []
  let cpu
  channel('oxespace.chat.launch').subscribe(({ id, sequence, stage, elapsedMs }) => {
    if (cpu && launches.length < 128) launches.push({ id, sequence, stage, elapsedMs })
  })
  channel('oxespace.chat.provider').subscribe(({ id, localMs, firstDeltaMs }) => {
    if (providers.length < 8) providers.push({ id, localMs, firstDeltaMs })
  })
  channel('oxespace.chat.native').subscribe(({ operation, route, elapsedMs }) => {
    if (operation === 'resources' && route === 'monitor' && monitorMs.length < 128) monitorMs.push(elapsedMs)
  })
  globalThis.resourceProbe = {
    start() {
      providers.length = monitorMs.length = launches.length = 0
      cpu = process.cpuUsage()
      delay.reset()
      delay.enable()
    },
    finish() {
      delay.disable()
      const used = process.cpuUsage(cpu)
      cpu = undefined
      return { providers, launches, mainCpuMs: (used.user + used.system) / 1000,
        monitorMs, mainMaxDelayMs: delay.count ? delay.max / 1e6 : null }
    }
  }
}

module.exports = { installResourceProbe }
