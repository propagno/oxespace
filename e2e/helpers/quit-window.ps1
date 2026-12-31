# For a newly spawned, isolated Windows package only. The JS parent owns the
# process. Obtain handles before the timer and never terminate processes here.
$ErrorActionPreference = 'Stop'
$app = Get-Process -Id ([int]$env:OXE_CLOSE_CHILD)
$null = $app.Handle
if ($app.Path -ne $env:OXE_CLOSE_EXE) { throw 'Unexpected package' }
$descriptor = Join-Path $env:OXE_CLOSE_PROFILE 'pty-daemon.json'
$deadline = [DateTime]::UtcNow.AddSeconds(60)
$watched = @()
while ([DateTime]::UtcNow -lt $deadline) {
    $app.Refresh()
    if ($app.HasExited) { throw 'Package exited during setup' }
    if ($app.MainWindowHandle -ne [IntPtr]::Zero -and (Test-Path -LiteralPath $descriptor)) {
        $owner = [int](Get-Content -LiteralPath $descriptor -Raw | ConvertFrom-Json).pid
        $daemon = Get-Process -Id $owner -ErrorAction SilentlyContinue
        if ($daemon -and $daemon.Name -eq 'oxe-pty-daemon') {
            $known = @(Get-CimInstance Win32_Process -Filter "ParentProcessId=$owner" |
                Where-Object { $_.Name -in @('pwsh.exe', 'cmd.exe', 'powershell.exe') })
            if ($known.Count -eq 16) {
                $watched = @(Get-Process -Id $known.ProcessId) + @($daemon)
                foreach ($process in $watched) { $null = $process.Handle }
                break
            }
        }
    }
    Start-Sleep -Milliseconds 500
}
# Close the test window even when not all panes started. An incomplete set
# cannot qualify, and only the JS parent may clean up a hung test child.
# Only inspect direct children of the verified test executable. Capture handles
# before timing. A missing optional process must never mask the close result.
$graphics = @()
if ($env:OXE_QUIT_ROLES -eq '1') {
    $children = Get-CimInstance Win32_Process -Filter "ParentProcessId=$($app.Id)" -ErrorAction SilentlyContinue
    foreach ($child in $children) {
        if ($child.ExecutablePath -ne $app.Path -or $child.CommandLine -notmatch '(?:^| )--type=(gpu-process|renderer|utility)(?: |$)') { continue }
        $role = $Matches[1]
        try {
            $handle = [Diagnostics.Process]::GetProcessById($child.ProcessId)
            $null = $handle.Handle
            if (!$handle.HasExited -and $handle.Path -eq $app.Path) {
                $graphics += @{ role = $role; process = $handle }
            }
        } catch { continue }
    }
}
Start-Sleep -Seconds 2
$app.Refresh()
$alive = @($watched | Where-Object { !$_.HasExited }).Count
# Optional CPU time over the whole close, not GPU device time. Read the
# original handles outside the stopwatch interval, including on a timeout.
$cpu = @{}
if ($env:OXE_QUIT_ROLES -eq '1') {
    foreach ($process in (@($app) + $watched + @($graphics | ForEach-Object { $_.process }))) {
        try { $cpu[$process.Id] = $process.TotalProcessorTime.Ticks } catch { continue }
    }
}
function Get-ObservedCpuMs($process) {
    if (!$cpu.ContainsKey($process.Id)) { return $null }
    try {
        $delta = $process.TotalProcessorTime.Ticks - $cpu[$process.Id]
        if ($delta -ge 0) { return [Math]::Round($delta / [TimeSpan]::TicksPerMillisecond) }
    } catch { return $null }
    return $null
}
# Resolve the stopwatch type before taking the two clock samples. The drift
# guard must reject clock jumps even when the machine is under pressure.
$timer = [Diagnostics.Stopwatch]::StartNew()
$null = $timer.ElapsedMilliseconds
$timer.Restart()
$epoch = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
$timer.Restart()
if (!$app.CloseMainWindow()) { throw 'Window rejected close' }
$timedOut = !$app.WaitForExit(20000)
$elapsed = $timer.ElapsedMilliseconds
$wall = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() - $epoch
$clockGapMs = [Math]::Abs($wall - $elapsed)
$left = @($watched | Where-Object { !$_.HasExited }).Count
function Get-ObservedExitMs($process) {
    if ($clockGapMs -ge 25) { return $null }
    try {
        if (!$process.HasExited) { return $null }
        $offset = ([DateTimeOffset]$process.ExitTime).ToUnixTimeMilliseconds() - $epoch
        if ($offset -ge 0 -and $offset -le $wall) { return $offset }
    } catch { return $null }
    return $null
}
$times = @(@{ role = 'Browser'; ms = Get-ObservedExitMs $app; cpuMs = Get-ObservedCpuMs $app })
foreach ($process in $watched) {
    $role = if ($process.Id -eq $owner) { 'PTY owner' } else { 'shell' }
    $times += @{ role = $role; ms = Get-ObservedExitMs $process; cpuMs = Get-ObservedCpuMs $process }
}
foreach ($item in $graphics) {
    $role = switch ($item.role) { 'gpu-process' { 'GPU' } 'utility' { 'Utility' } 'renderer' { 'Renderer' } }
    $times += @{ role = $role; ms = Get-ObservedExitMs $item.process; cpuMs = Get-ObservedCpuMs $item.process }
}
[Console]::WriteLine((@{ timedOut = $timedOut; epochMs = $epoch; elapsedMs = $elapsed; wallMs = $wall; clockGapMs = $clockGapMs; alive = $alive; left = $left; times = $times } | ConvertTo-Json -Depth 4 -Compress))
