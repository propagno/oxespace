# Windows release candidate checks on disposable profiles. No build, installation or upload.
[CmdletBinding()]
param(
  [Parameter(Mandatory)][string]$Executable,
  [Parameter(Mandatory)][string]$InspectorCopy,
  [ValidateRange(1,480)][int]$Minutes = 5,
  [ValidateRange(1,120)][int]$WaitMinutes = 5,
  [switch]$VerifyOnly,
  [switch]$RequireStartupPhases
)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT) { throw 'Windows is required for the native window close scenario' }
$original = (Resolve-Path -LiteralPath $Executable).Path
$inspector = (Resolve-Path -LiteralPath $InspectorCopy).Path
if ($original -eq $inspector) { throw 'Supply a separate test copy with the inspector fuse enabled' }
Set-Location (Resolve-Path "$PSScriptRoot/..")
$null = New-Item -ItemType Directory -Path dist/qual -Force
$lock = [IO.File]::Open((Join-Path $PWD 'dist/qual/chat-package.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
try {
  $run = "dist/qual/chat-$(Get-Date -Format yyyyMMdd-HHmmss)-$PID"
  $null = New-Item -ItemType Directory -Path $run
  $status = [ordered]@{ started=(Get-Date).ToString('o'); owner=$PID; minutes=$Minutes; requireStartupPhases=[bool]$RequireStartupPhases; state='verifying'; checks=@{} }
  function Save-ChatProgress {
    $status.updated = (Get-Date).ToString('o')
    $status | ConvertTo-Json -Depth 5 | Set-Content "$run/status.json" -Encoding utf8
  }
  Write-Output "$run/status.json"
  Save-ChatProgress
  node scripts/check-fuses.mjs --app $original *> "$run/fuses.log"
  if ($LASTEXITCODE) { throw 'Production fuse check failed' }
  node scripts/check-fuses.mjs --app $inspector --test-copy-of $original *> "$run/inspector.log"
  if ($LASTEXITCODE) { throw 'Inspector copy check failed' }
  $status.sourceCommit = git rev-parse HEAD
  if ($LASTEXITCODE) { throw 'Cannot identify the test suite revision' }
  $status.asarSha256 = (Get-FileHash -LiteralPath (Join-Path (Split-Path $original) 'resources/app.asar')).Hash
  if ($status.asarSha256 -ne (Get-FileHash -LiteralPath (Join-Path (Split-Path $inspector) 'resources/app.asar')).Hash) {
    throw 'The two app archives differ'
  }
  if ($VerifyOnly) {
    $status.state = 'verified-only'
    return
  }
  $env:OXESPACE_PACKAGED_EXECUTABLE = $inspector
  $env:OXE_QUIT_NATIVE_EXECUTABLE = $original
  $env:OXESPACE_PACKAGED_VERSION = (Get-Content package.json -Raw | ConvertFrom-Json).version
  $env:OXESPACE_PTY_HOST = 'rust-daemon'
  $env:OXESPACE_QUIT_TRACE = '1'
  $env:OXESPACE_DISABLE_AUTO_UPDATE = '1'
  $env:OXESPACE_UPDATE_FEED_URL = 'http://127.0.0.1:1/'
  $env:OXE_BENCH_QUIT_16 = '1'
  $env:OXE_QUIT_ROLES = '1'
  $env:OXE_QUIT_WIN_TIMES = '1'
  $env:OXE_QUIT_REQUIRE_DAEMON_REPLY = '1'
  $env:OXESPACE_PERF_GATE = '1'
  $env:OXE_BOOT_PAINT = '1'
  $env:OXE_CODE_STREAM_CPU = '1'
  $env:OXE_RENDERER_RETENTION = '1'
  $env:OXE_THREAD_SOAK_MINUTES = [string]$Minutes
  $env:OXE_ALLOCATOR_PROFILE = ''
  $env:FORCE_COLOR = '0'
  function Invoke-ChatCheck([string]$Name, [string]$Pattern, [int]$Copies=1, [string]$Spec='perf-benchmark', [int]$MinMiB=3000) {
    $status.state = 'waiting'
    $status.current = $Name
    $deadline = (Get-Date).AddMinutes($WaitMinutes)
    do {
      $status.freeMiB = [int]((Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory/1024)
      Save-ChatProgress
      if ((Get-PSDrive -Name $PWD.Drive.Name).Free -lt 2GB) { throw 'Insufficient free disk' }
      if ($status.freeMiB -ge $MinMiB) {
        $builds = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
          Where-Object { $_.CommandLine -match 'electron-vite|[\\/]tsc\b|vitest' -and $_.WorkingSetSize -gt 240MB })
        if (!$builds.Count) { break }
      }
      if ((Get-Date) -ge $deadline) { throw "Resource budget unavailable for $Name" }
      Start-Sleep -Seconds 10
    } while ($true)
    $cpu = (Get-CimInstance Win32_Processor | Measure-Object -Property LoadPercentage -Average).Average
    $status.state = 'running'
    Save-ChatProgress
    Write-Output "$Name started $(Get-Date -Format HH:mm:ss)"
    node node_modules/@playwright/test/cli.js test --config playwright.tools.config.ts --workers=1 --retries=0 --output "$run/$Name" --repeat-each=$Copies "e2e/$Spec.spec.ts" -g $Pattern *> "$run/$Name.log"
    $code = $LASTEXITCODE
    $passed = $code -eq 0 -and (Select-String -LiteralPath "$run/$Name.log" -Pattern "^\s*$Copies passed\b" -Quiet)
    $status.checks[$Name] = @{ passed=$passed; exitCode=$code; expected=$Copies; cpuBefore=$cpu; freeMiBBefore=$status.freeMiB }
    Save-ChatProgress
    Write-Output "$Name passed=$passed"
  }
  Invoke-ChatCheck recovery 'recovers an interrupted' 3 'packaged-recovery'
  Invoke-ChatCheck boot 'boot: window interactive' 2
  if ($RequireStartupPhases) {
    $env:OXE_BOOT_REQUIRE_PHASES = '1'
    $env:OXE_BOOT_REOPEN = '1'
    Invoke-ChatCheck reopen 'diagnostic: first launch' 1 'perf/startup-reopen'
    Invoke-ChatCheck workspace 'workspace phases' 1 'perf/workspace-startup'
  }
  Invoke-ChatCheck close 'Windows window close' 2 'quit-many-shells' 3200
  Invoke-ChatCheck retention 'memory: renderer retention'
  Invoke-ChatCheck stream 'thread: fixed code stream CPU'
  Invoke-ChatCheck timeline 'thread: 5,000 events'
  Invoke-ChatCheck soak 'memory: sustained conversation switching'
  if (@($status.checks.Values | Where-Object { !$_.passed }).Count) { throw 'One or more checks failed or skipped' }
  $status.state = 'passed'
} catch {
  if ($status) { $status.state = 'incomplete'; $status.reason = $_.Exception.Message }
  throw
} finally {
  try { if ($status) { Save-ChatProgress } } finally { $lock.Dispose() }
}
