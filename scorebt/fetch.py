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

def revs():
    rev, prev = {}, {}
    for i in range(2012 * 12, 2026 * 12 + 11):
        y, m, out = i // 12 - 1911, i % 12 + 1, {}
        for mk in ("sii", "otc"):
            U = f"https://mopsov.twse.com.tw/nas/t21/{mk}/t21sc03_{y}_{m}"
            H1 = [h for h in (page(f"{U}_{k}.html") for k in (0, 1)) if h] or [h for h in [page(f"{U}.html")] if h]
            time.sleep(1)
            for tr in re.findall(r"<tr[^>]*>(.*?)</tr>", "".join(H1), re.S | re.I):
                td = [re.sub(r"<[^>]+>|&nbsp;", "", x).strip() for x in re.findall(r"<td[^>]*>(.*?)(?=<td|</td|$)", tr, re.S | re.I)]
                if len(td) >= 7 and td[0] in want:
                    v, p = CH.num(td[2]), CH.num(td[4])
                    if v is not None: out[td[0]] = int(v)
                    if i // 12 == 2013 and p is not None: prev.setdefault(H.ym(i - 12), {})[td[0]] = int(p)
        rev[H.ym(i)] = out
        if m == 12: log("營收", H.ym(i), len(out), "檔"); save("rev.json", rev)
    for k, v in prev.items(): rev[k] = {**rev.get(k, {}), **v}
    save("rev.json", rev); log("營收完成", len(rev), "個月")

def fins():
    fin, n = {}, 0
    for c in codes:
        while True:
            if n % 20 == 0:
                left = H.fm_left()
                if left is not None and left < H.KEEP_FREE + 45: log(f"季報 {len(fin)}／{len(codes)}，額度剩 {left}，等 5 分鐘"); time.sleep(300); continue
            break
        n += 1
        for _ in range(12):
            try:
                a = H.fm("TaiwanStockFinancialStatements", c, "2012-01-01"); b = H.fm("TaiwanStockBalanceSheet", c, "2012-01-01"); break
            except H.Quota: log("額度用完，等 10 分鐘"); time.sleep(600)
        else: a = b = None
        if a is None or b is None: log("抓不到", c); continue
        rv = H.pick(a, ("Revenue", "OperatingRevenue"), ("營業收入", "營業收入合計")); gp = H.pick(a, ("GrossProfit",), ("營業毛利（毛損）", "營業毛利（毛損）淨額"))
        op = H.pick(a, ("OperatingIncome",), ("營業利益（損失）", "營業利益")); iv = H.pick(b, ("Inventories",), ("存貨", "存貨合計"))
        fin[c] = {q: [rv.get(q), gp.get(q), op.get(q), iv.get(q)] for q in sorted(set(rv) | set(iv))}
        if len(fin) % 50 == 0: log("季報", len(fin)); save("fin.json", fin)
    save("fin.json", fin); log("季報完成", len(fin), "檔")

t = threading.Thread(target=revs); t.start(); fins(); t.join()
