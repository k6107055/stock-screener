#!/usr/bin/env python3
"""
順風產業（給 Atlas「選股 → 順風產業」讀）
------------------------------------------------------------
每天籌碼抓完後，用 db/ 裡的官方收盤價和法人買賣超算出 48 個產業的強弱，寫成 theme.json。
算法跟 tampermonkey/uanalyze-decision-desk.user.js 的 calcFlow 一樣；改其中一邊，另一邊也要改（產業名單也是）。

順風：近 120 個交易日強弱排前 30%、產業自己也在漲、法人沒有持續賣
逆風：法人持續賣（5 日和 20 日都賣超），或強弱排後 30%
14 年回測（之後 20 個交易日，跟全部產業平均比）：順風 +0.87%、普通 +0.10%、逆風 −0.54%
"""
from __future__ import annotations

import json
import math
import re
from pathlib import Path

THEMES = """先進封裝設備:3131 6187 3583 6640 8027 7734 7769 6438 7751 3455 3563 6207 8064 2467 5443 3680 8028 1560 6664 2493 2360 4768 7822
廠務工程:2404 6139 5536 6196 6691 6944
封裝測試:3711 2449 6239 6147 3264 8150 6257 3265 6271 3374 2441 6531 6789
測試介面與檢測:6223 6515 6510 6683 6217 7828 7856 3587
IC載板:3037 8046 3189 4958
PCB硬板:2368 2313 3044 3715 2355 6191 5469 2367 5439 4927 5498 8155 2316 6278
銅箔基板與銅箔:2383 6274 6213 6672 8358 4989 8039 6727 1303
玻纖布:1815 1802 5475 5340
PCB設備與耗材:8021 3167 6234 4577
軟板:6269 6153 4939
被動元件:2327 2492 3026 6173 2375 2472 8042 3624 6449 6127 2478 3090 5328 6155 3236 3357 2428 6284 6834 8043 4760
石英元件:3042 2484 3221 8182 8289
記憶體:2408 2344 2337 3006 5351 4967 3260 8271 5289 8299 2451 8088 3135 4973
矽晶圓:6488 5483 6182 3532 3016 3707
化合物半導體:3105 2455 8086 4991 4971
光通訊與CPO:3081 3363 4979 3163 3450 6442 4977 3234 4908 6426 6530 6451 6830 8111
IP與ASIC:3443 3661 3035 3529 6643 6533 8227 2454 6526 4919
IC設計:2379 3034 4966 4961 8016 3014 3227 2436 2458 5269 6202
功率半導體:2481 3675 5425 8261 2351 6435 2340 5299 6693
電源與BBU:2308 2301 6282 3015 3211 6781 4931 5309 2457 3323
機器人與自動化:2049 4576 1597 4540 2359 8374 2464 6188 7750
重電與電線電纜:1519 1503 1513 1514 1504 1609 1618
太陽能:6443 3576 6244 2406
面板:2409 3481 6116 3673 6456
光學鏡頭:3008 3406 6209 3441 3019 3362 6668
工業電腦:2395 6414 6166 8050 3088 6579 2397 3479 8234 6245 6416 3022
資安與軟體:7765 6690 2471 3029 6811 6925 6140 6148 6697 6112 2480 6214 6614 8099 6752 2468 7767 6221 2453 6689
軍工與無人機:2634 8033 4541 2645 3004 8222 6753 2208 2630
貨櫃與散裝航運:2603 2609 2615 2606 2637 2605 5608 2617
航空:2618 2610 2646
塑化:1301 1326 6505 1312 1314 1304 1305 1308 1309
鋼鐵:2002 2027 2014 2006 2031 2030 9958
生技醫療:6446 6472 1795 6919 4743 6547 1760 7799 6875 4174 6589
營建:2542 2548 5522 2501 9945 2504 1808 3703 2520
電信:2412 3045 4904
食品與零售:1216 2912 5904 1227 2903
紡織與製鞋:1476 1477 9904 1402 9910 9802
水泥:1101 1102 1103 1108 1109 1110
遊戲:3293 6180 5478 3546
台積電:2330
成熟製程:2303 6770 5347 2342
AI伺服器零組件:3017 3324 3653 6805 2059 8210 3693 3533 3665 2345 5274 8996 6831 3013 6584
AI伺服器代工與品牌:2317 2382 3231 6669 2356 2324 4938 3706 2376 2377 2357 2353
網通與低軌衛星:6285 5388 3596 3704 4906 3380 2419 2485 3491 3138
金融:2881 2882 2891 2886 2884 2885 2887 2880 2890 2892 2883 5880 2801 2834 2812 5876 2845 2855 6005 5871
LED:3714 6168 4956 2426 3031
車用零件:1319 1522 6605 1536
半導體材料:4749 4772 1711 1717 1727 4722 7795"""
TH = {}
for _l in THEMES.split("\n"):
    _t, _s = _l.split(":")
    TH[_t] = _s.split(" ")

LONG, SHORT = 120, 25          # 強弱看 120 天；資金看最近 25 天
F, IT, C, CHG, V = 0, 1, 5, 6, 7   # db 每列的欄位：外資、投信、收盤、漲跌、成交量


def rnd(x, n=0):
    """四捨五入（跟 JavaScript 的 Math.round 一致）"""
    k = 10 ** n
    v = math.floor(x * k + 0.5) / k
    return int(v) if n == 0 else v


def avg(a):
    a = list(a)
    return sum(a) / len(a) if a else 0


