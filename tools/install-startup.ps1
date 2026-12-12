# Runs SOP and its Cloudflare tunnel (https://fabulouzz.cloud) for as long as this PC is on,
# signed in or not, and brings either one back by itself if it stops or stops answering.
# Run once (and again after changing this file) in PowerShell opened with "Run as administrator":
#   powershell -ExecutionPolicy Bypass -File "<this folder>\install-startup.ps1"
# Undo:  Unregister-ScheduledTask "SOP server","SOP tunnel" -Confirm:$false
$ErrorActionPreference = 'Stop'
$sop  = Split-Path -Parent $PSScriptRoot
$sup  = Join-Path $PSScriptRoot 'supervise.ps1'
$user = "$env:USERDOMAIN\$env:USERNAME"
$conf = Join-Path $env:USERPROFILE '.cloudflared\fabulouzz-sop.yml'
if (-not (Test-Path $conf)) { throw "Tunnel config not found: $conf" }
$null = Get-Command node, cloudflared   # both must be installed

# 1. Stop the copies that run now (tasks first, then anything they left behind)
foreach ($t in 'SOP server', 'SOP tunnel') {
  if (Get-ScheduledTask -TaskName $t -ErrorAction SilentlyContinue) { Stop-ScheduledTask -TaskName $t -ErrorAction SilentlyContinue }
}
Start-Sleep 2
Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | Where-Object { $_.CommandLine -like '*supervise.ps1*' } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
Get-CimInstance Win32_Process -Filter "Name='cloudflared.exe'" | Where-Object { $_.CommandLine -like '*fabulouzz-sop.yml*' } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
$l = Get-NetTCPConnection -LocalPort 4100 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
if ($l) {
  $p = Get-Process -Id $l.OwningProcess -ErrorAction SilentlyContinue
  if ($p -and $p.ProcessName -eq 'node') { Stop-Process -Id $p.Id -Force }
  else { Write-Warning "Port 4100 is used by $($p.ProcessName); SOP will start once it is free." }
}

# 2. Register the two tasks. S4U: runs as this user without storing the Windows password.
#    Triggers: at startup, plus every 5 minutes in case the watchdog itself was ended
#    (a second copy is never started while one runs).
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType S4U -RunLevel Limited
$settings  = New-ScheduledTaskSettingsSet -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) `
  -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
  -MultipleInstances IgnoreNew
$boot  = New-ScheduledTaskTrigger -AtStartup
$every = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 5)

foreach ($role in 'server', 'tunnel') {
  $name = if ($role -eq 'server') { 'SOP server' } else { 'SOP tunnel' }
  $desc = if ($role -eq 'server') { 'SOP - a Fabulouzz Product (http://localhost:4100), kept running by tools\supervise.ps1' }
          else { 'Cloudflare tunnel fabulouzz-sop: https://fabulouzz.cloud -> http://127.0.0.1:4100, kept running by tools\supervise.ps1' }
  $taskArgs = '-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $sup + '" -Role ' + $role
  Register-ScheduledTask -TaskName $name -Force -Principal $principal -Settings $settings -Trigger $boot, $every `
    -Action (New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $taskArgs -WorkingDirectory $sop) `
    -Description $desc | Out-Null
  Start-ScheduledTask -TaskName $name
}

# 3. Keep the PC awake on mains power (sleep or hibernate would take the site offline)
powercfg /change standby-timeout-ac 0
powercfg /change hibernate-timeout-ac 0

Start-Sleep 20
Get-ScheduledTask 'SOP server', 'SOP tunnel' | Select-Object TaskName, State | Format-Table -AutoSize
Write-Host "Done. Restarts are written to $sop\logs\watchdog.log"
