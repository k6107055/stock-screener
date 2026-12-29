# 優分析爬蟲看門狗（說明書）

爬蟲＝公司電腦 Chrome 上的竄改猴腳本（`tampermonkey/uanalyze-scraper.user.js`），每 20 秒向 LINE 小幫手（Apps Script）報到、領「報告」工作、收集小助理更新。看門狗分兩層，全部不用 Claude 額度。

## 1. 雲端看門狗（Apps Script，`gas/Code.gs` v2.27 `scraperWatchdog`）
- 跟著既有的 10 分鐘排程 `checkReports` 跑。
- 看兩個時間（只算主力電腦）：`LAST_SEEN`（電腦＋Chrome 分頁有報到）、`LAST_POLL`（而且優分析有登入）。登出但能自己登入＝正常，不通知。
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
- 不會幫你登入優分析（登入由抓取器照下面的規則做），也不會關掉任何分頁。
- 檔案都在 `%LOCALAPPDATA%\ua_watchdog\`：`config.json`（網址＋KEY，只在這台電腦）、`state.json`、`log.txt`。

## 安裝（公司電腦，PowerShell，一般權限）
```powershell
$f="$env:TEMP\install_watchdog.ps1"; iwr https://raw.githubusercontent.com/k6107055/stock-screener/main/watchdog/install_watchdog.ps1 -OutFile $f -UseBasicParsing; powershell -ExecutionPolicy Bypass -File $f
```
過程中會問 Apps Script 網址和 KEY：Chrome 右上角竄改猴圖示 → 優分析小助理抓取器 →「設定 Apps Script 網址與 KEY」會顯示目前的值，複製貼上即可（看完按取消）。

## 誰抓報告、什麼時候登入（抓取器 v1.13＋小幫手 v2.29，2026-12-29）
優分析一次只能一處登入，所以規則是「公司負責抓，其他地方只負責看」。
- **主力電腦（公司）**：唯一會領報告、會自動登入的電腦。只在兩種情況登入：
  1. 有「報告」在等。自己要的馬上登入；其他成員要的，先 LINE 通知，3 分鐘後才登入。
  2. 你在公司打開（或切到）優分析分頁，而且 1 分鐘內動了滑鼠。
  - 沒有半夜登入、沒有定時登入。平常被手機或家裡登出是正常的，不會搶回來，也不推 LINE。
- **只看（家裡）**：抓取器完全不動作，不抓、不登入、不連小幫手。新安裝的電腦預設就是這個。
- **小幫手怎麼認主力**：每台電腦的抓取器有自己的編號 `pc=`，小幫手的指令碼屬性 `MAIN_PC` 記著公司那台。編號不對的（包含舊版沒有編號的）一律不給工作、也不算報到。換主力：在新電腦的竄改猴選單按「把這台設成抓報告的主力電腦」。
- **登入失敗**：一次登入只送一次密碼，連續失敗 3 次停 6 小時，LINE 通知一次，報告改由雲端寫。
- **正在抓的時候你又在手機登入**：不搶，那份改由雲端寫（沿用上次的小助理）。
- **看紀錄**：LINE 傳「進度」，有公司電腦狀態和最近 4 次登入／登出。
- 帳密：公司 Chrome 竄改猴選單「設定優分析自動登入」，只存在那台電腦。
- 優分析回 403／429，或連續兩類沒有回應，全部停 1 小時，不重試。
- 「完整／只抓報告」用法：完整會另外收集小助理更新重點；只抓報告不收集，每天最多 5 檔。

## 預防（手動一次）
Chrome 網址列輸入 `chrome://settings/performance` →「一律讓這些網站保持運作」→ 新增 → `uanalyze.com.tw`。避免 Chrome 省記憶體功能把優分析分頁關掉。

## 常用
- 看狀況：`python %LOCALAPPDATA%\ua_watchdog\ua_watchdog.py --status`
- 看紀錄：`notepad %LOCALAPPDATA%\ua_watchdog\log.txt`
- 暫停：`Disable-ScheduledTask -TaskName UA_Watchdog`；恢復：`Enable-ScheduledTask -TaskName UA_Watchdog`
- 移除：`Unregister-ScheduledTask -TaskName UA_Watchdog -Confirm:$false`
