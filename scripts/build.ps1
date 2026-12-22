# Builds build\bin\Meadow.exe: frontend bundle, then the Wails build. (Mac: scripts/build-mac.sh)
$ErrorActionPreference = 'Stop'
Set-Location (Split-Path -Parent $PSScriptRoot)

function Invoke-Step([string]$Name, [scriptblock]$Command) {
    Write-Host "== $Name"
    & $Command
    if ($LASTEXITCODE -ne 0) { throw "$Name failed (exit $LASTEXITCODE)" }
}

Push-Location frontend
try {
    if (-not (Test-Path node_modules)) { Invoke-Step 'npm ci' { npm ci } }
    Invoke-Step 'frontend build' { node build.mjs }
} finally { Pop-Location }

# No inlining: about 7% smaller, and the Go side only moves files about, so it costs nothing you can see.
$env:GOFLAGS = '-gcflags=all=-l'
Invoke-Step 'wails build' { go run github.com/wailsapp/wails/v2/cmd/wails@v2.17.4 build -s -skipbindings -trimpath }
