---
name: atlas-done-check
description: 在這個 repo（Atlas／stock-screener）接到任何要改程式的任務時，開工前先用；也用在完工檢查 hook 擋下來的時候。負責寫需求清單、收工前逐項自查。
---

# Atlas 完工檢查

這個 repo 有 Stop hook（`.claude/checks/done_check.py`），收工時會自動檢查。沒過會被擋下來，所以照下面的步驟做最省事。

## 開工：先寫需求清單

把使用者這次的要求逐條寫進 `.claude/TASK.md`（這個檔不會上傳）：

```
# 任務：<一句話>
- [ ] 第一件要做的事
- [ ] 第二件……
- [ ] 其他頁面同類問題一併處理（使用者指出一處時一定要有這條）
```

- 使用者一句話裡有好幾個要求，要拆成好幾條。
- 有「順便」「另外」「也要」的地方，一定要各自成為一條。
- 使用者指出某一頁有問題時，先搜尋整個 App 同類寫法（grep 同樣的函式、class、API 呼叫），把找到的地方列進同一條裡。

## 做完一條就打勾，並寫證據

```
- [x] 自選頁漲跌加上元 → docs/atlas/index.html wlRowsHtml()，手機截圖 phone_1_自選.png 確認
```

`→` 後面要寫改了哪個檔的哪一段，或怎麼確認的。沒寫 hook 不會放行。

## 收工前自查（腳本驗不到的部分）

- [ ] 同類問題整個 App 都改了，不只使用者講的那一處
- [ ] 台股紅漲綠跌（跟昨收比），新加的數字有套 `cls()`／`vc()`
- [ ] 股票一律寫「代號＋名稱」（例如 2059 川湖）
- [ ] 改電腦版時，手機版沒被動到；改手機版時，電腦版也看過
- [ ] 像 iPhone App：左緣滑回上一頁、不要多出返回鈕
- [ ] 持股、成本、金鑰沒有進到 repo（repo 是公開的）
- [ ] 改了 `docs/atlas/index.html` → `docs/atlas/sw.js` 的版本號 +1
- [ ] 改了 `cloudflare/worker.js` → 在 TASK.md 寫部署狀態（Cloudflare 不會自動更新）
- [ ] 改了 Apps Script 的設定或觸發器 → 告訴使用者要不要手動做什麼

## Hook 會自動檢查的項目

- 一定會跑：安全（金鑰／token／Apps Script 網址／持股資料）、語法、sw.js 版本號
- 改動超過 10 行才跑：TASK.md 全部打勾且有證據、頁籤順序、紅漲綠跌、手機 390px 和電腦 1440px 每個頁籤實測（截圖在 `.claude/checks/shots/`）

被擋下來時，照訊息逐項修，不要繞過檢查。真的是誤判（例如範例文字被當成金鑰）時，在那一行加註解 `done-check: ignore`，並在回覆裡告訴使用者。

手動跑：`python3 .claude/checks/done_check.py --manual`
