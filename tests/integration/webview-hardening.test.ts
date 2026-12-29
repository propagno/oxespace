import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { beforeAll, describe, expect, test } from 'vitest'

/**
 * The native preview guest must stay unprivileged and isolated. These static
 * checks protect both the active WebContentsView and the legacy attach hook;
 * Electron E2E separately exercises the live native guest.
 */
describe('browser preview hardening', () => {
  let source = ''
  let security = ''
  let native = ''

  beforeAll(async () => {
    source = await readFile(join(process.cwd(), 'electron/main/index.ts'), 'utf8')
    security = await readFile(join(process.cwd(), 'electron/main/services/browser-preview-security.ts'), 'utf8')
    native = await readFile(join(process.cwd(), 'electron/main/services/browser-preview.service.ts'), 'utf8')
  })

  test('pins the guest preload and denies node integration on attach', () => {
    expect(source).toContain("mainWindow.webContents.on('will-attach-webview'")
    expect(source).toMatch(/webPreferences\.preload\s*=\s*DESIGN_GUEST_PRELOAD/)
    expect(source).toMatch(/webPreferences\.nodeIntegration\s*=\s*false/)
    expect(source).toMatch(/webPreferences\.contextIsolation\s*=\s*true/)
    expect(source).toMatch(/webPreferences\.sandbox\s*=\s*true/)
  })

  test('keeps legacy guests ephemeral and secures temporary, saved and disposable native profiles', async () => {
    expect(security).toContain("const WEB_PREVIEW_PARTITION_PREFIX = 'oxe-webpreview-'")
    expect(source).toContain('params.partition?.startsWith(WEB_PREVIEW_PARTITION_PREFIX)')
    expect(source).toContain('params.partition = `${WEB_PREVIEW_PARTITION_PREFIX}${randomUUID()}`')
    expect(source).toContain('securePreviewSession(session.fromPartition(params.partition))')
    expect(security).toContain('securePreviewSession(previewSession)')
    expect(native).toContain("state.qaProfile ? previewSessionFor('qa:'+randomUUID()) : previewSessionFor(this.profiles.get(state)?.partitionOwner ?? input.ownerKey,this.profiles.get(state)?.workspaceId)")
    const profiles = await readFile(join(process.cwd(), 'electron/main/services/browser-preview/browser-profiles.ts'), 'utf8')
    expect(native).toContain('await this.profiles.change(state, workspaceId, choice, input.slot)')
    expect(profiles).toContain("if (choice === 'saved')")
    expect(profiles).toContain('this.profiles.set(state, {workspaceId, partitionOwner, sites})')
    expect(profiles).toContain('this.profiles.delete(state)')
    expect(native).toContain('state.savedProfile && this.profiles.get(state)?.workspaceId!==input.workspaceId')
    expect(security).toContain("createHash('sha256').update(JSON.stringify([savedWorkspaceId,ownerKey]))")
    expect(security).toContain("persistent ? 'persist:oxe-browser-v1-' + persistent : `${WEB_PREVIEW_PARTITION_PREFIX}${ownerKey}`")
  })

  test('restricts guests to http(s)', () => {
    expect(source).toMatch(/safeProtocol\(params\.src\)/)
    expect(source).toMatch(/params\.src\s*=\s*'about:blank'/)
  })

  test('keeps the preview session unprivileged: no permissions, hardened downloads and no referrer', () => {
    expect(security).toMatch(/previewSession\.setPermissionRequestHandler\(.*callback\(false\)/)
    expect(security).toMatch(/previewSession\.setPermissionCheckHandler\(\(\)\s*=>\s*false\)/)
    expect(security).toContain("previewSession.on('will-download'")
    expect(security).toContain('isBlockedDownloadExtension(safeName)')
    expect(security).toContain('allocateDownloadPath(downloadsDir, safeName)')
    expect(security).toContain('delete requestHeaders.Referer')
  })

  test('denies window.open from a guest', () => {
    expect(source).toMatch(/did-attach-webview/)
    expect(source).toContain('securePreviewGuest(guestWebContents)')
    expect(security).toMatch(/guest\.setWindowOpenHandler/)
    expect(security).not.toContain('shell.openExternal')
    expect(native).toContain('securePreviewGuest(view.webContents)')
  })

  test('leaves the app window itself sandboxed with context isolation', () => {
    expect(source).toMatch(/contextIsolation:\s*true/)
    expect(source).toMatch(/nodeIntegration:\s*false/)
    expect(source).toMatch(/sandbox:\s*true/)
  })
})
