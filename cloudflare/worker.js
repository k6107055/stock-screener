// Atlas 報價加速中繼站（Cloudflare Workers，免費方案就夠）v3
// 為什麼：Apps Script 每次要先「叫醒」又在美國，報價一次 1～3 秒；Cloudflare 在台灣有機房，約 0.1～0.4 秒
// v3：報價與證交所五檔改為同時抓取（不再排隊）、台指期加逾時與冷卻不再拖慢自選股價、記住上市/上櫃市場別加速上櫃 K 線與分時
// 只轉公開行情（Yahoo奇摩／Yahoo Finance／證交所／期交所），不碰你的任何個人資料
// 用法：
//   GET /q?c=2330,2454&i=1(要加權/櫃買)&f=1(要台指期)&b=1(要五檔)
//   GET /live?c=2330      個股：報價＋五檔＋今天分時
//   GET /k?c=2330         個股：日 K（約 7 年）
//   GET /diag             健康檢查：Cloudflare 連每個資料源的結果與毫秒
const ALLOW = ['https://k6107055.github.io'];
const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const CODE_RE = /^\d{4,6}[A-Z]?$/;

// 小快取（存在這台 Cloudflare 機器的記憶體；workers.dev 不能用 Cache API，所以用這個）
const MEM = new Map();
const SFX = new Map();   // 記住每檔是上市 .TW 或上櫃 .TWO，避免上櫃股每次先撞 404
let FUT_LAST = null, FUT_FAIL = 0, FUT_BAD = 0;
const wait = ms => new Promise(r => setTimeout(r, ms));
async function fetchT(u, opt, ms) {
  const ctl = new AbortController(), tm = setTimeout(() => ctl.abort(), ms || 1500);
  try { return await fetch(u, Object.assign({}, opt || {}, { signal: ctl.signal })); }
  finally { clearTimeout(tm); }
}
async function memo(key, ms, fn) {
  const h = MEM.get(key);
  if (h && Date.now() - h.t < ms) return h.p;
  const p = fn(); MEM.set(key, { t: Date.now(), p });
  p.catch(() => { if (MEM.get(key) && MEM.get(key).p === p) MEM.delete(key); });
  if (MEM.size > 500) MEM.delete(MEM.keys().next().value);
  return p;
}

