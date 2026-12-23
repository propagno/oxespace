// Keep the two tests in the repository's order with an isolated worker per pair.
import '../quit-many-shells.spec'
import { resolve } from 'node:path'
process.env.OXE_BENCH_QUIT_16 = '1'
process.env.OXE_QUIT_REQUIRE_DAEMON_REPLY = '1'
process.env.OXESPACE_PTY_HOST = 'rust-daemon'
process.env.OXESPACE_RUST_PTY_DAEMON = resolve('out/native', process.platform === 'win32' ? 'oxe-pty-daemon.exe' : 'oxe-pty-daemon')
