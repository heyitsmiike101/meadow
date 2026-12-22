# go vet, go test, engine tests, corpus sweep and UI tests in parallel. Exit code 1 if any fails.
# The corpus sweep runs on -Corpus <folder> or $env:MEADOW_CORPUS; that folder is only read.
param([string]$Corpus = $env:MEADOW_CORPUS)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$front = Join-Path $root 'frontend'
Set-Location $root

# Built once, up front: the UI tests read dist and go:embed compiles it, so it must not change while they run.
Push-Location $front
try {
    if (-not (Test-Path node_modules)) { npm ci; if ($LASTEXITCODE -ne 0) { throw 'npm ci failed' } }
    node build.mjs
    if ($LASTEXITCODE -ne 0) { throw 'frontend build failed' }
} finally { Pop-Location }

$jobs = @(
    @{ Name = 'go vet'; Exe = 'go'; Args = 'vet ./...'; Dir = $root }
    @{ Name = 'go test'; Exe = 'go'; Args = 'test ./...'; Dir = $root }
    @{ Name = 'engine tests'; Exe = 'node'; Args = '--test "test/*.test.js"'; Dir = $front }
    @{ Name = 'UI tests'; Exe = 'node'; Args = '--test "test/ui/*.test.mjs"'; Dir = $front }
)
if ($Corpus -and (Test-Path -LiteralPath $Corpus -PathType Container)) {
    $env:MEADOW_CORPUS = $Corpus   # go test then round-trips every .md in it too
    $jobs += @{ Name = 'corpus sweep'; Exe = 'node'; Args = "test/corpus.mjs `"$Corpus`""; Dir = $front }
} else {
    Write-Host "corpus sweep skipped: pass -Corpus <folder> to run it"
}

$logs = Join-Path ([IO.Path]::GetTempPath()) "meadow-test-$PID"
New-Item -ItemType Directory -Force -Path $logs | Out-Null
$i = 0
foreach ($job in $jobs) {
    $i++
    $job.Out = Join-Path $logs "$i.out"
    $job.Err = Join-Path $logs "$i.err"
    $job.Process = Start-Process -FilePath $job.Exe -ArgumentList $job.Args -WorkingDirectory $job.Dir `
        -RedirectStandardOutput $job.Out -RedirectStandardError $job.Err -NoNewWindow -PassThru
    $null = $job.Process.Handle   # without this ExitCode is empty after the process ends
}

$failed = 0
$summary = foreach ($job in $jobs) {
    $job.Process.WaitForExit()
    if ($job.Process.ExitCode -eq 0) {
        "PASS  $($job.Name)"
    } else {
        $failed++
        Write-Host "`n== $($job.Name) failed; end of output (all of it: $($job.Out))"
        Get-Content -LiteralPath $job.Out, $job.Err -Tail 40 | Write-Host
        "FAIL  $($job.Name) (exit $($job.Process.ExitCode))"
    }
}
Write-Host ''
$summary | Write-Host
if ($failed) { exit 1 }
Remove-Item -Recurse -Force -LiteralPath $logs
