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
# 3. 每月底本益比（證交所、櫃買）
q=yf.Ticker('^TWII').history(start='2011-11-01')['Close']; q.index=q.index.tz_localize(None).normalize(); days=list(q.index); me=pd.Series(days,index=days).groupby(lambda d:d.strftime('%Y%m')).max().tolist(); P=[]; print(len(me),me[:2],me[-2:],flush=True); t0=time.time()
for d in me:
    if d.year<2011: continue
    j=get(f"https://www.twse.com.tw/rwd/zh/afterTrading/BWIBBU_d?date={d:%Y%m%d}&selectType=ALL&response=json",2,6) or {}
    f=j.get('fields') or []; n0=len(P)
    if '本益比' in f:
        a,b,c=f.index('證券代號'),f.index('本益比'),f.index('股價淨值比')
        P+=[(f'{d:%Y%m%d}',r[a].strip(),nm(r[b]),nm(r[c])) for r in j.get('data',[])]
    n1=len(P); time.sleep(2.5)
    j=get(f"https://www.tpex.org.tw/www/zh-tw/afterTrading/peQryDate?date={d:%Y/%m/%d}&response=json",2,6) or {}
    for t in j.get('tables') or []:
        f=t.get('fields') or []
        if '本益比' in f:
            a=next(k for k,x in enumerate(f) if '代號' in x); b,c=f.index('本益比'),next(k for k,x in enumerate(f) if '淨值比' in x)
            P+=[(f'{d:%Y%m%d}',str(r[a]).strip(),nm(r[b]),nm(r[c])) for r in t.get('data',[])]
    time.sleep(1.5)
    print(round(time.time()-t0),f'{d:%Y%m%d}','上市',n1-n0,'上櫃',len(P)-n1,flush=True)
pd.DataFrame(P,columns=['d','s','pe','pb']).to_csv('out/pe.csv.gz',index=False); print('done',len(P),flush=True)
