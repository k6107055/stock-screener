# 一次性回測：把 2012 年起的股價與法人買賣超彙整成「族群×日」資料。不使用任何金鑰。
import json,time,requests,pandas as pd,yfinance as yf,sys
sys.path.insert(0,'flowbt'); from themes import T
M=json.load(open('flowbt/meta.json')); tk={s:s+('.TW' if k=='TWSE' else '.TWO') for s,k in M['mkt'].items()}
A,C,V={}, {}, {}; L=list(tk.values())
def pull(B):
    for a in range(3):
        try: d=yf.download(B,start='2012-01-01',interval='1d',auto_adjust=False,progress=False,threads=True,group_by='ticker'); break
        except Exception as e: print(e,flush=True); time.sleep(20)
    else: return
    for t in B:
        try:
            x=d[t].dropna(subset=['Close']); s=t.split('.')[0]
            if len(x): A[s],C[s],V[s]=x['Adj Close'],x['Close'],x['Volume']
        except Exception: pass
for i in range(0,len(L),60): pull(L[i:i+60]); print('price',i,len(A),flush=True); time.sleep(2)
miss=[t for t in L if t.split('.')[0] not in A]
for i in range(0,len(miss),20): time.sleep(10); pull(miss[i:i+20])
print('price done',len(A),'of',len(L),flush=True)
A,C,V=[pd.DataFrame(x).sort_index() for x in (A,C,V)]
r=A.pct_change(fill_method=None).clip(-.11,.11); val=C*V/1e8
ok=val.rolling(20,min_periods=10).mean().shift(1)>0.05; r=r.where(ok)
F,Tr={}, {}; todo=[s for X in M['top'].values() for s in X]
for n,s in enumerate(todo):
    t0=time.time()
    for a in range(4):
        try:
            q=requests.get('https://api.finmindtrade.com/api/v4/data',params={'dataset':'TaiwanStockInstitutionalInvestorsBuySell','data_id':s,'start_date':'2012-01-01'},timeout=90)
            if q.status_code==200:
                z=pd.DataFrame(q.json().get('data',[]))
                if len(z):
                    z['net']=z['buy']-z['sell']; p=z.pivot_table(index='date',columns='name',values='net',aggfunc='sum'); p.index=pd.to_datetime(p.index)
                    for D,k in ((F,'Foreign_Investor'),(Tr,'Investment_Trust')):
                        if k in p: D[s]=p[k]
                break
            print(s,q.status_code,q.text[:80],flush=True); time.sleep(900 if q.status_code in (402,429) else 30)
        except Exception as e: print(s,e,flush=True); time.sleep(20)
    if n%20==0: print('inst',n,len(F),flush=True)
    time.sleep(max(0,12.3-(time.time()-t0)))
F,Tr=[pd.DataFrame(x).reindex(index=C.index,columns=C.columns)*C/1e8 for x in (F,Tr)]
ab=(A>A.rolling(20).mean()).astype(float).where(A.notna()&ok); o={}
for t,X in T.items():
    X=[s for s in X if s in r]; Y=[s for s in M['top'][t] if s in r]
    o[t+'|ret']=r[X].mean(axis=1); o[t+'|n']=r[X].notna().sum(axis=1); o[t+'|val']=val[X].sum(axis=1); o[t+'|br']=ab[X].mean(axis=1)
    o[t+'|f']=F[Y].sum(axis=1); o[t+'|t']=Tr[Y].sum(axis=1); o[t+'|vi']=val[Y].where(F[Y].notna()).sum(axis=1)
o['mk|ret']=r.mean(axis=1); o['mk|val']=val.sum(axis=1)
i=yf.Ticker('^TWII').history(start='2012-01-01')['Close']; i.index=i.index.tz_localize(None).normalize(); o['ix|c']=i.reindex(C.index)
pd.DataFrame(o).round(5).to_csv('flowbt/agg.csv.gz'); print('done',len(o),len(F.dropna(axis=1,how='all').columns),flush=True)
