$RequestFile = $env:DONOCRAFT_UPDATE_REQUEST
$ErrorActionPreference = 'Stop'
$r = Get-Content -LiteralPath $RequestFile -Raw -Encoding UTF8 | ConvertFrom-Json
$permitted = $false
try {
  [IO.File]::WriteAllText($r.ready, [string]$PID)
  $deadline = (Get-Date).AddSeconds(90)
  while (!(Test-Path -LiteralPath $r.go) -or (Get-Process -Id $r.parentPid -ErrorAction SilentlyContinue)) {
    if (!(Test-Path -LiteralPath (Split-Path -Parent $r.go))) { exit 0 }
    if ((Get-Date) -ge $deadline) { throw 'Quit cancelled' }
    Start-Sleep -Milliseconds 250
  }
  $permitted = $true
  if ((Get-FileHash -LiteralPath $r.file -Algorithm SHA256).Hash.ToLowerInvariant() -ne $r.sha256) { throw 'Checksum mismatch' }
  # /D must be last. NSIS handles spaces in this argument without surrounding quotes.
  $arguments = '/S /currentuser --updated /D=' + $r.target
  $installer = Start-Process -FilePath $r.file -ArgumentList $arguments -PassThru
  if (!$installer.WaitForExit(300000)) { throw 'Installation timed out' }
  if ($installer.ExitCode -ne 0) { throw 'Installation failed' }
  [IO.File]::WriteAllText($r.result, 'success')
  Start-Process -FilePath $r.executable -ArgumentList ('"--user-data-dir={0}"' -f $r.userDataDirectory)
} catch {
  if ($permitted) {
    [IO.File]::WriteAllText($r.result, 'failed')
    if (Test-Path -LiteralPath $r.executable) { Start-Process -FilePath $r.executable -ArgumentList ('"--user-data-dir={0}"' -f $r.userDataDirectory) }
  }
  exit 1
}
