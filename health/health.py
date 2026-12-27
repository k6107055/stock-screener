#!/usr/bin/env python3
"""
8 分體檢（給 Atlas 的個股、庫存、自選、順風產業讀）
------------------------------------------------------------
每檔 8 個條件，一項 1 分；定義跟 tampermonkey/uanalyze-decision-desk.user.js 的 feat() 一樣（改一邊，另一邊也要改）：
  營運：①營收加速 ②營收強勢 ③毛利率年增 ④營益率年增 ⑤存貨營收比年降
  股價：⑥站上 10 月均線 ⑦離一年高點 15% 內 ⑧創一年新高
  7 分以上＝符合買進條件，4 分以下＝先移開
資料（全部公開，不用登入優分析）：
  月營收：公開資訊觀測站每月彙總表      月底收盤價：chips-data 的 db/，更早的月份向證交所、櫃買中心補
  毛利、營業利益、存貨：FinMind（FINMIND_TOKEN，每小時約 600 次，所以分批補、存起來，一季只抓一次）
輸出（score-data 分支）：score.json（畫面用）、rev.json／fin.json／px.json（存起來的原始數字）
用法：python health/health.py <輸出資料夾> <chips-data 資料夾>
"""
from __future__ import annotations

import datetime as dt
import json
import os
import re
import sys
import time
from pathlib import Path

import requests

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "chips"))
import chips as CH    # noqa: E402  共用證交所／櫃買的抓取工具
import themes         # noqa: E402

OUT, CD = Path(sys.argv[1]), Path(sys.argv[2])
TW = dt.timezone(dt.timedelta(hours=8))
FM = "https://api.finmindtrade.com/api/v4/data"
KEEP_FREE = 130                 # FinMind 每小時額度留這麼多給 Atlas 財報頁用
MIN_YI = 0.2                    # 20 日平均成交金額低於這個（億元）的股票不算
BUY, SELL = 7, 4
S = requests.Session()
S.headers.update({"User-Agent": "Mozilla/5.0 (Atlas personal health)"})


def log(*a):
    print(*a, flush=True)


def load(name, dflt):
    p = OUT / name
    try:
        return json.loads(p.read_text("utf-8"))
    except Exception:  # noqa: BLE001
        return dflt


def save(name, o):
    (OUT / name).write_text(json.dumps(o, ensure_ascii=False, separators=(",", ":")), "utf-8")


# 月份、季度都用整數編號，加減比較簡單
def ym(i):
    return f"{i // 12}{i % 12 + 1:02d}"


def mi(s):
    return int(s[:4]) * 12 + int(s[4:6]) - 1


def qkey(k):
    return f"{k // 4}Q{k % 4 + 1}"


def qi(s):
    return int(s[:4]) * 4 + int(s[5]) - 1


# ---------------------------------------------------------------- 月營收（千元）
def month_rev(i):
    """公開資訊觀測站：某個月全部上市櫃公司的營收"""
    out = {}
    y, m = i // 12 - 1911, i % 12 + 1
    for mk in ("sii", "otc"):
        for kind in (0, 1):      # 0＝國內公司、1＝KY 等國外公司
            url = f"https://mopsov.twse.com.tw/nas/t21/{mk}/t21sc03_{y}_{m}_{kind}.html"
            html = None
            for k in range(3):
                try:
                    r = S.get(url, timeout=40)
                    if r.status_code == 200:
                        html = r.content.decode("cp950", "replace")
                        break
                    if r.status_code == 404:
                        break
                except Exception as e:  # noqa: BLE001
                    log("  營收失敗", e.__class__.__name__, url[-30:])
                time.sleep(4 * (k + 1))
            time.sleep(1.2)
            for tr in re.findall(r"<tr[^>]*>(.*?)</tr>", html or "", re.S | re.I):
                td = [re.sub(r"<[^>]+>|&nbsp;", "", x).strip() for x in re.findall(r"<td[^>]*>(.*?)(?=<td|</td|$)", tr, re.S | re.I)]
                if len(td) >= 7 and re.fullmatch(r"[1-9]\d{3}", td[0]):
                    v = CH.num(td[2])
                    if v is not None:
                        out[td[0]] = int(v)
    return out


