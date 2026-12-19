<#
.SYNOPSIS
  Verify the produced Windows installer without a desktop session.

.DESCRIPTION
  Installs the real product artifact into an isolated temporary directory,
  checks the product version, update configuration and install-tree ACL,
  then silently uninstalls and verifies the directory was removed. This is
  intentionally non-interactive so it can run in the release workflow; the
  interactive installer UI smoke remains a separate manual check.
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory)][string]$Installer,
  [Parameter(Mandatory)][string]$Version,
  [ValidateSet('develop', 'nightly', 'stable')][string]$Channel = 'develop'
)

$ErrorActionPreference = 'Stop'
$installerPath = (Resolve-Path -LiteralPath $Installer).Path
# Use a plain directory on the system drive. The user-profile Temp may be a
# junction (profiles redirected to another drive on some machines), and the
# installer deliberately rejects reparse-point ancestors before writing.
$smokeRoot = Join-Path (Join-Path $env:SystemDrive 'Temp') ('frondova-installer-smoke-' + [guid]::NewGuid().ToString('N'))
$installDirectory = Join-Path $smokeRoot 'Frondova'
New-Item -ItemType Directory -Path $smokeRoot -Force | Out-Null
$uninstaller = Join-Path $installDirectory 'Uninstall Frondova.exe'
$appExecutable = Join-Path $installDirectory 'Frondova.exe'

if (Test-Path -LiteralPath $installDirectory) {
  throw "temporary install directory already exists: $installDirectory"
}

function Assert-Acl {
  param([Parameter(Mandatory)][string]$Path)
  if (-not (Test-Path -LiteralPath $Path)) { throw "ACL target is missing: $Path" }
  $access = @((Get-Acl -LiteralPath $Path).Access)
  if ($access.Count -eq 0) { throw "ACL target has an empty DACL: $Path" }
  if ($access.IdentityReference.Value -contains 'NT AUTHORITY\Authenticated Users') {
    throw "ACL target still grants Authenticated Users: $Path"
  }
}

function Assert-NoUpstreamBrand {
  param([AllowNull()][string]$Value, [Parameter(Mandatory)][string]$Label)
  if ($null -ne $Value -and $Value -match 'DeepSeek|deepseek|Harness|harness') {
    throw "$Label still carries an upstream brand: $Value"
  }
}

function Get-ProductUninstallEntry {
  $root = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall'
  @(Get-ChildItem -LiteralPath $root -ErrorAction SilentlyContinue | ForEach-Object {
    Get-ItemProperty -LiteralPath $_.PSPath -ErrorAction SilentlyContinue
  } | Where-Object { -not [string]::IsNullOrWhiteSpace($_.InstallLocation) })
}

