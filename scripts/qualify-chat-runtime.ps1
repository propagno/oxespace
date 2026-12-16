# Windows worktree qualification. Each run writes its own durable checkpoint.
[CmdletBinding()]
param(
  [ValidateSet('native','contracts','resources','restore','types','lint','electron','build','e2e','package','recovery','live')]
  [string]$From = 'native',
  [string]$TestTempRoot,
  [switch]$Live,
  [ValidateSet('codex','claude','antigravity')][string]$Provider = 'codex',
  [ValidateRange(0,1800)][int]$WaitSeconds = 180
)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
if ($From -eq 'live' -and !$Live) { throw 'Live calls require -Live.' }
Push-Location (Split-Path -Parent $PSScriptRoot)
$saved = @{}
$originalTemp = $env:TEMP
$originalTmp = $env:TMP
foreach ($key in @('CARGO_BUILD_JOBS','OXE_BENCH_QUIT_16','OXE_PTY_CYCLES','OXE_VERIFY_PRIVATE_MEMORY','OXE_CHAT_CONTRACT','OXE_BENCH_CHAT','OXESPACE_REQUIRE_RUST_DAEMON','OXESPACE_PACKAGED_EXECUTABLE','OXE_CHAT_BENCH','OXESPACE_RUST_PTY_DAEMON','OXE_CHAT_LIVE','OXE_CHAT_QUEUE','OXE_RUST_CHAT','CSC_IDENTITY_AUTO_DISCOVERY')) {
  $saved[$key] = [Environment]::GetEnvironmentVariable($key)
}
try {
  if ($TestTempRoot) {
    $temp = Get-Item -LiteralPath $TestTempRoot
    if (!$temp.PSIsContainer) { throw 'TestTempRoot must be an existing private directory.' }
    $env:TEMP = $env:TMP = $temp.FullName
  }
  # Some accounts keep a Git repository directly under their home directory.
  # The empty-folder fixtures must not inherit that repository.
  git -C ([IO.Path]::GetTempPath()) rev-parse --show-toplevel 2>$null | Out-Null
  if ($LASTEXITCODE -eq 0) { throw 'Use -TestTempRoot with a private folder outside any Git working tree.' }
  $head = git rev-parse HEAD
  if ($LASTEXITCODE) { throw 'Missing worktree.' }
  $run = 'dist/qualification-' + [guid]::NewGuid().ToString('N')
  New-Item -ItemType Directory -Path $run | Out-Null
  Write-Output "Results $run"
  foreach ($key in $saved.Keys) { [Environment]::SetEnvironmentVariable($key, $null) }
  $env:CARGO_BUILD_JOBS = '1'
  $env:CSC_IDENTITY_AUTO_DISCOVERY = 'false'
  $steps = [ordered]@{
    native = @(3200, {
      cargo test -j 1 --locked --release --manifest-path native/oxe-chat-node/Cargo.toml
      if ($LASTEXITCODE) { throw 'Native addon tests failed.' }
      npm.cmd run test:rust-daemon
      if ($LASTEXITCODE) { throw 'Daemon tests failed.' }
      npm.cmd run build:rust-daemon
    })
    contracts = @(1800, {
      $env:OXESPACE_RUST_PTY_DAEMON = (Resolve-Path out/native/oxe-pty-daemon.exe).Path
      $env:OXE_CHAT_CONTRACT = '1'
      $env:OXESPACE_REQUIRE_RUST_DAEMON = '1'
      $env:OXE_BENCH_CHAT = '1'
      node_modules/.bin/vitest.cmd run tests/integration/rust-pty-daemon.test.ts tests/unit/thread-turn-git-baseline.test.ts tests/unit/thread-git-status.test.ts tests/unit/checkpoint-counts.test.ts tests/unit/packaged-native.test.ts tests/unit/thread-stream-replay.test.ts --maxWorkers=1
    })
    resources = @(2200, {
      $env:OXESPACE_RUST_PTY_DAEMON = (Resolve-Path out/native/oxe-pty-daemon.exe).Path
      $env:OXESPACE_REQUIRE_RUST_DAEMON = '1'
      $env:OXE_VERIFY_PRIVATE_MEMORY = '1'
      $env:OXE_PTY_CYCLES = '10'
      foreach ($size in '0', '1') {
        $env:OXE_BENCH_QUIT_16 = $size
        node_modules/.bin/vitest.cmd run tests/integration/disposable-pty.test.ts --maxWorkers=1
        if ($LASTEXITCODE) { throw 'Disposable PTY qualification failed.' }
      }
      node scripts/test-electron.mjs --maxWorkers=1 tests/unit/resource-headroom.test.tsx tests/unit/thread-snapshot-cache.test.ts tests/ui/resource-input.test.tsx tests/unit/diagnostics/resource-accounting.test.ts tests/integration/thread-idle-suspend.test.ts tests/integration/mcp-quarantine.test.ts tests/acceptance/oxe446/a3-events-concurrency-timeout.test.ts tests/integration/thread-provider-streams.test.ts
    })
    restore = @(1800, {
      node_modules/.bin/vitest.cmd run tests/integration/thread-restore.test.ts tests/integration/thread-crash-resume.test.ts tests/thread-crash-recovery.test.ts --maxWorkers=1
    })
    types = @(4000, { npm.cmd run typecheck })
    lint = @(3500, { npm.cmd run lint })
    electron = @(3600, { npm.cmd run test:electron -- --maxWorkers=1 })
    build = @(5200, { npm.cmd run build })
    e2e = @(3600, {
      npm.cmd run test:e2e -- --workers=1
      if ($LASTEXITCODE) { throw 'Electron E2E suite failed.' }
      $env:OXESPACE_RUST_PTY_DAEMON = (Resolve-Path out/native/oxe-pty-daemon.exe).Path
      $env:OXE_VERIFY_PRIVATE_MEMORY = '1'
      node_modules/.bin/playwright.cmd test --config playwright.acceptance.config.ts resource-memory.spec.ts --workers=1 --retries=0
    })
    package = @(3500, {
      if (!(Test-Path out/native/oxe-chat.node) -or !(Test-Path out/native/oxe-pty-daemon.exe)) { throw 'Rebuild native binaries before packaging.' }
      node_modules/.bin/electron-builder.cmd --win --dir --config.npmRebuild=false "--config.directories.output=$run/app" --publish never
      if ($LASTEXITCODE) { throw 'Packaging failed.' }
      npm.cmd run verify:packaged-native -- "$run/app/win-unpacked"
    })
    recovery = @(3000, {
      # Same throwaway Playwright copy as .github/actions/package-electron.
      $source = (Resolve-Path "$run/app/win-unpacked").Path
      $shipped = Join-Path $source 'OXESpace.exe'
      node scripts/check-fuses.mjs --app $shipped
      if ($LASTEXITCODE) { throw 'Distribution fuse validation failed.' }
      Copy-Item -LiteralPath $source -Destination "$run/test-copy" -Recurse
      $env:OXESPACE_PACKAGED_EXECUTABLE = (Resolve-Path "$run/test-copy/OXESpace.exe").Path
      npx.cmd --no-install @electron/fuses write --app $env:OXESPACE_PACKAGED_EXECUTABLE EnableNodeCliInspectArguments=on
      if ($LASTEXITCODE) { throw 'Could not prepare the Playwright copy.' }
      node scripts/check-fuses.mjs --app $env:OXESPACE_PACKAGED_EXECUTABLE --test-copy-of $shipped
      if ($LASTEXITCODE) { throw 'The test copy differs from the distribution.' }
      node_modules/.bin/playwright.cmd test --config playwright.tools.config.ts packaged-recovery.spec.ts --workers=1 --retries=0
    })
  }
  if ($Live) {
    $steps['live'] = @(3800, {
      $env:OXESPACE_RUST_PTY_DAEMON = (Resolve-Path out/native/oxe-pty-daemon.exe).Path
      $env:OXE_CHAT_LIVE = $Provider.ToLowerInvariant()
      $env:OXE_RUST_CHAT = 'resources'
      $env:OXE_CHAT_QUEUE = '0'
      node_modules/.bin/playwright.cmd test e2e/oxechat-codex-live.spec.ts --workers=1 --retries=0
    })
  }
  # A resumed run uses a fresh directory, so recreate its package before the crash test.
  if ($From -eq 'recovery') { $From = 'package' }
  $started = $false
  foreach ($name in $steps.Keys) {
    if ($name -eq $From) { $started = $true }
    if (!$started) { continue }
    $minimum, $command = $steps[$name]
    foreach ($key in $saved.Keys) {
      if ($key -notin @('CARGO_BUILD_JOBS', 'CSC_IDENTITY_AUTO_DISCOVERY')) {
        [Environment]::SetEnvironmentVariable($key, $null)
      }
    }
    $deadline = [DateTime]::UtcNow.AddSeconds($WaitSeconds)
    $result = @{ head=$head; stage=$name; started=[DateTime]::UtcNow.ToString('o'); status='waiting' }
    $record = "$run/$name.json"
    $result | ConvertTo-Json | Set-Content $record
    do {
      $free = [math]::Floor((Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory / 1024)
      if ($free -ge $minimum) { break }
      if ([DateTime]::UtcNow -ge $deadline) { throw "Blocked at $name with $free MiB free. Resume with -From $name." }
      Start-Sleep -Seconds 5
    } while ($true)
    $result.status = 'running'
    $result.freeMiB = $free
    $result | ConvertTo-Json | Set-Content $record
    try {
      & $command *> "$run/$name.log"
      if ($LASTEXITCODE) { throw "Failed $name. See $run/$name.log." }
      $result.status = 'passed'
    } catch {
      $result.status = 'failed'
      throw
    } finally {
      $result.finished = [DateTime]::UtcNow.ToString('o')
      $result | ConvertTo-Json | Set-Content $record
    }
  }
} finally {
  $env:TEMP = $originalTemp
  $env:TMP = $originalTmp
  foreach ($key in $saved.Keys) { [Environment]::SetEnvironmentVariable($key, $saved[$key]) }
  Pop-Location
}
