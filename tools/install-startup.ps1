# Starts SOP and its Cloudflare tunnel (fabulouzz.cloud) with Windows, signed in or not.
# Run once in PowerShell opened with "Run as administrator":
#   powershell -ExecutionPolicy Bypass -File "<this folder>\install-startup.ps1"
# Undo:  Unregister-ScheduledTask "SOP server","SOP tunnel" -Confirm:$false
$ErrorActionPreference = 'Stop'
$sop  = Split-Path -Parent $PSScriptRoot
$node = (Get-Command node).Source
$cf   = (Get-Command cloudflared).Source
$user = "$env:USERDOMAIN\$env:USERNAME"
$conf = Join-Path $env:USERPROFILE '.cloudflared\fabulouzz-sop.yml'
if (-not (Test-Path $conf)) { throw "Tunnel config not found: $conf" }

# S4U: runs as this user without storing the Windows password; restarts if it stops
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType S4U -RunLevel Limited
$settings  = New-ScheduledTaskSettingsSet -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) `
  -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable
$trigger   = New-ScheduledTaskTrigger -AtStartup

$serverCmd = '/c ""' + $node + '" server.js >> sop-server.log 2>&1"'
Register-ScheduledTask -TaskName 'SOP server' -Force -Principal $principal -Settings $settings -Trigger $trigger `
  -Action (New-ScheduledTaskAction -Execute 'cmd.exe' -Argument $serverCmd -WorkingDirectory $sop) `
  -Description 'SOP - a Fabulouzz Product (http://localhost:4100), database on Supabase' | Out-Null

$tunnelArgs = '--config "' + $conf + '" tunnel run'
Register-ScheduledTask -TaskName 'SOP tunnel' -Force -Principal $principal -Settings $settings -Trigger $trigger `
  -Action (New-ScheduledTaskAction -Execute $cf -Argument $tunnelArgs) `
  -Description 'Cloudflare tunnel fabulouzz-sop: https://fabulouzz.cloud -> http://127.0.0.1:4100' | Out-Null

if (Get-NetTCPConnection -LocalPort 4100 -State Listen -ErrorAction SilentlyContinue) {
  Write-Warning 'Port 4100 is in use: close the SOP window that is open now, then run:  Start-ScheduledTask "SOP server"'
} else { Start-ScheduledTask 'SOP server' }
Start-ScheduledTask 'SOP tunnel'
Get-ScheduledTask 'SOP server','SOP tunnel' | Select-Object TaskName, State
Write-Host 'Done. Both start automatically with Windows from now on.'
