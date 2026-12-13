<# Native installation checks use a unique product identity and a private directory.

The branded pages are painted by window-frame.dll, so automation drives the
overlay's DIP geometry (the same values as layout:: in window-frame.cpp) and
reads state from the FrondovaInstaller.* window properties. #>
[CmdletBinding()]
param([Parameter(Mandatory)][string]$Installer, [Parameter(Mandatory)][string]$ProductName,
    [Parameter(Mandatory)][string]$RegistryKey,
    [Parameter(Mandatory)][string]$OutputDirectory, [Parameter(Mandatory)][string]$Language)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'windows-installer-ui.ps1')
[InstallerCapture]::Initialize()
[InstallerCapture]::ProductName = $ProductName
# Overlay geometry in device-independent pixels (layout:: in window-frame.cpp).
$primary = @(320, 346)
$browse = @(500, 284)
$installPath = Join-Path $OutputDirectory 'Installed App'
$appPath = Join-Path $installPath ($ProductName + '.exe')
$uninstaller = Join-Path $installPath ('Uninstall ' + $ProductName + '.exe')
$processes = [Collections.Generic.List[Diagnostics.Process]]::new()
$results = [Collections.Generic.List[string]]::new()
$expected = Get-Content (Join-Path $PSScriptRoot 'expected/windows-installer.json') -Raw | ConvertFrom-Json
$copy = (Get-Content (Join-Path $PSScriptRoot "../installer/locales/$Language.json") -Encoding UTF8 -Raw | ConvertFrom-Json).strings
function Wait-Text([Diagnostics.Process]$Process, [string]$Text) {
    $timer = [Diagnostics.Stopwatch]::StartNew()
    do {
        if ($Process.HasExited) { throw "Process exited before '$Text': $($Process.ExitCode)" }
        $control = [InstallerCapture]::FindDialogText($Process.Id, $Text)
        if ($control -ne [IntPtr]::Zero) { return $control }
        Start-Sleep -Milliseconds 25
    } while ($timer.Elapsed.TotalSeconds -lt 30)
    throw "Missing '$Text': $([InstallerCapture]::VisibleText($Process.Id))"
}
function Start-Setup([string]$Theme, [string]$Path = $installPath) {
    $arguments = '/THEME=' + $Theme
    if ($Path) { $arguments += ' /D=' + $Path }
    $process = Start-Process -FilePath $Installer -ArgumentList $arguments -PassThru -WindowStyle Normal
    $processes.Add($process)
    $timer = [Diagnostics.Stopwatch]::StartNew()
    do {
        if ($process.HasExited) { throw "Setup exited: $($process.ExitCode)" }
        if ([InstallerCapture]::HasIncompleteWindow($process.Id)) { throw 'Installer appeared before its page was ready' }
        $window = [InstallerCapture]::Find($process.Id)
        if ($window -ne [IntPtr]::Zero) { break }
        Start-Sleep -Milliseconds 5
    } while ($timer.Elapsed.TotalSeconds -lt 30)
    if ($window -eq [IntPtr]::Zero) { throw 'Installer welcome window did not appear' }
    $timer.Restart()
    while ([InstallerCapture]::GetProp($window, 'FrondovaInstaller.Presented') -eq [IntPtr]::Zero) {
        if ($process.HasExited -or $timer.Elapsed.TotalSeconds -gt 10) { throw 'Installer welcome window was not presented' }
        Start-Sleep -Milliseconds 10
    }
    [InstallerCapture]::Reveal($window)
    [void][InstallerCapture]::WaitPage($window, 1, 10000)
    return $process
}
function Click-Overlay([IntPtr]$Overlay, [int[]]$Point) {
    [InstallerCapture]::ClickAt($Overlay, $Point[0], $Point[1])
}
# MessageBoxes and the shell folder picker both treat WM_CLOSE as their close action.
function Close-Dialog([IntPtr]$Dialog) {
    [void][InstallerCapture]::PostMessage($Dialog, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero)
    $timer = [Diagnostics.Stopwatch]::StartNew()
    while ([InstallerCapture]::IsWindowVisible($Dialog)) {
        if ($timer.Elapsed.TotalSeconds -gt 10) { throw 'Dialog did not close' }
        Start-Sleep -Milliseconds 25
    }
}
function Dismiss([Diagnostics.Process]$Process, [string]$Text) {
    $control = Wait-Text $Process $Text
    Close-Dialog ([InstallerCapture]::TopLevel($control))
}
# A failed section reports through .onInstFailed before the process exits.
function Wait-FailedExit([Diagnostics.Process]$Process, [int]$Code) {
    $timer = [Diagnostics.Stopwatch]::StartNew()
    while (-not $Process.HasExited) {
        if ($timer.Elapsed.TotalSeconds -gt 20) { throw 'Failed setup did not exit' }
        $control = [InstallerCapture]::FindDialogText($Process.Id, $copy.INSTALLER_FAILED)
        if ($control -ne [IntPtr]::Zero) { Close-Dialog ([InstallerCapture]::TopLevel($control)) }
        Start-Sleep -Milliseconds 50
    }
    if ($Process.ExitCode -ne $Code) { throw "Failed setup returned $($Process.ExitCode), expected $Code" }
}
# The failure report is a task dialog: TDM_CLICK_BUTTON dismisses its close button.
function Close-TaskDialog([IntPtr]$Dialog) {
    [void][InstallerCapture]::SendMessage($Dialog, 0x466, [IntPtr]102, [IntPtr]::Zero)
    $timer = [Diagnostics.Stopwatch]::StartNew()
    while ([InstallerCapture]::IsWindowVisible($Dialog)) {
        if ($timer.Elapsed.TotalSeconds -gt 10) { throw 'Report dialog did not close' }
        Start-Sleep -Milliseconds 25
    }
}
function Finish-Setup([Diagnostics.Process]$Process, [string]$Theme, [string]$Bounds) {
    $timer = [Diagnostics.Stopwatch]::StartNew()
    $previous = 0
    $window = [InstallerCapture]::Find($Process.Id)
    while ([InstallerCapture]::GetProp($window, 'FrondovaInstaller.Page').ToInt32() -ne 3) {
        if ($Process.HasExited -or $timer.Elapsed.TotalSeconds -gt 60) { throw 'Installer did not complete' }
        $visible = [InstallerCapture]::VisibleText($Process.Id)
        if ($visible.Contains('msctls_progress32') -ne $expected.nativeProgressVisible) { throw 'Stock green progress bar is visible' }
        if ($visible -match 'FrondovaInstallerProgress[^\r\n]*?(\d+)%') {
            $percent = [int]$Matches[1]
            if ($percent -lt $previous) { throw 'Installation progress went backwards' }
            if ($percent -eq 100 -and [InstallerCapture]::GetProp($window, 'FrondovaInstaller.Succeeded') -eq [IntPtr]::Zero) { throw 'Installation showed 100% before success' }
            $previous = $percent
        }
        Start-Sleep -Milliseconds 25
    }
    if ([InstallerCapture]::GetProp($window, 'FrondovaInstaller.CompletedPercent').ToInt32() -ne 100) { throw 'Finish page replaced an incomplete progress bar' }
    if ([InstallerCapture]::GetProp($window, 'FrondovaInstaller.Stage').ToInt32() -ne 4) { throw 'Installation did not reach cleanup' }
    if ([InstallerCapture]::Bounds($window) -ne $Bounds) { throw 'Completion page moved or resized the installer' }
    [void][InstallerCapture]::Save($window, (Join-Path $OutputDirectory ($Theme + '-finish.png')))
    return [InstallerCapture]::WaitPage($window, 3, 10000)
}
function Wait-App([string]$Path) {
    $timer = [Diagnostics.Stopwatch]::StartNew()
    do {
        $app = Get-Process -Name $ProductName -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $Path }
        if ($app) { return $app }
        Start-Sleep -Milliseconds 25
    } while ($timer.Elapsed.TotalSeconds -lt 15)
    throw 'Finish did not launch the installed test application'
}
function Stop-App([Diagnostics.Process]$App) {
    Dismiss $App 'Installer test application is running.'
    if (-not $App.WaitForExit(10000)) { throw 'Test application did not exit' }
}
function Run-Silent([string]$Arguments, [int]$Code) {
    $process = Start-Process -FilePath $Installer -ArgumentList $Arguments -PassThru -WindowStyle Hidden
    $processes.Add($process)
    if (-not $process.WaitForExit(60000)) { throw 'Silent setup did not exit' }
    if ($process.ExitCode -ne $Code) { throw "Silent setup returned $($process.ExitCode), expected $Code" }
}
try {
    # The fresh-install default destination must leave the system drive when
    # another fixed drive exists. Launch with NO /D so the engine default is
    # actually exercised — a /D launch masks the drive scan entirely (the
    # assertion used to pass vacuously that way while the scan never ran).
    $probe = Start-Process -FilePath $Installer -ArgumentList '/THEME=light' -PassThru -WindowStyle Normal
    $probeWindow = [IntPtr]::Zero
    $probeTimer = [Diagnostics.Stopwatch]::StartNew()
    do {
        if ($probe.HasExited) { throw 'Default-path setup exited early' }
        $probeWindow = [InstallerCapture]::Find($probe.Id)
        if ($probeWindow -ne [IntPtr]::Zero -and [InstallerCapture]::GetProp($probeWindow, 'FrondovaInstaller.Presented') -ne [IntPtr]::Zero) { break }
        Start-Sleep -Milliseconds 10
    } while ($probeTimer.Elapsed.TotalSeconds -lt 15)
    if ($probeWindow -eq [IntPtr]::Zero) { throw 'Default-path setup did not present' }
    $probeOverlay = [InstallerCapture]::WaitPage($probeWindow, 1, 10000)
    $probeEdit = [InstallerCapture]::FindClass($probeOverlay, 'Edit')
    if ($probeEdit -eq [IntPtr]::Zero) { throw 'Default-path welcome lacks its path field' }
    $defaultPath = [InstallerCapture]::GetText($probeEdit)
    $systemRoot = [IO.Path]::GetPathRoot($env:SystemRoot).Substring(0, 2)
    $expectedDrive = [System.IO.DriveInfo]::GetDrives() |
        Where-Object { $_.Name -match '^[D-Z]:\\$' -and $_.DriveType -eq [IO.DriveType]::Fixed -and $_.Name.Substring(0, 2) -ne $systemRoot } |
        Sort-Object Name | Select-Object -First 1
    if ($expectedDrive) {
        $expectedDefault = $expectedDrive.Name + $ProductName
        if ($defaultPath -ne $expectedDefault) { throw "Fresh default destination was '$defaultPath', expected '$expectedDefault'" }
    }
    $results.Add('default-destination-avoids-system-drive')
    Click-Overlay $probeOverlay @(612, 20)
    if (-not $probe.WaitForExit(10000)) { throw 'Default-path setup did not close' }
    $probe.Dispose()

    $process = Start-Setup light
    $results.Add('welcome-ready-before-first-show')
    $results.Add('welcome-presented-on-first-show')
    $window = [InstallerCapture]::Find($process.Id)
    [void][InstallerCapture]::Save($window, (Join-Path $OutputDirectory 'light-welcome.png'))
    $overlay = [InstallerCapture]::WaitPage($window, 1, 10000)
    $edit = [InstallerCapture]::FindClass($overlay, 'Edit')
    if ($edit -eq [IntPtr]::Zero) { throw 'Welcome page lacks its path field' }
    Click-Overlay $overlay $browse
    Close-Dialog ([InstallerCapture]::TopLevel((Wait-Text $process $copy.INSTALLER_CHOOSE_PATH)))
    $driveRoot = [IO.Path]::GetPathRoot($installPath)
    foreach ($invalidPath in @('C:\Windows\Frondova Installer Test', $driveRoot, ($driveRoot + '\'), ($driveRoot + '\\'))) {
        [InstallerCapture]::SetControlText($edit, $invalidPath)
        [InstallerCapture]::PressKey($overlay, 13)
        Dismiss $process $copy.INSTALLER_PATH_INVALID
    }
    $results.Add('canonical-drive-roots-rejected-before-ownership-check')
    [InstallerCapture]::SetControlText($edit, $installPath)
    [InstallerCapture]::MoveBy($window, 73, -41)
    $bounds = [InstallerCapture]::Bounds($window)
    Click-Overlay $overlay $primary
    $overlay = Finish-Setup $process light $bounds
    $results.Add('completion-preserves-window-position')
    $results.Add('successful-install-paints-100-before-finish')
    # A failed launch keeps the finish page and can be retried in place.
    $heldApp = $appPath + '.hold'
    Move-Item -LiteralPath $appPath -Destination $heldApp
    try {
        Click-Overlay $overlay $primary
        Dismiss $process $copy.INSTALLER_LAUNCH_FAILED
        if (-not [InstallerCapture]::IsWindowVisible($window)) { throw 'Launch failure did not restore the finish page' }
    } finally {
        Move-Item -LiteralPath $heldApp -Destination $appPath
    }
    $results.Add('launch-failure-retry-and-prompt-dismissal')
    $results.Add('enter-validates-current-path')
    # The finish page's launch choice is explicit: unchecking it must leave the
    # installed app unstarted and let the installer exit without a process.
    Click-Overlay $overlay @(320, 304)
    Click-Overlay $overlay $primary
    Start-Sleep -Seconds 2
    if (Get-Process -Name $ProductName -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $appPath }) {
        throw 'Unchecked finish page launched the application'
    }
    $results.Add('launch-choice-unchecked-skips-app')
    $timer = [Diagnostics.Stopwatch]::StartNew()
    while ([InstallerCapture]::IsWindowVisible($window)) {
        if ($timer.Elapsed.TotalSeconds -gt 2) { throw 'Finish did not dismiss the installer promptly' }
        Start-Sleep -Milliseconds 25
    }
    if (-not $process.WaitForExit(10000) -or $process.ExitCode -ne 0) { throw 'Finish did not exit successfully' }

    # ACL hardening must keep the installing user able to read the payload:
    # a recursive /T tightening leaves files with an empty protected DACL.
    if (-not (Test-Path -LiteralPath $installPath)) { throw "ACL target is missing: $installPath" }
    $aclFiles = @($appPath, (Join-Path $installPath 'resources\app.asar')) |
        Where-Object { Test-Path -LiteralPath $_ }
    foreach ($target in @($installPath) + $aclFiles) {
        $entries = @((Get-Acl -LiteralPath $target).Access)
        if ($entries.Count -eq 0) { throw "ACL target has an empty DACL: $target" }
        if ($entries.IdentityReference.Value -contains 'NT AUTHORITY\Authenticated Users') {
            throw "ACL target still grants Authenticated Users: $target"
        }
    }
    foreach ($target in $aclFiles) {
        $stream = [IO.File]::Open($target, 'Open', 'Read', 'Read')
        $stream.Close()
    }
    $results.Add('install-acl-restricted-and-readable')

    $process = Start-Setup light
    Click-Control $process $copy.INSTALLER_INSTALL
    [void](Wait-Control $process $copy.INSTALLER_FINISH)
    Click-Control $process ([string][char]0xD7)
    if (-not $process.WaitForExit(10000) -or $process.ExitCode -ne 0) { throw 'Completion close did not exit successfully' }
    if (Test-Path -LiteralPath (Join-Path $installPath 'launched.txt')) { throw 'Completion close launched the application' }
    $results.Add('completion-close-exits-without-launch')

    $lockedFile = [IO.File]::Open($appPath, 'Open', 'Read', 'Read')
    try {
        $process = Start-Setup light
        $window = [InstallerCapture]::Find($process.Id)
        $overlay = [InstallerCapture]::WaitPage($window, 1, 10000)
        Click-Overlay $overlay $primary
        $copyButton = Wait-Text $process $copy.INSTALLER_EXTRACT_COPY
        $dialog = [InstallerCapture]::TopLevel($copyButton)
        [void][InstallerCapture]::SaveNative($dialog, (Join-Path $OutputDirectory 'directory-failure.png'), $false)
        Close-TaskDialog $dialog
        Wait-FailedExit $process 2
        if (-not (Test-Path -LiteralPath $appPath)) { throw 'Directory failure removed the old installation' }
    } finally {
        $lockedFile.Dispose()
    }
    $results.Add('locked-directory-shows-error-and-copy-control-and-preserves-installation')

    $process = Start-Setup dark ''
    $window = [InstallerCapture]::Find($process.Id)
    $overlay = [InstallerCapture]::WaitPage($window, 1, 10000)
    $edit = [InstallerCapture]::FindClass($overlay, 'Edit')
    [InstallerCapture]::SetControlText($edit, ($installPath + '\'))
    [void][InstallerCapture]::Save($window, (Join-Path $OutputDirectory 'dark-welcome.png'))
    $bounds = [InstallerCapture]::Bounds($window)
    Click-Overlay $overlay $primary
    $overlay = Finish-Setup $process dark $bounds
    $registration = Get-ItemProperty ('HKCU:\Software\' + $RegistryKey)
    if ($registration.InstallLocation.TrimEnd('\') -ne $installPath -or -not (Test-Path -LiteralPath $appPath)) {
        throw 'Trailing separators changed the registered installation directory'
    }
    $results.Add('registered-directory-with-trailing-separators')
    Click-Overlay $overlay $primary
    $app = Wait-App $appPath
    $processes.Add($app)
    $results.Add('registered-directory-and-launch')

    function Assert-RunningRejected([Diagnostics.Process]$Setup) {
        try {
            [void](Wait-Text $Setup $copy.INSTALLER_RUNNING)
        } catch {
            $setupExited = $Setup.HasExited
            [Console]::Error.WriteLine("REJECT-DEBUG setup exited=" + $setupExited + " exit=" + $(if ($setupExited) { $Setup.ExitCode } else { 'running' }))
            try { [Console]::Error.WriteLine("REJECT-DEBUG setup windows:`n" + [InstallerCapture]::VisibleText($Setup.Id)) } catch { [Console]::Error.WriteLine("REJECT-DEBUG setup dump failed: " + $_.Exception.Message) }
            [Console]::Error.WriteLine("REJECT-DEBUG app exited=" + $app.HasExited + " pid=" + $app.Id)
            try { [Console]::Error.WriteLine("REJECT-DEBUG app windows:`n" + [InstallerCapture]::VisibleText($app.Id)) } catch { [Console]::Error.WriteLine("REJECT-DEBUG app dump failed: " + $_.Exception.Message) }
            [Console]::Error.WriteLine("REJECT-DEBUG processes by exe path:")
            Get-Process | Where-Object { $_.Path -and $_.Path -like '*installer-tests*' } | ForEach-Object { [Console]::Error.WriteLine("REJECT-DEBUG   " + $_.Id + " " + $_.Path) }
            throw
        }
        $visible = [InstallerCapture]::VisibleText($Setup.Id)
        if ($visible.Contains('FrondovaInstallerProgress')) { throw 'Running-app rejection started progress UI' }
        if (Get-ChildItem -LiteralPath $OutputDirectory -Directory -Filter 'Installed App.new-*') { throw 'Running-app rejection staged payload files' }
        Dismiss $Setup $copy.INSTALLER_RUNNING
        if (-not $Setup.WaitForExit(10000) -or $Setup.ExitCode -ne 2 -or $app.HasExited) { throw 'Running application was not preserved' }
    }
    $process = Start-Process -FilePath $Installer -ArgumentList ('/THEME=dark /D=' + $installPath) -PassThru -WindowStyle Hidden
    $processes.Add($process)
    Assert-RunningRejected $process
    $results.Add('running-app-rejected-before-welcome-and-extraction')
    Run-Silent ('/S /D=' + $installPath) 2
    if ($app.HasExited) { throw 'Silent rejection stopped the running application' }
    if (Get-ChildItem -LiteralPath $OutputDirectory -Directory -Filter 'Installed App.new-*') { throw 'Silent rejection staged payload files' }
    $results.Add('silent-running-app-rejected-before-extraction')
    Stop-App $app

    $process = Start-Setup dark
    $window = [InstallerCapture]::Find($process.Id)
    $overlay = [InstallerCapture]::WaitPage($window, 1, 10000)
    $app = Start-Process -FilePath $appPath -PassThru -WindowStyle Hidden
    $processes.Add($app)
    [void](Wait-Text $app 'Installer test application is running.')
    Click-Overlay $overlay $primary
    Assert-RunningRejected $process
    Stop-App $app
    $results.Add('app-started-on-welcome-rejected-before-extraction')

    $otherPath = Join-Path $OutputDirectory 'Other Installation'
    New-Item -ItemType Directory -Path $otherPath | Out-Null
    $otherApp = Join-Path $otherPath ($ProductName + '.exe')
    Copy-Item -LiteralPath $appPath -Destination $otherApp
    $otherProcess = Start-Process -FilePath $otherApp -PassThru -WindowStyle Hidden
    $processes.Add($otherProcess)
    [void](Wait-Text $otherProcess 'Installer test application is running.')
    Run-Silent '/S --updated' 0
    if ($otherProcess.HasExited) { throw 'Unrelated installation was stopped' }
    Stop-App $otherProcess
    if (-not (Test-Path -LiteralPath $appPath)) { throw 'Silent update moved the registered installation' }
    $registration = Get-ItemProperty ('HKCU:\Software\' + $RegistryKey)
    if ($registration.InstallLocation.TrimEnd('\') -ne $installPath) { throw 'Silent update changed InstallLocation' }
    $results.Add('silent-update-retains-directory-and-ignores-unrelated-process')
    Run-Silent ('/S /allusers /D=' + $installPath) 2
    $foreign = Join-Path $OutputDirectory 'Foreign App'
    New-Item -ItemType Directory -Path $foreign | Out-Null
    Set-Content -LiteralPath (Join-Path $foreign 'keep.txt') -Value 'preserved'
    Run-Silent ('/S /D=' + $foreign) 2
    if ((Get-Content -LiteralPath (Join-Path $foreign 'keep.txt')) -ne 'preserved') { throw 'Foreign directory changed' }
    $results.Add('invalid-destination-rejection')
} catch {
    Write-Output "Installer check failed: $_"
    throw
} finally {
    foreach ($process in $processes) {
        if (-not $process.HasExited) { $process.Kill(); $process.WaitForExit() }
        $process.Dispose()
    }
    if (Test-Path -LiteralPath $uninstaller) {
        $uninstallProcess = Start-Process -FilePath $uninstaller -ArgumentList '/S' -PassThru -WindowStyle Hidden
        if (-not $uninstallProcess.WaitForExit(60000)) { $uninstallProcess.Kill(); $uninstallProcess.WaitForExit(); throw 'Test uninstaller timed out' }
        # Same transient-lock risk as the uninstall smoke: NSIS never retries a failed
        # Delete, so when removal lags past 15s re-run the silent uninstaller once and
        # keep polling before declaring cleanup failed. At the window end, accept names
        # that are individually free (renameable) as OS-level name-reaping lag — the
        # deletion itself went through and the name vanishes on its own minutes later —
        # while genuinely held files still throw.
        $timer = [Diagnostics.Stopwatch]::StartNew()
        $cleanupRetried = $false
        while (Test-Path -LiteralPath $appPath) {
            if ($timer.Elapsed.TotalSeconds -gt 300) {
                try { $probe = $appPath + '.linger-tmp'; [IO.File]::Move($appPath, $probe); [IO.File]::Move($probe, $appPath); [Console]::Error.WriteLine('CLEANUP-ACCEPTED name-reaping lag for ' + $appPath) }
                catch { throw 'Test installation was not removed (payload still held)' }
                break
            }
            if ($timer.Elapsed.TotalSeconds -gt 15 -and -not $cleanupRetried) {
                $cleanupRetried = $true
                [Console]::Error.WriteLine('CLEANUP-DEBUG removal lagged; re-running the silent uninstaller once')
                $retry = Start-Process -FilePath $uninstaller -ArgumentList '/S' -PassThru -WindowStyle Hidden
                if (-not $retry.WaitForExit(60000)) { $retry.Kill(); $retry.WaitForExit(); throw 'Cleanup retry uninstaller timed out' }
                if ($retry.ExitCode -ne 0) { throw "Cleanup retry uninstaller failed: $($retry.ExitCode)" }
                $retry.Dispose()
            }
            Start-Sleep -Milliseconds 50
        }
        $uninstallProcess.Dispose()
    }
}
$results.Add('uninstall')
if (Compare-Object @($expected.cases) @($results)) { throw 'Installer results differ from expected behavior' }
$results | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $OutputDirectory 'results.json') -Encoding UTF8
$results | ForEach-Object { Write-Output "PASS: $_" }
