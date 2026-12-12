# Keeps one part of the production site running for as long as this PC is on.
#   -Role server : SOP itself (http://127.0.0.1:4100)
#   -Role tunnel : the Cloudflare tunnel that publishes it as https://fabulouzz.cloud
# Started by the "SOP server" / "SOP tunnel" scheduled tasks (tools\install-startup.ps1).
#
# Every 30 seconds it checks that its part answers. If the program has ended it is
# started again after 5 seconds; if it is still running but stops answering three
# checks in a row (about 90 seconds) it is ended and started again.
# Logs: logs\server.log, logs\tunnel.log (program output), logs\watchdog.log (restarts).
param([Parameter(Mandatory = $true)][ValidateSet('server', 'tunnel')][string]$Role)

$ErrorActionPreference = 'Continue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$sop      = Split-Path -Parent $PSScriptRoot
$logs     = Join-Path $sop 'logs'
New-Item -ItemType Directory -Force $logs | Out-Null
$childLog = Join-Path $logs "$Role.log"
$watchLog = Join-Path $logs 'watchdog.log'
$port     = 4100
$local    = "http://127.0.0.1:$port/login"
$public   = 'https://fabulouzz.cloud/login'
$conf     = Join-Path $env:USERPROFILE '.cloudflared\fabulouzz-sop.yml'

function Write-Watch([string]$msg) {
  $line = '{0:yyyy-MM-dd HH:mm:ss}  {1,-6}  {2}' -f (Get-Date), $Role, $msg
  for ($i = 0; $i -lt 5; $i++) { try { Add-Content -Path $watchLog -Value $line -Encoding UTF8 -ErrorAction Stop; return } catch { Start-Sleep -Milliseconds 200 } }
}

function Limit-Log([string]$file, [long]$max = 20MB) {
  if ((Test-Path $file) -and (Get-Item $file).Length -gt $max) { Move-Item $file "$file.old" -Force -ErrorAction SilentlyContinue }
}

# True when the address answers with anything below 500 (a 302 or 401 still means "up")
function Test-Up([string]$url) {
  try {
    $r = Invoke-WebRequest $url -UseBasicParsing -TimeoutSec 20 -MaximumRedirection 0 -ErrorAction Stop
    return [int]$r.StatusCode -lt 500
  } catch {
    $resp = $_.Exception.Response
    if ($resp) { $code = [int]$resp.StatusCode; return ($code -gt 0 -and $code -lt 500) }
    return $false
  }
}

function Test-Healthy {
  if ($Role -eq 'server') { return (Test-Up $local) }
  # The tunnel is only at fault when SOP answers here but not through the public address
  if (Test-Up $public) { return $true }
  return -not (Test-Up $local)
}

function Get-PortOwner {
  $c = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($c) { Get-Process -Id $c.OwningProcess -ErrorAction SilentlyContinue }
}

function Start-Child {
  Limit-Log $childLog
  if ($Role -eq 'server') {
    $node = (Get-Command node -ErrorAction Stop).Source
    $cmd = '/c ""' + $node + '" server.js >> "' + $childLog + '" 2>&1"'
  } else {
    $cf = (Get-Command cloudflared -ErrorAction Stop).Source
    $cmd = '/c ""' + $cf + '" --config "' + $conf + '" --loglevel info tunnel run >> "' + $childLog + '" 2>&1"'
  }
  $p = Start-Process cmd.exe -ArgumentList $cmd -WorkingDirectory $sop -WindowStyle Hidden -PassThru
  $null = $p.Handle   # keeps the exit code readable after it ends
  Write-Watch "started (process $($p.Id))"
  return $p
}

function Stop-Child($p) {
  if ($p -and -not $p.HasExited) { & taskkill.exe /PID $p.Id /T /F | Out-Null }
}

Limit-Log $watchLog 5MB
Write-Watch 'watchdog started'
$child = $null
$fails = 0

while ($true) {
  try {
    if (-not $child -or $child.HasExited) {
      if ($child) { Write-Watch "stopped by itself (exit code $($child.ExitCode)); starting again in 5 s"; Start-Sleep 5 }
      $owner = if ($Role -eq 'server') { Get-PortOwner } else { $null }
      if ($owner) {
        # Port taken by a SOP started some other way: watch it, replace it only if it stops answering
        $child = $null
        if (Test-Healthy) { $fails = 0 } else {
          $fails++
          Write-Watch "port $port held by $($owner.ProcessName) ($($owner.Id)) that does not answer ($fails/3)"
          if ($fails -ge 3 -and $owner.ProcessName -eq 'node') {
            Write-Watch "ending $($owner.Id) so a fresh SOP can start"
            & taskkill.exe /PID $owner.Id /T /F | Out-Null; $fails = 0
          }
        }
        Start-Sleep 30; continue
      }
      $child = Start-Child; $fails = 0
      Start-Sleep 25; continue
    }

    if (Test-Healthy) {
      if ($fails -gt 0) { Write-Watch 'answering again' }
      $fails = 0
    } else {
      $fails++
      Write-Watch "not answering ($fails/3)"
      if ($fails -ge 3) {
        Write-Watch 'restarting it'
        Stop-Child $child; $child = $null; $fails = 0
        Start-Sleep 5; continue
      }
    }
  } catch {
    Write-Watch ('watchdog error: ' + $_.Exception.Message)
  }
  Start-Sleep 30
}
