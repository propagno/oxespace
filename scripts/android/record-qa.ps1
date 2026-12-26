# Opens only the isolated Android QA package. The system recorder stays under the user's control.
[CmdletBinding()]
param(
    [ValidateSet('Start', 'Stop')]
    [string] $Action = 'Start'
)
$ErrorActionPreference = 'Stop'
$package = 'com.oxespace.mobile.qa'
$adb = (Get-Command adb -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1).Source
if (!$adb) {
    $sdk = if ($env:ANDROID_HOME) { $env:ANDROID_HOME } else { Join-Path $env:LOCALAPPDATA 'Android\Sdk' }
    $adb = Join-Path $sdk 'platform-tools\adb.exe'
}
if (!(Test-Path -LiteralPath $adb)) { throw 'Install Android SDK Platform Tools first.' }
# -d requires one physical USB device. Pin subsequent calls to that exact device.
$serial = & $adb -d get-serialno
if ($LASTEXITCODE -ne 0 -or !$serial -or $serial -eq 'unknown') { throw 'Connect one authorized test phone over USB.' }
$installed = & $adb -s $serial shell pm path $package
if ($LASTEXITCODE -ne 0 -or !($installed -match '^package:')) { throw 'OXESpace QA is not installed. The release app is unchanged.' }

function Stop-OxeRecordingRehearsal {
    & $adb -s $serial shell am force-stop $package
    if ($LASTEXITCODE -ne 0) { throw 'Could not stop QA. Force stop OXESpace QA in Android settings.' }
}

if ($Action -eq 'Stop') {
    Stop-OxeRecordingRehearsal
    return
}
Write-Host 'Use a disposable test desktop with synthetic data. Requests, conversations and terminals will be visible.'
Write-Host 'Save drafts in OXESpace QA before continuing. This restarts only the QA session.'
if ((Read-Host 'Type QA to continue') -cne 'QA') { return }
Stop-OxeRecordingRehearsal
try {
    & $adb -s $serial shell am start -W -n "$package/com.oxespace.mobile.MainActivity" --ez allow_capture true
    if ($LASTEXITCODE -ne 0) { throw 'Could not open OXESpace QA.' }
    Write-Host 'Start the Android screen recorder for OXESpace QA only. Keep this window open and USB connected.'
    Read-Host 'Stop recording on the phone first. Press Enter to close the QA session' | Out-Null
} finally {
    Stop-OxeRecordingRehearsal
}
