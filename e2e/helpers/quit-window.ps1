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
Start-Sleep -Seconds 2
$app.Refresh()
$alive = @($watched | Where-Object { !$_.HasExited }).Count
$timer = [Diagnostics.Stopwatch]::StartNew()
if (!$app.CloseMainWindow()) { throw 'Window rejected close' }
if (!$app.WaitForExit(20000)) { throw 'Package did not exit' }
$elapsed = $timer.ElapsedMilliseconds
$left = @($watched | Where-Object { !$_.HasExited }).Count
[Console]::WriteLine("$elapsed $alive $left")
