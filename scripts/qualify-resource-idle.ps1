param([ValidateRange(1,480)][int]$Minutes=480, [switch]$Minimized, [switch]$HiddenWindow)
$ErrorActionPreference='Stop'
$PSNativeCommandUseErrorActionPreference=$false
Set-Location (Resolve-Path "$PSScriptRoot/..")
$env:OXESPACE_RUST_PTY_DAEMON=(Resolve-Path out/native/oxe-pty-daemon.exe).Path
$env:OXESPACE_DISABLE_AUTO_UPDATE='1'
$env:OXE_RESOURCE_SOAK_MINUTES=[string]$Minutes
if ($Minimized -and $HiddenWindow) {throw 'Choose only one window mode'}
$env:OXE_RESOURCE_HIDDEN=if ($HiddenWindow) { '1' } else { '0' }
$env:OXE_RESOURCE_MINIMIZED=if ($Minimized) { '1' } else { '0' }
$null=New-Item -ItemType Directory -Path dist/qual -Force
# A handle held by this runner also covers attempts launched from another chat.
$lock=[System.IO.File]::Open((Join-Path (Get-Location).Path 'dist/qual/idle.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
try {
  $run="dist/qual/idle-$(Get-Date -Format yyyyMMdd-HHmmss)-$PID"
  $env:TEMP=$env:TMP=(New-Item -ItemType Directory -Path "$run-temp" -Force).FullName
  Write-Output "$run-status.json"
  $status=@{started=(Get-Date).ToString('o');state='running';owner=$PID;minutes=$Minutes;minimized=$Minimized.IsPresent;hidden=$HiddenWindow.IsPresent}
  $status|ConvertTo-Json|Set-Content "$run-status.json"
  try {
    if ((Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory -lt 2300000){throw 'Insufficient memory'}
    node node_modules/@playwright/test/cli.js test --config playwright.acceptance.config.ts resource-memory.spec.ts -g 'records bounded idle' --output=$run --workers=1 --retries=0 2>&1 | Tee-Object -FilePath "$run.log"
    if($LASTEXITCODE){throw 'Soak run failed'}
    $log=Get-ChildItem $run -Recurse -Filter idle.jsonl |Select-Object -First 1
    $rows=@(Get-Content $log.FullName |ConvertFrom-Json)
    if ($rows.Count -lt 10*$Minutes -or @($rows | Where-Object { $null -eq $_.privateResidentBytes }).Count) {
      throw 'Incomplete Windows memory coverage'
    }
    $status.durationSeconds=($rows[-1].at-$rows[0].at)/1000
    $status.samples=$rows.Count
    $status.cpuP95=($rows.cpuPercent|Sort-Object)[[math]::Ceiling($rows.Count*0.95)-1]
    $status.firstPrivateMiB=[math]::Round(($rows|Select-Object -First 150|Measure-Object privateResidentBytes -Average).Average/1MB,1)
    $status.lastPrivateMiB=[math]::Round(($rows|Select-Object -Last 150|Measure-Object privateResidentBytes -Average).Average/1MB,1)
    $status.cpuBudgetMet=$status.cpuP95 -lt 2
    $status.peakProcesses=($rows |Measure-Object processes -Maximum).Maximum
    $status.state='collected'
    Write-Output ($status | ConvertTo-Json -Compress)
  } catch {
    $status.state='failed'
    $status.failure=$_.Exception.Message
    throw
  } finally {
    $status.finished=(Get-Date).ToString('o')
    $status|ConvertTo-Json|Set-Content "$run-status.json"
  }
} finally {
  $lock.Dispose()
}
