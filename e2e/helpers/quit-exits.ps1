# One list of test-owned PIDs over stdin. Hold each original handle so exit
# timestamps are independent of polling intervals, callback order and PID reuse.
$ErrorActionPreference = 'Stop'
$watched = @()
try {
    $line = [Console]::ReadLine()
    if (-not $line) { exit 1 }
    foreach ($number in $line.Split(',')) {
        if ($watched.Count -ge 64 -or [int]$number -lt 2) { exit 1 }
        $process = [Diagnostics.Process]::GetProcessById([int]$number)
        $watched += $process
        $null = $process.Handle
        if ($process.HasExited) { exit 1 }
    }
    [Console]::WriteLine('armed')
    # The early mode can wait for workspace creation or restoration here.
    if ([Console]::ReadLine() -ne 'quit') { exit 1 }
    $clock = [Diagnostics.Stopwatch]::StartNew()
    foreach ($process in $watched) {
        $remaining = [Math]::Max(0, [int](20000 - $clock.ElapsedMilliseconds))
        if ($process.WaitForExit($remaining)) {
            [Console]::WriteLine(([DateTimeOffset]$process.ExitTime).ToUnixTimeMilliseconds())
        } else {
            [Console]::WriteLine('0')
        }
    }
} finally {
    foreach ($process in $watched) { $process.Dispose() }
}
