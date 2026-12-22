<#
.SYNOPSIS
Removes what install.ps1 added for the current user. Documents, preferences and
recovery copies in %LOCALAPPDATA%\Meadow are kept. -WhatIf shows what would change.
#>
[CmdletBinding(SupportsShouldProcess)]
param()

Set-StrictMode -Version 2
$ErrorActionPreference = 'Stop'

$dir = Join-Path $env:LOCALAPPDATA 'Programs\Meadow'
$exe = Join-Path $dir 'Meadow.exe'
$progId = 'Meadow.Markdown'
$classes = 'Software\Classes'
$shortcut = Join-Path ([Environment]::GetFolderPath('Programs')) 'Meadow.lnk'
$hkcu = [Microsoft.Win32.Registry]::CurrentUser

function Remove-Tree([string]$Key) {
    $k = $hkcu.OpenSubKey($Key)
    if ($null -eq $k) { return }
    $k.Close()
    if ($PSCmdlet.ShouldProcess("HKCU\$Key", 'delete key')) { $hkcu.DeleteSubKeyTree($Key, $false) }
}
function Remove-Value([string]$Key, [string]$Name, [string]$OnlyIf) {
    $k = $hkcu.OpenSubKey($Key, $true)
    if ($null -eq $k) { return }
    try {
        if ($k.GetValueNames() -notcontains $Name) { return }
        if ($OnlyIf -and $k.GetValue($Name) -ne $OnlyIf) { return }
        if ($PSCmdlet.ShouldProcess("HKCU\$Key [$Name]", 'delete value')) { $k.DeleteValue($Name, $false) }
    } finally { $k.Close() }
}
# Deletes a shared key only when nothing is left in it.
function Remove-IfEmpty([string]$Key) {
    $k = $hkcu.OpenSubKey($Key)
    if ($null -eq $k) { return }
    $empty = $k.SubKeyCount -eq 0 -and $k.ValueCount -eq 0
    $k.Close()
    if ($empty -and $PSCmdlet.ShouldProcess("HKCU\$Key", 'delete empty key')) { $hkcu.DeleteSubKey($Key, $false) }
}

# The program first: if it is running, stop before unregistering anything.
if ((Test-Path -LiteralPath $exe) -and $PSCmdlet.ShouldProcess($exe, 'delete')) {
    try {
        Remove-Item -LiteralPath $exe -Force
    } catch {
        throw "Could not delete $exe. Close any open Meadow windows and run this again. ($($_.Exception.Message))"
    }
}
if ((Test-Path -LiteralPath $dir) -and -not (Get-ChildItem -LiteralPath $dir -Force) -and
    $PSCmdlet.ShouldProcess($dir, 'delete empty folder')) {
    Remove-Item -LiteralPath $dir -Force
}

foreach ($ext in '.md', '.markdown') {
    Remove-Value "$classes\$ext\OpenWithProgids" $progId ''
    Remove-Value "$classes\$ext" '' $progId
    Remove-IfEmpty "$classes\$ext\OpenWithProgids"
    Remove-IfEmpty "$classes\$ext"
    Remove-Tree "$classes\SystemFileAssociations\$ext\shell\Meadow"
    Remove-IfEmpty "$classes\SystemFileAssociations\$ext\shell"
    Remove-IfEmpty "$classes\SystemFileAssociations\$ext"
}
Remove-Tree "$classes\$progId"
Remove-Tree "$classes\Applications\Meadow.exe"
Remove-Tree 'Software\Meadow\Capabilities'
Remove-IfEmpty 'Software\Meadow'
Remove-Value 'Software\RegisteredApplications' 'Meadow' ''

if ((Test-Path -LiteralPath $shortcut) -and $PSCmdlet.ShouldProcess($shortcut, 'delete')) {
    Remove-Item -LiteralPath $shortcut -Force
}

if ($PSCmdlet.ShouldProcess('Explorer', 'refresh file associations')) {
    if (-not ('Meadow.Shell' -as [type])) {
        Add-Type -Namespace Meadow -Name Shell -MemberDefinition '[DllImport("shell32.dll")] public static extern void SHChangeNotify(int eventId, uint flags, IntPtr item1, IntPtr item2);'
    }
    [Meadow.Shell]::SHChangeNotify(0x08000000, 0, [IntPtr]::Zero, [IntPtr]::Zero)
    Write-Host 'Meadow removed.'
}
