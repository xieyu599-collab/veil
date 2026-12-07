param([switch]$Silent, [switch]$BuildOnly, [string]$UserDataDirectory = $env:VEIL_USER_DATA_DIR)

$ErrorActionPreference = 'Stop'
$logDirectory = Join-Path $env:LOCALAPPDATA 'Veil\logs'
New-Item -ItemType Directory -Path $logDirectory -Force | Out-Null
$buildLog = Join-Path $logDirectory 'dev-build.log'
"[$(Get-Date -Format o)] Starting Veil launcher" | Out-File -LiteralPath $buildLog -Encoding utf8
$stage = 'initialization'
try {

$repoRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$npm = (Get-Command npm.cmd -ErrorAction Stop).Source
$adjacentProfile = Join-Path (Split-Path -Parent $repoRoot) 'Veil-data'
$previousAdjacentProfile = Join-Path (Split-Path -Parent $repoRoot) 'Meldwork-data'
if (-not $UserDataDirectory -and -not (Test-Path -LiteralPath $adjacentProfile) -and
    (Test-Path -LiteralPath $previousAdjacentProfile -PathType Container)) {
  Move-Item -LiteralPath $previousAdjacentProfile -Destination $adjacentProfile
}
$userData = if ($UserDataDirectory) { [IO.Path]::GetFullPath($UserDataDirectory) }
  elseif (Test-Path -LiteralPath $adjacentProfile -PathType Container) { $adjacentProfile }
  else { Join-Path $env:APPDATA 'Veil' }
$previousDefaultProfile = Join-Path $env:APPDATA 'Meldwork'
if (-not $UserDataDirectory -and $userData -eq (Join-Path $env:APPDATA 'Veil') -and
    -not (Test-Path -LiteralPath $userData) -and
    (Test-Path -LiteralPath $previousDefaultProfile -PathType Container)) {
  Move-Item -LiteralPath $previousDefaultProfile -Destination $userData
}

if ((Test-Path -LiteralPath $userData) -and
    -not (Test-Path -LiteralPath $userData -PathType Container)) {
  throw "Veil data path is not a directory: $userData"
}
if (-not (Test-Path -LiteralPath $userData)) {
  New-Item -ItemType Directory -Path $userData | Out-Null
}

$frontendRoot = Join-Path $repoRoot 'frontend'
$frontendEntry = Join-Path $frontendRoot 'dist\index.html'
$buildRequired = -not (Test-Path -LiteralPath $frontendEntry)
if (-not $buildRequired) {
  $buildTime = (Get-Item -LiteralPath $frontendEntry).LastWriteTimeUtc
  $sourcePaths = @('src', 'public', 'package.json', 'vite.config.js') | ForEach-Object { Join-Path $frontendRoot $_ }
  $newerSource = Get-ChildItem -LiteralPath $sourcePaths -Recurse -File |
    Where-Object { $_.LastWriteTimeUtc -gt $buildTime } | Select-Object -First 1
  $buildRequired = $null -ne $newerSource
}
$buildExitCode = 0
if ($buildRequired -or -not $Silent -or $BuildOnly) {
  $stage = 'frontend build'
  # Windows PowerShell 5.1 represents native stderr as ErrorRecords. Warnings
  # must be logged, while the native exit code determines build success.
  $previousPreference = $ErrorActionPreference
  try {
    $ErrorActionPreference = 'Continue'
    $buildOutput = & $npm --prefix $frontendRoot run build:desktop 2>&1
    $buildExitCode = $LASTEXITCODE
  } finally { $ErrorActionPreference = $previousPreference }
  $buildOutput | ForEach-Object { $_.ToString() } | Out-File -LiteralPath $buildLog -Encoding utf8 -Append
  if (-not $Silent) { $buildOutput | ForEach-Object { Write-Host $_.ToString() } }
}
if ($buildExitCode -ne 0) { throw "Frontend build failed (exit code $buildExitCode)." }
if ($BuildOnly) { 'Build verification succeeded.' | Out-File -LiteralPath $buildLog -Encoding utf8 -Append; exit 0 }

$stage = 'Electron launch'
$electron = Join-Path $repoRoot 'desktop\node_modules\electron\dist\electron.exe'
if (-not (Test-Path -LiteralPath $electron)) {
  throw 'Electron dependencies are missing. Run npm --prefix desktop ci first.'
}
$stage = 'Veil runtime icon'
$runtimeOutput = & node (Join-Path $repoRoot 'desktop/scripts/prepare-dev-runtime.cjs')
if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $runtimeOutput -PathType Leaf)) {
  throw 'Could not prepare the Veil desktop runtime.'
}
$electron = $runtimeOutput.Trim()
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue

Push-Location (Join-Path $repoRoot 'desktop')
try {
  if ($Silent) {
    $process = Start-Process -FilePath $electron `
      -ArgumentList @('.', ('"--user-data-dir={0}"' -f $userData)) `
      -WorkingDirectory (Get-Location).Path `
      -WindowStyle Hidden `
      -PassThru
    if (-not $process) { throw 'Electron did not start.' }
    # Native tools can keep detached children alive after the desktop closes.
    # Wait for the desktop process rather than its entire descendant tree.
    $process.WaitForExit()
    if ($process.ExitCode -ne 0) { throw "Electron exited with code $($process.ExitCode)." }
    exit 0
  }
  & $electron . "--user-data-dir=$userData"
  exit $LASTEXITCODE
} finally {
  Pop-Location
}
} catch {
  "[$(Get-Date -Format o)] FAILED at ${stage}: $($_.Exception.Message)" | Out-File -LiteralPath $buildLog -Encoding utf8 -Append
  $_.ScriptStackTrace | Out-File -LiteralPath $buildLog -Encoding utf8 -Append
  exit 1
}
