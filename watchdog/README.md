# 優分析爬蟲看門狗（說明書）

爬蟲＝公司電腦 Chrome 上的竄改猴腳本（`tampermonkey/uanalyze-scraper.user.js`），每 20 秒向 LINE 小幫手（Apps Script）報到、領「報告」工作、收集小助理更新。看門狗分兩層，全部不用 Claude 額度。

## 1. 雲端看門狗（Apps Script，`gas/Code.gs` v2.27 `scraperWatchdog`）
- 跟著既有的 10 分鐘排程 `checkReports` 跑。
- 看兩個時間（只算公司電腦）：`LAST_SEEN`（電腦＋Chrome 分頁有報到）、`LAST_POLL`（而且優分析有登入）。
- 超過 15 分鐘沒報到 → LINE 通知一次；恢復 → 再通知一次。
- 同一種問題一天最多通知一次；23:00～07:00 不推播，07:00 還沒好才通知。
- 通知會分辨「公司電腦看門狗還活著（Chrome 或優分析有問題）」和「看門狗也沒回報（電腦關機、Windows 登出或斷網）」。
- LINE 傳「進度」可以看到「公司電腦看門狗最後回報」。
- 公司電腦看門狗用 `?action=health&key=…` 問狀況，這個呼叫不會被當成爬蟲報到。

## 2. 公司電腦看門狗（`watchdog/ua_watchdog.py`）
- 工作排程「UA_Watchdog」：登入 Windows 時每 5 分鐘用 pythonw 在背景跑一次，螢幕鎖住也照跑。
- 爬蟲超過 10 分鐘沒報到 → 在 Chrome 開回 `https://pro.uanalyze.com.tw/lab/dashboard`（最小化、不搶焦點）。
- 你正在用電腦時先不動：等你離開 3 分鐘，或已經斷超過 45 分鐘才開。
- 重開後等 8 分鐘讓頁面載入；1 小時最多 3 次、一天最多 8 次，再不行就交給雲端通知。
- 不會幫你登入優分析（照爬蟲原本的自動登入規則），也不會關掉任何分頁。
- 檔案都在 `%LOCALAPPDATA%\ua_watchdog\`：`config.json`（網址＋KEY，只在這台電腦）、`state.json`、`log.txt`。

## 安裝（公司電腦，PowerShell，一般權限）
```powershell
$f="$env:TEMP\install_watchdog.ps1"; iwr https://raw.githubusercontent.com/k6107055/stock-screener/main/watchdog/install_watchdog.ps1 -OutFile $f -UseBasicParsing; powershell -ExecutionPolicy Bypass -File $f
```
過程中會問 Apps Script 網址和 KEY：Chrome 右上角竄改猴圖示 → 優分析小助理抓取器 →「設定 Apps Script 網址與 KEY」會顯示目前的值，複製貼上即可（看完按取消）。

## 抓取器的兩種用法（v1.11 起）
- **只抓報告**：新安裝的電腦預設。LINE 有「報告」工作才讀那一檔（20 次、每次隔 3 秒），每天最多 5 檔（選單可改）；不收集小助理更新、不往回翻。電腦關機或到上限時，報告自動改由雲端寫。
  - 自動登入（要先在選單「設定優分析自動登入」存帳密，沒存就不會登入）：被登出而且有報告在等，才先用 LINE 通知，3 分鐘後登入。已經登入、半夜、沒有報告時都不動作；等待中你自己登入就取消。一次只送一次密碼，6 小時內最多試 2 次。
  - 抓到一半被登出又登不回去：馬上用 LINE 回報，不會卡住。
- **完整**：已經設定過小幫手網址的電腦（公司電腦）自動沿用，行為不變。
- 兩種都一樣：優分析回 403／429，或連續兩類沒有回應，就全部停 1 小時，不重試。
- 設定：LINE 傳「連結 Atlas」，把回傳的整串貼進竄改猴選單「設定 Apps Script 網址與 KEY」。
- 優分析一次只能一處登入，所以同一時間只有一台會讀（見下面「雙開」）。

## 雙開：公司電腦為主、家裡電腦備援（抓取器 v1.12＋小幫手 v2.28，2026-12-28）
- 角色存在各自電腦的竄改猴裡：「完整」的電腦預設**主要**（公司），「只抓報告」的電腦預設**備援**（家裡）。選單「切換角色」可以改。
- 公司 5 分鐘內有報到、或正在抓某一份：家裡只顯示「備援待命」，不領工作、不登入、不讀優分析。
- 公司停超過 5 分鐘又有報告在等：家裡接手。家裡被登出時，先 LINE 通知，3 分鐘後自動登入（要存過帳密）。
- 家裡抓到一半公司回來了：交回公司抓。家裡抓失敗：不判失敗，家裡休息 1 小時，工作交回公司或改由雲端寫。
- 家裡的報到另外記（`BK_SEEN`／`BK_POLL`），不算公司報到，所以公司的看門狗和 LINE 通知不會被家裡那台誤導。
- 兩台都是「主要」會互相登出，不要這樣設。

## 預防（手動一次）
Chrome 網址列輸入 `chrome://settings/performance` →「一律讓這些網站保持運作」→ 新增 → `uanalyze.com.tw`。避免 Chrome 省記憶體功能把優分析分頁關掉。

## 常用
- 看狀況：`python %LOCALAPPDATA%\ua_watchdog\ua_watchdog.py --status`
- 看紀錄：`notepad %LOCALAPPDATA%\ua_watchdog\log.txt`
- 暫停：`Disable-ScheduledTask -TaskName UA_Watchdog`；恢復：`Enable-ScheduledTask -TaskName UA_Watchdog`
- 移除：`Unregister-ScheduledTask -TaskName UA_Watchdog -Confirm:$false`
