#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = process.cwd()
const MANIFEST = join(ROOT, 'native', 'oxe-pty-daemon', 'Cargo.toml')
const BIN_NAME = process.platform === 'win32' ? 'oxe-pty-daemon.exe' : 'oxe-pty-daemon'
const SRC_BIN = join(ROOT, 'native', 'oxe-pty-daemon', 'target', 'release', BIN_NAME)
const OUT_DIR = join(ROOT, 'out', 'native')
const DEST_BIN = join(OUT_DIR, BIN_NAME)

execFileSync('cargo', ['build', '--release', '--manifest-path', MANIFEST], {
  cwd: ROOT,
  stdio: 'inherit'
})

if (!existsSync(SRC_BIN)) {
  console.error(`[rust-daemon] Expected compiled binary not found at ${SRC_BIN}`)
  process.exit(1)
}

mkdirSync(OUT_DIR, { recursive: true })
copyFileSync(SRC_BIN, DEST_BIN)
if (process.platform !== 'win32') {
  chmodSync(DEST_BIN, 0o755)
}
console.log(`[rust-daemon] Ready: ${DEST_BIN}`)
