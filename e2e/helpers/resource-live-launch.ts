import { _electron as electron } from '@playwright/test'
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import type { ResourceLoad } from './resource-idle-window'
import { launchApp } from './launch'
import { withoutLiveApp } from './live-app-env'
import { preparePerfProfile } from './perf-profile'

const { installResourceProbe } = createRequire(import.meta.url)('./resource-live-probe.cjs') as {
  installResourceProbe: () => void
}

/** Only the explicitly selected provider set in a disposable worktree profile may use the local account. */
export async function launchResourceApp(provider: ResourceLoad) {
  if (process.env.OXE_RESOURCE_LOAD !== provider) throw Error('Select the authorized live providers')
  const env = { OXE_RESOURCE_LOAD: provider, OXESPACE_E2E_MOCK_NATIVE: '0', OXESPACE_DISABLE_AUTO_UPDATE: '1' }
  const executable = process.env.OXESPACE_PACKAGED_EXECUTABLE
  if (!executable) {
    const result = await launchApp({ liveAccount: true, realClock: true, env })
    return { ...result, profile: join(result.root, 'user-data') }
  }

  const executablePath = realpathSync.native(executable)
  const version = process.env.OXESPACE_PACKAGED_VERSION
  if (!version || !executablePath.startsWith(realpathSync.native('dist') + sep)) {
    throw Error('Use a versioned inspection copy under this worktree’s dist')
  }
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'oxe-resource-live-')))
  const workspaceRoot = join(root, 'demo-repo')
  mkdirSync(workspaceRoot)
  const database = join(root, 'oxespace.sqlite3')
  const profile = preparePerfProfile(database)
  const app = await electron.launch({
    executablePath, args: ['--user-data-dir=' + profile],
    env: {
      ...withoutLiveApp(process.env), ...env, OXESPACE_DISABLE_SINGLE_INSTANCE: '1',
      OXESPACE_DB_PATH: database, OXESPACE_UPDATE_FEED_URL: 'http://127.0.0.1:1/',
      GIT_CEILING_DIRECTORIES: root, OXESPACE_LOCALE: 'en-US'
    }
  })
  try {
    const info = await app.evaluate(({ app }) => ({
      version: app.getVersion(), packaged: app.isPackaged, path: process.execPath, profile: app.getPath('userData')
    }))
    if (!info.packaged || info.version !== version || realpathSync.native(info.path) !== executablePath ||
      realpathSync.native(info.profile) !== profile) throw Error('Unexpected live resource test application or profile')
    await app.evaluate(installResourceProbe)
    const page = await app.firstWindow()
    await page.waitForFunction(() => Boolean(window.oxe?.thread?.create))
    return { app, page, root, workspaceRoot, profile }
  } catch (error) {
    await app.close()
    throw error
  }
}
