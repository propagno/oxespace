// Reversible per installation. Read at startup so shortcuts and routes agree.
export const agentModeEnabled = (() => {
  try { return localStorage.getItem('oxe.agent-mode') !== 'off' } catch { return true }
})()
