#!/usr/bin/env python3
"""一次性研究：重建 2014 年起每月的 8 分體檢，測「順風＋7 分以上」。只用公開資料，不連優分析。
  月營收：公開資訊觀測站彙總表（2013 年起合併營收；2012 年用 2013 年表上的「去年同月」）
  季報：FinMind（每小時有上限，額度不夠就等，並留 130 次給 Atlas）
輸出 out/rev.json {年月:{代號:千元}}、out/fin.json {代號:{季:[營收,毛利,營業利益,存貨]}}"""
import json, random, re, sys, threading, time
from pathlib import Path
R = Path(__file__).resolve().parents[1]; O = R / "out"; O.mkdir(exist_ok=True)
sys.argv = ["x", str(O), str(O)]
sys.path[:0] = [str(R / "health"), str(R / "chips")]
import health as H, themes, chips as CH
codes = sorted({c for L in themes.TH.values() for c in L}); random.Random(1).shuffle(codes)
want = set(codes); save = lambda n, o: (O / n).write_text(json.dumps(o, separators=(",", ":")), "utf-8")
log = H.log

def page(url):
    for k in range(4):
        try:
            r = H.S.get(url, timeout=40)
            if r.status_code == 200: return r.content.decode("cp950", "replace")
            if r.status_code == 404: return None
        except Exception: pass
        time.sleep(5 * (k + 1))
    return None

def inv():
    """只重抓存貨：FinMind 同一季有金額和「佔資產百分比」兩筆，名稱都叫存貨，要排除類型結尾是 _per 的"""
    out, n = {}, 0
    for c in codes:
        while n % 20 == 0:
            left = H.fm_left()
            if left is None or left >= H.KEEP_FREE + 25: break
            log(f"存貨 {len(out)}／{len(codes)}，額度剩 {left}，等 5 分鐘"); time.sleep(300)
        n += 1; b = None
        for _ in range(12):
            try: b = H.fm("TaiwanStockBalanceSheet", c, "2012-01-01"); break
            except H.Quota: log("額度用完，等 10 分鐘"); time.sleep(600)
        if b is None: log("抓不到", c); continue
        if n == 1: log(sorted({(r["type"], r["origin_name"]) for r in b if "存貨" in r["origin_name"] or "nventor" in r["type"]}))
        out[c] = H.pick([r for r in b if not str(r["type"]).endswith("_per")], ("Inventories",), ("存貨", "存貨合計"))
    save("inv.json", out); log("存貨完成", len(out), "檔")

inv()
