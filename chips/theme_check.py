#!/usr/bin/env python3
"""
48 個產業的名單檢查（每季跑一次，只列出建議，不會改名單）
------------------------------------------------------------
名單是寫死在 themes.py 和 tampermonkey/uanalyze-decision-desk.user.js 裡的，不會自己更新。這支找出三種要看的：
  1. 名單裡已經沒有交易的（下市、暫停交易）
  2. 名單外、成交夠大的（新上市、變熱門），附上股價走勢最像哪個產業
  3. 名單裡走勢已經不像自己產業、比較像別的產業的（可能轉型）
「像不像」＝每天漲跌扣掉大盤平均後的相關係數，1 是完全同步、0 是沒關係。只能當線索，要不要改由人決定。
資料只用 chips-data 分支的 db/（證交所、櫃買中心）和 rank.json（名稱）。
用法：python chips/theme_check.py <chips-data 資料夾>
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

from themes import C, TH, V, avg, one_ret

BIG = 5       # 名單外：平均每天成交滿 5 億才列
LOOK = 60     # 成交金額看最近 60 個交易日
MIN = 60      # 至少要有 60 天漲跌才算相關


def corr(a, b):
    p = [(x, y) for x, y in zip(a, b) if x is not None and y is not None]
    if len(p) < MIN:
        return None
    ma, mb = avg(x for x, _ in p), avg(y for _, y in p)
    sa, sb = sum((x - ma) ** 2 for x, _ in p), sum((y - mb) ** 2 for _, y in p)
    return sum((x - ma) * (y - mb) for x, y in p) / (sa * sb) ** 0.5 if sa > 0 and sb > 0 else None


def check(days, names):
    n = len(days)
    codes = sorted({c for d in days for c in d["r"] if re.fullmatch(r"[1-9]\d{3}", c)})
    ret = {c: [one_ret(d["r"].get(c)) for d in days] for c in codes}
    mkt = [avg(ret[c][i] for c in codes if ret[c][i] is not None) for i in range(n)]
    ex = {c: [None if x is None else x - m for x, m in zip(ret[c], mkt)] for c in codes}
    val = {c: sum(r[C] * r[V] / 1e5 for d in days[-LOOK:] if (r := d["r"].get(c)) and r[C] and r[V]) / min(LOOK, n) for c in codes}
    of = {c: t for t, L in TH.items() for c in L}

    def near(c):
        """跟每個產業（不含自己）的相關係數，由高到低"""
        out = []
        for t, L in TH.items():
            L = [x for x in L if x != c and x in ex]
            line = [avg(v) if (v := [ex[x][i] for x in L if ex[x][i] is not None]) else None for i in range(n)]
            k = corr(ex[c], line) if L else None
            if k is not None:
                out.append((k, t))
        return sorted(out, reverse=True)

    nm = lambda c: f"{c} {names.get(c, '')}".strip()
    gone = [(nm(c), t) for c, t in of.items() if not any((r := d["r"].get(c)) and r[C] and r[V] for d in days[-20:])]
    new = [(nm(c), val[c], sum(x is not None for x in ret[c]), near(c)[:2]) for c in codes if c not in of and val[c] >= BIG]
    move = []
    for c, t in of.items():
        if c not in ex:
            continue
        k = near(c)
        own = next((x for x, y in k if y == t), None)
        if own is not None and own < 0.2 and k[0][0] >= 0.4:
            move.append((nm(c), t, own, k[0]))
    return gone, sorted(new, key=lambda x: -x[1]), sorted(move, key=lambda x: x[2] - x[3][0]), len(of)


def main():
    root = Path(sys.argv[1])
    files = sorted((root / "db").glob("*.json"))
    days = [json.loads(f.read_text(encoding="utf-8")) for f in files]
    names = {r[0]: r[1] for r in json.loads((root / "rank.json").read_text(encoding="utf-8"))["rows"]}
    gone, new, move, total = check(days, names)
    print(f"資料 {files[0].stem}～{files[-1].stem}，{len(days)} 個交易日；{len(TH)} 個產業、{total} 檔\n")
    print(f"一、最近 20 天沒有交易：{len(gone)} 檔")
    for c, t in gone:
        print(f"  {c}（{t}）")
    print(f"\n二、名單外、每天成交滿 {BIG} 億：{len(new)} 檔")
    for c, v, k, a in new:
        print(f"  {c}　每天 {v:.1f} 億　" + ("、".join(f"{t} {x:.2f}" for x, t in a) if a else f"上市才 {k} 天，還看不出來"))
    print(f"\n三、走勢不像自己的產業：{len(move)} 檔")
    for c, t, own, (k, b) in move:
        print(f"  {c}　{t} {own:.2f} → {b} {k:.2f}")


if __name__ == "__main__":
    main()
