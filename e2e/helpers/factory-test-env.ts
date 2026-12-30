// Native IPC and SQLite, with Git restricted to the local fixtures. Live sessions use their own environment.
export const factoryTestEnv = {
  OXESPACE_E2E_MOCK_NATIVE: '0',
  OXESPACE_DISABLE_AUTO_UPDATE: '1',
  GIT_ALLOW_PROTOCOL: 'file',
  GIT_TERMINAL_PROMPT: '0'
}
