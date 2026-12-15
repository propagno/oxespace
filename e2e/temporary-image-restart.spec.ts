import { expect, test } from '@playwright/test'
import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { launchApp } from './helpers/launch'

test('a selected temporary image survives a restart without access to its original or neighbors', async () => {
  test.setTimeout(150_000)
  const env = { OXESPACE_E2E_MOCK_NATIVE: '0' }
  let profile = await launchApp({ realClock: true, env })
  const target = join(profile.root, 'outside project.png')
  const neighbor = join(profile.root, 'neighbor.png')
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64')
  try {
    writeFileSync(target, png)
    writeFileSync(neighbor, png)
    const threadId = await profile.page.evaluate(async rootPath => {
      const api = window.oxe.thread!
      const project = await api.addProject(rootPath)
      return (await api.create({ projectId: project.projectId, rootPath, provider: 'codex' })).thread.id
    }, profile.workspaceRoot)
    const resolve = (path: string) => profile.page.evaluate(input => window.oxe.media!.resolve(input), { threadId, target: path })
    const select = () => profile.page.evaluate(input => window.oxe.media!.importTemporaryImage(input), { threadId, target })
    expect(await resolve(target)).toMatchObject({ ok: false, canImport: true })
    expect(await select()).toBeNull()
    await profile.app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [path] })) as typeof dialog.showOpenDialog
    }, target)
    expect(await select()).toMatchObject({ ok: true, kind: 'image' })
    rmSync(target)
    await profile.app.close()
    profile = await launchApp({ reopen: profile, realClock: true, env })
    expect((await resolve(neighbor)).ok).toBe(false)
    const restored = await resolve(target)
    expect(restored.ok).toBe(true)
    expect(await profile.page.evaluate(async url => {
      const image = new Image()
      image.src = url
      await image.decode()
      return image.naturalWidth
    }, restored.mediaUrl!)).toBe(1)
  } finally {
    await profile.app.close()
    rmSync(profile.root, { recursive: true, force: true, maxRetries: 5 })
  }
})