export default {
  async fetch(req) {
    const url = new URL(req.url);
    const origin = req.headers.get('Origin') || '';
    const cors = { 'Access-Control-Allow-Origin': ALLOW.includes(origin) ? origin : ALLOW[0], 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' };
    const json = (o, st) => new Response(JSON.stringify(o), { status: st || 200, headers: cors });
    const t0 = Date.now();
    try {
      if (url.pathname === '/q') return json(Object.assign(await quotes(url), { ms: Date.now() - t0 }));
      if (url.pathname === '/live') return json(Object.assign(await live(url), { ms: Date.now() - t0 }));
      if (url.pathname === '/k') return json(Object.assign(await kline(url), { ms: Date.now() - t0 }));
      if (url.pathname === '/diag') return json(await diagAll());
    } catch (e) { return json({ error: String(e && e.message || e) }, 502); }
    return new Response('Atlas 報價加速 OK v3', { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  },
};

function mergeMis(out, m) {
  if (!m) return;
  Object.keys(m.q).forEach(c => {
    if (!out.q[c]) out.q[c] = m.q[c];
    else {
      if (m.q[c].book) out.q[c].book = m.q[c].book;
      if (m.q[c].traded && m.q[c].t && (!out.q[c].t || m.q[c].t > out.q[c].t)) {
        out.q[c].price = m.q[c].price; out.q[c].t = m.q[c].t;
        if (m.q[c].v) out.q[c].v = m.q[c].v;
      }
    }
  });
  if (m.idx && !out.idx) out.idx = m.idx;
}

async function quotes(url) {
  const codes = (url.searchParams.get('c') || '').split(',').map(s => s.trim().toUpperCase()).filter(c => CODE_RE.test(c)).slice(0, 80);
  const wantIdx = url.searchParams.get('i') === '1', wantBook = url.searchParams.get('b') === '1', wantFut = url.searchParams.get('f') === '1';
  const key = 'q|' + codes.join(',') + '|' + wantIdx + wantBook + wantFut;
  return memo(key, 1500, async () => {   // 同一份報價 1.5 秒內共用，不重複去抓
    const out = { q: {}, idx: null, open: marketOpen(), at: twNow().toISOString().slice(11, 19), src: 'cf' };
    // 台指期：期交所若連敗則冷卻 30 秒，且最多只在股價回來後多等 100ms，絕不拖慢自選報價
    const futP = wantFut && FUT_BAD < Date.now()
      ? memo('fut', 5000, async () => {
          try {
            const f = await futFetch();
            if (f) { FUT_LAST = { f, t: Date.now() }; FUT_FAIL = 0; return f; }
          } catch (e) {}
          if (++FUT_FAIL >= 2) { FUT_BAD = Date.now() + 30000; FUT_FAIL = 0; }
          return null;
        }).catch(() => null)
      : Promise.resolve(null);

    if (wantBook && codes.length) {
      // 要五檔時（個股頁 /live 與跳價）：Yahoo 報價與證交所五檔「同時抓」，不再排隊等
      const [ytw, mis] = await Promise.all([
        ytwFetch(codes, wantIdx).catch(() => null),
        misFetch(codes, wantIdx).catch(() => null),
      ]);
      if (ytw) { Object.assign(out.q, ytw.q); out.idx = ytw.idx; }
      mergeMis(out, mis);
    } else {
      try { const ytw = await ytwFetch(codes, wantIdx); Object.assign(out.q, ytw.q); out.idx = ytw.idx; } catch (e) { /* 改用證交所 */ }
      const miss = codes.filter(c => !out.q[c]);
      if (miss.length || (wantIdx && !out.idx)) {
        try { mergeMis(out, await misFetch(miss, wantIdx && !out.idx)); } catch (e) { /* 沒關係 */ }
      }
    }

    if (wantFut) {
      const fut = (await Promise.race([futP, wait(100).then(() => null)])) || (FUT_LAST && Date.now() - FUT_LAST.t < 60000 ? FUT_LAST.f : null);
      if (fut) (out.idx = out.idx || {}).fut = fut;
    }
    return out;
  });
}

// 個股頁一打開要的：報價＋五檔＋今天分時，一次給
async function live(url) {
  const code = (url.searchParams.get('c') || '').trim().toUpperCase();
  if (!CODE_RE.test(code)) throw new Error('代號不對');
  const [qq, intr] = await Promise.all([
    quotes(new URL('https://x/q?b=1&c=' + code)),
    memo('i|' + code, 20000, () => intrFetch(code)).catch(() => null),
  ]);
  const q = qq.q[code];
  if (!q) throw new Error('抓不到報價');
  if (intr && !intr.prev && q.prev) intr.prev = q.prev;
  return { q, intr, open: qq.open, at: qq.at, src: 'cf' };
}

// Yahoo Finance 圖表資料（公開）：先試上市 .TW，再試上櫃 .TWO
// query1 被擋（429/403）就換 query2；上市 .TW 抓不到（404）再試上櫃 .TWO
let YHOST = 'query1';
async function yChart(code, range, interval) {
  const first = SFX.get(code);
  const sfxs = first ? [first, first === '.TW' ? '.TWO' : '.TW'] : ['.TW', '.TWO'];
  for (const sfx of sfxs) {
    for (const host of YHOST === 'query1' ? ['query1', 'query2'] : ['query2', 'query1']) {
      let r;
      try { r = await fetchT('https://' + host + '.finance.yahoo.com/v8/finance/chart/' + code + sfx + '?range=' + range + '&interval=' + interval + '&includePrePost=false',
        { headers: { 'User-Agent': UA, Accept: 'application/json' } }, 2500); } catch (e) { continue; }
      if (r.status === 404) break;            // 這個市場沒有這檔 → 換市場
      if (!r.ok) continue;                    // 被擋 → 換另一台
      YHOST = host;
      const j = await r.json();
      const res = j && j.chart && j.chart.result && j.chart.result[0];
      if (res && res.timestamp && res.timestamp.length) {
        SFX.set(code, sfx);
        if (SFX.size > 500) SFX.delete(SFX.keys().next().value);
        return res;
      }
      break;
    }
  }
  return null;
}

// 健康檢查：每個資料源各打一次，回報有沒有拿到資料、花幾毫秒
async function diagAll() {
  const probe = async (name, fn) => { const t0 = Date.now(); try { const v = await fn(); return [name, { ok: !!v && !/^[45]\d\d /.test(String(v)), ms: Date.now() - t0, sample: v }]; } catch (e) { return [name, { ok: false, ms: Date.now() - t0, err: String(e && e.message || e) }]; } };
  const raw = async (u, opt) => { const r = await fetch(u, opt); return r.status + ' ' + (await r.text()).slice(0, 80); };
  const rows = await Promise.all([
    probe('Yahoo奇摩 報價', async () => { const x = await ytwFetch(['2330'], true); return x.q['2330'] ? x.q['2330'].price + ' / 加權 ' + (x.idx && x.idx.twse && x.idx.twse.p) : null; }),
    probe('證交所 五檔', async () => { const x = await misFetch(['2330'], true); return x.q['2330'] ? x.q['2330'].price + ' / 買一 ' + (x.q['2330'].book.bid[0] || []).join('x') : null; }),
    probe('Yahoo Finance query1', () => raw('https://query1.finance.yahoo.com/v8/finance/chart/2330.TW?range=5d&interval=1d', { headers: { 'User-Agent': UA } })),
    probe('Yahoo Finance query2', () => raw('https://query2.finance.yahoo.com/v8/finance/chart/2330.TW?range=5d&interval=1d', { headers: { 'User-Agent': UA } })),
    probe('K 線（實際用的）', async () => { const r = await yChart('2330', '1mo', '1d'); return r ? r.timestamp.length + ' 根' : null; }),
    probe('分時（實際用的）', async () => { const r = await intrFetch('2330'); return r ? r.t.length + ' 筆' : null; }),
    probe('期交所 台指期', async () => { const f = await futFetch(); return f ? f.name + ' ' + f.p + (f.night ? '（夜盤）' : '') : null; }),
  ]);
  return { at: twNow().toISOString().slice(0, 19).replace('T', ' '), results: Object.fromEntries(rows) };
}
async function intrFetch(code) {
  const res = await yChart(code, '1d', '1m');
  if (!res) return null;
  const qd = res.indicators.quote[0], t = [], p = [], v = [];
  res.timestamp.forEach((ts, i) => { const c = qd.close[i]; if (c == null) return; t.push(ts); p.push(r2(c)); v.push(Math.round((qd.volume[i] || 0) / 1000)); });
  const m = res.meta || {};
  return { t, p, v, prev: num(m.chartPreviousClose) || num(m.previousClose) || null };
}
async function kline(url) {
  const code = (url.searchParams.get('c') || '').trim().toUpperCase();
  if (!CODE_RE.test(code)) throw new Error('代號不對');
  return memo('k|' + code, 600000, async () => {   // 日 K 十分鐘抓一次就好（今天那根由即時報價補）
    const res = await yChart(code, '7y', '1d');
    if (!res) throw new Error('抓不到 K 線');
    const qd = res.indicators.quote[0], k = { t: [], o: [], h: [], l: [], c: [], v: [] };
    res.timestamp.forEach((ts, i) => {
      if (qd.close[i] == null || qd.open[i] == null) return;
      const d = new Date((ts + 8 * 3600) * 1000).toISOString().slice(0, 10);
      if (k.t.length && k.t[k.t.length - 1] === d) return;
      k.t.push(d); k.o.push(r2(qd.open[i])); k.h.push(r2(qd.high[i])); k.l.push(r2(qd.low[i])); k.c.push(r2(qd.close[i])); k.v.push(Math.round((qd.volume[i] || 0) / 1000));
    });
    if (!k.t.length) throw new Error('K 線是空的');
    return { k, name: '', src: 'cf' };
  });
}

// 台指期近月（期交所行情網，日盤 08:45～13:45、夜盤 15:00～05:00）
async function futFetch() {
  const t = twNow(), hm = t.getUTCHours() * 100 + t.getUTCMinutes();
  const night = hm >= 1500 || hm < 500;
  const r = await fetchT('https://mis.taifex.com.tw/futures/api/getQuoteList', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0', Referer: 'https://mis.taifex.com.tw/futures/', Origin: 'https://mis.taifex.com.tw' },
    body: JSON.stringify({ MarketType: night ? '1' : '0', SymbolType: 'F', KindID: '1', CID: 'TXF', ExpireMonth: '', RowSize: '全部', PageNo: '', SortColumn: '', AscDesc: 'A' }),
  }, 600);
  if (!r.ok) return null;
  const j = await r.json();
  const list = (j && j.RtData && j.RtData.QuoteList) || [];
  let best = null;
  list.forEach(x => {
    const id = String(x.SymbolID || '');
    if (!/^TXF/.test(id) || /-[SP]$/.test(id) || /現貨/.test(String(x.DispCName || ''))) return;   // 只要台指期，不要現貨列（日盤 TXF-S、夜盤 TXF-P）
    const p = num(x.CLastPrice), ref = num(x.CRefPrice), vol = num(x.CTotalVolume) || 0;
    if (!(p > 0) || !(ref > 0)) return;
    if (!best || vol > best.vol) best = { p, ref, vol, t: String(x.CTime || ''), name: String(x.DispCName || '') };
  });
  if (!best) return null;
  const tt = best.t.length === 6 ? best.t.slice(0, 2) + ':' + best.t.slice(2, 4) + ':' + best.t.slice(4) : best.t;
  return { p: best.p, y: best.ref, chg: r2(best.p - best.ref), pct: r2((best.p / best.ref - 1) * 100), t: tt, v: best.vol, name: best.name, night };
}

function twNow() { return new Date(Date.now() + 8 * 3600e3); }
function marketOpen() { const t = twNow(), wd = t.getUTCDay(), hm = t.getUTCHours() * 100 + t.getUTCMinutes(); return wd >= 1 && wd <= 5 && hm >= 830 && hm <= 1335; }
const r2 = v => Math.round(v * 100) / 100;
function num(x) { if (x && typeof x === 'object') x = x.raw !== undefined ? x.raw : x.value; const n = parseFloat(String(x ?? '').replace(/,/g, '')); return isFinite(n) ? n : null; }
function fmtT(tm) {
  if (!tm) return ['', ''];
  const d = typeof tm === 'number' ? new Date(tm > 1e12 ? tm : tm * 1000) : new Date(tm);
  if (isNaN(d)) return ['', ''];
  const t = new Date(d.getTime() + 8 * 3600e3).toISOString();
  return [t.slice(0, 10).replace(/-/g, ''), t.slice(11, 19)];
}
function ytwParse(x) {
  const price = num(x.price !== undefined ? x.price : x.regularMarketPrice);
  if (!(price > 0)) return null;
  const prev = num(x.regularMarketPreviousClose !== undefined ? x.regularMarketPreviousClose : x.previousClose);
  const [d, t] = fmtT(x.regularMarketTime || x.lastUpdated || x.time);
  const vol = num(x.volume !== undefined ? x.volume : x.regularMarketVolume);
  const sym = String(x.symbol || x.systexId || '');
  return { price, prev: prev > 0 ? prev : null, o: num(x.regularMarketOpen), h: num(x.regularMarketDayHigh), l: num(x.regularMarketDayLow),
    v: vol ? Math.round(vol / 1000) : 0, name: String(x.symbolName || x.name || ''), ex: /\.TWO$/.test(sym) ? 'otc' : 'tse', d, t, src: 'Yahoo奇摩',
    up: num(x.limitUpPrice), down: num(x.limitDownPrice), traded: true, book: null, sym };
}
async function ytwFetch(codes, withIdx) {
  const syms = [];
  codes.forEach(c => syms.push(c + '.TW', c + '.TWO'));
  if (withIdx) syms.push('^TWII', '^TWOII');
  const out = { q: {}, idx: null };
  const chunks = [];
  for (let i = 0; i < syms.length; i += 60) chunks.push(syms.slice(i, i + 60));
  const res = await Promise.all(chunks.map(ch => fetchT('https://tw.stock.yahoo.com/_td-stock/api/resource/StockServices.stockList;autoRefresh=' + Date.now() + ';fields=avgPrice%2Corderbook;symbols=' + encodeURIComponent(ch.join(',')),
    { headers: { 'User-Agent': UA, Referer: 'https://tw.stock.yahoo.com/' } }, 1800).then(r => r.ok ? r.json() : []).catch(() => [])));
  res.forEach(j => {
    const list = Array.isArray(j) ? j : (j.list || j.data || j.items || []);
    list.forEach(x => {
      const q = ytwParse(x); if (!q) return;
      if (/^\^TWO?II$/.test(q.sym)) { (out.idx = out.idx || {})[q.sym === '^TWOII' ? 'otc' : 'twse'] = { p: q.price, y: q.prev, chg: q.prev ? r2(q.price - q.prev) : null, pct: q.prev ? r2((q.price / q.prev - 1) * 100) : null, t: q.t, v: null }; return; }
      const c = q.sym.split('.')[0]; delete q.sym;
      if (c && !out.q[c]) out.q[c] = q;
    });
  });
  return out;
}
async function misFetch(codes, withIdx) {
  const chans = codes.map(c => 'tse_' + c + '.tw|otc_' + c + '.tw');
  if (withIdx) chans.unshift('tse_t00.tw|otc_o00.tw');
  const out = { q: {}, idx: null };
  if (!chans.length) return out;
  const r = await fetchT('https://mis.twse.com.tw/stock/api/getStockInfo.jsp?json=1&delay=0&_=' + Date.now() + '&ex_ch=' + encodeURIComponent(chans.slice(0, 30).join('|')),
    { headers: { 'User-Agent': 'Mozilla/5.0', Referer: 'https://mis.twse.com.tw/stock/index.jsp' } }, 1800);
  if (!r.ok) return out;
  const j = await r.json();
  (j.msgArray || []).forEach(m => {
    const z = parseFloat(m.z), y = parseFloat(m.y);
    if (m.c === 't00' || m.c === 'o00') { const p = z > 0 ? z : y; if (p > 0) (out.idx = out.idx || {})[m.c === 't00' ? 'twse' : 'otc'] = { p, y, chg: r2(p - y), pct: y ? r2((p / y - 1) * 100) : null, t: String(m.t || ''), v: m.v ? Math.round(parseFloat(m.v) / 100) : null }; return; }
    const nums = s => String(s || '').split('_').filter(String).map(Number);
    const bidP = nums(m.b), askP = nums(m.a), bidV = nums(m.g), askV = nums(m.f);
    const price = z > 0 ? z : (bidP[0] > 0 ? bidP[0] : (askP[0] > 0 ? askP[0] : y));
    if (!(price > 0) || out.q[m.c]) return;
    out.q[m.c] = { price, prev: y > 0 ? y : null, o: parseFloat(m.o) || null, h: parseFloat(m.h) || null, l: parseFloat(m.l) || null, v: parseFloat(m.v) || 0,
      name: String(m.n || ''), ex: m.ex, d: String(m.d || ''), t: String(m.t || ''), src: '證交所', up: parseFloat(m.u) || null, down: parseFloat(m.w) || null, traded: z > 0,
      book: { bid: bidP.map((p, i) => [p, bidV[i] || 0]).slice(0, 5), ask: askP.map((p, i) => [p, askV[i] || 0]).slice(0, 5) } };
  });
  return out;
}