def update_rev(rev, now):
    cur = now.year * 12 + now.month - 1
    want = [cur - k for k in range(1, 28)]          # 近 27 個月（兩年同期比較＋兩年新高）
    for i in want:
        k = ym(i)
        # 最近兩個月每次重抓（10 日前陸續公布、也可能更正），舊的有了就不再抓
        if k in rev and i < cur - 2 and len(rev[k]) > 1000:
            continue
        got = month_rev(i)
        log(f"營收 {k}：{len(got)} 家")
        if got and len(got) >= len(rev.get(k, {})) * 0.9:
            rev[k] = got
    for k in sorted(rev)[:-27]:
        rev.pop(k)


# ---------------------------------------------------------------- 月底收盤價
def old_close(i):
    """chips-data 沒有的月份：抓當月最後一個交易日。上市、上櫃要同一天都有才算，抓不到就下次再補"""
    d = dt.date((i + 1) // 12, (i + 1) % 12 + 1, 1) - dt.timedelta(days=1)
    for _ in range(12):
        if d.weekday() >= 5:
            d -= dt.timedelta(days=1)
            continue
        q = CH.get(f"https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX?date={d:%Y%m%d}&type=ALLBUT0999&response=json")
        if q is None:                         # 連線失敗，不能當成休市
            return {}
        out = {}
        for t in CH.tables(q):
            if "每日收盤行情" in t.get("title", "") and t["fields"][0] == "證券代號":
                for r in t["data"]:
                    out[r[0].strip()] = CH.num(r[8])
        if not out:                           # 休市，往前一天
            d -= dt.timedelta(days=1)
            continue
        for _k in range(2):
            q = CH.get(f"https://www.tpex.org.tw/www/zh-tw/afterTrading/dailyQuotes?date={d:%Y/%m/%d}&response=json")
            if q and str(q.get("date", "")) == f"{d:%Y%m%d}":
                for t in CH.tables(q):
                    if t["fields"] and t["fields"][0] == "代號" and len(t["fields"]) >= 9:
                        for r in t["data"]:
                            out[r[0].strip()] = CH.num(r[2])
                return {"_d": f"{d:%Y%m%d}", **{c: v for c, v in out.items() if v and CH.STOCK_RE.match(c)}}
        return {}
    return {}


def update_px(px):
    """回傳最新資料日；px＝{年月: {代號: 收盤, _d: 哪一天}}"""
    files = sorted((CD / "db").glob("*.json"))
    by = {}
    for f in files:
        by.setdefault(f.stem[:6], []).append(f)
    months = sorted(by)
    for k in months[1:]:                      # 第一個月不完整，交給下面用官方資料補
        if px.get(k, {}).get("_d") == by[k][-1].stem and k not in months[-2:]:
            continue
        o = {"_d": by[k][-1].stem}
        for f in by[k]:                       # 由舊到新蓋過去：月底那天沒成交的，用當月最後一次成交價
            for c, x in json.loads(f.read_text("utf-8"))["r"].items():
                if CH.STOCK_RE.match(c) and x[5]:
                    o[c] = x[5]
        px[k] = o
    cur = mi(months[-1])
    for j in range(1, 14):
        k = ym(cur - j)
        if "_d" not in px.get(k, {}):
            got = old_close(cur - j)
            log(f"月底收盤 {k}：{len(got)} 檔 {got.get('_d', '這次沒抓到')}")
            if len(got) > 1000:
                px[k] = got
    for k in sorted(px)[:-15]:
        px.pop(k)
    return files[-1].stem


# ---------------------------------------------------------------- 季報（FinMind）
class Quota(Exception):
    pass


def fm_left():
    """這一小時還能打幾次"""
    try:
        r = S.get("https://api.web.finmindtrade.com/v2/user_info", timeout=20,
                  headers={"Authorization": "Bearer " + os.getenv("FINMIND_TOKEN", "").strip()})
        j = r.json()
        return int(j["api_request_limit"]) - int(j["user_count"])
    except Exception as e:  # noqa: BLE001
        log("  查不到 FinMind 額度", e.__class__.__name__)
        return None


def fm(dataset, code, start):
    for k in range(3):
        try:
            r = S.get(FM, params={"dataset": dataset, "data_id": code, "start_date": start}, timeout=30,
                      headers={"Authorization": "Bearer " + os.getenv("FINMIND_TOKEN", "").strip()})
        except Exception:  # noqa: BLE001
            time.sleep(3)
            continue
        if r.status_code == 402:
            raise Quota
        if r.status_code == 200:
            return r.json().get("data", [])
        time.sleep(3)
    return None


def pick(rows, types, names):
    o = {}
    for r in rows:
        if str(r.get("type")).endswith("_per"):     # 同名的「佔資產百分比」，不是金額
            continue
        if r.get("type") in types or r.get("origin_name") in names:
            d = str(r["date"])[:10]
            if d not in o and r.get("value") is not None:
                o[d] = float(r["value"])
    return {f"{d[:4]}Q{(int(d[5:7]) + 2) // 3}": v for d, v in o.items()}


def fetch_fin(code, start):
    a = fm("TaiwanStockFinancialStatements", code, start)
    b = fm("TaiwanStockBalanceSheet", code, start) if a is not None else None
    if a is None or b is None:
        return None
    rv = pick(a, ("Revenue", "OperatingRevenue"), ("營業收入", "營業收入合計"))
    gp = pick(a, ("GrossProfit",), ("營業毛利（毛損）", "營業毛利（毛損）淨額"))
    op = pick(a, ("OperatingIncome",), ("營業利益（損失）", "營業利益"))
    iv = pick(b, ("Inventories",), ("存貨", "存貨合計"))
    return {q: [rv.get(q), gp.get(q), op.get(q), iv.get(q)] for q in sorted(set(rv) | set(iv))[-9:]}


def due_quarter(d):
    """照法定期限，現在應該已經公布的最新一季"""
    y, t = d.year, (d.month, d.day)
    return f"{y}Q3" if t > (11, 14) else f"{y}Q2" if t > (8, 14) else f"{y}Q1" if t > (5, 15) else f"{y - 1}Q4" if t > (3, 31) else f"{y - 1}Q3"


def update_fin(fin, order, now, budget):
    due, today, n = due_quarter(now.date()), now.date().isoformat(), 0
    # 期限前 25 天就開始問（很多公司提早公布）；問過沒有新的，3 天後再問
    soon = due_quarter(now.date() + dt.timedelta(days=25))

    def need(c):
        f = fin.get(c)
        if not f or any(v[3] is not None and 0 < v[3] <= 100 for v in f["q"].values()):   # 存貨存成百分比的要重抓
            return 0
        have = max(f["q"], default="")
        if have >= soon or (now.date() - dt.date.fromisoformat(f["t"])).days < (3 if have < due else 6):
            return None
        return 1

    todo = sorted((c for c in order if need(c) is not None), key=lambda c: (need(c), order.index(c)))
    start = f"{now.year - 2}-01-01"
    left = fm_left()
    log(f"季報要更新 {len(todo)} 檔，FinMind 剩 {left} 次，這次最多 {budget} 次")
    # 半夜到清晨每日選股也要用 FinMind（最多 300 次），多留一點給它
    keep = KEEP_FREE + 300 if now.hour < 5 else KEEP_FREE
    room = budget if left is None else min(budget, left - keep)
    full = room >= 2 * len(todo)
    try:
        for c in todo:
            if room < 2:
                break
            room -= 2
            q = fetch_fin(c, start)
            if q is None:
                continue
            fin[c] = {"t": today, "q": q}
            n += 1
    except Quota:
        log("  FinMind 額度用完，剩下的下次再補")
    log(f"季報這次補了 {n} 檔，還剩 {len(todo) - n} 檔")
    # 是因為額度不夠才沒補完，就請工作流程排下一批；額度夠卻抓不到的，等明天再試，不會一直重跑
    if os.getenv("GITHUB_OUTPUT") and len(todo) > n and not full:
        with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as fo:
            fo.write("more=1\n")
    return len(todo) - n


def ratios(q, rv):
    """單季毛利率、營益率、存貨營收比；第四季若是全年累計就換算成單季"""
    o = {}
    for k, (r, g, p, i) in q.items():
        if not r or r <= 0:
            continue
        if k[5] == "4":
            y, m = int(k[:4]), [rv.get(f"{k[:4]}{x}") for x in (10, 11, 12)]
            prev = [q.get(f"{y}Q{z}") for z in (1, 2, 3)]
            if all(m) and r > sum(m) * 1000 * 2 and all(x and x[0] for x in prev):
                r -= sum(x[0] for x in prev)
                g = None if g is None or any(x[1] is None for x in prev) else g - sum(x[1] for x in prev)
                p = None if p is None or any(x[2] is None for x in prev) else p - sum(x[2] for x in prev)
                if r <= 0:
                    continue
        o[k] = (None if g is None else g / r * 100, None if p is None else p / r * 100, None if not i else round(i / r, 2))      # 跟優分析一樣取兩位
    return o


# ---------------------------------------------------------------- 打分數
def feat(px, rv, q, cur):
    p = px.get(ym(cur))
    if not p:
        return None
    f = {"p": p}
    last = lambda n: [v for v in (px.get(ym(cur - k)) for k in range(n)) if v]  # noqa: E731
    a10, a13 = last(10), last(13)
    ma10 = near = newhi = None
    if len(a10) == 10:
        f["ma"] = sum(a10) / 10
        ma10 = p > f["ma"]
    if len(a13) >= 12:
        f["hi"] = max(a13)
        near, newhi = p / f["hi"] >= 0.85, p / f["hi"] >= 0.98
    # Atlas 盤中用即時價算「暫定分數」要的輔助數字，不影響這裡的分數：前 9 個月合計、其中最舊的一個月、前 12 和前 11 個月最高
    old9 = [px.get(ym(cur - k)) for k in range(1, 10)]
    if all(old9):
        f["a9"], f["x9"] = sum(old9), old9[-1]
    for k, n in (("h12", 13), ("h11", 12)):
        f[k] = max((v for v in (px.get(ym(cur - i)) for i in range(1, n)) if v), default=None)
    r = lambda k: rv.get(ym(k))  # noqa: E731
    l = cur - 1 if r(cur - 1) is not None else cur - 2  # noqa: E741
    f["m"] = ym(l)

    def tot(s, n):
        a = [r(s - k) for k in range(n)]
        return None if any(v is None for v in a) else sum(a)
    s3, s3y, s12, s12y = tot(l, 3), tot(l - 12, 3), tot(l, 12), tot(l - 12, 12)
    y3 = s3 / s3y - 1 if s3 is not None and s3y and s3y > 0 else None
    y12 = s12 / s12y - 1 if s12 is not None and s12y and s12y > 0 else None
    old = [r(l - k) for k in range(24)]
    revhi = None if any(v is None for v in old) else old[0] > max(old[1:])
    ks = sorted(k for k, v in q.items() if v[0] is not None)
    a = b = (None, None, None)
    if ks:
        f["q"] = ks[-1]
        a, b = q[ks[-1]], q.get(qkey(qi(ks[-1]) - 4), b)
    up = lambda n: None if a[n] is None or b[n] is None else a[n] > b[n]  # noqa: E731
    gm, op = up(0), up(1)
    inv = None if a[2] is None or not b[2] else a[2] < b[2]
    f.update(y3=y3, y12=y12, revhi=revhi, a=a, b=b)
    ok = all(v is not None for v in (y3, y12, gm, op, inv, ma10, near))
    f["parts"] = [y3 is not None and y12 is not None and y3 > y12, (y3 is not None and y3 > 0.2) or revhi is True,
                  gm is True, op is True, inv is True, ma10 is True, near is True, newhi is True]
    f["s"] = sum(f["parts"]) if ok else None
    return f


COLS = ["s", "parts", "p", "ma", "hi", "m", "y3", "y12", "revhi", "q", "gm", "gmY", "om", "omY", "iv", "ivY", "a9", "x9", "h12", "h11"]


def row(f):
    r = lambda v, n=1: None if v is None else round(v, n)  # noqa: E731
    return [f["s"], "".join("1" if x else "0" for x in f["parts"]), f["p"], r(f.get("ma"), 2), f.get("hi"), f["m"],
            r(f["y3"] and f["y3"] * 100), r(f["y12"] and f["y12"] * 100), 1 if f["revhi"] else 0, f.get("q"),
            r(f["a"][0]), r(f["b"][0]), r(f["a"][1]), r(f["b"][1]), r(f["a"][2], 2), r(f["b"][2], 2),
            r(f.get("a9"), 2), f.get("x9"), f.get("h12"), f.get("h11")]


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    now = dt.datetime.now(TW)
    budget = int(os.getenv("FM_BUDGET") or 440)
    rev, fin, px = load("rev.json", {}), load("fin.json", {}), load("px.json", {})
    day = update_px(px)
    save("px.json", px)
    update_rev(rev, now)
    save("rev.json", rev)

    # 要算哪些股票：順風產業的成分股先，再來照成交金額大到小，最後是其他產業成分股
    amt = {}
    for f in sorted((CD / "db").glob("*.json"))[-20:]:
        for c, x in json.loads(f.read_text("utf-8"))["r"].items():
            if CH.STOCK_RE.match(c) and x[5] and x[7]:
                amt[c] = amt.get(c, 0) + x[5] * x[7] / 1e5 / 20
    order = []
    try:
        order += [m[0] for t in json.loads((CD / "theme.json").read_text("utf-8"))["th"] if t["w"] == "tail" for m in t["m"]]
    except Exception as e:  # noqa: BLE001
        log("讀不到產業檔，照成交金額排", e)
    order += sorted((c for c, v in amt.items() if v >= MIN_YI), key=lambda c: -amt[c])
    order += [c for v in themes.TH.values() for c in v]
    order = [c for c in dict.fromkeys(order) if c in px[day[:6]]]

    left = update_fin(fin, order, now, budget)
    save("fin.json", fin)

    out, cur = {}, mi(day)
    for c in order:
        if c not in fin:
            continue
        rv = {k: v[c] for k, v in rev.items() if c in v}
        f = feat({k: v[c] for k, v in px.items() if c in v}, rv, ratios(fin[c]["q"], rv), cur)
        if f:
            out[c] = row(f)
    sc = [v[0] for v in out.values() if v[0] is not None]
    if len(out) < len(load("score.json", {"r": {}})["r"]) * 0.8:
        raise SystemExit("這次算出來的檔數少太多，不覆蓋上一份")
    save("score.json", {"v": 1, "d": f"{day[:4]}-{day[4:6]}-{day[6:]}", "left": left, "cols": COLS, "r": out})
    (OUT / "README.md").write_text("Atlas 8 分體檢資料（自動產生，請勿手動修改）\n", "utf-8")
    log(f"完成：{len(out)} 檔、有分數 {len(sc)} 檔、7 分以上 {sum(x >= BUY for x in sc)}、4 分以下 {sum(x <= SELL for x in sc)}、資料 {day}")


if __name__ == "__main__":
    main()
