// OXE-331: a workspace made from the first run's wizard keeps the first run on screen (Step 2) instead of ejecting to
// OxeCode. Most specs create a workspace only to get to OxeCode, so after a wizard launch the harness leaves the first
// run through its footer "OxeCode", the way a person would. Specs about the first run opt out with
// OXESPACE_E2E_FIRST_RUN=stay (launchApp's `firstRun: 'stay'`). Harness only: nothing in the product changes.
//
// The page script lives here so both launch paths run the same one (OXE-506): e2e/electron-main.cjs for the built app
// over out/, and e2e/helpers/perf-launch.ts for a packaged executable, which never loads electron-main.cjs.
const leaveFirstRunScript = `(() => {
  if (window.__oxeE2eLeaveFirstRun) return
  window.__oxeE2eLeaveFirstRun = true
  // Nothing watches the page until a wizard launch: the observer and the timer exist only while one is pending, and
  // stop on the click or after 30 s, so the harness costs nothing in a spec that never launches the wizard.
  let observer = null
  let timer = null
  let deadline = 0
  const stop = () => {
    if (observer) observer.disconnect()
    if (timer) clearInterval(timer)
    observer = null
    timer = null
  }
  const tick = () => {
    if (Date.now() > deadline) return stop()
    if (document.querySelector('[data-testid="wizard-launch-btn"]')) return
    const firstRun = document.querySelector('[data-testid="first-run"]')
    if (!firstRun) return
    const button = [...firstRun.querySelectorAll('button')].find((node) => /^OxeCode\\b/.test((node.getAttribute('aria-label') || node.textContent || '').trim()))
    if (!button) return
    stop()
    button.click()
  }
  document.addEventListener('click', (event) => {
    const target = event.target
    if (!(target && target.closest && target.closest('[data-testid="wizard-launch-btn"]'))) return
    // openDemoWorkspace and openRepo leave with a click the spec waits for: a second, automatic one races it (OXE-390).
    if (window.__oxeE2eHelperLeaves) return
    deadline = Date.now() + 30000
    if (!observer) {
      observer = new MutationObserver(tick)
      observer.observe(document.documentElement, { childList: true, subtree: true })
    }
    if (!timer) timer = setInterval(tick, 250)
  }, true)
})()`

/** The harness leaves the first run unless the launch environment asks it to stay. */
function leavesFirstRun(env) {
  return (env || {}).OXESPACE_E2E_FIRST_RUN !== 'stay'
}

module.exports = { leaveFirstRunScript, leavesFirstRun }
