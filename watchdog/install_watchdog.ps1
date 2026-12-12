# 優分析爬蟲看門狗：安裝程式（公司電腦，用一般使用者權限即可，不需要系統管理員）
# 會做的事：
#   1. 把 ua_watchdog.py 下載到 %LOCALAPPDATA%\ua_watchdog\
#   2. 問你 Apps Script 網址和 KEY（跟竄改猴裡的一樣），只存在這台電腦
#   3. 建立工作排程「UA_Watchdog」：登入 Windows 時每 5 分鐘在背景跑一次（不會跳視窗）
# 移除：Unregister-ScheduledTask -TaskName UA_Watchdog -Confirm:$false
$ErrorActionPreference = 'Stop'
$dir = Join-Path $env:LOCALAPPDATA 'ua_watchdog'
New-Item -ItemType Directory -Force -Path $dir | Out-Null
$py = Join-Path $dir 'ua_watchdog.py'
$src = Join-Path $PSScriptRoot 'ua_watchdog.py'
if ($PSScriptRoot -and (Test-Path $src)) { Copy-Item $src $py -Force }
else { Invoke-WebRequest 'https://raw.githubusercontent.com/k6107055/stock-screener/main/watchdog/ua_watchdog.py' -OutFile $py -UseBasicParsing }
Write-Host '1/3 看門狗程式已放到' $dir

$python = $null
foreach ($n in 'py', 'python') {
  $c = Get-Command $n -ErrorAction SilentlyContinue
  if ($c -and $c.Source -notmatch 'WindowsApps') {
    $p = (& $c.Source -c 'import sys; print(sys.executable)' 2>$null)
    if ($p) { $python = $p.Trim(); break }
  }
}
if (-not $python) { throw '找不到 Python，請先安裝 Python 3（python.org）' }
$pythonw = Join-Path (Split-Path $python) 'pythonw.exe'
if (-not (Test-Path $pythonw)) { throw "找不到 pythonw.exe（$pythonw）" }

& $python $py --setup
if ($LASTEXITCODE -ne 0) { throw '網址或 KEY 沒設定成功，請再執行一次這個安裝程式' }
Write-Host '2/3 網址和 KEY 已設定'

$action = New-ScheduledTaskAction -Execute $pythonw -Argument ('"' + $py + '"') -WorkingDirectory $dir
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 5) -RepetitionDuration (New-TimeSpan -Days 3650)
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Minutes 3) -MultipleInstances IgnoreNew
$principal = New-ScheduledTaskPrincipal -UserId ([System.Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive -RunLevel Limited
Register-ScheduledTask -TaskName 'UA_Watchdog' -Description '優分析爬蟲看門狗：爬蟲沒報到就把優分析在 Chrome 開回來' -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null
Start-ScheduledTask -TaskName 'UA_Watchdog'
Write-Host '3/3 工作排程 UA_Watchdog 已建立，每 5 分鐘在背景檢查一次'
Write-Host ('紀錄檔：' + (Join-Path $dir 'log.txt'))
