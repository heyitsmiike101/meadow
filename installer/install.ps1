<#
.SYNOPSIS
Installs Meadow for the current user (no administrator rights needed).
.DESCRIPTION
Copies Meadow.exe to %LOCALAPPDATA%\Programs\Meadow, offers it under "Open with"
and Settings > Default apps for .md and .markdown, adds an "Open with Meadow"
right-click entry and a Start menu shortcut. Safe to run again. -WhatIf shows
what would change without changing anything.
.PARAMETER Source
The built Meadow.exe. Default: next to this script, then ..\build\bin.
#>
[CmdletBinding(SupportsShouldProcess)]
param([string]$Source)

Set-StrictMode -Version 2
$ErrorActionPreference = 'Stop'

if (-not $Source) {
    $Source = Join-Path $PSScriptRoot 'Meadow.exe'
    if (-not (Test-Path -LiteralPath $Source)) {
        $Source = Join-Path (Split-Path -Parent $PSScriptRoot) 'build\bin\Meadow.exe'
    }
}
if (-not (Test-Path -LiteralPath $Source -PathType Leaf)) { throw "Meadow.exe not found: $Source" }

$dir = Join-Path $env:LOCALAPPDATA 'Programs\Meadow'
$exe = Join-Path $dir 'Meadow.exe'
$command = "`"$exe`" `"%1`""
$icon = "`"$exe`",0"
$progId = 'Meadow.Markdown'
$classes = 'Software\Classes'
$extensions = '.md', '.markdown'
$shortcut = Join-Path ([Environment]::GetFolderPath('Programs')) 'Meadow.lnk'
$hkcu = [Microsoft.Win32.Registry]::CurrentUser

# The .NET registry API treats names literally; "" is a key's default value.
function Set-Value([string]$Key, [string]$Name, [string]$Value) {
    if (-not $PSCmdlet.ShouldProcess("HKCU\$Key [$Name]", "set to $Value")) { return }
    $k = $hkcu.CreateSubKey($Key)
    try { $k.SetValue($Name, $Value, [Microsoft.Win32.RegistryValueKind]::String) } finally { $k.Close() }
}
function Get-Value([string]$Root, [string]$Key, [string]$Name) {
    $base = if ($Root -eq 'HKCR') { [Microsoft.Win32.Registry]::ClassesRoot } else { $hkcu }
    $k = $base.OpenSubKey($Key)
    if ($null -eq $k) { return $null }
    try { return $k.GetValue($Name) } finally { $k.Close() }
}

if ($PSCmdlet.ShouldProcess($exe, "copy from $Source")) {
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
    try {
        Copy-Item -LiteralPath $Source -Destination $exe -Force
    } catch {
        throw "Could not copy to $exe. Close any open Meadow windows and run this again. ($($_.Exception.Message))"
    }
}

# File type
Set-Value "$classes\$progId" '' 'Markdown document'
Set-Value "$classes\$progId" 'FriendlyTypeName' 'Markdown document'
Set-Value "$classes\$progId\DefaultIcon" '' $icon
Set-Value "$classes\$progId\shell\open" 'FriendlyAppName' 'Meadow'
Set-Value "$classes\$progId\shell\open\command" '' $command

# "Open with" list
$app = "$classes\Applications\Meadow.exe"
Set-Value $app 'FriendlyAppName' 'Meadow'
Set-Value "$app\DefaultIcon" '' $icon
Set-Value "$app\shell\open\command" '' $command
foreach ($ext in $extensions) {
    Set-Value "$app\SupportedTypes" $ext ''
    Set-Value "$classes\$ext\OpenWithProgids" $progId ''
    $verb = "$classes\SystemFileAssociations\$ext\shell\Meadow"
    Set-Value $verb '' 'Open with Meadow'
    Set-Value $verb 'Icon' $icon
    Set-Value "$verb\command" '' $command
}

# Settings > Default apps
$caps = 'Software\Meadow\Capabilities'
Set-Value $caps 'ApplicationName' 'Meadow'
Set-Value $caps 'ApplicationDescription' 'Simple markdown editor'
Set-Value $caps 'ApplicationIcon' $icon
foreach ($ext in $extensions) { Set-Value "$caps\FileAssociations" $ext $progId }
Set-Value 'Software\RegisteredApplications' 'Meadow' $caps

# Become the default only where nothing else is. UserChoice is never touched.
foreach ($ext in $extensions) {
    $fileExts = "Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\$ext"
    $choice = Get-Value 'HKCU' "$fileExts\UserChoiceLatest\ProgId" 'ProgId' # newer Windows 11; wins over UserChoice
    if (-not $choice) { $choice = Get-Value 'HKCU' "$fileExts\UserChoice" 'ProgId' }
    $current = Get-Value 'HKCR' $ext ''
    if (-not $choice -and -not $current) {
        Set-Value "$classes\$ext" '' $progId
    } elseif ($(if ($choice) { $choice } else { $current }) -ne $progId) {
        Write-Host "$ext already opens with another app. To change it: right-click a file > Open with > Choose another app > Meadow > Always."
    }
}

if ($PSCmdlet.ShouldProcess($shortcut, 'create Start menu shortcut')) {
    $shell = New-Object -ComObject WScript.Shell
    $link = $shell.CreateShortcut($shortcut)
    $link.TargetPath = $exe
    $link.WorkingDirectory = $dir
    $link.IconLocation = "$exe,0"
    $link.Description = 'Markdown editor'
    $link.Save()
}

if ($PSCmdlet.ShouldProcess('Explorer', 'refresh file associations')) {
    if (-not ('Meadow.Shell' -as [type])) {
        Add-Type -Namespace Meadow -Name Shell -MemberDefinition '[DllImport("shell32.dll")] public static extern void SHChangeNotify(int eventId, uint flags, IntPtr item1, IntPtr item2);'
    }
    [Meadow.Shell]::SHChangeNotify(0x08000000, 0, [IntPtr]::Zero, [IntPtr]::Zero) # SHCNE_ASSOCCHANGED
    Write-Host "Meadow installed to $exe"
}
