# Shows what Windows will do with a .md file for this user. Changes nothing.
$exe = Join-Path $env:LOCALAPPDATA 'Programs\Meadow\Meadow.exe'
"installed exe: $(Test-Path -LiteralPath $exe)"
$built = Join-Path (Split-Path -Parent $PSScriptRoot) 'build\bin\Meadow.exe'
if (Test-Path $built) { "same as build: $((Get-FileHash -LiteralPath $exe).Hash -eq (Get-FileHash -LiteralPath $built).Hash)" }
Add-Type -Namespace MeadowCheck -Name Assoc -MemberDefinition '[DllImport("shlwapi.dll", CharSet=CharSet.Unicode)] public static extern int AssocQueryString(int f, int s, string a, string e, System.Text.StringBuilder o, ref int n);'
foreach ($ext in '.md', '.markdown') {
    $sb = New-Object Text.StringBuilder 1024; $n = 1024
    $null = [MeadowCheck.Assoc]::AssocQueryString(0, 2, $ext, [NullString]::Value, $sb, [ref]$n)
    "$ext opens with: $sb"
    "$ext right-click entry: $((Get-ItemProperty -LiteralPath "HKCU:\Software\Classes\SystemFileAssociations\$ext\shell\Meadow\command" -ErrorAction SilentlyContinue).'(default)')"
}
"start menu shortcut: $(Test-Path -LiteralPath (Join-Path ([Environment]::GetFolderPath('Programs')) 'Meadow.lnk'))"
"CHECK DONE"
