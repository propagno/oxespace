import { describe, expect, it } from 'vitest'
import { parseProjectPath, splitPosition } from '../../src/lib/projectPath'

const POSIX = '/home/a/project'
const WINDOWS = String.raw`C:\Users\a\project`

describe('parseProjectPath', () => {
  it('reads relative paths, with ./ and a line or column', () => {
    expect(parseProjectPath('src/app.ts', POSIX)).toEqual({ relativePath: 'src/app.ts' })
    expect(parseProjectPath('./src/app.ts:42', POSIX)).toEqual({ relativePath: 'src/app.ts', line: 42 })
    expect(parseProjectPath('src/app.ts:42:7', POSIX)).toEqual({ relativePath: 'src/app.ts', line: 42, column: 7 })
    expect(parseProjectPath('src/app.ts(42,7)', POSIX)).toEqual({ relativePath: 'src/app.ts', line: 42, column: 7 })
    expect(parseProjectPath('package.json', POSIX)).toEqual({ relativePath: 'package.json' })
    expect(parseProjectPath(String.raw`src\lib\a.ts:3`, WINDOWS)).toEqual({ relativePath: 'src/lib/a.ts', line: 3 })
  })

  it('reads absolute paths inside the root: POSIX with case, Windows without', () => {
    expect(parseProjectPath('/home/a/project/src/app.ts:9', POSIX)).toEqual({ relativePath: 'src/app.ts', line: 9 })
    expect(parseProjectPath('/home/a/Project/src/app.ts', POSIX)).toBeNull()
    expect(parseProjectPath(String.raw`c:\users\A\Project\src\app.ts`, WINDOWS)).toEqual({ relativePath: 'src/app.ts' })
    expect(parseProjectPath('C:/Users/a/project/src/app.ts:1:1', WINDOWS)).toEqual({ relativePath: 'src/app.ts', line: 1, column: 1 })
  })

  it('is never a link for a path outside the root', () => {
    expect(parseProjectPath('../other/app.ts', POSIX)).toBeNull()
    expect(parseProjectPath('src/../../other/app.ts', POSIX)).toBeNull()
    expect(parseProjectPath('/etc/passwd', POSIX)).toBeNull()
    expect(parseProjectPath('/home/a/project-other/x.ts', POSIX)).toBeNull()
    expect(parseProjectPath(String.raw`C:\Windows\win.ini`, WINDOWS)).toBeNull()
    expect(parseProjectPath('//server/share/x.ts', WINDOWS)).toBeNull()
  })

  it('collapses . and .. that stay inside', () => {
    expect(parseProjectPath('src/./lib/../app.ts', POSIX)).toEqual({ relativePath: 'src/app.ts' })
  })

  it('leaves prose, commands, options, numbers, ratios, MIME types and URLs alone', () => {
    for (const text of ['build', 'README', 'npm run dev', '--force', '-v', '~/x.ts', 'https://example.com/a.ts', '$HOME/a.ts', '', '.', './', 'src/app.ts:0', 'src/app.ts:99999999999', '231.0s', '119.1s', '1.6.3', '182/182', '1251/1252', 'video/mp4', 'image/png']) {
      expect(parseProjectPath(text, POSIX), text).toBeNull()
    }
  })

  it('rejects non-Windows-drive URI schemes (node:*, http:*, mailto:*) while keeping Windows drive paths and file:line', () => {
    for (const scheme of ['node:assert/strict', 'node:fs/promises', 'node:test', 'node:path/posix', 'http:foo/bar', 'mailto:a/b', 'file:src/app.ts', 'data:text/plain', 'node:fs/promises:10']) {
      expect(parseProjectPath(scheme, POSIX), scheme).toBeNull()
      expect(parseProjectPath(scheme, WINDOWS), scheme).toBeNull()
    }
    expect(parseProjectPath('package.json:12', POSIX)).toEqual({ relativePath: 'package.json', line: 12 })
    expect(parseProjectPath(String.raw`C:\Users\a\project\src\server.mjs:7`, WINDOWS)).toEqual({ relativePath: 'src/server.mjs', line: 7 })
    expect(parseProjectPath('C:/Users/a/project/src/server.mjs:7:2', WINDOWS)).toEqual({ relativePath: 'src/server.mjs', line: 7, column: 2 })
  })

  it('OXE-484: strips Markdown wrappers (**...**, *...*, _..._, `...`) and rejects wrapped ~/ or globs', () => {
    expect(parseProjectPath('**~/foo/bar.ts**', POSIX)).toBeNull()
    expect(parseProjectPath('**~/project/file.ts**', POSIX)).toBeNull()
    expect(parseProjectPath('**~/foo/bar.ts', POSIX)).toBeNull()
    expect(parseProjectPath('**./file.ts**', POSIX)).toEqual({ relativePath: 'file.ts' })
    expect(parseProjectPath('**src/app.ts:42**', POSIX)).toEqual({ relativePath: 'src/app.ts', line: 42 })
    expect(parseProjectPath('*src/app.ts*', POSIX)).toEqual({ relativePath: 'src/app.ts' })
    expect(parseProjectPath('_src/app.ts_', POSIX)).toEqual({ relativePath: 'src/app.ts' })
    expect(parseProjectPath('`src/app.ts:10:2`', POSIX)).toEqual({ relativePath: 'src/app.ts', line: 10, column: 2 })
    expect(parseProjectPath('**`src/app.ts:42`**', POSIX)).toEqual({ relativePath: 'src/app.ts', line: 42 })
    expect(parseProjectPath('__init__.py', POSIX)).toEqual({ relativePath: '__init__.py' })
    expect(parseProjectPath('src/_utils/index.ts', POSIX)).toEqual({ relativePath: 'src/_utils/index.ts' })
    expect(parseProjectPath('*.ts', POSIX)).toBeNull()
    expect(parseProjectPath('**/*.ts', POSIX)).toBeNull()
    expect(parseProjectPath('src/*.ts', POSIX)).toBeNull()
  })
})

describe('splitPosition', () => {
  it('keeps a Windows drive colon as part of the path', () => {
    expect(splitPosition(String.raw`C:\a.ts`)).toEqual({ path: String.raw`C:\a.ts` })
    expect(splitPosition(String.raw`C:\a.ts:5`)).toEqual({ path: String.raw`C:\a.ts`, line: 5, column: undefined })
  })
})
