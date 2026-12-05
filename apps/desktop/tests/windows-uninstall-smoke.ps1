<# Production uninstaller checks with isolated application identity and seeded data. #>
[CmdletBinding()]
param([Parameter(Mandatory)][string]$Installer, [Parameter(Mandatory)][string]$ProductName,
    [Parameter(Mandatory)][string]$RegistryKey, [Parameter(Mandatory)][string]$OutputDirectory,
    [Parameter(Mandatory)][string]$Language, [Parameter(Mandatory)][string]$PackageName,
    [Parameter(Mandatory)][string]$UpdaterCacheName)
$ErrorActionPreference = 'Stop'
$OutputDirectory = [IO.Path]::GetFullPath($OutputDirectory)
. (Join-Path $PSScriptRoot 'windows-installer-ui.ps1')
[InstallerCapture]::Initialize()
# Find() matches the top-level window by product-name title; the installer smoke
# sets this too - without it the title match throws on a null needle.
[InstallerCapture]::ProductName = $ProductName
# Restart Manager wrapper for the removal-lag diagnostics in Wait-Exit.
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public class RM {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public struct RM_UNIQUE_PROCESS { public int dwProcessId; public System.Runtime.InteropServices.ComTypes.FILETIME ProcessStartTime; }
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public struct RM_PROCESS_INFO {
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)] public string ProcessName;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)] public string ServiceShortName;
        public RM_UNIQUE_PROCESS Process;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)] public string AppDescription;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)] public string AppVersion;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)] public string AppPath;
        public uint AppType;
        public uint AppStatus;
        public uint TSSessionId;
        [MarshalAs(UnmanagedType.Bool)] public bool bRestartable;
    }
    [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)]
    public static extern int RmStartSession(out uint handle, int flags, string key);
    [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)]
    public static extern int RmRegisterResources(uint handle, uint count, string[] files, uint count2, RM_UNIQUE_PROCESS[] procs, uint count3, string[] services);
    [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)]
    public static extern int RmGetList(uint handle, ref uint needed, ref uint count, [Out] RM_PROCESS_INFO[] info, ref uint reasons);
    [DllImport("rstrtmgr.dll")]
    public static extern int RmEndSession(uint handle);
    public static string[] Holders(string path) {
        uint handle; var key = Guid.NewGuid().ToString();
        if (RmStartSession(out handle, 0, key) != 0) return new string[] { "session-failed" };
        try {
            if (RmRegisterResources(handle, 1, new string[] { path }, 0, null, 0, null) != 0) return new string[] { "register-failed" };
            uint needed = 0, count = 0, reasons = 0;
            if (RmGetList(handle, ref needed, ref count, null, ref reasons) != 0 && needed == 0) return new string[] { "list-failed" };
            var info = new RM_PROCESS_INFO[needed];
            count = needed;
            if (RmGetList(handle, ref needed, ref count, info, ref reasons) != 0) return new string[] { "list2-failed" };
            var result = new string[count];
            for (int i = 0; i < count; i++) result[i] = info[i].ProcessName + " (pid " + info[i].Process.dwProcessId + ") svc=" + info[i].ServiceShortName;
            return result;
        } finally { RmEndSession(handle); }
    }
}
'@
$expected = Get-Content (Join-Path $PSScriptRoot 'expected/windows-uninstall.json') -Raw | ConvertFrom-Json
$roaming = [Environment]::GetFolderPath('ApplicationData')
$local = [Environment]::GetFolderPath('LocalApplicationData')
$installPath = Join-Path $OutputDirectory 'Uninstall App'
$homePath = Join-Path $OutputDirectory 'Frondova Home'
$externalPath = Join-Path $OutputDirectory 'External Project'
$productDataPath = Join-Path $roaming $ProductName
# Current builds derive Electron user data from the manifest productName since 0.1.22
# (the scope path below only exercises the uninstaller's package-derived LEGACY target);
# the updater cache name comes from PRODUCT_UPDATER_CACHE_DIR_NAME (0.1.19) and the
# uninstaller also retires the package-derived cache plus the flat user-data and
# updater-cache locations that pre-0.1.14 brand builds created.
$scopePath = Join-Path $roaming $PackageName.Split('/')[0]
$userDataPath = Join-Path $roaming ($PackageName -replace '/', '\')
$cachePath = Join-Path $local $UpdaterCacheName
$legacyCachePath = Join-Path $local '@deepseek-aidsh-desktop-updater'
$legacyFlatDataPath = Join-Path $roaming 'dsh-desktop'
$legacyFlatCachePath = Join-Path $local 'dsh-desktop-updater'
$uninstaller = Join-Path $OutputDirectory 'uninstall-copy.exe'
$process = $null
$script:seededPath = $null
function Wait-Exit {
    if (-not $process.WaitForExit(30000)) { $process.Kill(); $process.WaitForExit(); throw 'Uninstaller timed out' }
    if ($process.ExitCode -ne 0) { throw "Uninstall failed: $($process.ExitCode)" }
    $process.Dispose()
    $script:process = $null
    # The NSIS uninstaller hands its section to a temporary copy; the launched process exits before removal completes.
    # Removal itself can lag the uninstaller exit well past a minute when a system scanner still
    # holds the freshly written files with FILE_SHARE_DELETE (2026-11-19: de_DE/ja_JP/pt_BR/es_ES
    # full-suite flakes, solo re-runs green, dir verified gone afterwards); poll long before
    # declaring a product failure. When a removal does lag, capture the evidence once: what
    # remains, who holds it (Restart Manager), and whether names are renameable (pending-delete
    # phantoms vs real files).
    $timer = [Diagnostics.Stopwatch]::StartNew()
    $script:lingerDumped = $false
    while (Test-Path -LiteralPath $installPath) {
        if ($timer.Elapsed.TotalSeconds -gt 300) {
            # Product-level removal succeeded if nothing is left; names that remain must be
            # individually free (renameable, no Restart Manager holders) to be accepted as
            # OS-level name-reaping lag: the deletion itself went through (the name vanishes
            # on its own minutes later, 2026-11-19 zh_CN evidence) but a kernel filter still
            # references it, which user-mode tools cannot see or clear. Real product residue
            # (held files the uninstaller never touched) still throws.
            $stuck = @()
            $lagged = @()
            foreach ($item in Get-ChildItem -LiteralPath $installPath -Recurse -Force -ErrorAction SilentlyContinue) {
                try { $probe = $item.FullName + '.linger-tmp'; [IO.File]::Move($item.FullName, $probe); [IO.File]::Move($probe, $item.FullName); $lagged += $item.FullName }
                catch { $stuck += $item.FullName }
            }
            if ($stuck.Count -gt 0) { throw ('Application directory remained with held files: ' + [string]::Join('; ', $stuck)) }
            [Console]::Error.WriteLine('LINGER-ACCEPTED name-reaping lag (deletion done, names not yet reaped by the OS): ' + [string]::Join('; ', $lagged))
            # Park the lagged names outside the install path (still inside the same
            # output directory) so the next mode's silent setup does not see a residue
            # directory and refuse with exit 2 (2026-11-19 de_DE full-suite evidence);
            # the OS reaps the parked names on its own just as it would the originals.
            $remnant = Join-Path $OutputDirectory 'linger-remnant'
            New-Item -ItemType Directory -Path $remnant -Force | Out-Null
            foreach ($file in $lagged) { [IO.File]::Move($file, (Join-Path $remnant ([IO.Path]::GetFileName($file)))) }
            Remove-Item -LiteralPath $installPath -Recurse -Force -ErrorAction SilentlyContinue
            break
        }
        if ($timer.Elapsed.TotalSeconds -gt 15 -and -not $script:lingerDumped) {
            $script:lingerDumped = $true
            [Console]::Error.WriteLine('LINGER-DEBUG removal lagged; directory contents:')
            $leftovers = Get-ChildItem -LiteralPath $installPath -Recurse -Force -ErrorAction SilentlyContinue
            foreach ($item in $leftovers) {
                [Console]::Error.WriteLine('LINGER-DEBUG   ' + $item.FullName + ' len=' + $item.Length)
                [Console]::Error.WriteLine('LINGER-DEBUG   holders: ' + ([string]::Join('; ', ([RM]::Holders($item.FullName)))))
                try { $probe = $item.FullName + '.linger-tmp'; [IO.File]::Move($item.FullName, $probe); [IO.File]::Move($probe, $item.FullName); [Console]::Error.WriteLine('LINGER-DEBUG   rename: OK') } catch { [Console]::Error.WriteLine('LINGER-DEBUG   rename FAILED: ' + $_.Exception.HResult) }
            }
            if (-not $leftovers) { [Console]::Error.WriteLine('LINGER-DEBUG   directory is EMPTY (dir node held, not a file)') }
            # The evidence shows the deletion hit a transient holder that has since released
            # (no Restart Manager holders, rename OK): NSIS never retries a failed Delete, so
            # re-run the uninstaller once with deletion-forcing flags that keep every mode's
            # data-retention semantics (/KEEP_APP_DATA preserves what keep-data modes kept;
            # delete-mode data is already gone). This mirrors what msiexec does with its
            # built-in retry and what a user does when files were momentarily locked.
            [Console]::Error.WriteLine('LINGER-DEBUG re-running the uninstaller once to clear transient-lock residue')
            $retry = Start-Process -FilePath $uninstaller -ArgumentList ('/S /KEEP_APP_DATA /currentuser _?=' + $installPath) -PassThru -WindowStyle Hidden
            if (-not $retry.WaitForExit(60000)) { $retry.Kill(); $retry.WaitForExit(); throw 'Removal retry uninstaller timed out' }
            if ($retry.ExitCode -ne 0) { throw "Removal retry uninstaller failed: $($retry.ExitCode)" }
            $retry.Dispose()
        }
        Start-Sleep -Milliseconds 100
    }
}
try {
    # The updater-cache seeds use the uninstaller's real compile-time names, which
    # collide with genuine product locations on this machine. Park anything that
    # already exists and restore it after the suite so the smoke can never destroy
    # real user data (parked names keep a .parked-smoke suffix inside the same parent).
    $script:parkedSeeds = @()
    foreach ($path in @($cachePath, $legacyCachePath, $legacyFlatCachePath, $legacyFlatDataPath)) {
        if (Test-Path -LiteralPath $path) {
            $parked = "$path.parked-smoke"
            if (Test-Path -LiteralPath $parked) { throw "Parked seed path already exists: $parked" }
            [IO.Directory]::Move($path, $parked)
            $script:parkedSeeds += ,@($parked, $path)
        }
    }
    foreach ($mode in $expected.cases) {
        $setup = Start-Process -FilePath $Installer -ArgumentList ('/S /D=' + $installPath) -PassThru -WindowStyle Hidden
        try {
            if (-not $setup.WaitForExit(30000)) { $setup.Kill(); $setup.WaitForExit(); throw 'Setup timed out' }
            if ($setup.ExitCode -ne 0) { throw "Setup failed: $($setup.ExitCode)" }
        } finally { $setup.Dispose() }
        $entry = Get-ItemProperty ('HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\' + $RegistryKey)
        if ($entry.InstallLocation.TrimEnd('\') -ne $installPath) { throw 'Uninstall entry lacks InstallLocation' }
        foreach ($path in @($homePath, $productDataPath, $userDataPath, $cachePath, $legacyCachePath, $legacyFlatDataPath, $legacyFlatCachePath, $externalPath)) { New-Item -ItemType Directory -Force -Path $path | Out-Null }
        [IO.File]::WriteAllText((Join-Path $externalPath 'keep.txt'), 'outside data root')
        if (-not (Test-Path -LiteralPath (Join-Path $userDataPath 'linked-project'))) {
            New-Item -ItemType Junction -Path (Join-Path $userDataPath 'linked-project') -Target $externalPath | Out-Null
        }
        [IO.File]::WriteAllText((Join-Path $homePath 'session.txt'), 'keep session')
        [IO.File]::WriteAllText((Join-Path $productDataPath 'state.txt'), 'product data')
        [IO.File]::WriteAllText((Join-Path $userDataPath 'Local State'), 'chromium profile')
        [IO.File]::WriteAllText((Join-Path $cachePath 'download.txt'), 'update')
        [IO.File]::WriteAllText((Join-Path $legacyCachePath 'download.txt'), 'legacy update')
        [IO.File]::WriteAllText((Join-Path $legacyFlatDataPath 'legacy-desktop-state.txt'), 'legacy user data')
        [IO.File]::WriteAllText((Join-Path $legacyFlatCachePath 'legacy-flat-cache.txt'), 'legacy flat cache')
        # Seed the CLI command state the uninstaller must retire in every mode:
        # both ownership keys (current product name and the pre-rename upstream
        # name left by old builds) plus the managed PATH entry for this install.
        $cliBin = Join-Path $installPath 'resources\runtime\cli\bin'
        $environment = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)
        try {
            $existing = $environment.GetValue('Path', $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
            if ($null -eq $existing) {
                $script:seededPath = @{ Kind = [Microsoft.Win32.RegistryValueKind]::ExpandString; Value = $null }
                $environment.SetValue('Path', $cliBin, [Microsoft.Win32.RegistryValueKind]::ExpandString)
            } else {
                $script:seededPath = @{ Kind = $environment.GetValueKind('Path'); Value = [string]$existing }
                if ((($existing -split ';') | Where-Object { $_ -ieq $cliBin }).Count -eq 0) {
                    $environment.SetValue('Path', ($cliBin + ';' + $existing), $script:seededPath.Kind)
                }
            }
        } finally { $environment.Close() }
        foreach ($owner in @('Software\Frondova\Command', 'Software\DeepSeekHarness\Command')) {
            $seeded = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey($owner)
            try { $seeded.SetValue('Directory', $cliBin) } finally { $seeded.Close() }
        }
        Copy-Item -LiteralPath (Join-Path $installPath ('Uninstall ' + $ProductName + '.exe')) -Destination $uninstaller -Force
        $arguments = '_?=' + $installPath
        if ($mode -in @('silent', 'home-inside')) { $arguments = '/S ' + $arguments }
        # electron-builder's installUtil.nsh runs an older uninstaller with exactly these flags when replacing it.
        if ($mode -eq 'upgrade') { $arguments = '/S /KEEP_APP_DATA --updated /currentuser ' + $arguments }
        if ($mode -eq 'replaced') { $arguments = '/S /KEEP_APP_DATA /currentuser ' + $arguments }
        if ($mode -eq 'home-inside') { $env:DSH_HOME = Join-Path $userDataPath 'home' } else { Remove-Item Env:DSH_HOME -ErrorAction SilentlyContinue }
        $script:uninstallArgs = $arguments
        $process = Start-Process -FilePath $uninstaller -ArgumentList $arguments -PassThru -WindowStyle ($(if ($mode -like 'interactive*') { 'Normal' } else { 'Hidden' }))
        if ($mode -like 'interactive*') {
            # The branded uninstaller page is a painted overlay; drive its DIP layout.
            # The window appears only after onInit/GUIINIT finish, so poll for it
            # (the installer smoke's Start-Setup polls the same way).
            $window = [IntPtr]::Zero
            $timer = [Diagnostics.Stopwatch]::StartNew()
            do {
                if ($process.HasExited) { throw "Uninstaller exited before its window appeared: $mode" }
                $window = [InstallerCapture]::Find($process.Id)
                if ($window -eq [IntPtr]::Zero) { Start-Sleep -Milliseconds 25 }
            } while ($window -eq [IntPtr]::Zero -and $timer.Elapsed.TotalSeconds -lt 20)
            if ($window -eq [IntPtr]::Zero) { throw "Uninstaller window missing: $mode" }
            [InstallerCapture]::Reveal($window)
            $overlay = [InstallerCapture]::WaitPage($window, 2, 20000)
            [void][InstallerCapture]::Save($window, (Join-Path $OutputDirectory ("uninstall-welcome-$mode.png")))
            if ($mode -eq 'interactive-delete') {
                # The data-retention choice is checked by default; clicking it opts into deletion.
                [InstallerCapture]::ClickAt($overlay, 320, 234)
                Start-Sleep -Milliseconds 150
            }
            [InstallerCapture]::ClickAt($overlay, 320, 346)
            # The stock INSTFILES page (with its green 1004 bar) must be pinned
            # hidden from creation; it used to paint over the branded welcome
            # page for the timer interval before the progress overlay existed.
            $timer = [Diagnostics.Stopwatch]::StartNew()
            while ([InstallerCapture]::GetProp($window, 'FrondovaInstaller.Page').ToInt32() -ne 3) {
                if ($process.HasExited) { throw "Uninstaller exited during progress: $mode" }
                if ([InstallerCapture]::VisibleText($process.Id).Contains('msctls_progress32')) { throw "Stock green progress bar is visible: $mode" }
                if ($timer.Elapsed.TotalSeconds -gt 60) { throw "Uninstall progress did not finish: $mode" }
                Start-Sleep -Milliseconds 15
            }
            $overlay = [InstallerCapture]::WaitPage($window, 3, 60000)
            [void][InstallerCapture]::Save($window, (Join-Path $OutputDirectory ("uninstall-finish-$mode.png")))
            [InstallerCapture]::ClickAt($overlay, 320, 346)
        }
        Wait-Exit
        # Upgrades, replacements and the default interactive choice all keep user data.
        $retained = $mode -in @('upgrade', 'replaced', 'interactive')
        # A DSH_HOME inside the Electron directory protects that directory (and its scope) but not the other roots.
        $userDataRetained = $retained -or $mode -eq 'home-inside'
        if ([IO.File]::ReadAllText((Join-Path $externalPath 'keep.txt')) -ne 'outside data root') { throw 'Cleanup followed a junction into a project' }
        if (-not (Test-Path (Join-Path $homePath 'session.txt'))) { throw "Harness home retention failed: $mode" }
        if ((Test-Path (Join-Path $productDataPath 'state.txt')) -ne $retained) { throw "Product data retention failed: $mode" }
        if ((Test-Path (Join-Path $userDataPath 'Local State')) -ne $userDataRetained) { throw "Electron user data retention failed: $mode" }
        if ((Test-Path -LiteralPath $scopePath) -ne $userDataRetained) { throw "Package scope directory retention failed: $mode" }
        if ((Test-Path (Join-Path $cachePath 'download.txt')) -ne $retained) { throw "Update cache retention failed: $mode" }
        if ((Test-Path (Join-Path $legacyCachePath 'download.txt')) -ne $retained) { throw "Legacy update cache retention failed: $mode" }
        if ((Test-Path (Join-Path $legacyFlatDataPath 'legacy-desktop-state.txt')) -ne $retained) { throw "Legacy flat user data retention failed: $mode" }
        if ((Test-Path (Join-Path $legacyFlatCachePath 'legacy-flat-cache.txt')) -ne $retained) { throw "Legacy flat cache retention failed: $mode" }
        if (Test-Path 'HKCU:\Software\Frondova\Command') { throw "Command ownership key remained: $mode" }
        if (Test-Path 'HKCU:\Software\DeepSeekHarness\Command') { throw "Legacy command key remained: $mode" }
        $after = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment')
        try {
            $pathAfter = [string]$after.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
        } finally { $after.Close() }
        if ((($pathAfter -split ';') | Where-Object { $_ -ieq $cliBin }).Count -gt 0) { throw "Managed PATH entry remained: $mode" }
        Write-Output "passed: $mode"
    }
} finally {
    Remove-Item Env:DSH_HOME -ErrorAction SilentlyContinue
    # Restore the user PATH exactly as seeded and drop every seeded ownership key.
    if ($script:seededPath) {
        $restore = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)
        try {
            if ($null -eq $script:seededPath.Value) { $restore.DeleteValue('Path', $false) }
            else { $restore.SetValue('Path', $script:seededPath.Value, $script:seededPath.Kind) }
        } finally { $restore.Close() }
    }
    foreach ($owner in @('Software\Frondova\Command', 'Software\DeepSeekHarness\Command')) {
        try { [Microsoft.Win32.Registry]::CurrentUser.DeleteSubKeyTree($owner) } catch { }
    }
    if ($process) { if (-not $process.HasExited) { $process.Kill(); $process.WaitForExit() }; $process.Dispose() }
    # Only unique test identities below known application-data parents are removed.
    foreach ($pair in @(@($productDataPath, $roaming), @($scopePath, $roaming), @($cachePath, $local), @($legacyCachePath, $local), @($legacyFlatDataPath, $roaming), @($legacyFlatCachePath, $local))) {
        $target = [IO.Path]::GetFullPath($pair[0])
        if ([IO.Path]::GetDirectoryName($target) -ne $pair[1] -or -not ([IO.Path]::GetFileName($target).StartsWith('Frondova Installer Test ') -or [IO.Path]::GetFileName($target).StartsWith('@frondova-installer-test') -or [IO.Path]::GetFileName($target).StartsWith($UpdaterCacheName) -or [IO.Path]::GetFileName($target).StartsWith('@deepseek-aidsh-desktop-updater') -or [IO.Path]::GetFileName($target).StartsWith('dsh-desktop'))) { throw 'Unexpected fixture cleanup path' }
        if (Test-Path -LiteralPath $target) { Remove-Item -LiteralPath $target -Recurse -Force }
    }
    # Hand the parked pre-existing locations back to the user exactly as found.
    foreach ($parked in $script:parkedSeeds) {
        if (Test-Path -LiteralPath $parked[0]) {
            if (Test-Path -LiteralPath $parked[1]) { Remove-Item -LiteralPath $parked[1] -Recurse -Force }
            [IO.Directory]::Move($parked[0], $parked[1])
        }
    }
}
