#!/usr/bin/env node
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = process.cwd()
const MANIFEST = join(ROOT, 'native', 'Cargo.toml')
const BIN_NAME = process.platform === 'win32' ? 'oxe-pty-daemon.exe' : 'oxe-pty-daemon'
const SRC_BIN = join(ROOT, 'native', 'target', 'release', BIN_NAME)
const OUT_DIR = join(ROOT, 'out', 'native')
const DEST_BIN = join(OUT_DIR, BIN_NAME)

execFileSync('cargo', ['build', '--release', '--locked', '--manifest-path', MANIFEST, '-p', 'oxe-pty-daemon'], {
  cwd: ROOT,
  stdio: 'inherit'
})

if (!existsSync(SRC_BIN)) {
  console.error(`[rust-daemon] Expected compiled binary not found at ${SRC_BIN}`)
  process.exit(1)
}

mkdirSync(OUT_DIR, { recursive: true })
copyFileSync(SRC_BIN, DEST_BIN)
// portable-pty can use a dedicated Microsoft ConPTY pair. Use the same
// pinned node-pty payload as the fallback host on Windows Server and desktop.
if (process.platform === 'win32' && process.arch === 'x64') {
  const dir = join(ROOT, 'node_modules', 'node-pty', 'prebuilds', 'win32-x64', 'conpty')
  const target = join(OUT_DIR, 'conpty')
  mkdirSync(target, { recursive: true })
  const files = {
    'conpty.dll': '7c7430632052ff703540b68371ec43821820aa1335d8e11dfbcd9ff00e9daaed',
    'OpenConsole.exe': 'd1fe7faa62f9e955e2ac2371f95d7e5513df4d496255097158f979c94782c5fc'
  }
  for (const [name, digest] of Object.entries(files)) {
    const bytes = readFileSync(join(dir, name))
    if (createHash('sha256').update(bytes).digest('hex') !== digest) throw Error('Unexpected ConPTY binary: ' + name)
    writeFileSync(join(target, name), bytes)
  }
}
// Release packaging restores out/ on a different runner.
writeFileSync(join(OUT_DIR, 'rustc-version.txt'), execFileSync('rustc', ['--version']))
if (process.platform !== 'win32') {
  chmodSync(DEST_BIN, 0o755)
}
console.log(`[rust-daemon] Ready: ${DEST_BIN}`)