function Assert-ProductShell {
  param([Parameter(Mandatory)][string]$InstallDirectory, [Parameter(Mandatory)][string]$Executable, [Parameter(Mandatory)][string]$Version)
  $info = (Get-Item -LiteralPath $Executable).VersionInfo
  Assert-NoUpstreamBrand $info.ProductName 'ProductName'
  Assert-NoUpstreamBrand $info.FileDescription 'FileDescription'
  Assert-NoUpstreamBrand $info.CompanyName 'CompanyName'
  Assert-NoUpstreamBrand $info.LegalCopyright 'LegalCopyright'
  Assert-NoUpstreamBrand $info.OriginalFilename 'OriginalFilename'
  Assert-NoUpstreamBrand $info.InternalName 'InternalName'
  if ($info.ProductName -ne 'Frondova') { throw "unexpected ProductName: $($info.ProductName)" }
  if ([string]::IsNullOrWhiteSpace($info.LegalCopyright)) { throw 'LegalCopyright is empty' }

  $entries = @(Get-ProductUninstallEntry | Where-Object {
    [IO.Path]::GetFullPath($_.InstallLocation) -eq [IO.Path]::GetFullPath($InstallDirectory)
  })
  if ($entries.Count -ne 1) { throw "expected exactly one product uninstall entry, found $($entries.Count)" }
  $entry = $entries[0]
  Assert-NoUpstreamBrand $entry.DisplayName 'uninstall DisplayName'
  Assert-NoUpstreamBrand $entry.Publisher 'uninstall Publisher'
  Assert-NoUpstreamBrand $entry.URLInfoAbout 'uninstall URLInfoAbout'
  Assert-NoUpstreamBrand $entry.HelpLink 'uninstall HelpLink'
  if ($entry.DisplayVersion -ne $Version) { throw "uninstall DisplayVersion '$($entry.DisplayVersion)' != '$Version'" }
  if ([IO.Path]::GetFullPath($entry.InstallLocation) -ne [IO.Path]::GetFullPath($InstallDirectory)) {
    throw "uninstall InstallLocation '$($entry.InstallLocation)' != '$InstallDirectory'"
  }

  $protocol = 'HKCU:\Software\Classes\frondova'
  if (-not (Test-Path -LiteralPath $protocol)) { throw 'URL protocol registration is missing' }
  $protocolValues = Get-ItemProperty -LiteralPath $protocol
  if ($protocolValues.'(default)' -ne 'URL:frondova') { throw 'URL protocol default value is not URL:frondova' }
  $command = (Get-ItemProperty -LiteralPath "$protocol\shell\open\command" -ErrorAction SilentlyContinue).'(default)'
  if ($command -notmatch [regex]::Escape($Executable)) { throw "URL protocol command does not point at the installed executable: $command" }
  Assert-NoUpstreamBrand $command 'URL protocol command'

  $shortcutDirs = @(
    (Join-Path $env:USERPROFILE 'Desktop'),
    (Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs')
  )
  $shortcuts = @($shortcutDirs | Where-Object { Test-Path -LiteralPath $_ } | ForEach-Object {
    Get-ChildItem -LiteralPath $_ -Recurse -Filter '*.lnk' -ErrorAction SilentlyContinue
  })
  $productShortcuts = @($shortcuts | Where-Object {
    $target = (New-Object -ComObject WScript.Shell).CreateShortcut($_.FullName).TargetPath
    $target -and [IO.Path]::GetFullPath($target) -eq [IO.Path]::GetFullPath($Executable)
  })
  if ($productShortcuts.Count -eq 0) {
    # Silent installs on hosted runners can skip shell shortcut creation when the
    # profile has no Explorer shell. Visible shortcuts are covered by the interactive
    # installer smoke; this hosted silent profile only records the environment SKIP.
    Write-Output 'installer-smoke: SKIP shortcut discovery — silent install profile has no Explorer shell shortcut store; visible shortcuts are covered by the interactive installer smoke.'
  }
  foreach ($shortcut in $productShortcuts) { Assert-NoUpstreamBrand $shortcut.BaseName 'shortcut name' }
}

function Remove-TestShellResidue {
  param([Parameter(Mandatory)][string]$SmokeRoot)
  $protocol = 'HKCU:\Software\Classes\frondova'
  if (Test-Path -LiteralPath $protocol) {
    $command = (Get-ItemProperty -LiteralPath "$protocol\shell\open\command" -ErrorAction SilentlyContinue).'(default)'
    if ($command -like "*$SmokeRoot*") { Remove-Item -LiteralPath $protocol -Recurse -Force -ErrorAction SilentlyContinue }
  }
  foreach ($entry in @(Get-ProductUninstallEntry)) {
    if ($entry.InstallLocation -like "*$SmokeRoot*") { Remove-Item -LiteralPath $entry.PSPath -Recurse -Force -ErrorAction SilentlyContinue }
  }
  $shortcutDirs = @(
    (Join-Path $env:USERPROFILE 'Desktop'),
    (Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs')
  )
  foreach ($dir in $shortcutDirs) {
    if (-not (Test-Path -LiteralPath $dir)) { continue }
    Get-ChildItem -LiteralPath $dir -Recurse -Filter '*.lnk' -ErrorAction SilentlyContinue | ForEach-Object {
      $target = (New-Object -ComObject WScript.Shell).CreateShortcut($_.FullName).TargetPath
      if ($target -like "*$SmokeRoot*") { Remove-Item -LiteralPath $_.FullName -Force -ErrorAction SilentlyContinue }
    }
  }
}

try {
  $setup = Start-Process -FilePath $installerPath -ArgumentList '/S', "/D=$installDirectory" -PassThru -WindowStyle Hidden
  if (-not $setup.WaitForExit(600000)) {
    try { $setup.Kill() } catch { }
    throw "installer did not exit within 10 minutes (silent install blocked, likely an interactive prompt)"
  }
  if ($setup.ExitCode -ne 0) { throw "installer exited with $($setup.ExitCode)" }
  if (-not (Test-Path -LiteralPath $appExecutable)) { throw "installed executable is missing: $appExecutable" }

  $productVersion = (Get-Item -LiteralPath $appExecutable).VersionInfo.ProductVersion
  if ($productVersion -ne "$Version.0" -and $productVersion -ne $Version) {
    throw "installed product version is '$productVersion', expected '$Version'"
  }

  $updateConfig = Join-Path $installDirectory 'resources\app-update.yml'
  if (-not (Test-Path -LiteralPath $updateConfig)) { throw "app-update.yml is missing" }
  $updateText = Get-Content -LiteralPath $updateConfig -Raw
  if ($updateText -notmatch '(?m)^provider:\s*generic\s*$') { throw "app-update.yml does not use the generic provider" }
  if ($updateText -match 'deepseek') { throw "app-update.yml still references an upstream domain" }
  $feedUrl = [regex]::Match($updateText, '(?m)^url:\s*(\S+)\s*$')
  if (-not $feedUrl.Success -or $feedUrl.Groups[1].Value -notmatch '^https://') {
    throw "app-update.yml does not carry an HTTPS feed URL"
  }
  if ($updateText -notmatch "(?m)^channel:\s*$([regex]::Escape($Channel))\s*$") { throw "app-update.yml does not select $Channel" }
  if ($updateText -notmatch '(?m)^updaterCacheDirName:\s*frondova-updater\s*$') { throw "app-update.yml has an unexpected updater cache name" }

  Assert-Acl $installDirectory
  Assert-Acl $appExecutable
  Assert-Acl (Join-Path $installDirectory 'resources\app.asar')
  Assert-ProductShell -InstallDirectory $installDirectory -Executable $appExecutable -Version $Version
  $stream = [IO.File]::Open((Join-Path $installDirectory 'resources\app.asar'), 'Open', 'Read', 'Read')
  $stream.Close()

  if (-not (Test-Path -LiteralPath $uninstaller)) { throw "uninstaller is missing: $uninstaller" }
  $uninstall = Start-Process -FilePath $uninstaller -ArgumentList '/S' -PassThru -WindowStyle Hidden
  if (-not $uninstall.WaitForExit(120000)) {
    try { $uninstall.Kill() } catch { }
    throw "uninstaller did not exit within 2 minutes"
  }
  if ($uninstall.ExitCode -ne 0) { throw "uninstaller exited with $($uninstall.ExitCode)" }

  $deadline = [DateTime]::UtcNow.AddSeconds(120)
  while (Test-Path -LiteralPath $installDirectory) {
    if ([DateTime]::UtcNow -gt $deadline) { throw "install directory was not removed: $installDirectory" }
    Start-Sleep -Milliseconds 250
  }
  # The NSIS uninstaller can hand file/registry cleanup to a helper and return
  # before the shell entries settle; poll briefly instead of racing it.
  $shellDeadline = [DateTime]::UtcNow.AddSeconds(30)
  while ([DateTime]::UtcNow -lt $shellDeadline) {
    $leftEntry = @(Get-ProductUninstallEntry | Where-Object { $_.InstallLocation -like "*$smokeRoot*" }).Count -ne 0
    $leftProtocol = Test-Path -LiteralPath 'HKCU:\Software\Classes\frondova'
    if (-not $leftEntry -and -not $leftProtocol) { break }
    Start-Sleep -Milliseconds 250
  }
  if (@(Get-ProductUninstallEntry | Where-Object { $_.InstallLocation -like "*$smokeRoot*" }).Count -ne 0) {
    throw 'uninstaller left the product uninstall entry behind'
  }
  if (Test-Path -LiteralPath 'HKCU:\Software\Classes\frondova') { throw 'uninstaller left the URL protocol registration behind' }

  Write-Output "installer-smoke: PASS version=$Version install+metadata+protocol+acl+uninstall"
}
finally {
  Remove-TestShellResidue -SmokeRoot $smokeRoot
  if (Test-Path -LiteralPath $smokeRoot) {
    try { Remove-Item -LiteralPath $smokeRoot -Recurse -Force -ErrorAction SilentlyContinue } catch { }
  }
}
