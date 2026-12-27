#!/usr/bin/env python3
"""一次性研究：重建每月的 8 分體檢要的公開資料。用法 fin.py rev｜fin1｜fin2。算完刪除。"""
import json, re, sys, time
from pathlib import Path
mode = sys.argv[1]; R = Path(__file__).resolve().parents[1]; O = R / 'out'; O.mkdir(exist_ok=True); sys.argv = ['x', str(O), str(O)]
sys.path[:0] = [str(R / 'health'), str(R / 'chips')]
import health as H, themes, chips as CH
T = themes.TH; EX = ['3023', '3605', '6279', '2392', '3003', '3217', '2460']
first = [c for k in ('工業電腦', '貨櫃與散裝航運', '航空') for c in T[k]] + EX; allc = list(dict.fromkeys(first + [c for v in T.values() for c in v])); want = set(allc)
save = lambda n, o: (O / n).write_text(json.dumps(o, separators=(',', ':')), 'utf-8'); log = H.log
def page(url):
    for k in range(4):
        try:
            r = H.S.get(url, timeout=40)
            if r.status_code == 200: return r.content.decode('cp950', 'replace')
            if r.status_code == 404: return None
        except Exception: pass
        time.sleep(5 * (k + 1))
def revs():
    rev, prev = {}, {}
    for i in range(2012 * 12, 2026 * 12 + 11):
        y, m, out = i // 12 - 1911, i % 12 + 1, {}
        for mk in ('sii', 'otc'):
            U = f'https://mopsov.twse.com.tw/nas/t21/{mk}/t21sc03_{y}_{m}'; h = [x for x in (page(f'{U}_{k}.html') for k in (0, 1)) if x] or [x for x in [page(f'{U}.html')] if x]; time.sleep(1)
            for tr in re.findall(r'<tr[^>]*>(.*?)</tr>', ''.join(h), re.S | re.I):
                td = [re.sub(r'<[^>]+>|&nbsp;', '', x).strip() for x in re.findall(r'<td[^>]*>(.*?)(?=<td|</td|$)', tr, re.S | re.I)]
                if len(td) >= 7 and td[0] in want:
                    v, p = CH.num(td[2]), CH.num(td[4])
                    if v is not None: out[td[0]] = int(v)
                    if i // 12 == 2013 and p is not None: prev.setdefault(H.ym(i - 12), {})[td[0]] = int(p)
        rev[H.ym(i)] = out
        if m == 12: log('營收', H.ym(i), len(out), '檔')
    for k, v in prev.items(): rev[k] = {**rev.get(k, {}), **v}
    save('rev.json', rev); log('營收完成', len(rev), '個月')
def fins(codes, name):
    fin, n = {}, 0
    for c in codes:
        while n % 20 == 0:
            left = H.fm_left()
            if left is None or left >= H.KEEP_FREE + 45: break
            log(f'季報 {len(fin)}／{len(codes)}，額度剩 {left}，等 5 分鐘'); time.sleep(300)
        n += 1; a = b = None
        for _ in range(12):
            try: a = H.fm('TaiwanStockFinancialStatements', c, '2012-01-01'); b = H.fm('TaiwanStockBalanceSheet', c, '2012-01-01'); break
            except H.Quota: log('額度用完，等 10 分鐘'); time.sleep(600)
        if a is None or b is None: log('抓不到', c); continue
        rv = H.pick(a, ('Revenue', 'OperatingRevenue'), ('營業收入', '營業收入合計')); gp = H.pick(a, ('GrossProfit',), ('營業毛利（毛損）', '營業毛利（毛損）淨額')); op = H.pick(a, ('OperatingIncome',), ('營業利益（損失）', '營業利益')); iv = H.pick(b, ('Inventories',), ('存貨', '存貨合計'))
        fin[c] = {q: [rv.get(q), gp.get(q), op.get(q), iv.get(q)] for q in sorted(set(rv) | set(iv))}
        if len(fin) % 25 == 0: log('季報', len(fin)); save(name, fin)
    save(name, fin); log('季報完成', len(fin), '檔')
{'rev': revs, 'fin1': lambda: fins(first, 'fin1.json'), 'fin2': lambda: fins([c for c in allc if c not in first], 'fin2.json')}[mode]()
