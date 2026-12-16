"""Single-worker Windows qualification in a separate worktree. No release or credential changes."""
import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time

import psutil

ROOT = Path(__file__).resolve().parents[1]
MIB = 1024**2


def run(args):
    os.chdir(ROOT)
    if sys.platform != 'win32' or not (ROOT / '.git').is_file():
        raise SystemExit('Requires an isolated Windows worktree')
    if list((ROOT / 'dist/qual').glob('watch-*.json')):
        raise SystemExit('Keep the watcher worktree isolated')
    destination = ROOT / 'dist' / f'validation-{os.getpid()}-{int(time.time())}'
    destination.mkdir(parents=True)
    scratch = tempfile.mkdtemp(prefix='oxe-validation-')
    env = {k: v for k, v in os.environ.items() if not k.startswith(('OXESPACE_', 'OXE_', 'ELECTRON_'))}
    env.update(TEMP=scratch, TMP=scratch, CARGO_BUILD_JOBS='1', RAYON_NUM_THREADS='2', GOMAXPROCS='2',
               OXESPACE_DISABLE_AUTO_UPDATE='1', OXESPACE_RUST_PTY_DAEMON=str(ROOT / 'out/native/oxe-pty-daemon.exe'))
    if args.regression:
        if args.live:
            raise SystemExit('Regression uses isolated fixtures without live providers')
        keep = {'ALLUSERSPROFILE', 'COMMONPROGRAMFILES', 'COMMONPROGRAMFILES(X86)', 'COMSPEC',
                'SYSTEMROOT', 'WINDIR', 'SYSTEMDRIVE', 'NUMBER_OF_PROCESSORS', 'PATH', 'PATHEXT',
                'OS', 'PROCESSOR_ARCHITECTURE', 'PROGRAMDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)',
                'PROGRAMW6432', 'TEMP', 'TMP', 'USERNAME', 'OXESPACE_DISABLE_AUTO_UPDATE',
                'OXESPACE_RUST_PTY_DAEMON', 'RAYON_NUM_THREADS', 'GOMAXPROCS'}
        env = {k:v for k,v in env.items() if k.upper() in keep}
        for key, name in [('HOME', 'home'), ('USERPROFILE', 'home'), ('APPDATA', 'roaming'),
                          ('LOCALAPPDATA', 'local'), ('CODEX_HOME', 'codex')]:
            path = Path(scratch) / name
            path.mkdir(exist_ok=True)
            env[key] = str(path)
        # Keep Git for Windows system line-ending policy consistent with the application subprocesses.
        env.update(GIT_TERMINAL_PROMPT='0')
    state = dict(pid=os.getpid(), started=time.time(), head=subprocess.check_output(
        ['git', 'rev-parse', 'HEAD'], text=True).strip(), stages={}, status='running')
    print(destination, flush=True)
    deadline = time.monotonic() + args.hours * 3600

    def save():
        state['updated'] = time.time()
        tmp = destination / 'status.tmp'
        tmp.write_text(json.dumps(state, indent=2), encoding='utf8')
        for delay in (0.02, 0.05, 0.1, 0.25, 0.5, 1):
            try:
                os.replace(tmp, destination / 'status.json')
                return
            except PermissionError:
                time.sleep(delay)
        os.replace(tmp, destination / 'status.json')

    def step(name, mib, timeout, command, **settings):
        stage = state['stages'][name] = dict(status='waiting', requiredMiB=mib)
        save()
        start = time.monotonic()
        while psutil.virtual_memory().available < mib * MIB or shutil.disk_usage(ROOT).free < 8 * 1024**3:
            if time.monotonic() > min(start + 1800, deadline):
                stage['status'] = 'blocked-resources'
                save()
                return False
            time.sleep(15)
        if time.monotonic() >= deadline:
            stage['status'] = 'blocked-deadline'
            save()
            return False
        stage.update(status='running', started=time.time())
        save()
        with (destination / (name + '.log')).open('xb') as log:
            executable = shutil.which(command[0])
            if not executable:
                stage.update(status='blocked-tool', tool=command[0])
                save()
                return False
            child = subprocess.Popen([executable, *command[1:]], stdout=log, stderr=subprocess.STDOUT, env={**env, **settings})
            parent = psutil.Process(child.pid)
            stage['pid'] = child.pid
            expires = min(deadline, time.monotonic() + timeout)
            while child.poll() is None:
                free = psutil.virtual_memory().available // MIB
                stage['minimumFreeMiB'] = min(free, stage.get('minimumFreeMiB', free))
                save()
                if free < 950 or time.monotonic() >= expires:
                    stage['status'] = 'low-memory' if free < 950 else 'timed-out'
                    save()
                    if parent.is_running():
                        owned = parent.children(recursive=True)
                        for proc in [parent, *reversed(owned)]:
                            try:
                                if proc.is_running():
                                    proc.terminate()
                            except psutil.NoSuchProcess:
                                pass
                    child.wait(timeout=20)
                    raise RuntimeError(stage['status'])
                try:
                    child.wait(timeout=1)
                except subprocess.TimeoutExpired:
                    pass
        stage.update(status='passed' if child.returncode == 0 else 'failed',
                     result=child.returncode, finished=time.time())
        save()
        return child.returncode == 0

    def test(name, files, **settings):
        return step(name, 2600, 900, ['node', 'scripts/test-electron.mjs', '--maxWorkers=1',
                                     *files.split()], **settings)

    def browser(name, spec, **settings):
        return step(name, 3700, 540, ['node', 'node_modules/@playwright/test/cli.js', 'test', spec,
                                     '--workers=1', '--retries=0', '--output=' + str(destination / name)],
                    **settings)

    def build():
        if not args.split_build and not args.renderer_regression:
            return step('build', 5800, 1800, ['npm.cmd', 'run', 'build'])
        # One V8 heap per target. Use the exact production config for each target.
        targets = [('renderer', 2304)] if args.renderer_regression else [
            ('main', 2048), ('preload', 1536), ('renderer', 3072)]
        for target, heap in targets:
            config = destination / (target + '.config.ts')
            config.write_text("import config from '../../electron.vite.config'\n"
                              f"export default {{ {target}: config.{target} }}\n", encoding='utf8')
            # The Windows Electron runtime ships pointer compression. Use its embedded
            # Node only for the opt-in constrained renderer run, retaining all Vite options.
            engine = str(ROOT / 'node_modules/electron/dist/electron.exe') if args.renderer_regression else 'node'
            options = {'ELECTRON_RUN_AS_NODE': '1'} if args.renderer_regression else {}
            if not step('build-' + target, heap + 1600, 1800, [
                    engine, f'--max-old-space-size={heap}', 'node_modules/electron-vite/bin/electron-vite.js',
                    'build', '--config', str(config)], **options):
                return False
        return step('verify-bundle', 2600, 300, ['npm.cmd', 'run', 'verify:bundle'])

    try:
        save()
        if args.regression:
            if args.split_build:
                step('lint', 3600, 1500, ['npm.cmd', 'run', 'lint'])
                step('types', 3600, 1500, ['npm.cmd', 'run', 'typecheck'], NODE_OPTIONS='--max-old-space-size=2304')
                built = build()
            elif args.renderer_regression:
                built = build()
            else:
                built = step('bundle', 2600, 300, ['npm.cmd', 'run', 'verify:bundle'])
            if not args.renderer_regression:
                step('mcp', 2000, 300, ['npm.cmd', 'run', 'verify:mcp'])
                step('electron', 3000, 10800, ['node', 'scripts/test-electron.mjs', '--maxWorkers=1'])
            if built and not args.electron_regression:
                step('playwright', 3300, 10800, ['node', 'node_modules/@playwright/test/cli.js', 'test',
                     '--workers=1', '--retries=0', '--output=' + str(destination / 'playwright')])
            state['status'] = 'passed' if all(v['status'] == 'passed' for v in state['stages'].values()) else 'incomplete'
            return int(state['status'] != 'passed')
        step('summary', 1800, 90, ['node', '--test', 'scripts/summarize-resource-load.test.mjs'])
        test('restore', 'tests/integration/thread-restore.test.ts tests/integration/thread-crash-resume.test.ts tests/thread-crash-recovery.test.ts tests/thread-session-supervisor.test.ts')
        test('providers', 'tests/integration/thread-provider-streams.test.ts tests/claude-conversation.test.ts tests/unit/thread-stream-replay.test.ts tests/integration/thread-idle-suspend.test.ts tests/integration/mcp-quarantine.test.ts')
        test('visibility', 'tests/integration/preload-api.test.ts tests/ui/resource-input.test.tsx tests/unit/resource-headroom.test.tsx tests/diagnostics-contract.test.ts')
        test('memory', 'tests/unit/diagnostics/resource-accounting.test.ts tests/unit/diagnostics/resource-sample.test.ts tests/unit/diagnostics/resource-monitor-scoped.test.ts tests/unit/thread-snapshot-cache.test.ts tests/integration/project-brief.test.ts tests/integration/instruction-sources.test.ts')
        for size in ('0', '1'):
            test('shells-' + ('16' if size == '1' else '1'), 'tests/integration/disposable-pty.test.ts',
                 OXE_BENCH_QUIT_16=size, OXE_PTY_CYCLES='10', OXESPACE_REQUIRE_RUST_DAEMON='1')
        step('native', 3500, 3600, ['cargo', 'test', '--locked', '--offline', '--workspace', '--manifest-path', 'native/Cargo.toml', '-j', '1', '--', '--test-threads=1'])
        test('daemon-contract', 'tests/integration/native-attribution.test.ts tests/integration/rust-pty-daemon.test.ts tests/unit/rust-chat.test.ts',
             OXESPACE_REQUIRE_RUST_DAEMON='1', OXE_CHAT_CONTRACT='1', OXE_BENCH_CHAT='1',
             OXE_BENCH_PARALLEL_PTY='1', OXE_BENCH_PTY_WIDTH='1', OXE_BENCH_RESOURCE_CHURN='1')
        step('lint', 3600, 1500, ['npm.cmd', 'run', 'lint'])
        step('types', 4100, 1500, ['npm.cmd', 'run', 'typecheck'], NODE_OPTIONS='--max-old-space-size=2560')
        if build():
            step('acceptance', 3700, 600, ['node', 'node_modules/@playwright/test/cli.js', 'test',
                 '--config', 'playwright.acceptance.config.ts', 'resource-memory.spec.ts',
                 '-g', 'private memory|forced Electron exit', '--workers=1', '--retries=0',
                 '--output=' + str(destination / 'acceptance')], OXE_VERIFY_PRIVATE_MEMORY='1')
            (ROOT / 'reports').mkdir(exist_ok=True)
            browser('stream', 'e2e/oxechat-stream-perf.spec.ts', OXE_CHAT_BENCH='1', OXE_CHAT_RUNS='20',
                    OXE_CHAT_REPORT='1')
            if state['stages']['stream']['status'] == 'passed':
                shutil.copyfile(ROOT / 'reports/chat-samples.json', destination / 'chat-samples.json')
            if args.live and all(v['status'] == 'passed' for v in state['stages'].values()):
                for count in (1, 2, 4, 8):
                    if psutil.virtual_memory().available < (3000 + count * 330) * MIB:
                        state['stages'][f'live-{count}'] = dict(status='blocked-resources')
                        break
                    if not browser(f'live-{count}', 'e2e/resource-live-load.spec.ts',
                                   OXE_RESOURCE_LOAD='codex', OXE_RESOURCE_COUNT=str(count)):
                        break
                    step(f'summary-{count}', 1600, 60, ['node', 'scripts/summarize-resource-load.mjs',
                        str(destination / f'live-{count}.log')])
        state['status'] = 'passed' if all(v['status'] == 'passed' for v in state['stages'].values()) else 'incomplete'
    except BaseException as error:
        state.update(status='interrupted', error=type(error).__name__)
        raise
    finally:
        state['finished'] = time.time()
        save()
    return int(state['status'] != 'passed')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--regression', action='store_true', help='Serial Electron and Playwright suites. Add --split-build for a fresh build')
    parser.add_argument('--split-build', action='store_true', help='Build production targets in separate heaps')
    parser.add_argument('--live', action='store_true', help='Opt in to at most 15 short Codex requests')
    parser.add_argument('--hours', type=int, choices=range(1, 9), default=6)
    parser.add_argument('--renderer-regression', action='store_true',
                        help='Existing main/preload only. Rebuild renderer using Electron Node and run Playwright')
    parser.add_argument('--electron-regression', action='store_true',
                        help='Check the existing bundle, MCP and the full Electron suite separately')
    args = parser.parse_args()
    if args.electron_regression and args.renderer_regression:
        parser.error('Use --regression to run both suites')
    if args.renderer_regression or args.electron_regression:
        if args.live or args.split_build or args.regression:
            parser.error('Run each regression mode separately')
        args.regression = True
    raise SystemExit(run(args))
