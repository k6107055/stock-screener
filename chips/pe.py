#!/usr/bin/env python3
"""
近四季本益比（給優分析決策台用，全部是證交所、櫃買中心的公開資料）
------------------------------------------------------------
python chips/pe.py <chips-data 資料夾>
輸出 pe.json：{ d: 日期, r: { 代號: [本益比, 近四季每股盈餘, 股價淨值比] } }
  每股盈餘＝當天收盤 ÷ 本益比（官方只公布本益比）。虧損或沒有本益比的公司，前兩格是 null。
當天的還沒公布就往前找，最多 5 個交易日；都抓不到就不動上一份，不影響其他資料。
"""
from __future__ import annotations

import datetime as dt
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import chips as CH    # noqa: E402  共用抓取工具（間隔 3.2 秒、重試）

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "chips-out")


def rows(j):
    """兩個交易所的表格欄位順序不同，用欄位名稱找"""
    for t in CH.tables(j):
        f = [str(x) for x in t.get("fields") or []]
        if "本益比" not in f:
            continue
        a = next(k for k, x in enumerate(f) if "代號" in x)
        b, c = f.index("本益比"), next(k for k, x in enumerate(f) if "淨值比" in x)
        for r in t["data"]:
            code = str(r[a]).strip()
            if CH.STOCK_RE.match(code):
                yield code, CH.num(r[b]), CH.num(r[c])


def day(d: dt.date):
    a = {c: (p, b) for c, p, b in rows(CH.get(f"https://www.twse.com.tw/rwd/zh/afterTrading/BWIBBU_d?date={d:%Y%m%d}&selectType=ALL&response=json"))}
    b = {c: (p, q) for c, p, q in rows(CH.get(f"https://www.tpex.org.tw/www/zh-tw/afterTrading/peQryDate?date={d:%Y/%m/%d}&response=json"))}
    CH.log(f"本益比 {d}：上市 {len(a)} 檔、上櫃 {len(b)} 檔")
    return {**a, **b} if len(a) > 800 and len(b) > 600 else None      # 只抓到一邊就不用，免得畫面缺一半


def main():
    p = OUT / "pe.json"
    try:
        have = json.loads(p.read_text("utf-8"))["d"]
    except Exception:  # noqa: BLE001
        have = ""
    for f in sorted((OUT / "db").glob("*.json"), reverse=True)[:5]:
        ds = f.stem
        d = dt.date(int(ds[:4]), int(ds[4:6]), int(ds[6:]))
        if d.isoformat() <= have:
            CH.log(f"本益比已經是最新的（{have}）")
            return
        got = day(d)
        if not got:
            continue
        px = json.loads(f.read_text("utf-8"))["r"]
        r = {}
        for c, (pe, pb) in got.items():
            x = px.get(c)
            close = x[5] if x else None
            pe = pe if pe and pe > 0 else None
            r[c] = [pe, round(close / pe, 3) if pe and close else None, pb]
        p.write_text(json.dumps({"d": d.isoformat(), "r": r}, separators=(",", ":")), "utf-8")
        CH.log(f"完成：{d}，{len(r)} 檔，有本益比 {sum(v[0] is not None for v in r.values())} 檔")
        return
    CH.log("這次沒抓到本益比，沿用上一份")


if __name__ == "__main__":
    main()
