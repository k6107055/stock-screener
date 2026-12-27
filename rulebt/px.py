#!/usr/bin/env python3
"""一次性研究：整套規則的買賣模擬。這支只抓公開股價（Yahoo），不用金鑰、不連優分析。算完刪除。"""
import sys, time, os, numpy as np, pandas as pd, yfinance as yf, requests, re
sys.path.insert(0, 'chips'); import themes
os.makedirs('out', exist_ok=True)
EX = ['3023', '3605', '6279', '2392', '3003', '3217', '2460']       # 沒有歸類的連接線同業，對照用
want = list(dict.fromkeys([c for v in themes.TH.values() for c in v] + EX)); D = {}
def pull(B):
    for _ in range(3):
        try: d = yf.download(B, start='2011-06-01', interval='1d', auto_adjust=False, progress=False, threads=True, group_by='ticker'); break
        except Exception as e: print(str(e)[:90], flush=True); time.sleep(20)
    else: return
    for t in B:
        try:
            x = d[t].dropna(subset=['Close']); s = t.split('.')[0]
            if len(x) > len(D.get(s, [])): D[s] = x
        except Exception: pass
for suf in ('.TW', '.TWO'):
    L = [c + suf for c in want if c not in D]
    for i in range(0, len(L), 50): pull(L[i:i + 50]); print(suf, i, len(D), flush=True); time.sleep(2)
for _ in range(3):
    miss = [c for c in want if c not in D]; print('還缺', miss, flush=True)
    for c in miss: pull([c + '.TW', c + '.TWO']); time.sleep(3)
pull(['0050.TW', '^TWII'])
ix = pd.DatetimeIndex(sorted(set().union(*[x.index for x in D.values()]))); S = list(D)
o = {k[0] if k != 'Adj Close' else 'A': pd.DataFrame({s: D[s][k] for s in S}).reindex(ix).values.astype('f4') for k in ('Open', 'High', 'Low', 'Close', 'Adj Close', 'Volume')}
np.savez_compressed('out/px.npz', d=np.array(ix.strftime('%Y%m%d')), s=np.array(S), **o); print('完成', len(S), len(ix), S[-3:], flush=True)