def one_ret(r):
    """單日漲跌幅：用交易所公布的漲跌（跟參考價比），除權息不會算成大跌"""
    if not r or not r[C] or r[CHG] is None or r[C] - r[CHG] <= 0:
        return None
    return max(-0.11, min(0.11, r[CHG] / (r[C] - r[CHG])))


def day_ret(day):
    out = []
    for codes in TH.values():
        a = [x for x in (one_ret(day["r"].get(c)) for c in codes) if x is not None]
        out.append(rnd(avg(a) * 1e4) if a else None)
    return out


def state(a5, a20):
    if a5 > 1 and a20 > 1:
        return "in"
    if a5 > 1:
        return "turn"
    if a20 > 1:
        return "fade"
    return "out" if a5 < 0 and a20 < 0 else "flat"


def calc(days, names):
    """days：由舊到新的每日資料（db 的內容）"""
    if len(days) < LONG:
        return None
    last = days[-1]["r"]
    near = days[-SHORT:]
    n = len(near)
    live = {c for c, r in last.items() if r[C] is not None}
    cell = []                      # 每檔每天：成交金額、外資＋投信買賣超金額（億元）
    for d in near:
        o = {}
        for c, r in d["r"].items():
            if re.fullmatch(r"[1-9]\d{3}", c) and r[C] and r[V]:
                o[c] = (r[C] * r[V] / 1e5, ((r[F] or 0) + (r[IT] or 0)) * r[C] / 1e5)
        cell.append(o)

    def tot(codes, a, b, k):
        return sum(cell[i][c][k] for i in range(max(0, a), b) for c in codes if c in cell[i])

    def pc(codes, a, b):
        v = tot(codes, a, b, 0)
        return tot(codes, a, b, 1) / v * 100 if v > 0 else 0

    T = []
    for t, codes in TH.items():
        L = [c for c in codes if c in live]
        T.append({"t": t, "s": state(pc(L, n - 5, n), pc(L, n - 20, n)), "ps": state(pc(L, n - 10, n - 5), pc(L, n - 25, n - 5)),
                  "n5": rnd(tot(L, n - 5, n, 1), 1), "n20": rnd(tot(L, n - 20, n, 1), 1),
                  "v": rnd(tot(L, n - 5, n, 0) / 5, 1), "big": tot(codes, n - 20, n, 0) / 20 > 1, "L": L})
    rs = [day_ret(d) for d in days[-(LONG + 5):]]

    def power(rows, key):
        cum, own = [0.0] * len(T), [0] * len(T)
        for d in rows:
            m = avg(v for v in d if v is not None)
            for i, v in enumerate(d):
                if v is not None:
                    cum[i] += v - m
                    own[i] += v
        order = sorted((i for i in range(len(T)) if T[i]["big"]), key=lambda i: cum[i])
        pos = {i: (k + 1) / len(order) for k, i in enumerate(order)}
        out = []
        for i, x in enumerate(T):
            p = pos.get(i)
            w = "side" if p is None else "head" if x[key] == "out" or p <= 0.3 else "tail" if p > 0.7 and own[i] > 0 else "side"
            out.append({"w": w, "ab": rnd(own[i] / 100), "rs": rnd(cum[i] / 100), "rk": p,
                        "no": len(order) - order.index(i) if p is not None else None})
        return out, len(order)

    cur, of = power(rs[-LONG:], "s")
    prev = power(rs[-(LONG + 5):-5], "ps")[0] if len(rs) >= LONG + 5 else None

    def stock(c):
        px, ok = 1.0, 0
        for d in days[-LONG:]:
            x = one_ret(d["r"].get(c))
            if x is not None:
                px, ok = px * (1 + x), ok + 1
        cl = [d["r"][c][C] for d in days[-20:] if d["r"].get(c) and d["r"][c][C]]
        r = last[c]
        day = one_ret(r)
        # 代號、名稱、收盤、今日%、近半年%（上市不滿半年給空白）、法人 20 日買賣超（億）、是否站上月線
        return [c, names.get(c, ""), r[C], None if day is None else rnd(r[CHG] / (r[C] - r[CHG]) * 100, 2),
                rnd((px - 1) * 100, 1) if ok >= LONG * 0.9 else None, rnd(tot([c], n - 20, n, 1), 1),
                1 if len(cl) >= 20 and r[C] > sum(cl) / len(cl) else 0]

    big = [i for i, x in enumerate(T) if x["big"]]
    rows = []
    for i, x in enumerate(T):
        m = sorted((stock(c) for c in x["L"]), key=lambda s: -1e9 if s[4] is None else s[4], reverse=True)
        rows.append({"t": x["t"], "w": cur[i]["w"], "pw": prev[i]["w"] if prev else None, "no": cur[i]["no"], "ab": cur[i]["ab"],
                     "rs": cur[i]["rs"], "s": x["s"], "n5": x["n5"], "n20": x["n20"], "v": x["v"], "m": m})
    rows.sort(key=lambda x: x["no"] or 999)
    return {"v": 1, "d": days[-1]["d"], "of": of, "env": rnd(sum(1 for i in big if cur[i]["ab"] > 0) / len(big) * 100) if big else 0, "th": rows}


def write(days: dict, out: Path):
    """days：{日期: 每日資料}。算不出來就回傳 None，保留上一份檔案。"""
    keys = sorted(days)[-130:]
    names = {}
    for k in keys:
        names.update(days[k].get("n", {}))
    o = calc([days[k] for k in keys], names)
    if o:
        (out / "theme.json").write_text(json.dumps(o, ensure_ascii=False, separators=(",", ":")), "utf-8")
    return o
