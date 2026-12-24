# 一次性研究：龍頭先漲、落後股補漲？抓公開股價與本益比，不用任何金鑰，不碰優分析。
import json,time,sys,re,requests,numpy as np,pandas as pd,yfinance as yf
sys.path.insert(0,'leadbt'); from themes import T
M=json.load(open('leadbt/meta.json')); H={'User-Agent':'Mozilla/5.0'}
def get(u,n=4,wait=20):
    for a in range(n):
        try:
            r=requests.get(u,headers=H,timeout=60)
            if r.status_code==200: return r.json()
            print(r.status_code,u[:90],flush=True)
        except Exception as e: print(str(e)[:90],flush=True)
        time.sleep(wait*(a+1))
def nm(x):
    try: return float(str(x).replace(',',''))
    except Exception: return None
# 1. 公司清單與股本
U={}
for u,mk,kc,ks,ki,kn in [('https://openapi.twse.com.tw/v1/opendata/t187ap03_L','TWSE','公司代號','已發行普通股數或TDR原股發行股數','產業別','公司簡稱'),
                         ('https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap03_O','TPEX','SecuritiesCompanyCode','IssueShares','SecuritiesIndustryCode','CompanyAbbreviation')]:
    j=get(u) or []; print(mk,len(j),list(j[0].keys())[:30] if j else '',flush=True)
    for r in j:
        c=str(r.get(kc,'')).strip()
        if re.fullmatch(r'[1-9]\d{3}',c): U[c]=dict(mk=mk,sh=nm(r.get(ks)),ind=str(r.get(ki,'')).strip(),n=str(r.get(kn,'')).strip())
for s,k in M['mkt'].items(): U.setdefault(s,dict(mk=k,sh=None,ind='',n=''))
json.dump(U,open('out/univ.json','w'),ensure_ascii=False); print('universe',len(U),sum(1 for v in U.values() if v['sh']),flush=True)
# 2. 股價
A,C,V={}, {}, {}
def pull(B):
    for a in range(3):
        try: d=yf.download(B,start='2011-06-01',interval='1d',auto_adjust=False,progress=False,threads=True,group_by='ticker'); break
        except Exception as e: print(str(e)[:90],flush=True); time.sleep(20)
    else: return
    for t in B:
        try:
            x=d[t].dropna(subset=['Close']); s=t.split('.')[0]
            if len(x): A[s],C[s],V[s]=x['Adj Close'],x['Close'],x['Volume']
        except Exception: pass
core=[s for X in T.values() for s in X]; order=core+[s for s in U if s not in set(core)]
tk=[s+('.TW' if U[s]['mk']=='TWSE' else '.TWO') for s in order]
for i in range(0,len(tk),60): pull(tk[i:i+60]); print('price',i,len(A),flush=True); time.sleep(2)
miss=[t for t in tk if t.split('.')[0] not in A]
for i in range(0,len(miss),20): time.sleep(8); pull(miss[i:i+20])
print('price done',len(A),'of',len(tk),flush=True)
A,C,V=[pd.DataFrame(x).sort_index() for x in (A,C,V)]
i=yf.Ticker('^TWII').history(start='2011-06-01')['Close']; i.index=i.index.tz_localize(None).normalize(); C['TWII']=i.reindex(C.index)
np.savez_compressed('out/px.npz',d=np.array(C.index.strftime('%Y%m%d')),s=np.array(list(A.columns)),A=A.values.astype('f4'),C=C[A.columns].values.astype('f4'),V=(V*C[A.columns]/1e8).values.astype('f4'),ix=C['TWII'].values.astype('f4'))
# 3. 每月底本益比（證交所、櫃買）
days=[d for d in C.index if C.loc[d].notna().sum()>300]; me=pd.Series(days,index=days).groupby(lambda d:d.strftime('%Y%m')).max().tolist(); P=[]
for d in me:
    if d.year<2011: continue
    j=get(f"https://www.twse.com.tw/rwd/zh/afterTrading/BWIBBU_d?date={d:%Y%m%d}&selectType=ALL&response=json") or {}
    f=j.get('fields') or []; n0=len(P)
    if '本益比' in f:
        a,b,c=f.index('證券代號'),f.index('本益比'),f.index('股價淨值比')
        P+=[(f'{d:%Y%m%d}',r[a].strip(),nm(r[b]),nm(r[c])) for r in j.get('data',[])]
    n1=len(P); time.sleep(2.5)
    j=get(f"https://www.tpex.org.tw/www/zh-tw/afterTrading/peQryDate?date={d:%Y/%m/%d}&response=json") or {}
    for t in j.get('tables') or []:
        f=t.get('fields') or []
        if '本益比' in f:
            a=next(k for k,x in enumerate(f) if '代號' in x); b,c=f.index('本益比'),next(k for k,x in enumerate(f) if '淨值比' in x)
            P+=[(f'{d:%Y%m%d}',str(r[a]).strip(),nm(r[b]),nm(r[c])) for r in t.get('data',[])]
    time.sleep(1.5)
    if d.month in(1,7) or len(P)-n1<100 or n1-n0<100: print(f'{d:%Y%m%d}','上市',n1-n0,'上櫃',len(P)-n1,flush=True)
pd.DataFrame(P,columns=['d','s','pe','pb']).to_csv('out/pe.csv.gz',index=False); print('done',len(P),flush=True)
