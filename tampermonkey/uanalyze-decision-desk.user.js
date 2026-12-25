// ==UserScript==
// @name         優分析決策台
// @namespace    uanalyze-decision-desk
// @version      2.6.0
// @description  打開就知道今天要做什麼：該不該賣、法人的錢往哪個產業、點進產業看個股估值、買多少
// @match        https://pro.uanalyze.com.tw/lab/dashboard/*
// @run-at       document-start
// @grant        none
// @noframes
// @updateURL    https://raw.githubusercontent.com/k6107055/stock-screener/main/tampermonkey/uanalyze-decision-desk.user.js
// @downloadURL  https://raw.githubusercontent.com/k6107055/stock-screener/main/tampermonkey/uanalyze-decision-desk.user.js
// ==/UserScript==
/* 說明（2.6）
 * 同產業誰先漲：點進產業先看疊圖和一句話，再看每一檔的起漲先後、這波漲幅、離高點和估值。走勢由 GitHub 每天先算好（chips/desk_flow.js 執行本檔的 buildWaves，輸出 desk_wave.json），不多抓優分析；抓不到時只少了走勢，估值照常。
 * 一波：成分股平均從低點漲 25% 起算，從高點回 15% 結束。起漲：自己的低點之後，第一次收盤高 15% 的那天。龍頭：起漲前成交金額最大的那檔。
 * 估值趨勢圖：單檔判斷裡點開才畫。預估用 extra() 本來就抓的那一份，每日股價用 GitHub 的 s/代號.json，不多抓優分析；每一天只用當天以前已發布的預估。
 * 加速：48 個產業的結果由 GitHub 每天收盤後先算好（chips/desk_flow.js 直接執行本檔的 buildFlow，算法只有這一份），這裡只抓 desk.json；抓不到或版本不合才自己算。
 * 個股資料暫存在瀏覽器（IndexedDB），短時間內重新整理不重抓；打分數一次抓 1 檔，全部請求最多同時 3 個；被拒絕或連續 3 次連不上，就全部停 10 分鐘。
 * 順風產業：外層只列產業（名稱、理由、檔數），點進產業才列個股估值；其他分頁的次要內容用 fold() 收合，預設關閉。
 * 個股估值只有一份計算（valView），產業頁和單檔判斷共用；單檔判斷可查名單外的股票，例如 7714 創泓科技。
 * 估值全在瀏覽器算：預估來自優分析的每日法人平均 EPS（最近一次更新往前 7 天內取平均，超過 180 天標舊），收盤價來自證交所與櫃買每日檔。
 * 隱含成長：兩段式反推，第 1～5 年 g、第 6～10 年 5%、永續 2%、折現率 10%。驗算：股價 688、EPS 12.5 → 37.8%。
 * 家數：只在使用者自己開過「法人預估」頁後才補得上，不碰登入資訊。估值不計入分數。
 */
(function () {
  'use strict';
  if (window.__udx) return;
  const LAB = 'lynch-tengrower';
  const API = 'https://cronjob.uanalyze.com.tw/data_fetch/api/';
  const RAW = 'https://raw.githubusercontent.com/k6107055/stock-screener/chips-data/';
  const S = { code: null, siteCode: null, open: false, tab: 'today', info: {}, guide: {}, data: {}, token: 0, scan: null, theme: null, fold: {}, sort: { k: 'st', up: true }, vfail: {} };
  window.__udx = S;

  /* ---------- 儲存（只存在這台電腦的這個瀏覽器） ---------- */
  const KEY = 'udx_v1';
  let st = {};
  try { st = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch (e) { st = {}; }
  st = Object.assign({ hold: {}, extra: [], pos: {}, capital: '', risk: 1, auto: true, log: {}, last: {}, scan: null, flow: null, fund: null, guideDone: false, why: false, val: {} }, st);
  // 各家預估的家數另外存一格，同時開兩個分頁時才不會互相蓋掉
  const firmDB = v => { try { if (v) localStorage.setItem('udx_firm', JSON.stringify(v)); else return JSON.parse(localStorage.getItem('udx_firm') || '{}'); } catch (e) { /* 空間不足時略過 */ } return v || {}; };
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(st)); } catch (e) { /* 空間不足時略過 */ } };

  /* ---------- 被動讀取頁面自己載入的資料（不碰登入資訊） ---------- */
  const seen = (url, body) => {
    let m;
    try {
      if ((m = /\/WebStockInfo\/(\w+)(?:\?country=(\w+))?/.exec(url))) {
        const d = JSON.parse(body).data; if (!d || !d.data) return;
        const v = k => (d.data[k] || {}).Data;
        S.info[m[1]] = { name: d.stock_name, country: d.country, chg: v('ua80021_cp'), price: v('ua80010_cp'), date: v('ua80208_cp'), fin: v('ua80301_cp'), rev: v('ua80302_cp'), call: v('ua80303_cp'), tags: v('ua80307_cp') || [] };
        if (S.code === m[1]) { paintPill(); if (S.tab === 'judge') paint(); }
      } else if ((m = /\/api\/guides\/(\w+)/.exec(url))) {
        const d = JSON.parse(body).data; if (d && d.stages) { S.guide[m[1]] = d; if (S.code === m[1]) paintGuide(); }
      } else if (/\/EPSFilterTable/.test(url)) {
        // 開「法人預估」頁時順手記下每筆是哪一家，估值表才標得出家數
        const d = (JSON.parse(body).data || {}).data || {}, FM = firmDB(); let ch = 0;
        Object.values(d).forEach(a => Array.isArray(a) && a.forEach(r => { const c = r.stock_code, z = String(r.date || ''), b = r.TypeOfInvestmentBank; if (!c || !b || !/^\d{8}$/.test(z)) return; const f = FM[c] = FM[c] || {}; (f[z] = f[z] || {})[b] = [3, 4, 5, 6, 7].map(k => num(String(r['uae1019' + k + '_cp'] || '').split(',')[0])); ch = 1; }));
        if (ch) { const old = dayNo(String(today())) - 200; Object.keys(FM).forEach(c => { Object.keys(FM[c]).forEach(z => { if (dayNo(z) < old) delete FM[c][z]; }); if (!Object.keys(FM[c]).length) delete FM[c]; }); firmDB(FM); }
      }
    } catch (e) { /* 格式不同就略過 */ }
  };
  const WATCH = /WebStockInfo\/|\/api\/guides\/|\/EPSFilterTable/;
  const xo = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (m, u) {
    const url = String(u);
    if (WATCH.test(url)) this.addEventListener('load', () => {
      if (this.status === 200) seen(url, typeof this.response === 'string' ? this.response : JSON.stringify(this.response));
    });
    return xo.apply(this, arguments);
  };
  const fo = window.fetch;
  window.fetch = function (a) {
    const p = fo.apply(this, arguments);
    const url = String((a && a.url) || a);
    if (WATCH.test(url)) p.then(r => { if (r.ok) r.clone().text().then(b => seen(url, b)).catch(() => {}); }).catch(() => {});
    return p;
  };

  /* ---------- 小工具 ---------- */
  const num = v => (v === '' || v == null || isNaN(+v)) ? null : +v;
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const f1 = (v, d = 1) => v == null ? '—' : v.toFixed(d);
  const pct = (v, d = 0) => v == null ? '—' : (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v * 100).toFixed(d) + '%';
  const price = v => v == null ? '—' : v.toLocaleString('zh-TW', { maximumFractionDigits: v < 100 ? 2 : 1 });
  const money = v => Math.round(v).toLocaleString('zh-TW');
  const avg = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : null;
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const today = () => { const d = new Date(); return d.getFullYear() * 1e4 + (d.getMonth() + 1) * 100 + d.getDate(); };
  const ym = i => String(Math.floor(i / 12)) + String(i % 12 + 1).padStart(2, '0');
  const idx = s => (+s.slice(0, 4)) * 12 + (+s.slice(4, 6)) - 1;
  const dayNo = s => Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8)) / 864e5;
  const cls = v => v == null ? '' : v > 0 ? 'up' : v < 0 ? 'dn' : '';

  /* ---------- 判斷引擎（定義與回測完全相同） ---------- */
  const qKey = (y, q, b) => { const k = y * 4 + q - 1 - (b || 0); return Math.floor(k / 4) + 'Q' + (k % 4 + 1); };
  // 月底當下「已公布」的最新一季（法定期限），避免偷看未來
  const qAt = i => { const y = Math.floor(i / 12), m = i % 12 + 1; if (m >= 5 && m <= 7) return [y, 1]; if (m >= 8 && m <= 10) return [y, 2]; if (m >= 11) return [y, 3]; if (m <= 2) return [y - 1, 3]; return [y - 1, 4]; };
  function feat(d, i, live) {
    const P = k => num(d.px[ym(k)]); const p = P(i); if (!p) return null;
    const f = { p };
    const last = n => { const a = []; for (let k = 0; k < n; k++) { const v = P(i - k); if (v) a.push(v); } return a; };
    const a10 = last(10), a13 = last(13);
    if (a10.length === 10) { f.maV = avg(a10); f.ma10 = p > f.maV; f.maNeed = avg(a10.slice(1)); }
    if (a13.length >= 12) { f.hiV = Math.max(...a13); f.hi = p / f.hiV; f.near = f.hi >= 0.85; f.newhi = f.hi >= 0.98; }
    const r = k => num(d.rev[ym(k)]);
    let l = i - 1; if (live && r(l) == null) l = i - 2;
    f.revM = ym(l);
    const sum = (s, n) => { let t = 0; for (let k = 0; k < n; k++) { const v = r(s - k); if (v == null) return null; t += v; } return t; };
    const s3 = sum(l, 3), s3y = sum(l - 12, 3), s12 = sum(l, 12), s12y = sum(l - 12, 12);
    if (s3 != null && s3y > 0) f.y3 = s3 / s3y - 1;
    if (s12 != null && s12y > 0) f.y12 = s12 / s12y - 1;
    if (f.y3 != null && f.y12 != null) f.acc = f.y3 - f.y12;
    let mx = 0, ok = 1; for (let k = 0; k < 24; k++) { const v = r(l - k); if (v == null) { ok = 0; break; } if (k) mx = Math.max(mx, v); }
    if (ok) f.revhi = r(l) > mx;
    let [y, q] = qAt(i);
    if (live) { const ks = Object.keys(d.gm).filter(k => num(d.gm[k]) != null).sort(); const z = ks[ks.length - 1]; if (z) { y = +z.slice(0, 4); q = +z.slice(5); } }
    f.q = qKey(y, q);
    const g = (o, b) => num(o[qKey(y, q, b)]);
    f.gmV = g(d.gm, 0); f.gmY = g(d.gm, 4); if (f.gmV != null && f.gmY != null) f.gm = f.gmV - f.gmY;
    f.opV = g(d.opm, 0); f.opY = g(d.opm, 4); if (f.opV != null && f.opY != null) f.opm = f.opV - f.opY;
    f.invV = g(d.inv, 0); f.invY = g(d.inv, 4); if (f.invV != null && f.invY > 0) f.inv = f.invV / f.invY - 1;
    const pe = num(d.pe[ym(i)]); if (pe > 0) { f.peV = pe; const h = []; for (let k = 1; k <= 60; k++) { const z = num(d.pe[ym(i - k)]); if (z > 0) h.push(z); } if (h.length >= 36) f.pe = h.filter(z => z < pe).length / h.length; }
    const need = ['acc', 'y3', 'gm', 'opm', 'inv'].every(k => f[k] != null) && f.ma10 != null && f.near != null;
    f.parts = [f.acc > 0, f.y3 > 0.2 || f.revhi === true, f.gm > 0, f.opm > 0, f.inv < 0, f.ma10 === true, f.near === true, f.newhi === true];
    f.s = need ? f.parts.filter(Boolean).length : null;
    return f;
  }
  const BUY = 7, SELL = 4;
  function history(d, n) {
    const end = lastPx(d), out = []; let on = false;
    for (let i = idx('201101'); i <= end; i++) {
      const f = feat(d, i); const s = f ? f.s : null;
      const was = on; if (s != null) on = on ? s > SELL : s >= BUY;
      out.push({ i, p: num(d.px[ym(i)]), s, on, ev: on !== was ? (on ? 'buy' : 'sell') : null });
    }
    const trades = []; let t = null;
    out.forEach(o => { if (o.ev === 'buy') t = { a: o }; else if (o.ev === 'sell' && t) { t.b = o; trades.push(t); t = null; } });
    const open = t; if (t) trades.push({ a: t.a, b: out[out.length - 1], open: true });
    return { rows: out.slice(-n), trades, open };
  }
  const lastPx = d => { const k = Object.keys(d.px).filter(k => num(d.px[k])).sort(); return k.length ? idx(k[k.length - 1]) : null; };
  // 法人 EPS 修正：近 45 天平均 對比 60～150 天前平均
  function revise(F) {
    const now = new Date(), y = now.getFullYear(), e = Date.UTC(y, now.getMonth(), now.getDate()) / 864e5, out = [];
    [y, y + 1].forEach(fy => {
      const D = F[fy]; if (!D) return; const A = [], Z = [];
      for (const k in D) { const g = e - dayNo(k), v = num(D[k]); if (v == null) continue; if (g >= 0 && g <= 45) A.push(v); else if (g > 60 && g <= 150) Z.push(v); }
      if (A.length) out.push({ fy, now: avg(A), old: Z.length ? avg(Z) : null, chg: Z.length && avg(Z) > 0.3 ? avg(A) / avg(Z) - 1 : null });
    });
    const c = out.map(o => o.chg).filter(v => v != null);
    return { list: out, chg: c.length ? avg(c) : null };
  }

  /* 樣本外回測（第二批 169 檔、2011～2026/11、月底換股、每邊成本 0.3%） */
  const BT = {
    ex: [-1.9, -1.7, -1.2, 0.3, 0.3, 1.9, 0.8, 2.5, 1.9], av: [0.8, 0.8, 0.9, 2.7, 2.7, 4.7, 3.5, 5.3, 4.8],
    up: [44, 45, 44, 47, 47, 48, 49, 51, 47], dn: [9, 9, 8, 8, 8, 8, 9, 10, 13], n: [2309, 3160, 3834, 3869, 3579, 2979, 2247, 1446, 575],
    yr: [11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26],
    st: [-20, 18, 31, 14, -17, 36, 32, -12, 10, 44, 37, 15, 44, 27, -10, 13], ba: [-26, 10, 19, 12, -13, 17, 20, -10, 9, 28, 25, 0, 28, 8, 2, -1],
  };

  /* ---------- 產業資金（資料：證交所、櫃買中心每日公布，由自己的 GitHub 每天整理） ---------- */
  const THEMES = `先進封裝設備:3131 6187 3583 6640 8027 7734 7769 6438 7751 3455 3563 6207 8064 2467 5443 3680 8028 1560 6664 2493 2360 4768 7822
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
半導體材料:4749 4772 1711 1717 1727 4722 7795`;
  const TH = {}; const T_OF = {};
  THEMES.split('\n').forEach(l => { const [t, s] = l.split(':'); TH[t] = s.split(' '); TH[t].forEach(c => { T_OF[c] = t; }); });
  const ST = { in: ['持續流入', 'up'], turn: ['剛轉進', 'br'], fade: ['退潮', 'mut'], flat: ['觀望', 'mut'], out: ['持續流出', 'dn'] };
  const stateOf = (a5, a20) => a5 > 1 && a20 > 1 ? 'in' : a5 > 1 ? 'turn' : a20 > 1 ? 'fade' : a5 < 0 && a20 < 0 ? 'out' : 'flat';
  async function loadFlow() {
    if (S.flow) return S.flow; if (S.flowP) return S.flowP;
    return (S.flowP = (async () => {
      const J = async p => { const r = await fo.call(window, RAW + p); if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); };
      const D = await J('desk.json').catch(() => null);
      if (D && D.k === flowKey() && D.flow && D.flow.v === 4) { delete st.rs; return (S.flow = D.flow); }
      const rank = await J('rank.json');
      if (st.flow && st.flow.v === 4 && st.flow.d === rank.d) return (S.flow = st.flow);
      return (S.flow = await buildFlow(J, rank));
    })().then(f => { if (st.flow !== f) { st.flow = f; save(); } return f; }).catch(e => { S.flowErr = e.message; S.flowP = null; throw e; }));
  }
  // 產業名單改過，先算好的檔案就不能用
  const flowKey = () => { let h = 7; for (let i = 0; i < THEMES.length; i++) h = (h * 31 + THEMES.charCodeAt(i)) | 0; return '4:' + h; };
  // 從每日原始資料算出 48 個產業。GitHub 每天執行的也是這一段
  async function buildFlow(J, rank) {
    // 近半年強弱需要 120 天；算過的日子存起來，之後每天只補新的一天
    const dates = (await J('s/2330.json')).d.slice(-125), old = st.rs && st.rs.k === THEMES.length ? st.rs.r : {}, keep = {}, days = [], last25 = new Set(dates.slice(-25)), todo = dates.filter(d => !old[d] || last25.has(d));
    dates.forEach(d => { if (old[d]) keep[d] = old[d]; });
    for (let i = 0; i < todo.length; i += 6) (await Promise.all(todo.slice(i, i + 6).map(d => J('db/' + d.replace(/-/g, '') + '.json')))).forEach((j, k) => { const d = todo[i + k]; keep[d] = dayRet(j); if (last25.has(d)) days.push(j); });
    st.rs = { k: THEMES.length, r: keep };
    return calcFlow(rank, days, dates.map(d => keep[d]));
  }
  Object.assign(S, { buildFlow, flowKey, buildWaves });
  // 同產業誰先漲。GitHub 每天執行 buildWaves，瀏覽器只抓結果
  async function buildWaves(J) {
    const dates = (await J('s/2330.json')).d.slice(-150), js = [];
    for (let i = 0; i < dates.length; i += 6) js.push(...await Promise.all(dates.slice(i, i + 6).map(d => J('db/' + d.replace(/-/g, '') + '.json').then(j => [d.replace(/-/g, ''), j], () => null))));
    return calcWaves(js.filter(Boolean));
  }
  function calcWaves(days) {
    const n = days.length, w = {}, rd = v => Math.round(v * 1000) / 1000;
    Object.keys(TH).forEach(t => {
      const Q = TH[t].map(c => {
        const p = [], r = [], v = []; let q = null;
        days.forEach(([, j]) => { const x = j.r[c], ok = x && x[5] && x[6] != null && x[5] - x[6] > 0, g = ok ? Math.max(-0.11, Math.min(0.11, x[6] / (x[5] - x[6]))) : null; if (ok) q = q == null ? 1 : q * (1 + g); p.push(q); r.push(g); v.push(ok && x[7] ? x[5] * x[7] / 1e5 : 0); });
        return { c, p, r, v };
      }).filter(o => o.p[n - 1] != null);
      if (!Q.length) return;
      let q = 1; const ix = days.map((_, i) => { const a = Q.map(o => o.r[i]).filter(x => x != null); q *= 1 + (a.length ? avg(a) : 0); return q; });
      let lo = 0, up = false, pk = 0, W = null;
      for (let i = 1; i < n; i++) {
        if (!up) { if (ix[i] < ix[lo]) lo = i; else if (ix[i] >= ix[lo] * 1.25) { up = true; pk = i; W = { i: lo, k: i }; } }
        else if (ix[i] > ix[pk]) { pk = i; W.k = i; } else if (ix[i] <= ix[pk] * 0.85) { up = false; W.done = 1; lo = i; }
      }
      if (!W) { let a = Math.max(0, n - 120); for (let i = a; i < n; i++) if (ix[i] < ix[a]) a = i; let k = a; for (let i = a; i < n; i++) if (ix[i] > ix[k]) k = i; W = { i: a, k, small: 1 }; }
      const x0 = Math.max(0, W.i - 15), a = Math.max(0, W.i - 10), b = W.done ? W.k : n - 1, v0 = o => { const z = W.i >= 10 ? o.v.slice(Math.max(0, W.i - 60), W.i + 1) : o.v.slice(0, 10); return avg(z); };
      const m = Q.map(o => {
        let l = -1, st = null; for (let i = a; i <= b; i++) if (o.p[i] != null && (l < 0 || o.p[i] < o.p[l])) l = i;
        if (l < 0) return [o.c, null, null, null, null, []];
        for (let i = l; i <= b; i++) if (o.p[i] / o.p[l] >= 1.15) { st = i; break; }
        let h = l; for (let i = l; i < n; i++) if (o.p[i] > o.p[h]) h = i;
        const z = o.p.slice(x0), f = z.find(x => x != null);
        return [o.c, st == null ? null : st - x0, h - x0, rd(o.p[h] / o.p[l] - 1), rd(o.p[n - 1] / o.p[h] - 1), z.map(x => x == null ? null : Math.round(x / f * 1000))];
      });
      const L = Q.reduce((x, o) => v0(o) > v0(x) ? o : x);
      w[t] = { x: x0, i: W.i - x0, k: W.k - x0, done: W.done || 0, small: W.small || 0, g: rd(ix[W.k] / ix[W.i] - 1), off: rd(ix[n - 1] / ix[W.k] - 1), L: L.c, m };
    });
    return { v: 1, d: days.map(x => x[0]), w };
  }
  function loadWave() {
    if (S.wave || S.waveP) return; S.waveP = fo.call(window, RAW + 'desk_wave.json').then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); }).then(j => { if (j.k !== flowKey() || !j.wave || j.wave.v !== 1) throw new Error('版本不合'); S.wave = j.wave; }).catch(() => { S.wave = { w: {} }; }).then(() => { if (S.open && S.tab === 'flow' && S.theme) paintFlow(); });
  }
  // 某一天各產業成分股的平均漲跌（萬分之一），跟回測同樣的算法
  function dayRet(j) {
    return Object.keys(TH).map(t => { const a = []; TH[t].forEach(c => { const x = j.r[c]; if (x && x[5] && x[6] != null && x[5] - x[6] > 0) a.push(Math.max(-0.11, Math.min(0.11, x[6] / (x[5] - x[6])))); }); return a.length ? Math.round(avg(a) * 1e4) : null; });
  }
  function calcFlow(rank, days, rs) {
    const n = days.length, K = {}; rank.cols.forEach((c, i) => { K[c] = i; });
    const R = {}; rank.rows.forEach(r => { R[r[0]] = r; });
    // 每檔每天：成交金額、外資＋投信買賣超金額（億元）
    const cell = days.map(d => { const o = {}; for (const c in d.r) { const r = d.r[c]; if (/^[1-9]\d{3}$/.test(c) && r[5] && r[7]) o[c] = [r[5] * r[7] / 1e5, ((r[0] || 0) + (r[1] || 0)) * r[5] / 1e5]; } return o; });
    const total = cell.map(o => Object.values(o).reduce((a, x) => a + x[0], 0));
    const sum = (codes, a, b, k) => { let t = 0; for (let i = Math.max(0, a); i < b; i++) codes.forEach(c => { const x = cell[i][c]; if (x) t += x[k]; }); return t; };
    const pc = (codes, a, b) => { const v = sum(codes, a, b, 0); return v > 0 ? sum(codes, a, b, 1) / v * 100 : 0; };
    const liq = rank.rows.filter(r => /^[1-9]\d{3}$/.test(r[0]) && r[K.close] * r[K.vol] / 1e5 > 0.2), m20 = avg(liq.map(r => r[K.ret20]).filter(v => v != null)), m5 = avg(liq.map(r => r[K.ret5]).filter(v => v != null));
    const themes = Object.keys(TH).map(t => {
      const L = TH[t].filter(c => R[c]), a5 = pc(L, n - 5, n), a20 = pc(L, n - 20, n), p5 = pc(L, n - 10, n - 5), p20 = pc(L, n - 25, n - 5);
      let cum = 0; const line = []; for (let i = n - 20; i < n; i++) { cum += sum(L, i, i + 1, 1); line.push(+cum.toFixed(1)); }
      const s5 = avg([1, 2, 3, 4, 5].map(k => sum(L, n - k, n - k + 1, 0) / total[n - k])), s20 = avg(Array.from({ length: 20 }, (_, k) => sum(L, n - 1 - k, n - k, 0) / total[n - 1 - k]));
      const top = Math.max(...L.map(c => sum([c], n - 20, n, 0))) / (sum(L, n - 20, n, 0) || 1);
      return { t, s: stateOf(a5, a20), ps: stateOf(p5, p20), a5: +a5.toFixed(1), a20: +a20.toFixed(1), n5: +sum(L, n - 5, n, 1).toFixed(1), n20: +sum(L, n - 20, n, 1).toFixed(1), v: +(sum(L, n - 5, n, 0) / 5).toFixed(1), sh: +(s5 * 100).toFixed(1), shc: +((s5 / s20 - 1) * 100).toFixed(0), r5: +(avg(L.map(c => R[c][K.ret5]).filter(v => v != null)) - m5).toFixed(1), r20: +(avg(L.map(c => R[c][K.ret20]).filter(v => v != null)) - m20).toFixed(1), br: Math.round(L.filter(c => R[c][K.close] > R[c][K.ma20]).length / L.length * 100), line, top: +top.toFixed(2) };
    });
    // 近半年（120 天）強弱：每天比全部產業平均多賺多少，累加後排名；順風還要求產業自己也是漲的
    themes.forEach(x => { x.big = sum(TH[x.t], n - 20, n, 0) / 20 > 1; });
    const power = (rows, key) => {
      const z = themes.map((x, i) => { let t = 0, a = 0; rows.forEach(d => { const m = avg(d.filter(v => v != null)); if (d[i] != null) { t += d[i] - m; a += d[i]; } }); return { x, t, a }; });
      const ord = z.filter(o => o.x.big).sort((a, b) => a.t - b.t); ord.forEach((o, i) => { o.rk = (i + 1) / ord.length; o.no = ord.length - i; });
      return z.map(o => ({ rs: Math.round(o.t / 100), ab: Math.round(o.a / 100), rk: o.rk, no: o.no, of: ord.length, w: !o.x.big ? 'side' : o.x[key] === 'out' || o.rk <= 0.3 ? 'head' : o.rk > 0.7 && o.a > 0 ? 'tail' : 'side' }));
    };
    const cur = power(rs.slice(-120), 's'), prev = rs.length >= 125 ? power(rs.slice(-125, -5), 'ps') : null;
    themes.forEach((x, i) => { Object.assign(x, cur[i]); x.pw = prev ? prev[i].w : null; });
    const bigT = themes.filter(x => x.big), env = Math.round(bigT.filter(x => x.ab > 0).length / bigT.length * 100);
    const stk = {}; rank.rows.forEach(r => { const c = r[0]; if (!/^[1-9]\d{3}$/.test(c)) return; const v = sum([c], n - 20, n, 0) / 20; if (v < 0.2 && !T_OF[c]) return; stk[c] = [r[K.close], r[K.chgPct], r[K.ret5], r[K.ret20], r[K.close] > r[K.ma20] ? 1 : 0, +pc([c], n - 5, n).toFixed(1), +pc([c], n - 20, n).toFixed(1), +v.toFixed(1), r[K.name]]; });
    const up = liq.filter(r => r[K.close] > r[K.ma20]).length / liq.length, all = Object.keys(R).filter(c => /^[1-9]\d{3}$/.test(c));
    return { v: 4, env, d: rank.d, themes, stk, m20: +m20.toFixed(1), up: Math.round(up * 100), n20: Math.round(sum(all, n - 20, n, 1)), n5: Math.round(sum(all, n - 5, n, 1)) };
  }
  const themeOf = c => { const t = T_OF[c]; return t && S.flow ? S.flow.themes.find(x => x.t === t) : null; };
  // 順風：近半年強弱排前 30%、自己也在漲、法人沒有持續賣。逆風：法人持續賣，或排後 30%
  const wind = c => { const t = themeOf(c); return t ? t.w : null; };
  const WIND = { tail: ['順風', 'up'], side: ['普通', 'mut'], head: ['逆風', 'dn'] };
  const wTag = t => chip(WIND[t.w][0], WIND[t.w][1]);
  const sg = v => (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v) + '%';
  const whyWind = t => { const weak = t.rk <= 0.3, no = t.no ? `近半年強弱排第 ${t.no} 名（共 ${t.of} 個產業）` : '成交太小，不排名'; return t.w === 'tail' ? `${no}，法人也沒有持續賣。` : t.w === 'side' && t.rk > 0.7 ? `${no}，但自己近半年還在跌，不算順風。` : t.w === 'head' ? `${no}${t.s === 'out' ? '，法人持續在賣' : ''}。${weak && t.s === 'in' ? '法人雖然在買，但過去弱勢產業就算法人買，之後還是輸平均。' : ''}` : `${no}，沒有明顯優勢。`; };
  const tails = () => S.flow ? S.flow.themes.filter(t => t.w === 'tail') : [];
  // 今天算過的分數
  const scoreOf = c => S.data[c] && S.data[c].f ? S.data[c].f.s : st.last[c] && st.last[c][0] === today() ? st.last[c][2] : undefined;
  const hits = () => { const q = st.scan && st.scan.day === today() && st.scan.seen ? st.scan.hit : [], m = new Map(); q.forEach(h => m.set(h[0], h)); return [...m.values()]; };
  // 產業營收：跟全部產業比，成長幅度和「正在加速」的公司比例是不是領先（全市場月營收，一次讀完）
  const fundOf = t => { const f = st.fund && st.fund.day === today() ? st.fund.m[t] : null; if (!f) return null; const all = Object.values(st.fund.m), pos = (g, v) => all.filter(x => g(x) < v).length / all.length, a = pos(x => x.acc / x.n, f.acc / f.n), b = pos(x => x.med, f.med), k = a >= 0.45 && b >= 0.5 && f.med > 0 ? 'good' : f.med <= 0 || (a < 0.3 && b < 0.3) ? 'bad' : 'ok'; return Object.assign({ k }, f); };
  const FUND = { good: ['營收領先', 'up'], ok: ['營收普通', 'mut'], bad: ['營收落後', 'dn'] };
  const fTag = t => { const f = fundOf(t); return f ? chip(FUND[f.k][0], FUND[f.k][1]) : ''; };
  const byBest = (a, b) => ((fundOf(b.t) || {}).k === 'good') - ((fundOf(a.t) || {}).k === 'good') || b.rk - a.rk;
  const picksOf = t => hits().filter(h => T_OF[h[0]] === t).sort((a, b) => b[3] - a[3] || (b[9] >= 30) - (a[9] >= 30) || b[6] - a[6]);
  // 收合區塊：平常只留標題，點了才展開；重畫時保留開合狀態
  const fold = (id, title, html, note, def) => `<details class="fd" data-fold="${id}" ${(S.fold[id] == null ? def : S.fold[id]) ? 'open' : ''}><summary>${title}${note ? `　<span class="mut" style="font-weight:400">${note}</span>` : ''}</summary>${html}</details>`;
  const chip = (txt, k) => `<span class="tag ${k}">${txt}</span>`;
  const stTag = s => chip(ST[s][0], ST[s][1]);
  const windTag = c => { const w = wind(c); return w ? chip(WIND[w][0], WIND[w][1]) : ''; };

  /* ---------- 抓資料 ---------- */
  const MAP = { px: 'ua70001_cp', rev: 'raw70004', opm: 'ua60026_cp', gm: 'ua60089_cp', inv: 'ua60161_cp', pe: 'ua70002_cp', cap: 'ua70161_cp' };
  // 全部請求最多同時 3 個，其餘排隊；被拒絕或連續 3 次連不上就休息 10 分鐘（重新整理也算數），避免抓太兇被擋
  let busyN = 0, netBad = 0; const line4 = [], REST = 'udx_rest';
  const resting = () => { try { return Date.now() - (+localStorage.getItem(REST) || 0) < 6e5; } catch (e) { return false; } };
  const rest = () => { try { localStorage.setItem(REST, Date.now()); } catch (e) { /* 略 */ } };
  const restErr = () => Object.assign(new Error('優分析連不上，先休息 10 分鐘'), { status: 429 });
  async function getJ(path) {
    if (busyN >= 3) await new Promise(r => line4.push(r)); else busyN++;
    try {
      if (resting()) throw restErr();
      let r; try { r = await fo.call(window, API + path); netBad = 0; } catch (e) { if (++netBad >= 3) { rest(); throw restErr(); } throw Object.assign(new Error('連不上'), { net: true }); }
      if (!r.ok) { if (r.status === 403 || r.status === 429) rest(); const e = new Error('HTTP ' + r.status); e.status = r.status; throw e; } return await r.json();
    }
    finally { const n = line4.shift(); if (n) n(); else busyN--; }
  }
  // 同時處理 n 檔；job 回傳 false 就全部停下
  async function pooled(list, n, job) { let i = 0, stop = false; const run = async () => { while (i < list.length && !stop) if (await job(list[i++]) === false) stop = true; }; await Promise.all(Array.from({ length: n }, run)); }
  // 個股暫存：下午 2 點到晚上 10 點資料陸續更新，只留 30 分鐘；其他時間留 3 小時。讀寫失敗就當作沒有暫存
  const keepMs = t => { const h = new Date(t).getHours(); return (h >= 14 && h < 22 ? 30 : 180) * 6e4; };
  const alive = v => v && v.v === 2 && v.o.day === today() && Date.now() >= v.at && Date.now() - v.at < Math.min(keepMs(v.at), keepMs(Date.now()));
  let dbP = null;
  const idb = () => dbP || (dbP = new Promise((ok, no) => { const q = indexedDB.open('udx_cache', 1); q.onupgradeneeded = () => q.result.createObjectStore('s'); q.onsuccess = () => ok(q.result); q.onerror = q.onblocked = () => no(q.error); }).then(db => { const c = db.transaction('s', 'readwrite').objectStore('s').openCursor(); c.onsuccess = () => { const r = c.result; if (!r) return; if (!alive(r.value)) r.delete(); r.continue(); }; return db; }));
  const cacheGet = async code => { try { const db = await idb(); return await new Promise(ok => { const q = db.transaction('s').objectStore('s').get(code); q.onsuccess = () => ok(alive(q.result) ? q.result : null); q.onerror = () => ok(null); }); } catch (e) { return null; } };
  const cachePut = async (code, o, val) => { try { const db = await idb(); db.transaction('s', 'readwrite').objectStore('s').put({ v: 2, at: Date.now(), o, val }, code); } catch (e) { /* 存不進去就下次再抓 */ } };
  async function core(code) {
    const c = S.data[code]; if (c && c.day === today()) return c;
    const h = await cacheGet(code); if (h) { if (h.val && h.val.day === today()) st.val[code] = h.val; return (S.data[code] = h.o); }
    const j = await getJ('StockComparison/' + code); const d = (j.data || {}).data; if (!d) throw new Error('沒有資料');
    const o = { day: today(), name: j.data.stock_name }; for (const k in MAP) o[k] = (d[MAP[k]] || {}).Data || {};
    const e = lastPx(o); if (e == null) throw new Error('沒有股價資料');
    o.f = feat(o, e, true); o.end = e; if (!o.f) throw new Error('資料不足');
    const cap = Object.keys(o.cap).sort(); o.capV = num(o.cap[cap[cap.length - 1]]);
    S.data[code] = o;
    if (o.f.s != null) {
      const m = String(today()).slice(0, 6); st.log[m] = st.log[m] || {};
      if (!st.log[m][code]) st.log[m][code] = [today(), o.f.p, o.f.s];
      const ks = Object.keys(st.log).sort(); while (ks.length > 24) delete st.log[ks.shift()];
      st.last[code] = [today(), o.f.p, o.f.s, o.name || nameOf(code)]; save();
    }
    return o;
  }
  async function extra(code) {
    const o = S.data[code]; if (!o || o.x) return o && o.x;
    const [F, K, C] = await Promise.allSettled([fcst(code), getJ('KLine_Daily_Weekly_Monthly/' + code), getJ('FundFlow_InstitutionalInvestors/' + code)]);
    const x = {};
    if (F.status === 'rejected') S.vfail[code] = (F.reason && F.reason.message) || '讀取失敗';
    if (F.status === 'fulfilled') x.fc = F.value;
    try { x.rev = revise(F.value); } catch (e) { x.rev = { list: [], chg: null }; }
    try { const D = K.value.data.data.Daily, ks = Object.keys(D.DailyClose).sort(); x.date = ks[ks.length - 1]; x.close = num(D.DailyClose[x.date]); const pv = num(D.DailyClose[ks[ks.length - 2]]); x.chg = pv ? x.close / pv - 1 : null; x.low10 = Math.min(...Object.values(D.DailyLow).map(num).filter(v => v)); } catch (e) { /* 無日線 */ }
    try { const d = C.value.data.data; x.f20 = num(d.Big3TradingNetshares_Cumulative_20D_AsofTotalShares_latestonly); x.f60 = num(d.Big3TradingNetshares_Cumulative_60D_AsofTotalShares_latestonly); } catch (e) { /* 無籌碼 */ }
    o.x = x; if ([F, K, C].every(r => r.status === 'fulfilled')) cachePut(code, o, st.val[code]); return x;
  }

  /* ---------- 估值：2027 本益比、PEG、隱含成長（全部在瀏覽器算，不用 AI） ---------- */
  // 基期年：年報 3 月底才公布完，所以 1～3 月仍用去年當基期
  const baseY = () => { const d = new Date(); return d.getMonth() < 3 ? d.getFullYear() - 1 : d.getFullYear(); };
  async function fcst(code) {
    const j = await getJ('HustoricalForecastEPS_Value_Yearly/' + code), m = {};
    Object.values((j.data || {}).data || {}).forEach(v => { if (v && v.Data) m[v.ChineseAccount] = v.Data; });
    st.val[code] = pickF(m, baseY()); delete S.vfail[code]; return m;
  }
  // 同一天有兩年預估的才用；取最近一次更新往前 7 天內的平均，太早的不混進來
  function pickF(m, y) {
    const A = m[y] || {}, B = m[y + 1] || {}, all = Object.values(m).flatMap(o => Object.keys(o)).sort(), o = { day: today(), y, last: all[all.length - 1] || null, u: [], b: null };
    const D = Object.keys(B).filter(k => num(A[k]) != null && num(B[k]) != null).sort(), z = D[D.length - 1];
    if (z) o.u = D.filter(k => dayNo(z) - dayNo(k) <= 7).map(k => [k, num(A[k]), num(B[k])]);
    else { const k = Object.keys(B).filter(k => num(B[k]) != null).sort().pop(); if (k) o.b = [k, num(B[k])]; }
    return o;
  }
  // 第 1～5 年成長 g、第 6～10 年 5%、之後永續 2%、折現率 10% 的現值
  const pv = (e, g) => { let t = 0, x = e; for (let k = 1; k <= 10; k++) { x *= 1 + (k <= 5 ? g : 0.05); t += x / Math.pow(1.1, k); } return t + x * 1.02 / 0.08 / Math.pow(1.1, 10); };
  function implied(p, e) { if (!(p > 0 && e > 0)) return null; let a = -0.9, b = 3; if (pv(e, a) > p || pv(e, b) < p) return null; for (let i = 0; i < 80; i++) { const m = (a + b) / 2; if (pv(e, m) < p) a = m; else b = m; } return (a + b) / 2; }
  function valOf(p, v) {
    const r = { p }; if (!v) return r; const Y = v.y, no = {}; r.no = no; r.last = v.last;
    const e0 = v.u.length ? avg(v.u.map(x => x[1])) : null, e1 = v.u.length ? avg(v.u.map(x => x[2])) : v.b ? v.b[1] : null;
    r.e0 = e0; r.e1 = e1; r.d1 = v.u.length ? v.u[0][0] : v.b ? v.b[0] : null; r.d2 = v.u.length ? v.u[v.u.length - 1][0] : r.d1; r.days = v.u.length;
    if (r.d2) r.old = dayNo(String(today())) - dayNo(r.d2) > 180;
    if (!p) no.pe = no.peg = no.g = '沒有收盤價';
    if (e1 == null) { no.pe = no.peg = no.g = no.gr = v.last ? `沒有 ${Y + 1} 年預估，最後一筆是 ${v.last.slice(0, 4)}/${v.last.slice(4, 6)}` : '沒有法人預估'; return r; }
    if (e1 > 0) { if (p) r.pe = p / e1; } else no.pe = no.peg = no.gr = `預估 ${Y + 1} 年虧損`;
    if (e0 == null) no.peg = no.g = no.gr = `沒有 ${Y} 年預估`;
    else if (e0 <= 0) no.peg = no.g = no.gr = `預估 ${Y} 年虧損，沒有基期可比`;
    else {
      if (e1 > 0) { r.gr = e1 / e0 - 1; r.low = r.gr > 1; }
      if (p) { r.g = implied(p, e0); if (r.g == null) no.g = '超出可計算範圍'; }
      if (r.gr <= 0) no.peg = no.peg || '預估獲利沒有成長'; else if (r.pe) r.peg = r.pe / (r.gr * 100);
      if (r.g != null && r.gr != null) { r.gap = r.g - r.gr; r.hot = r.gap >= 0; }
    }
    return r;
  }
  // 家數：這個資料來源只給當天平均。看過「法人預估」頁的，用各家平均對得上才標確定的家數
  function firmsOf(f, v) {
    if (!f || !v || !v.u.length) return null; const all = new Set(); let ok = true;
    v.u.forEach(([z, a, b]) => { const L = Object.entries(f[z] || {}); L.forEach(x => all.add(x[0])); const m = k => { const q = L.map(x => x[1][k]).filter(n => n != null); return q.length ? avg(q) : null; }; if (![0, 1, 2, 3].some(k => m(k) != null && m(k + 1) != null && Math.abs(m(k) - a) < 0.02 && Math.abs(m(k + 1) - b) < 0.02)) ok = false; });
    return all.size ? { n: all.size, ok } : null;
  }
  const md = z => { z = String(z).replace(/-/g, ''); return `${+z.slice(0, 4) === new Date().getFullYear() ? '' : z.slice(0, 4) + '/'}${+z.slice(4, 6)}/${+z.slice(6, 8)}`; };
  // 收盤價：證交所、櫃買每日檔跟個股日線，取日期比較新的
  function closeOf(c) { const k = S.flow && S.flow.stk[c], x = (S.data[c] || {}).x, a = k && k[0] ? [k[0], S.flow.d.replace(/-/g, '')] : null; return x && x.close && (!a || x.date > a[1]) ? [x.close, x.date] : a || [null, null]; }
  // 一檔股票的估值畫面：產業頁的每一列和單檔判斷共用，數字只在 valOf() 算一次
  function valView(c, FM) {
    const [p, d] = closeOf(c), v = st.val[c] && st.val[c].day === today() ? st.val[c] : null, bad = v ? null : S.vfail[c], Y = v ? v.y : baseY();
    const r = Object.assign(valOf(p, v), { c, d, v, bad, wait: !v && !bad, s: scoreOf(c) }), z = firmsOf(FM[c], v), bt = v => (v < 0 ? '−' : '') + Math.abs(v * 100).toFixed(1) + '%';
    const no = k => `<span class="na" ${r.no && r.no[k] ? `data-t="${esc(r.no[k])}"` : ''}>${r.wait ? '讀取中' : bad ? '讀取失敗' : '無法計算'}</span>`, stale = d && dayNo(String(today())) - dayNo(d) > 14;
    return { r, why: r.no ? [...new Set(['pe', 'g', 'peg'].map(k => r.no[k]).filter(Boolean))].join('；') : bad ? `讀取失敗（${esc(bad)}）` : '', x: {
      p: `${price(p)}<span class="sm mut"> ${d ? md(d) : ''}</span>${stale ? ' <span class="tag br" data-t="最近一次收盤超過兩週，可能停止交易或沒有報價">舊</span>' : ''}`,
      pe: r.pe == null ? no('pe') : `<b>${r.pe.toFixed(1)}</b> 倍`, peg: r.peg == null ? no('peg') : r.peg.toFixed(2),
      g: r.g == null ? no('g') : `${r.hot ? '<span role="img" aria-label="隱含成長不低於法人預估" data-t="股價隱含的成長，不低於法人預估的成長">🟡</span> ' : ''}<b>${bt(r.g)}</b>`,
      gr: r.gr == null ? no('gr') : bt(r.gr) + (r.low ? ` <span class="tag" data-t="${Y} 年獲利基期低，成長率和 PEG 會被放大">基期低</span>` : ''),
      d: r.d2 ? `${r.d1 !== r.d2 ? md(r.d1) + '–' : ''}${md(r.d2)}${z ? `　${z.ok ? '' : '至少 '}${z.n} 家` : ''}${r.old ? ' <span class="tag br" data-t="最近一筆預估超過 6 個月，參考性低">舊</span>' : ''}` : '—' } };
  }
  const howVal = Y => { const yy = `${Y + 1} 本益比`; return `<ul><li><b>${yy}</b>：收盤價 ÷ 法人預估的 ${Y + 1} 年每股盈餘。</li><li><b>PEG</b>：${yy} ÷ 法人預估的 ${Y}→${Y + 1} 獲利成長率。</li><li><b>隱含成長</b>：以 ${Y} 年預估每股盈餘為起點，前 5 年每年成長 g，第 6～10 年 5%，之後每年 2%，折現率 10%，反推讓現值等於股價的 g。</li><li><b>法人成長</b>只看一年，隱含成長是 5 年平均，兩個期間不同，只能粗略對照。航運、鋼鐵這類獲利大起大落的產業，參考性更低。</li><li><b>預估</b>取最近一次更新往前 7 天內的平均；超過 6 個月標「舊」。這份資料只給平均、沒附家數，在優分析開過「法人預估」頁看到那一檔後，家數才會補上。</li><li>估值不計入分數，也不是買賣建議。</li></ul>`; };
  // 單檔判斷裡的估值卡
  function valCard(c) {
    const { r, x, why } = valView(c, firmDB()), Y = r.v ? r.v.y : baseY(), eps = [[Y, r.e0], [Y + 1, r.e1]].filter(e => e[1] != null).map(([y, e]) => `${y} 年 ${e.toFixed(2)} 元${e > 0 && r.p ? `（本益比 ${(r.p / e).toFixed(1)} 倍）` : ''}`).join('，');
    const say = r.wait ? '正在讀取法人預估…' : r.gap == null ? `無法計算的原因：${why}。` : r.hot ? '🟡 股價隱含的成長不低於法人預估，也就是股價已經先反映了這些期待，要多查證。' : '股價隱含的成長低於法人預估。預估不一定會實現，記得確認成長從哪裡來。';
    const cell = (l, h) => `<div><span class="sm mut">${l}</span><span class="vn">${h}</span></div>`;
    return `<div class="card" id="udx-val" style="margin-bottom:12px"><h2>估值　<span class="mut" style="font-weight:400">只供參考，不計入分數</span></h2><div class="vs">${cell('收盤價', x.p)}${cell(`${Y + 1} 本益比`, x.pe)}${cell('PEG', x.peg)}${cell('隱含成長', x.g)}${cell('法人成長', x.gr)}${cell('預估日期', x.d)}</div><p style="margin-top:8px">${say}${r.gap != null && why ? `另外，PEG 無法計算：${why}。` : ''}${r.old && !r.wait ? '這檔的預估超過 6 個月，參考性低。' : ''}</p>${r.bad ? '<p><button class="ghost" data-reval>重新讀取</button></p>' : ''}${fold('how', '這些數字怎麼算', `${eps ? `<p style="margin-top:8px"><b>這檔用的每股盈餘：</b>${eps}。</p>` : ''}${howVal(Y)}`)}</div>`;
  }
  async function loadVal(t) {
    if (S.valBusy) return; const fresh = c => st.val[c] && st.val[c].day === today(), L = TH[t].filter(c => !fresh(c) && !S.vfail[c]); if (!L.length) return;
    S.valBusy = t; Object.keys(st.val).forEach(c => { if (!fresh(c)) delete st.val[c]; }); let stop = false, k = 0;
    const show = () => { if (S.open && S.tab === 'flow' && S.theme === t) paintFlow(); };
    const run = async () => { while (L.length && !stop) { const c = L.shift(); try { await fcst(c); } catch (e) { S.vfail[c] = e.message || '讀取失敗'; if (e.status === 403 || e.status === 429) { stop = true; L.splice(0).forEach(q => { S.vfail[q] = e.message; }); } } if (++k % 6 === 0) show(); } };
    await Promise.all([run(), run(), run()]); S.valBusy = null; save(); show(); if (S.theme && S.theme !== t && S.open && S.tab === 'flow') loadVal(S.theme);
  }

  /* ---------- 判決 ---------- */
  const favs = () => [...document.querySelectorAll('.my-fav-content li .stock')].map(e => { const t = e.textContent.trim().match(/(\d{4,6}[A-Z]?)\s*(.*)/); return t ? [t[1], t[2].trim()] : null; }).filter(Boolean);
  const isHold = c => !!st.hold[c];
  const nameOf = c => (S.info[c] && S.info[c].name) || (S.data[c] && S.data[c].name) || (favs().find(x => x[0] === c) || [])[1] || (S.flow && S.flow.stk[c] || [])[8] || (st.last[c] || [])[3] || '';
  const holds = () => Object.keys(st.hold).filter(c => st.hold[c]);
  function verdict(c, o) {
    const s = o.f.s, h = isHold(c), p = (o.x && o.x.close) || o.f.p, stop = (st.pos[c] || {}).stop;
    if (s == null) return { k: 'na', t: '資料不足，不判斷' };
    if (h && stop && p <= stop) return { k: 'sell', t: '該賣：跌破停損', why: `現價 ${price(p)} 已低於你設的停損 ${price(stop)}。` };
    if (h) return s <= SELL ? { k: 'sell', t: '符合賣出條件' } : { k: 'keep', t: '續抱' };
    if (s >= BUY) return { k: 'buy', t: '符合買進條件' };
    if (s > SELL) return { k: 'wait', t: '再等等' };
    return { k: 'no', t: '不要買' };
  }
  // 一句白話原因
  function plain(c, o) {
    const f = o.f; if (f.s == null) return '缺少營收、財報或一年股價，算不出分數。';
    const a = f.parts.slice(0, 5).filter(Boolean).length, b = f.parts.slice(5).filter(Boolean).length, t = themeOf(c);
    const x = a >= 4 ? '公司生意明顯變好' : a >= 2 ? '公司生意有好有壞' : '公司生意沒有變好', y = b === 3 ? '股價正在創高' : b >= 1 ? '股價還算穩' : '股價還在弱勢';
    const good = a >= 4, up = b >= 2; let z = '';
    if (t) z = t.w === 'tail' ? `${t.t}是強勢產業。` : t.w === 'head' ? (t.s === 'out' ? `法人正在賣${t.t}。` : `${t.t}是弱勢產業。`) : `${t.t}表現普通。`;
    return `${x}，${good === up ? '' : '但'}${y}。${z}`;
  }
  const nextCheck = () => { const n = new Date(); let d = new Date(n.getFullYear(), n.getMonth() + 1, 0); while (d.getDay() % 6 === 0) d.setDate(d.getDate() - 1); return `${d.getMonth() + 1}/${d.getDate()}`; };

  /* ---------- 8 項條件的說明 ---------- */
  function conds(o) {
    const f = o.f, d = o; const R = (a, n) => { const e = idx(f.revM), z = []; for (let k = n - 1; k >= 0; k--) z.push(num(a[ym(e - k)])); return z; };
    const Q = a => { const y = +f.q.slice(0, 4), q = +f.q.slice(5), z = []; for (let k = 11; k >= 0; k--) z.push(num(a[qKey(y, q, k)])); return z; };
    const e = o.end, px = []; for (let k = 23; k >= 0; k--) px.push(num(d.px[ym(e - k)]));
    const y3 = []; for (let k = 23; k >= 0; k--) { const l = idx(f.revM) - k; let a = 0, b = 0, ok = 1; for (let j = 0; j < 3; j++) { const u = num(d.rev[ym(l - j)]), v = num(d.rev[ym(l - 12 - j)]); if (u == null || v == null) ok = 0; a += u; b += v; } y3.push(ok && b > 0 ? a / b - 1 : null); }
    const gap = v => v == null ? '' : pct(v / f.p - 1);
    return [
      { g: '營運', n: '營收成長在加速', v: `近 3 個月比去年 ${pct(f.y3)}，近一年 ${pct(f.y12)}`, need: '近 3 個月要成長得比近一年快', sp: y3, to: 'monthly-revenue' },
      { g: '營運', n: '營收夠強', v: f.revhi ? `${+f.revM.slice(4)} 月營收是兩年來最高` : `近 3 個月比去年 ${pct(f.y3)}`, need: '要成長超過 20%，或創兩年新高', sp: R(d.rev, 24), to: 'monthly-revenue' },
      { g: '營運', n: '產品更好賺', v: `賣 100 元毛利 ${f1(f.gmV)} 元，去年 ${f1(f.gmY)} 元`, need: '毛利率要高於去年同季', sp: Q(d.gm), to: '27403' },
      { g: '營運', n: '本業更好賺', v: `賣 100 元本業賺 ${f1(f.opV)} 元，去年 ${f1(f.opY)} 元`, need: '營業利益率要高於去年同季', sp: Q(d.opm), to: '27403' },
      { g: '營運', n: '庫存沒有堆積', v: `存貨營收比 ${f1(f.invV, 2)}，去年 ${f1(f.invY, 2)}`, need: '要低於去年同季', sp: Q(d.inv), to: '41642' },
      { g: '股價', n: '股價在長期均線上', v: `現價 ${price(f.p)}，10 個月均價 ${price(f.maV)}`, need: f.maNeed ? `要站上 ${price(f.maNeed)}（${gap(f.maNeed)}）` : '', sp: px, to: '24005' },
      { g: '股價', n: '離一年高點不遠', v: `比高點低 ${f.hi == null ? '—' : Math.round((1 - f.hi) * 100) + '%'}`, need: f.hiV ? `要站上 ${price(f.hiV * 0.85)}（${gap(f.hiV * 0.85)}）` : '', sp: px, to: '24005' },
      { g: '股價', n: '創一年新高', v: `一年最高月收盤 ${price(f.hiV)}`, need: f.hiV ? `要站上 ${price(f.hiV * 0.98)}（${gap(f.hiV * 0.98)}）` : '', sp: px, to: '24005' },
    ].map((c, i) => Object.assign(c, { ok: f.parts[i] }));
  }

  /* ---------- 圖 ---------- */
  function spark(a, w = 64, h = 20) {
    const v = a.filter(x => x != null); if (v.length < 2) return '<svg width="' + w + '" height="' + h + '"></svg>';
    const lo = Math.min(...v), hi = Math.max(...v), X = i => 2 + i * (w - 6) / (a.length - 1), Y = x => h - 3 - (hi === lo ? 0.5 : (x - lo) / (hi - lo)) * (h - 6);
    let p = '', pen = 0, lx, ly; a.forEach((x, i) => { if (x == null) { pen = 0; return; } lx = X(i); ly = Y(x); p += (pen ? 'L' : 'M') + lx.toFixed(1) + ' ' + ly.toFixed(1); pen = 1; });
    return `<svg width="${w}" height="${h}" aria-hidden="true"><path d="${p}" fill="none" stroke="var(--mut)" stroke-width="1.5" stroke-linejoin="round"/><circle cx="${lx.toFixed(1)}" cy="${ly.toFixed(1)}" r="2.5" fill="var(--ink)"/></svg>`;
  }
  function histChart(H, w) {
    const r = H.rows, n = r.length, L = 46, Rr = 10, T = 8, ph = 128, gap = 22, sh = 46, h = T + ph + gap + sh + 20;
    const ps = r.map(o => o.p).filter(v => v); if (ps.length < 2) return '<p class="mut">股價資料不足。</p>';
    const lo = Math.log(Math.min(...ps) * 0.95), hi = Math.log(Math.max(...ps) * 1.05), bw = (w - L - Rr) / n;
    const X = i => L + bw * (i + 0.5), Y = p => T + ph - (Math.log(p) - lo) / (hi - lo) * ph, sT = T + ph + gap, SY = s => sT + sh - s / 8 * sh;
    let g = '';
    for (let i = 0; i < n; i++) if (r[i].on) g += `<rect x="${(X(i) - bw / 2).toFixed(1)}" y="${T}" width="${(bw + 0.3).toFixed(1)}" height="${ph}" fill="var(--holdbg)"/>`;
    const tick = [0.1, 0.5, 0.9].map(k => Math.exp(lo + (hi - lo) * k));
    tick.forEach(p => { g += `<line x1="${L}" x2="${w - Rr}" y1="${Y(p)}" y2="${Y(p)}" stroke="var(--grid)"/><text x="${L - 6}" y="${Y(p) + 4}" text-anchor="end">${p >= 100 ? Math.round(p) : p.toFixed(1)}</text>`; });
    let d = '', pen = 0; r.forEach((o, i) => { if (!o.p) { pen = 0; return; } d += (pen ? 'L' : 'M') + X(i).toFixed(1) + ' ' + Y(o.p).toFixed(1); pen = 1; });
    g += `<path d="${d}" fill="none" stroke="var(--ink)" stroke-width="2" stroke-linejoin="round"/>`;
    r.forEach((o, i) => { if (o.ev && o.p) { const y = Y(o.p), b = o.ev === 'buy'; g += `<path d="${b ? `M${X(i)} ${y + 6}l5 9h-10z` : `M${X(i)} ${y - 6}l5 -9h-10z`}" fill="var(${b ? '--up' : '--dn'})" stroke="var(--card)" stroke-width="1.5"/>`; } });
    [[BUY, '買 7'], [SELL, '賣 4']].forEach(([s, t]) => { g += `<line x1="${L}" x2="${w - Rr}" y1="${SY(s)}" y2="${SY(s)}" stroke="var(--line)"/><text x="${L - 6}" y="${SY(s) + 4}" text-anchor="end">${t}</text>`; });
    r.forEach((o, i) => { if (o.s != null) g += `<rect x="${(X(i) - bw / 2 + 0.7).toFixed(1)}" y="${SY(o.s).toFixed(1)}" width="${Math.max(1.5, bw - 1.4).toFixed(1)}" height="${Math.max(1, sT + sh - SY(o.s)).toFixed(1)}" rx="1" fill="var(${o.s >= BUY ? '--up' : o.s <= SELL ? '--dn' : '--mut'})"/>`; });
    r.forEach((o, i) => { if (o.i % 12 === 0) g += `<text x="${X(i)}" y="${h - 4}" text-anchor="middle">${Math.floor(o.i / 12)}</text>`; });
    r.forEach((o, i) => { g += `<rect x="${(X(i) - bw / 2).toFixed(1)}" y="0" width="${bw.toFixed(1)}" height="${h - 18}" fill="transparent" data-t="${ym(o.i).slice(0, 4)}/${ym(o.i).slice(4)}　股價 ${price(o.p)}　分數 ${o.s == null ? '—' : o.s}${o.ev === 'buy' ? '　觸發買進' : o.ev === 'sell' ? '　觸發賣出' : o.on ? '　持有中' : ''}"/>`; });
    return `<svg class="ch" viewBox="0 0 ${w} ${h}" width="100%" role="img" aria-label="近五年股價與分數走勢">${g}</svg>`;
  }
  function bucketChart(cur, w = 250, h = 74) {
    const bw = w / 9, z = 34, k = 11; let g = `<line x1="0" x2="${w}" y1="${z}" y2="${z}" stroke="var(--line)"/>`;
    BT.ex.forEach((v, s) => { const H = Math.max(1, Math.abs(v) * k), x = s * bw + 3, on = s === cur;
      g += `<rect x="${x}" y="${v >= 0 ? z - H : z}" width="${bw - 6}" height="${H}" rx="2" fill="var(${v >= 0 ? '--up' : '--dn'})" opacity="${on ? 1 : 0.35}"/><text x="${s * bw + bw / 2}" y="${h - 3}" text-anchor="middle" ${on ? 'class="b"' : ''}>${s}</text>`;
      g += `<rect x="${s * bw}" y="0" width="${bw}" height="${h}" fill="transparent" data-t="${s} 分：3 個月平均 ${BT.av[s] > 0 ? '+' : ''}${BT.av[s]}%，比全體 ${v > 0 ? '+' : ''}${v} 個百分點（${BT.n[s]} 筆）"/>`; });
    return `<svg class="ch" viewBox="0 0 ${w} ${h}" width="100%" role="img" aria-label="各分數後三個月相對全體的報酬">${g}</svg>`;
  }
  function yearChart(w = 860, h = 230) {
    const n = BT.yr.length, L = 40, bw = (w - L) / n, z = 140, k = 2.4; let g = '';
    [40, 20, 0, -20].forEach(v => { g += `<line x1="${L}" x2="${w}" y1="${z - v * k}" y2="${z - v * k}" stroke="var(${v ? '--grid' : '--line'})"/><text x="${L - 6}" y="${z - v * k + 4}" text-anchor="end">${v}%</text>`; });
    BT.yr.forEach((y, i) => { const x = L + i * bw, B = (v, o, c) => { const H = Math.max(1, Math.abs(v) * k); return `<rect x="${x + o}" y="${v >= 0 ? z - H : z}" width="${bw * 0.34}" height="${H}" rx="2" fill="${c}"/>`; };
      g += B(BT.st[i], bw * 0.14, 'var(--brand)') + B(BT.ba[i], bw * 0.52, 'var(--mut2)') + `<text x="${x + bw / 2}" y="${h - 6}" text-anchor="middle">20${y}</text><rect x="${x}" y="0" width="${bw}" height="${h}" fill="transparent" data-t="20${y}　照規則 ${BT.st[i]}%　全部持有 ${BT.ba[i]}%"/>`; });
    return `<svg class="ch" viewBox="0 0 ${w} ${h}" width="100%" role="img" aria-label="每年報酬：照規則與全部持有">${g}</svg>`;
  }
  function quad(F, sel, w = 760, h = 430) {
    const T = F.themes.filter(t => t.v >= 3 && t.rk), L = 44, B = 30, my = 24, f = v => Math.sign(v) * Math.sqrt(Math.abs(v)), Y = v => 14 + (1 - (f(Math.max(-my, Math.min(my, v))) / f(my) + 1) / 2) * (h - B - 26), X = k => L + 14 + k * (w - L - 40), C = { tail: 'var(--up)', side: 'var(--mut2)', head: 'var(--dn)' }, bot = h - B - 8;
    let g = `<rect x="${X(0.7)}" y="10" width="${w - 12 - X(0.7)}" height="${bot - 10}" fill="var(--holdbg)"/><line x1="${L}" x2="${w - 12}" y1="${Y(0)}" y2="${Y(0)}" stroke="var(--line)"/><line x1="${X(0.3)}" x2="${X(0.3)}" y1="10" y2="${bot}" stroke="var(--line)"/>`;
    g += [['近半年弱', X(0.15)], ['中間', X(0.5)], ['近半年強', X(0.85)]].map(q => `<text class="b" x="${q[1]}" y="${h - 10}" text-anchor="middle">${q[0]}</text>`).join('');
    g += [-10, -3, 3, 10].map(v => `<text x="${L - 6}" y="${Y(v) + 4}" text-anchor="end">${v > 0 ? '+' : ''}${v}%</text>`).join('') + `<text class="b" x="${L + 4}" y="24">法人買超（近 20 日占成交）</text><text class="b" x="${L + 4}" y="${bot - 5}">法人賣超</text>`;
    const box = [[L, 10, L + 175, 30], [L, bot - 20, L + 62, bot]], pts = T.map(t => ({ t, x: X(t.rk), y: Y(t.a20), r: Math.max(4, Math.min(20, Math.sqrt(t.v) * 0.75)) })).sort((a, b) => b.r - a.r);
    pts.forEach(p => { g += `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="${p.r.toFixed(1)}" fill="${C[p.t.w]}" fill-opacity="${p.t.t === sel ? 1 : 0.55}" stroke="${p.t.t === sel ? 'var(--ink)' : 'var(--card)'}" stroke-width="${p.t.t === sel ? 2.5 : 1.5}"/>`; box.push([p.x - p.r * 0.7, p.y - p.r * 0.7, p.x + p.r * 0.7, p.y + p.r * 0.7]); });
    pts.forEach(p => { const W = p.t.t.length * 12.2 + 2; const tr = [[p.x + p.r + 3, p.y + 4], [p.x - p.r - 3 - W, p.y + 4], [p.x - W / 2, p.y - p.r - 4], [p.x - W / 2, p.y + p.r + 13]]; const ok = tr.find(q => q[0] > L && q[0] + W < w - 4 && q[1] > 20 && q[1] < bot && !box.some(b => q[0] < b[2] && q[0] + W > b[0] && q[1] - 11 < b[3] && q[1] + 3 > b[1])); if (ok) { box.push([ok[0], ok[1] - 11, ok[0] + W, ok[1] + 3]); g += `<text x="${ok[0].toFixed(1)}" y="${ok[1].toFixed(1)}" style="fill:var(--ink);font-size:12px">${p.t.t}</text>`; } });
    pts.slice().reverse().forEach(p => { g += `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="${(p.r + 4).toFixed(1)}" fill="transparent" style="cursor:pointer" data-theme="${p.t.t}" data-t="${p.t.t}（${WIND[p.t.w][0]}）　近半年第 ${p.t.no} 名　法人近 20 日 ${p.t.n20 > 0 ? '+' : ''}${p.t.n20} 億"/>`; });
    return `<svg class="ch" viewBox="0 0 ${w} ${h}" width="100%" role="img" aria-label="產業強弱圖，橫軸近半年強弱排名、縱軸近二十日法人買賣超占成交比重">${g}</svg>`;
  }

  /* ---------- 樣式 ---------- */
  const CSS = `
#udx{--bg:#f3f3f4;--card:#fff;--ink:#1d1d20;--mut:#66666e;--mut2:#a3a3ab;--line:#cfcfd5;--grid:#e6e6ea;--up:#cf2f35;--dn:#137a4b;--brand:#c47600;--brandbg:#ffa500;--holdbg:rgba(207,47,53,.10);--chip:#ececef;--fa:#1f6fc7;--im:#c94a0c;
position:fixed;top:48px;right:0;bottom:0;left:194px;z-index:40;background:var(--bg);color:var(--ink);font:14px/1.5 "Noto Sans TC","Microsoft JhengHei",sans-serif;letter-spacing:0;display:none;flex-direction:column}
body.dark #udx{--bg:#1d1d1f;--card:#29292c;--ink:#f1f1f3;--mut:#b0b0b8;--mut2:#7d7d86;--line:#4c4c53;--grid:#38383d;--up:#ff7276;--dn:#45cf90;--brand:#ffa500;--holdbg:rgba(255,114,118,.13);--chip:#38383d;--fa:#5aa5f5;--im:#ff8a4c}
#udx .trb{display:flex;flex-wrap:wrap;gap:8px;margin-top:8px}#udx .trr{position:sticky;top:0;z-index:1;background:var(--card);border-block:1px solid var(--grid);padding:6px 0;margin-top:8px;display:grid;grid-template-columns:repeat(auto-fit,minmax(105px,1fr));gap:0 10px;font-variant-numeric:tabular-nums}#udx .trr b{color:var(--ink)}#udx .trt{display:flex;flex-wrap:wrap;gap:0 14px;align-items:baseline;margin-top:12px}#udx .trt i{display:inline-block;width:18px;border-top:3px solid;vertical-align:middle;margin-right:5px}#udx .trt i.d{border-top-style:dashed}#udx .trs{display:block;width:100%;touch-action:pan-y}#udx .trs text{font-size:12px;fill:var(--mut)}
#udx.on{display:flex}#udx *{box-sizing:border-box}
#udx button,#udx input{font:inherit;color:inherit;letter-spacing:0}#udx button{cursor:pointer;background:none;border:0;padding:0}
#udx :focus-visible,#udx-pill:focus-visible{outline:2px solid var(--brandbg,#ffa500);outline-offset:2px}
#udx .bar{display:flex;align-items:center;gap:6px;padding:8px 16px;border-bottom:1px solid var(--grid);flex:none}
#udx .tb{padding:6px 12px;border-radius:6px;color:var(--mut);font-weight:500;white-space:nowrap}#udx .tb[aria-selected=true]{background:var(--brandbg);color:#1d1400;font-weight:700}
#udx .bar input{width:150px;margin-left:auto;padding:6px 10px;border-radius:6px;border:1px solid var(--line);background:var(--card)}
#udx .ghost{padding:5px 11px!important;border:1px solid var(--line)!important;border-radius:6px;white-space:nowrap}#udx .ghost:hover{border-color:var(--brand)!important}
#udx .pri{padding:7px 14px!important;border-radius:6px;background:var(--brandbg)!important;color:#1d1400!important;font-weight:700}#udx .pri:disabled{opacity:.5;cursor:default}
#udx .chips{display:flex;gap:6px;padding:8px 16px 0;flex-wrap:wrap;flex:none}#udx .chip{padding:3px 10px;border-radius:6px;background:var(--chip);font-size:13px;white-space:nowrap}#udx .chip.cur{box-shadow:inset 0 0 0 1.5px var(--brand)}
#udx .body{flex:1;overflow:auto;padding:12px 16px 64px;overscroll-behavior:contain}
#udx .hd{display:flex;align-items:baseline;gap:10px;flex-wrap:wrap;margin:0 0 10px}#udx .hd h1{font-size:20px;line-height:1.3;margin:0;font-weight:700;color:var(--ink)}#udx .hd .px{font-size:18px;font-weight:700}
#udx .row{display:grid;gap:12px;margin:0 0 12px}#udx .r1{grid-template-columns:minmax(250px,1fr) minmax(430px,1.9fr) minmax(240px,1fr)}#udx .r2{grid-template-columns:minmax(0,1.9fr) minmax(290px,1fr)}#udx .r3{grid-template-columns:1fr 1fr}#udx .r4{grid-template-columns:minmax(270px,1.1fr) minmax(270px,1fr) minmax(280px,1fr)}#udx .r5{grid-template-columns:minmax(0,1.35fr) minmax(380px,1fr)}
@media(max-width:1240px){#udx .r1{grid-template-columns:1fr 1.6fr}#udx .r1>:last-child{grid-column:1/-1}}@media(max-width:900px){#udx{left:0}#udx .r1,#udx .r2,#udx .r3,#udx .r4,#udx .r5,#udx .money{grid-template-columns:minmax(0,1fr)}#udx .r1>*{grid-column:auto}#udx .cg{grid-template-columns:1fr!important}#udx .bar{overflow-x:auto}}
#udx .card{background:var(--card);border-radius:10px;padding:14px 16px;min-width:0}#udx h2{font-size:14px;font-weight:700;margin:0 0 8px;color:var(--ink);line-height:1.4}#udx p{margin:0 0 6px}
#udx p,#udx td,#udx li,#udx dd,#udx label,#udx .c,#udx .c .t,#udx .chip,#udx .ghost,#udx input{color:var(--ink)}#udx .mut,#udx p.mut,#udx td.mut{color:var(--mut)}#udx .sm{font-size:13px}#udx .up,#udx p.up,#udx td.up{color:var(--up)}#udx .dn,#udx p.dn,#udx td.dn{color:var(--dn)}#udx b{font-weight:700}
#udx .vd{font-size:23px;font-weight:700;line-height:1.3;margin:0 0 2px}#udx .br{color:var(--brand)}#udx .v-buy.v-buy,#udx .v-keep.v-keep{color:var(--up)}#udx .v-sell.v-sell,#udx .v-no.v-no{color:var(--dn)}#udx .v-wait.v-wait{color:var(--brand)}#udx .v-na.v-na{color:var(--mut)}
#udx .seg{display:grid;grid-template-columns:repeat(8,1fr);gap:3px;margin:10px 0 2px}#udx .seg i{height:9px;border-radius:2px;background:var(--grid)}#udx .seg i.f{background:var(--brandbg)}
#udx .cg{display:grid;grid-template-columns:1fr 1fr;gap:0 18px}#udx .c{display:grid;grid-template-columns:18px 1fr 64px;gap:8px;align-items:center;text-align:left;width:100%;padding:6px 4px!important;border-top:1px solid var(--grid)!important;border-radius:0}#udx .c:hover{background:var(--chip)}
#udx .c .t{font-weight:700;line-height:1.35}#udx .c .s{font-size:12.5px;color:var(--mut);line-height:1.4}#udx .dot{width:16px;height:16px;border-radius:50%;display:grid;place-items:center;font-size:11px;font-weight:700;line-height:1}#udx .dot.y{background:var(--up);color:var(--card)}#udx .dot.n{border:1.5px solid var(--mut2);color:var(--mut)}
#udx .ch{display:block;overflow:visible}#udx .ch text{fill:var(--mut);font-size:11px}#udx .ch text.b{fill:var(--ink);font-weight:700}
#udx table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}#udx th,#udx td{padding:7px 8px;text-align:right;border-bottom:1px solid var(--grid);white-space:nowrap}#udx th{color:var(--mut);font-weight:500;font-size:13px}#udx th:first-child,#udx td:first-child,#udx .l{text-align:left}#udx tbody tr.go{cursor:pointer}#udx tbody tr.go:hover{background:var(--chip)}#udx .tw{overflow-x:auto}
#udx .fm{display:grid;grid-template-columns:auto 1fr;gap:6px 10px;align-items:center;margin-bottom:10px}#udx .fm input{width:100%;padding:5px 9px;border:1px solid var(--line);border-radius:6px;background:var(--bg);text-align:right}
#udx .out{display:grid;grid-template-columns:auto auto;gap:3px 10px;font-variant-numeric:tabular-nums}#udx .out dd{margin:0;text-align:right;font-weight:700}#udx .out dt{font-weight:400;color:var(--mut)}
#udx .lk{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:9px;align-items:center}#udx .lk span{flex:0 0 118px;color:var(--mut);font-size:13px}
#udx .ds{display:inline-flex;gap:3px;vertical-align:middle}#udx .ds i{width:8px;height:8px;border-radius:50%;border:1px solid var(--mut2)}#udx .ds i.f{background:var(--up);border-color:var(--up)}
#udx .tag{display:inline-block;padding:1px 8px;border-radius:5px;font-size:12.5px;font-weight:700;background:var(--chip);color:var(--mut);white-space:nowrap}#udx .tag.up{color:var(--up)}#udx .tag.dn{color:var(--dn)}#udx .tag.br{color:var(--brand)}
#udx .step{display:grid;grid-template-columns:30px minmax(0,1fr);gap:12px;margin-bottom:12px}#udx .step>.no{width:30px;height:30px;border-radius:50%;background:var(--brandbg);color:#1d1400;font-weight:700;display:grid;place-items:center;margin-top:12px}
#udx .q{font-size:16px;font-weight:700;margin:0 0 2px}#udx .ans{font-size:20px;font-weight:700;line-height:1.35;margin:0 0 8px}
#udx .it{display:grid;grid-template-columns:128px 118px 44px minmax(0,1fr) auto;gap:10px;align-items:center;padding:8px 6px;border-top:1px solid var(--grid);width:100%;text-align:left;cursor:pointer}#udx .it:hover{background:var(--chip)}#udx .it>*{min-width:0}
@media(max-width:900px){#udx .it,#udx .it.th{grid-template-columns:1fr auto auto}#udx .it .w{grid-column:1/-1}}
#udx .tg{display:grid;grid-template-columns:repeat(auto-fill,minmax(320px,1fr));gap:12px}#udx .it.th{grid-template-columns:150px 120px 92px minmax(0,1fr)}#udx .pick b{font-weight:700}#udx .money{display:grid;grid-template-columns:1fr 1fr;gap:18px}#udx .money button{display:flex;justify-content:space-between;gap:10px;width:100%;padding:5px 6px!important;border-top:1px solid var(--grid)!important;border-radius:0;color:var(--ink)}#udx .money button:hover{background:var(--chip)}
#udx .ck{display:grid;grid-template-columns:22px 1fr;gap:4px 8px;margin:0}#udx b,#udx span,#udx h1,#udx h2,#udx dt{color:inherit}#udx .it,#udx .step,#udx .card,#udx .hd,#udx .q,#udx .ans,#udx details{color:var(--ink)}#udx .ck .t.t{font-weight:700;color:var(--ink)}#udx .pri,#udx .ghost,#udx .pick{width:auto!important;display:inline-block!important}#udx .ck .s{display:block;font-size:12.5px;color:var(--mut)}#udx .ck>.dot{margin-top:3px}
#udx summary{cursor:pointer;font-weight:700;padding:10px 16px;background:var(--card);border-radius:10px;color:var(--ink)}#udx details{margin-bottom:12px}#udx details[open]>summary{margin-bottom:12px}#udx tr.cur td{background:var(--chip)}
#udx .fd>summary{padding:12px 16px}#udx .card .fd{margin:10px 0 0}#udx .card .fd>summary{background:var(--chip);padding:8px 12px;font-size:13px}
#udx button.tc{display:flex;flex-direction:column;gap:6px;text-align:left;padding:14px 16px;background:var(--card);border:1px solid transparent;color:var(--ink);width:100%}#udx button.tc:hover{border-color:var(--brand)}#udx .tc .tt{display:flex;justify-content:space-between;font-size:18px;font-weight:700;line-height:1.3}#udx .tc .ft{color:var(--mut);font-size:13px}
#udx .vs{display:grid;grid-template-columns:repeat(auto-fit,minmax(135px,1fr));gap:10px 16px}#udx .vs>div>span{display:block}#udx .vs .vn{font-size:17px;color:var(--ink);font-variant-numeric:tabular-nums}#udx .vs .vn .na{font-size:14px}
#udx .na{color:var(--mut);font-size:13px}#udx th button{color:var(--mut);font-weight:500}#udx th[aria-sort] button{color:var(--ink);font-weight:700}#udx .vt td.nv{text-align:left;color:var(--mut);font-size:13px;white-space:normal}#udx .ws{display:block;width:130px;height:36px}#udx .wl.wl{color:var(--im);font-weight:700}#udx .wt td{padding:6px 8px}#udx .wt td.sp{text-align:left}#udx .wk i{display:inline-block;width:18px;border-top:3px solid;vertical-align:middle;margin:0 5px 0 14px}#udx .wk i:first-child{margin-left:0}#udx #udx-wv{cursor:crosshair}#udx .so{display:none}
@media(max-width:900px){#udx .so{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin:8px 0}#udx .vt thead{display:none}#udx .vt,#udx .vt tbody{display:block}#udx .vt tr{display:grid;grid-template-columns:1fr 1fr 1fr;gap:6px 10px;padding:10px 4px;border-bottom:1px solid var(--grid)}#udx .vt td{display:block;border:0;padding:0;text-align:left;white-space:normal}#udx .vt td.nm{grid-column:1/3}#udx .vt td.nv{grid-column:1/-1}#udx .vt td.sp .ws{width:100%;max-width:130px}#udx .vt td[data-l]::before{content:attr(data-l);display:block;font-size:12px;color:var(--mut)}#udx .r2{grid-template-columns:minmax(0,1fr)!important}}
#udx .tip3{display:flex;flex-wrap:wrap;gap:8px;margin:8px 0}#udx .pick{padding:5px 11px!important;border:1px solid var(--line)!important;border-radius:6px;color:var(--ink)}#udx .pick[aria-pressed=true]{background:var(--brandbg);color:#1d1400;font-weight:700}
#udx ul{margin:0;padding-left:18px;list-style:disc}#udx li{margin-bottom:5px}#udx .key{display:inline-block;width:10px;height:10px;border-radius:2px;margin:0 5px 0 12px}#udx .key:first-child{margin-left:0}
#udx-tip{position:fixed;z-index:60;pointer-events:none;background:#111;color:#fff;padding:5px 9px;border-radius:5px;font:12.5px/1.4 "Noto Sans TC","Microsoft JhengHei",sans-serif;display:none;max-width:320px}
#udx-pill{position:fixed;top:9px;left:860px;z-index:39;padding:5px 13px;border-radius:6px;background:#ffa500;color:#1d1400;font:700 13px/1.5 "Noto Sans TC","Microsoft JhengHei",sans-serif;letter-spacing:0;border:0;cursor:pointer;white-space:nowrap}
@media(max-width:900px){#udx-pill{top:auto;bottom:54px;left:12px!important}}`;

  /* ---------- 估值趨勢圖（單檔判斷，點開才畫） ---------- */
  // 某一天能看到的估值：只用當天以前、180 天內的預估。算法跟 valOf 相同，基期年 4 月換
  function valAt(fc, day, p) {
    const y = +day.slice(0, 4) - (+day.slice(4, 6) < 4 ? 1 : 0), t = dayNo(day), A = fc[y] || {}, B = fc[y + 1] || {}, ok = k => { const n = t - dayNo(k); return n >= 0 && n <= 180; };
    const o = { day, p, any: Object.values(fc).some(f => Object.keys(f).some(k => ok(k) && num(f[k]) != null)) }, D = Object.keys(B).filter(k => ok(k) && num(A[k]) != null && num(B[k]) != null).sort(), z = D[D.length - 1];
    if (!z) return o;
    const v = valOf(p, { y, last: null, b: null, u: D.filter(k => dayNo(z) - dayNo(k) <= 7).map(k => [k, num(A[k]), num(B[k])]) });
    return Object.assign(o, { e0: v.e0, e1: v.e1, pe: v.pe, g: v.g, gr: v.gr, peg: v.peg });
  }
  const TRP = [
    { t: '股價', h: 186, L: [['p', '--ink', '收盤價']] },
    { t: '法人預估每股盈餘（元）', h: 116, step: 1, L: [['e1', '--fa', '明年'], ['e0', '--mut', '今年', 1]] },
    { t: '本益比（明年預估）', h: 110, L: [['pe', '--ink', '倍']] },
    { t: '隱含成長和法人成長', h: 140, pct: 1, cap: [-0.5, 1.5], L: [['g', '--im', '股價隱含，5 年平均'], ['gr', '--fa', '法人預估，明年', 1]] },
    { t: 'PEG', h: 112, cap: [0, 6], L: [['peg', '--ink', '超過 6 會切掉']] }];
  const ymd = z => `${z.slice(0, 4)}/${+z.slice(4, 6)}/${+z.slice(6, 8)}`;
  async function paintTrend() {
    const el = document.getElementById('udx-tr'), c = S.code, o = S.data[c]; if (!el || !o) return;
    const say = t => { el.innerHTML = `<p class="mut">${t}</p>`; S.trPick = null; };
    if (!o.x) return say('讀取中…'); const fc = o.x.fc; if (!fc) return say('讀不到法人預估，稍後再試。');
    if (!o.dl) { say('讀取每日股價…'); try { const r = await fo.call(window, RAW + 's/' + c + '.json'); const j = r.ok ? await r.json() : { d: [], c: [] }; o.dl = j.d.map((d, i) => [d.replace(/-/g, ''), num(j.c[i])]).filter(a => a[1]); } catch (e) { say('讀不到每日股價，稍後再試。'); return; } if (S.code !== c || S.tab !== 'judge') return; }
    paintTrend2();
  }
  function paintTrend2() {
    const el = document.getElementById('udx-tr'), c = S.code, o = S.data[c]; if (!el || !o || !o.x || !o.x.fc || !o.dl) return;
    const fc = o.x.fc, dl = o.dl.slice(), lt = dl[dl.length - 1]; if (o.x.close && o.x.date && (!lt || o.x.date > lt[0])) dl.push([o.x.date, o.x.close]);
    const R = dl.length > 1 ? S.trng || 'd' : 'm', end = dl.length ? dl[dl.length - 1] : null, eom = m => m + String(new Date(+m.slice(0, 4), +m.slice(4), 0).getDate()).padStart(2, '0');
    const mo = Object.keys(o.px).filter(k => k >= '202408' && num(o.px[k])).sort().map(k => end && k === end[0].slice(0, 6) ? end : [eom(k), num(o.px[k])]), P = (R === 'd' ? dl : mo).map(([d, p]) => valAt(fc, d, p));
    if (P.length < 2) { el.innerHTML = '<p class="mut">股價資料不足，畫不出來。</p>'; return; }
    // 每個年度的第一份預估
    const first = Object.keys(fc).map(y => [y, Object.keys(fc[y]).filter(k => num(fc[y][k]) != null).sort()[0]]).filter(f => f[1]), Y1 = String(baseY() + 1), z = (first.find(f => f[0] === Y1) || [])[1];
    let note = `目前沒有 ${Y1} 年的法人預估。`;
    if (z) { const i = dl.findIndex(a => a[0] >= z), sg1 = v => `<b class="${cls(v)}">${pct(v)}</b>`; note = `第一份 ${Y1} 年預估在 ${ymd(z)}。` + (dl.length && z >= dl[0][0] && i >= 20 ? `出現前 20 個交易日 ${sg1(dl[i][1] / dl[i - 20][1] - 1)}，出現後到現在 ${sg1(end[1] / dl[i][1] - 1)}。` : ''); }
    el.innerHTML = `<p>${note}</p><div class="trb"><button class="pick sm" data-trng="d" aria-pressed="${R === 'd'}">近半年，每日</button><button class="pick sm" data-trng="m" aria-pressed="${R === 'm'}">兩年多，每月</button></div><div class="trr"></div>${TRP.map(q => `<p class="trt"><b>${q.t}</b>${q.L.map(l => `<span class="sm mut">${q.L.length > 1 ? `<i class="${l[3] ? 'd' : ''}" style="color:var(${l[1]})"></i>` : ''}${l[2]}</span>`).join('')}</p><svg class="trs" height="${q.h}" role="img" aria-label="${q.t}趨勢"></svg>`).join('')}<p class="sm mut" style="margin-top:8px">灰底是沒有法人預估，或超過 180 天沒更新。直線是某一年度的預估第一次出現。每一天只用當天以前已發布的預估。每年 4 月換基期年度，本益比會跳一格；優分析只有 2025 年度以後的預估，更早算不出來。</p>`;
    const sv = [...el.querySelectorAll('svg')], W = sv[0].clientWidth; if (!W) return;
    const l = 2, r = 52, t0 = dayNo(P[0].day), t1 = dayNo(P[P.length - 1].day), X = d => l + (dayNo(d) - t0) / (t1 - t0) * (W - l - r), band = []; let b0 = null;
    P.forEach((p, i) => { if (!p.any && b0 == null) b0 = i; if (b0 != null && (p.any || i === P.length - 1)) { band.push([X(P[b0].day), X(p.day)]); b0 = null; } });
    const mk = {}; first.forEach(([y, d]) => { const n = dayNo(d); if (n >= t0 && n <= t1 && +y <= +Y1 + 1) (mk[d] = mk[d] || []).push(y.slice(2)); });
    sv.forEach((v, pi) => {
      const q = TRP[pi], T = pi ? 8 : 50, B = q.h - (pi === TRP.length - 1 ? 24 : 6), a = P.flatMap(p => q.L.map(k => p[k[0]])).filter(n => n != null); let g = band.map(b => `<rect x="${b[0]}" y="${T}" width="${Math.max(1, b[1] - b[0])}" height="${B - T}" fill="var(--grid)"/>`).join('');
      if (!a.length) { v.innerHTML = g + `<text x="${(W - r) / 2}" y="${(T + B) / 2 + 4}" text-anchor="middle">這段時間沒有可以計算的數字</text>`; return; }
      let lo = Math.min(...a), hi = Math.max(...a); if (q.cap) { lo = Math.min(Math.max(lo, q.cap[0]), q.cap[1]); hi = Math.max(Math.min(hi, q.cap[1]), q.cap[0]); } if (hi <= lo) { lo -= Math.abs(lo) * 0.05 + 0.05; hi += Math.abs(hi) * 0.05 + 0.05; }
      const pad = (hi - lo) * 0.08; lo -= pad; hi += pad; const Yy = n => B - (n - lo) / (hi - lo) * (B - T), raw = (hi - lo) / 3.6, mg = Math.pow(10, Math.floor(Math.log10(raw))), sp = [1, 2, 2.5, 5, 10].map(k => k * mg).find(k => k >= raw * 0.999);
      for (let n = Math.ceil(lo / sp) * sp; n <= hi; n += sp) g += `<line x1="${l}" x2="${W - r}" y1="${Yy(n)}" y2="${Yy(n)}" stroke="var(--line)" stroke-opacity=".6"/><text x="${W - r + 6}" y="${Yy(n) + 4}">${q.pct ? Math.round(n * 100) + '%' : (+n.toFixed(4)).toLocaleString('zh-TW', { maximumFractionDigits: 2 })}</text>`;
      const rx = [-99, -99, -99]; Object.keys(mk).sort().forEach(d => { const x = X(d); g += `<line x1="${x}" x2="${x}" y1="${T}" y2="${B}" stroke="var(--brand)" stroke-width="1.5"/>`; if (pi) return; const tx = mk[d].join('、') + ' 年度', w = tx.length * 9, e = x + w > W - r, x0 = e ? x - w : x; let k = [0, 1, 2].find(n => x0 > rx[n] + 4); if (k == null) k = 2; rx[k] = x0 + w; g += `<text x="${x + (e ? -3 : 3)}" y="${13 + k * 14}" text-anchor="${e ? 'end' : 'start'}" style="fill:var(--brand)">${tx}</text>`; });
      g += `<clipPath id="udx-c${pi}"><rect x="0" y="${T}" width="${W}" height="${B - T}"/></clipPath><g clip-path="url(#udx-c${pi})">`;
      q.L.forEach(k => { let d = '', on = 0; P.forEach(p => { const n = p[k[0]]; if (n == null) { on = 0; return; } const x = X(p.day).toFixed(1), y = Yy(n).toFixed(1); d += on ? (q.step ? `H${x}V${y}` : `L${x} ${y}`) : `M${x} ${y}h.1`; on = 1; }); g += `<path d="${d}" fill="none" stroke="var(${k[1]})" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"${k[3] ? ' stroke-dasharray="7 4"' : ''}/>`; }); g += '</g>';
      if (pi === TRP.length - 1) { const n = W < 500 ? 3 : 6; for (let i = 0; i <= n; i++) { const p = P[Math.round(i * (P.length - 1) / n)]; g += `<text x="${X(p.day)}" y="${q.h - 5}" text-anchor="${i === 0 ? 'start' : i === n ? 'end' : 'middle'}">${R === 'd' ? md(p.day) : p.day.slice(0, 4) + '/' + +p.day.slice(4, 6)}</text>`; } }
      v.innerHTML = g + `<line class="cx" y1="${T}" y2="${B}" stroke="var(--mut)"/>`;
    });
    const rd = el.querySelector('.trr'), show = p => { const x = X(p.day); el.querySelectorAll('.cx').forEach(n => { n.setAttribute('x1', x); n.setAttribute('x2', x); }); rd.innerHTML = [['日期', ymd(p.day)], ['股價', price(p.p)], ['本益比', p.pe ? p.pe.toFixed(1) + ' 倍' : '—'], ['隱含成長', pct(p.g).replace('+', '')], ['法人成長', pct(p.gr).replace('+', '')], ['PEG', f1(p.peg, 2)]].map(n => `<span class="mut">${n[0]} <b>${n[1]}</b></span>`).join(''); };
    show(P[P.length - 1]); S.trPick = x => { let b = P[0], m = 1e9; P.forEach(p => { const n = Math.abs(X(p.day) - x); if (n < m) { m = n; b = p; } }); show(b); };
  }

  /* ---------- 骨架 ---------- */
  let root, body, pill, tip;
  const TABS = [['today', '今天'], ['flow', '順風產業'], ['judge', '單檔判斷'], ['find', '找股票'], ['proof', '規則驗證']];
  function mount() {
    if (root || !document.body) return;
    const sEl = document.createElement('style'); sEl.textContent = CSS; document.head.appendChild(sEl);
    root = document.createElement('section'); root.id = 'udx'; root.setAttribute('aria-label', '決策台');
    root.innerHTML = `<div class="bar" role="tablist">${TABS.map(t => `<button class="tb" role="tab" data-tab="${t[0]}">${t[1]}</button>`).join('')}<input id="udx-q" placeholder="輸入代號，Enter" aria-label="輸入股票代號" inputmode="numeric"><button class="ghost" data-close>看原始頁面</button></div><div class="chips"></div><div class="body"></div>`;
    document.body.appendChild(root); body = root.querySelector('.body');
    tip = document.createElement('div'); tip.id = 'udx-tip'; document.body.appendChild(tip);
    pill = document.createElement('button'); pill.id = 'udx-pill'; pill.textContent = '決策台'; pill.title = '開關決策台（Alt+J）'; pill.onclick = () => toggle(!S.open); document.body.appendChild(pill);
    root.addEventListener('click', onClick);
    root.addEventListener('input', onInput);
    ['pointermove', 'pointerdown'].forEach(n => root.addEventListener(n, e => { const v = e.target.closest && e.target.closest('#udx-tr svg'); if (v && S.trPick) S.trPick(e.clientX - v.getBoundingClientRect().left); const q = e.target.closest && e.target.closest('#udx-wv'); if (q && S.wvPick) { const b = q.getBoundingClientRect(); S.wvPick(e.clientX - b.left, e.clientY - b.top); } }));
    root.addEventListener('mouseover', e => { const r = e.target.closest('.wt tr[data-code]'); if (S.wvRow && S.wvPick && document.getElementById('udx-wv') && (r || !e.target.closest('#udx-wv'))) { const c = r ? r.dataset.code : null; if (c !== S.wvC) { S.wvC = c; S.wvRow(c); } } else S.wvC = 0; });
    root.addEventListener('keydown', e => { if ((e.key === 'Enter' || e.key === ' ') && e.target.classList.contains('it')) { e.preventDefault(); e.target.click(); } });
    root.querySelector('#udx-q').addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter') { const v = e.target.value.trim(); if (/^\d{4,6}[A-Za-z]?$/.test(v)) { e.target.value = ''; S.tab = 'judge'; setCode(v.toUpperCase(), true); } else { e.target.select(); } } });
    // 在決策台輸入時，不觸發網站快捷鍵
    ['keydown', 'keyup', 'keypress'].forEach(t => root.addEventListener(t, e => { if (e.target.tagName === 'INPUT') e.stopPropagation(); }));
    document.addEventListener('keydown', e => { if (e.altKey && e.code === 'KeyJ') { e.preventDefault(); toggle(!S.open); } });
    document.addEventListener('mousemove', e => { const t = e.target.closest && e.target.closest('#udx [data-t]'); if (!t) { tip.style.display = 'none'; return; } tip.textContent = t.dataset.t; tip.style.display = 'block'; tip.style.left = Math.min(innerWidth - tip.offsetWidth - 8, e.clientX + 12) + 'px'; tip.style.top = Math.max(4, e.clientY - 34) + 'px'; });
    // 點側欄模組就讓出畫面；點「自動導航」則打開決策台
    document.addEventListener('click', e => { const li = e.target.closest && e.target.closest('li.ua-tab-item'); if (!li) return; toggle(/自動導航/.test(li.textContent)); }, true);
    let lw = 0; const place = () => { const s = document.querySelector('#dashboard-tab-container'); const b = s && s.getBoundingClientRect(); const l = innerWidth <= 900 ? 0 : b && b.width > 20 ? Math.round(b.right) : 56; if (l !== lw) { lw = l; root.style.left = l + 'px'; }
      const cp = document.querySelector('.copy-link-btn'), cb = cp && cp.getBoundingClientRect(); const px = (cb && cb.width ? Math.round(cb.right) : 830) + 16; if (pill.style.left !== px + 'px') pill.style.left = px + 'px'; };
    place(); setInterval(place, 700); addEventListener('resize', () => { place(); if (S.open && S.tab === 'judge') paint(); else if (S.open && S.tab === 'flow' && S.theme) drawWave(); });
  }
  const inLab = () => location.pathname.includes(LAB);
  const atHome = () => new RegExp('/' + LAB + '(/' + LAB + ')?/?$').test(location.pathname);
  function toggle(v) { S.open = v; root.classList.toggle('on', v); paintPill(); if (v) paint(); }
  function paintPill() {
    if (!pill) return; pill.style.display = inLab() ? '' : 'none'; if (!inLab() && S.open) { S.open = false; root.classList.remove('on'); }
    const o = S.data[S.code];
    pill.textContent = S.open ? '關閉決策台' : o && o.f ? `${S.code} ${nameOf(S.code)}　${o.f.s == null ? '—' : o.f.s}/8　${verdict(S.code, o).t}` : '開啟決策台';
  }
  function setCode(c, user) { if (!c || (S.code === c && !user)) return; S.code = c; if (root) load(); }
  async function load() {
    const c = S.code, tk = ++S.token; if (S.open) paint();
    loadFlow().then(() => { if (S.open && S.tab !== 'proof') paint(); paintPill(); }).catch(() => { if (S.open && S.tab !== 'proof') paint(); });
    if (!/^\d/.test(c) || (S.info[c] && S.info[c].country && S.info[c].country !== 'TW')) { S.err = '決策台目前只支援台股。'; paint(); return; }
    S.err = null;
    try { await core(c); } catch (e) { if (tk === S.token) { S.err = `${c} 讀不到資料（${e.message}）。確認代號，或稍後再試一次。`; paint(); } return; }
    if (tk !== S.token) return; paintPill(); paint();
    await extra(c); if (tk === S.token) { paintPill(); paint(); }
  }

  /* ---------- 畫面 ---------- */
  function paint() {
    if (!root || !S.open) return;
    root.querySelectorAll('.tb').forEach(b => b.setAttribute('aria-selected', b.dataset.tab === S.tab));
    const ch = root.querySelector('.chips'), L = mineList();
    ch.style.display = S.tab === 'judge' && L.length ? '' : 'none';
    ch.innerHTML = L.slice(0, 14).map(([c, n]) => `<button class="chip${c === S.code ? ' cur' : ''}" data-code="${esc(c)}">${esc(c)} ${esc(n)}</button>`).join('');
    ({ today: paintToday, flow: paintFlow, judge: paintJudge, find: paintFind, proof: paintProof })[S.tab]();
  }
  const mineList = () => { const m = new Map(favs()); st.extra.forEach(c => { if (!m.has(c)) m.set(c, nameOf(c)); }); holds().forEach(c => { if (!m.has(c)) m.set(c, nameOf(c)); }); return [...m]; };
  const dots = f => `<span class="ds" aria-label="${f.s} 分">${f.parts.map(p => `<i class="${p ? 'f' : ''}"></i>`).join('')}</span>`;
  const yi = v => (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(Math.round(v)).toLocaleString('zh-TW') + ' 億';
  const RANK = { sell: 0, buy: 1, keep: 2, wait: 3, no: 4, na: 5 };

  /* ---------- 今天 ---------- */
  async function checkMine() {
    if (S.busyMine) return; const L = mineList(), todo = L.filter(([c]) => !(S.data[c] && (S.data[c].x || S.data[c].fail))); if (!todo.length) return; S.busyMine = true;
    for (const [c] of todo) { try { await core(c); await extra(c); await wait(200); } catch (e) { S.data[c] = S.data[c] || { fail: 1 }; if (e.status === 403 || e.status === 429) break; } if (S.open && S.tab === 'today') drawToday(); }
    S.busyMine = false; if (S.open && S.tab === 'today') drawToday();
  }
  function paintToday() { drawToday(); checkMine(); autoScan(); }
  const envLine = F => `48 個產業裡，只有 ${F.env}% 近半年是漲的`.replace('只有 ', F.env < 40 ? '只有 ' : '有 ');
  const scanMsg = () => { const all = tails().flatMap(t => TH[t.t]), seen = new Set((st.scan && st.scan.day === today() && st.scan.seen) || []), left = all.filter(c => !seen.has(c)).length; return S.scan && S.scan.mode === 'tail' ? `正在替順風產業的股票打分數，還剩 ${left} 檔…` : left && S.scanErr ? esc(S.scanErr) : left ? `還有 ${left} 檔沒打分數` : ''; };
  function drawToday() {
    const keep = body.scrollTop, L = mineList(), F = S.flow, H = holds();
    const R = L.map(([c, n]) => { const o = S.data[c]; return { c, n: n || nameOf(c), o: o && o.f ? o : null, v: o && o.f ? verdict(c, o) : null, fail: o && o.fail }; });
    const hr = R.filter(r => isHold(r.c)), sell = hr.filter(r => r.v && r.v.k === 'sell'), wr = R.filter(r => !isHold(r.c));
    // 觀察清單：值不值得繼續花時間
    const wv = r => { const x = r.o.f.s; if (x == null) return ['資料不足', 'na', 3]; if (x >= BUY) return ['符合買進條件', 'buy', 0]; if (x <= SELL || wind(r.c) === 'head') return ['先移開', 'no', 2]; return ['繼續觀察', 'wait', 1]; };
    const line = (r, lab, k) => `<div class="it" role="button" tabindex="0" data-code="${esc(r.c)}"><b>${esc(r.c)} ${esc(r.n)}</b><b class="v-${k}">${lab}</b><span>${r.o.f.s == null ? '—' : r.o.f.s + ' 分'}</span><span class="sm mut w">${(r.v && r.v.why) || esc(plain(r.c, r.o))}</span><span>${windTag(r.c)}</span></div>`;
    const wOK = wr.filter(r => r.o).sort((a, b) => wv(b)[2] - wv(a)[2] || a.o.f.s - b.o.f.s), out = wOK.filter(r => wv(r)[2] === 2), busy = R.some(r => !r.o && !r.fail);
    const setup = !st.guideDone && L.length ? `<div class="card" style="margin-bottom:12px"><p class="q">有哪一檔是你真的買了的？點一下</p><p class="mut">下面是你在優分析右側的清單，目前全部當成「觀察」。標成持有的，之後符合賣出條件會排在最上面提醒你。</p><div class="tip3">${L.map(([c, n]) => `<button class="pick" data-pick="${esc(c)}" aria-pressed="${isHold(c)}">${esc(c)} ${esc(n)}</button>`).join('')}</div><button class="pri" data-done>${H.length ? `好了，持有 ${H.length} 檔` : '都只是觀察'}</button></div>` : '';
    // 1 淘汰
    const a1 = busy ? '正在檢查你的清單…' : sell.length ? `${sell.length} 檔持股符合賣出條件` : out.length ? `${H.length ? '持股都可以續抱；' : ''}觀察清單有 ${out.length} 檔可以先移開` : H.length ? '沒有要淘汰的，全部續抱' : '沒有要淘汰的';
    const s1 = `${hr.filter(r => r.o).sort((a, b) => RANK[a.v.k] - RANK[b.v.k]).map(r => line(r, r.v.t, r.v.k)).join('')}${wOK.length ? `${H.length ? '<p class="sm mut" style="margin-top:12px">觀察清單</p>' : ''}${out.map(r => line(r, wv(r)[0], wv(r)[1])).join('')}${wOK.length > out.length ? `<div style="margin-top:10px">${fold('watch', `其他觀察中的 ${wOK.length - out.length} 檔`, wOK.filter(r => !out.includes(r)).map(r => line(r, wv(r)[0], wv(r)[1])).join(''), '現在不用處理')}</div>` : ''}` : ''}${out.length ? '<p class="sm mut" style="margin-top:8px">「先移開」是分數在 4 分以下，或所屬產業逆風。不是永遠不看，等條件變好再加回來。</p>' : ''}`;
    // 2 順風產業
    const load = `<p class="mut">${S.flowErr ? '讀不到產業資料（' + esc(S.flowErr) + '），稍後重新整理。' : '正在整理產業強弱，第一次約需 20 秒…'}</p>`;
    let s2 = load, s3 = load;
    if (F) {
      const T = tails().sort(byBest), nw = T.filter(t => t.pw && t.pw !== 'tail');
      const row = t => { const p = picksOf(t.t).filter(h => h[3] >= BUY); return `<div class="it th" role="button" tabindex="0" data-theme="${t.t}"><b>${t.t}</b><b class="${cls(t.ab)}">近半年 ${sg(t.ab)}</b><span>${fTag(t.t)}</span><span class="sm w">${p.length ? `${p.length} 檔 7 分以上，點進去看估值` : '<span class="mut">點進去看個股估值</span>'}</span></div>`; };
      s2 = T.length ? `<p class="ans">有 ${T.length} 個：${T.slice(0, 4).map(t => t.t).join('、')}${T.length > 4 ? '等' : ''}</p><p class="mut">${envLine(F)}，${F.env < 40 ? '多數在跌、少數在漲，所以選對產業比平常更重要。' : F.env < 60 ? '漲跌互見。' : '多數產業都在漲。'}${nw.length ? `這週新加入：${nw.map(t => t.t).join('、')}。` : ''}</p>${T.slice(0, 6).map(row).join('')}<p style="margin-top:10px"><button class="ghost" data-tab="flow">看全部 ${T.length} 個順風產業和要避開的</button></p>` : `<p class="ans">現在沒有順風的產業</p><p class="mut">${envLine(F)}。這很少見，過去 14 年幾乎都出現在大跌的谷底附近，所以不用急著全部賣光，但也先不要急著買新的。</p>`;
      // 3 買：每個順風產業挑最好的一檔，自然分散
      const one = T.map(t => picksOf(t.t).filter(h => h[3] >= BUY && h[9] >= 30)[0]).filter(Boolean).slice(0, 8), more = 10 - H.length, m = scanMsg();
      s3 = `<p class="ans">${one.length ? `先研究這 ${one.length} 檔` : S.scan ? '正在找…' : T.length ? '順風產業裡目前沒有達標的' : '沒有順風產業，這一步先跳過'}</p>${one.length ? '<p class="mut">每個順風產業挑分數最高的一檔，這樣不會全押在同一個產業。</p>' : ''}${m ? `<p class="sm mut">${m}${!S.scan ? '　<button class="ghost sm" data-scantail>現在打分數</button>' : ''}</p>` : ''}${one.map(h => `<div class="it" role="button" tabindex="0" data-code="${esc(h[0])}"><b>${esc(h[0])} ${esc(h[1])}</b><b class="v-buy">符合買進條件</b><span>${h[3]} 分</span><span class="sm mut w">${T_OF[h[0]]}　近 3 個月營收比去年 ${pct(h[6])}，離一年高點 ${pct(h[8])}</span><span>${fTag(T_OF[h[0]])}</span></div>`).join('')}<p class="sm mut" style="margin-top:8px">點進去看「買多少、停損設哪」。${more > 0 ? `建議慢慢分散到 10 檔左右${H.length ? `，你目前持有 ${H.length} 檔` : ''}。` : `你已持有 ${H.length} 檔，先汰弱再買新的。`}單檔 3 個月上漲機率約五成，不要押一檔。</p>`;
    }
    body.innerHTML = `${setup}<div class="hd"><h1>今天要做的三件事</h1><span class="mut sm">產業資料到 ${F ? F.d.slice(5).replace('-', '/') : '—'}　規則每月底檢查一次，下次 ${nextCheck()}；中間只看停損</span></div>
<div class="step"><span class="no">1</span><div class="card"><p class="q">淘汰誰？</p><p class="ans ${sell.length ? 'v-sell' : ''}">${a1}</p>${s1}</div></div>
<div class="step"><span class="no">2</span><div class="card"><p class="q">現在順風的產業是哪些？</p>${s2}</div></div>
<div class="step"><span class="no">3</span><div class="card"><p class="q">可以買什麼？</p>${s3}</div></div>
<details ${st.why ? 'open' : ''} data-keep><summary>清單明細（${L.length} 檔）</summary><div class="card"><div class="tw"><table><thead><tr><th>股票</th><th>分數</th><th class="l">產業</th><th class="l">順逆風</th><th>現價</th><th>近 3 月營收年增</th><th>距一年高點</th><th>法人預估 3 個月變化</th><th>持有</th></tr></thead><tbody>${R.map(r => { if (!r.o) return `<tr><td>${esc(r.c)} ${esc(r.n)}</td><td class="l mut" colspan="8">${r.fail ? '讀不到資料' : '讀取中…'}</td></tr>`; const f = r.o.f, x = r.o.x || {}, e = x.rev && x.rev.chg, t = themeOf(r.c); return `<tr class="go" data-code="${esc(r.c)}"><td><b>${esc(r.c)} ${esc(r.n)}</b></td><td><b>${f.s == null ? '—' : f.s}</b></td><td class="l">${T_OF[r.c] || '未歸類'}</td><td class="l">${t ? wTag(t) : '—'}</td><td class="${cls(x.chg)}">${price(x.close || f.p)}</td><td class="${cls(f.y3)}">${pct(f.y3)}</td><td>${pct(f.hi == null ? null : f.hi - 1)}</td><td class="${cls(e)}">${pct(e, 1)}</td><td><input type="checkbox" data-h="${esc(r.c)}" ${isHold(r.c) ? 'checked' : ''} aria-label="持有 ${esc(r.c)}"></td></tr>`; }).join('')}</tbody></table></div></div></details>`;
    body.scrollTop = keep;
  }

  /* ---------- 資金流向 ---------- */
  function paintFlow() {
    const F = S.flow; if (!F) { body.innerHTML = `<div class="card"><p class="mut">${S.flowErr ? '讀不到資金資料（' + esc(S.flowErr) + '），稍後重新整理。' : '正在整理法人資金，第一次約需 20 秒…'}</p></div>`; if (!S.flowErr) loadFlow().catch(() => {}); return; }
    autoScan(); const keep = body.scrollTop, I = tails().sort(byBest), O = F.themes.filter(t => t.w === 'head' && t.big).sort((a, b) => a.rk - b.rk), gone = F.themes.filter(t => t.pw === 'tail' && t.w !== 'tail'), m = scanMsg(), mine = new Map(mineList());
    if (S.theme && !F.themes.some(t => t.t === S.theme)) S.theme = null;
    if (S.theme) { paintTheme(F, F.themes.find(x => x.t === S.theme)); body.scrollTop = keep; return; }
    const ORD = { tail: 0, side: 1, head: 2 }, all = [...F.themes].sort((a, b) => ORD[a.w] - ORD[b.w] || (b.rk || 0) - (a.rk || 0));
    // 外層只看產業：名稱、一句理由、檔數。個股全部收進產業裡
    const cardT = x => { const f = fundOf(x.t), n7 = picksOf(x.t).filter(h => h[3] >= BUY).length, w = TH[x.t].filter(c => mine.has(c)).length;
      return `<button class="card tc" data-theme="${x.t}"><span class="tt">${x.t}<span aria-hidden="true">›</span></span><span class="rs">近半年平均 ${sg(x.ab)}，強弱第 ${x.no} 名；法人近 20 日${x.n20 >= 0 ? '買超' : '賣超'} ${Math.abs(Math.round(x.n20)).toLocaleString('zh-TW')} 億。</span><span class="ft">${TH[x.t].length} 檔${n7 ? `，${n7} 檔 7 分以上` : ''}${w ? `，你的清單有 ${w} 檔` : ''}${f && f.k === 'good' ? ' ' + chip(FUND.good[0], 'up') : ''}${x.pw && x.pw !== 'tail' ? ' ' + chip('這週新加入', 'br') : ''}</span></button>`; };
    body.innerHTML = `<div class="hd"><h1>${I.length ? `現在有 ${I.length} 個順風產業` : '現在沒有順風的產業'}</h1><span class="mut sm">到 ${md(F.d)} 收盤</span></div>
<p style="margin-bottom:4px">${I.length ? '<b>怎麼用：</b>點一個產業，就會看到裡面每一檔的本益比、PEG 和股價隱含的成長。先從標「營收領先」的開始。' : '先不要急著買新的，只處理該賣的。過去 14 年，這種情況幾乎都出現在大跌的谷底附近，所以也不用急著全部賣光。'}</p>
<p class="mut" style="margin-bottom:10px">${envLine(F)}。${gone.length ? `這週退出順風：${gone.map(t => t.t).join('、')}。` : ''}${m}${m && !S.scan ? '　<button class="ghost sm" data-scantail>現在打分數</button>' : ''}</p>
<div class="tg" style="margin-bottom:12px">${I.map(cardT).join('')}</div>
${fold('avoid', `先避開的 ${O.length} 個逆風產業`, `<div class="card"><div class="tip3">${O.map(t => `<button class="pick" data-theme="${t.t}">${t.t}　<b class="dn">${t.s === 'out' ? '法人在賣' : '弱勢'}</b></button>`).join('')}</div><p class="sm mut">過去 14 年，逆風產業每一年的平均表現都比較差。手上有的先看分數，還沒買的先不要急。</p></div>`)}
${fold('map', '48 個產業的位置圖', `<div class="card"><p class="mut">越右邊近半年越強；越下面法人賣越多。圓越大成交越多，點圓就進到那個產業。</p>${quad(F, null)}<p class="sm mut" style="margin-top:6px">「法人」是外資加投信。成交金額太小的產業不顯示在圖上，全部產業的表格裡都有。</p></div>`)}
${fold('all', '全部 48 個產業', `<div class="card"><div class="tw"><table><thead><tr><th>產業</th><th class="l">順逆風</th><th>近半年比其他產業</th><th class="l">法人動向</th><th>近 5 日法人</th><th>近 20 日法人</th><th>20 日買超占成交</th><th class="l">20 日累計</th><th>20 日比大盤</th><th>在月線上</th><th>占大盤成交</th></tr></thead><tbody>${all.map(x => `<tr class="go" data-theme="${x.t}"><td><b>${x.t}</b></td><td class="l">${wTag(x)}</td><td class="${cls(x.rs)}">${sg(x.rs)}</td><td class="l">${stTag(x.s)}</td><td class="${cls(x.n5)}">${yi(x.n5)}</td><td class="${cls(x.n20)}">${yi(x.n20)}</td><td class="${cls(x.a20)}">${x.a20 > 0 ? '+' : ''}${x.a20}%</td><td class="l">${spark(x.line, 90, 22)}</td><td class="${cls(x.r20)}">${x.r20 > 0 ? '+' : ''}${x.r20}%</td><td>${x.br}%</td><td>${x.sh}%</td></tr>`).join('')}</tbody></table></div><p class="sm mut" style="margin-top:8px">產業由 415 檔股票組成，涵蓋約九成成交金額，並用 150 天股價連動性檢查過。資料來自證交所與櫃買中心。</p></div>`, '沒有順風的也可以點進去看估值')}`;
    body.scrollTop = keep;
  }
  // 進到某個產業：先看誰先漲，再看每一檔
  const COLS = [['st', '起漲先後'], ['gain', '這波漲幅'], ['off', '離高點'], ['pe', '本益比'], ['peg', 'PEG'], ['g', '隱含成長'], ['gr', '法人成長'], ['d2', '預估日期']];
  const wDay = (W, j) => md(S.wave.d[W.x + j]);
  // 起漲先後：跟龍頭差幾個交易日
  function wLag(W, m) { if (m[1] == null) return ['還沒起漲', 'mut']; const L = W.m.find(x => x[0] === W.L); if (m[0] === W.L) return ['龍頭', 'wl']; if (L[1] == null) return ['已起漲', '']; const g = m[1] - L[1]; return [g === 0 ? '同一天' : g < 0 ? `早 ${-g} 天` : `晚 ${g} 天`, '']; }
  function wSpark(W, m) {
    const a = m[5], v = a.filter(x => x != null), w = 130, h = 36; if (v.length < 2) return ''; const lo = Math.min(...v), hi = Math.max(...v), X = i => 3 + i / (a.length - 1) * (w - 6), Y = q => h - 4 - (hi === lo ? 0.5 : (q - lo) / (hi - lo)) * (h - 8), c = m[0] === W.L ? 'var(--im)' : 'var(--ink)', L = W.m.find(x => x[0] === W.L);
    const ln = (f, e) => { let d = ''; for (let i = f; i <= e; i++) if (a[i] != null) d += (d ? 'L' : 'M') + X(i).toFixed(1) + ' ' + Y(a[i]).toFixed(1); return d; };
    return `<svg class="ws" viewBox="0 0 ${w} ${h}" aria-hidden="true">${L[1] != null ? `<line x1="${X(L[1])}" x2="${X(L[1])}" y1="0" y2="${h}" stroke="var(--im)" stroke-dasharray="2 3"/>` : ''}<path d="${ln(0, a.length - 1)}" fill="none" stroke="var(--mut2)" stroke-width="1.4"/>${m[1] != null ? `<path d="${ln(m[1], Math.max(m[1], m[2]))}" fill="none" stroke="${c}" stroke-width="2"/><circle cx="${X(m[1])}" cy="${Y(a[m[1]])}" r="3" fill="${c}"/>` : ''}</svg>`;
  }
  function wSay(t, W) {
    const n = f => W.m.filter(m => m[0] !== W.L && f(m)).length, L = W.m.find(m => m[0] === W.L), nm = `<b>${W.L} ${esc(nameOf(W.L))}</b>`, D = S.wave.d;
    const head = W.small ? `近 ${D.length} 個交易日，這個產業沒有一波平均漲超過 25%。下面從 ${wDay(W, W.i)} 的低點看起。` : W.done ? `<b>上一波已經結束：</b>${wDay(W, W.i)} 到 ${wDay(W, W.k)} 平均漲 ${pct(W.g).slice(1)}，現在比高點低 ${pct(W.off).slice(1)}。` : `<b>還在漲勢中：</b>從 ${wDay(W, W.i)} 到 ${wDay(W, W.k)} 平均漲 ${pct(W.g).slice(1)}，${W.off > -0.005 ? '現在就在高點' : `現在比高點低 ${pct(W.off).slice(1)}`}。`;
    if (W.m.length < 2) return head; const no = n(m => m[1] == null);
    if (L[1] == null) return `${head}龍頭 ${nm} 還沒起漲，其他 ${n(m => m[1] != null)} 檔已經起漲。`;
    const e = n(m => m[1] != null && m[1] - L[1] < -3), z = n(m => m[1] != null && Math.abs(m[1] - L[1]) <= 3), l = n(m => m[1] != null && m[1] - L[1] > 3);
    return `${head}龍頭 ${nm} 在 ${wDay(W, L[1])} 起漲；${[[e, '檔更早'], [z, '檔差不多同時（前後 3 天）'], [l, '檔較晚'], [no, '檔還沒起漲']].filter(q => q[0]).map(q => q[0] + ' ' + q[1]).join('、')}。`;
  }
  // 疊圖：每一檔都從龍頭起漲那天（沒有就從這波低點）當 0% 開始比
  function drawWave() {
    const v = document.getElementById('udx-wv'), W = S.wave && S.wave.w[S.theme]; S.wvPick = null; if (!v || !W) return; const w = v.clientWidth, h = 240; if (!w) return;
    const L = W.m.find(m => m[0] === W.L), b = L[1] == null ? W.i : L[1], n = L[5].length, l = 2, r = 50, T = 20, B = h - 22, X = j => l + j / (n - 1) * (w - l - r);
    const Z = W.m.map(m => { const q = m[5].slice(); for (let i = q.length - 2; i >= 0; i--) if (q[i] == null) q[i] = q[i + 1]; return { c: m[0], y: q.map(x => x / q[b] - 1) }; }).filter(z => z.y.length === n), all = Z.flatMap(z => z.y); let lo = Math.min(...all), hi = Math.max(...all); const pad = (hi - lo) * 0.04 || 0.05; lo -= pad; hi += pad;
    const Y = q => B - (q - lo) / (hi - lo) * (B - T), raw = (hi - lo) / 4, mg = Math.pow(10, Math.floor(Math.log10(raw))), sp = [1, 2, 2.5, 5, 10].map(k => k * mg).find(k => k >= raw * 0.999), ln = z => z.y.map((q, j) => (j ? 'L' : 'M') + X(j).toFixed(1) + ' ' + Y(q).toFixed(1)).join(''); let g = '';
    for (let q = Math.ceil(lo / sp) * sp; q <= hi; q += sp) g += `<line x1="${l}" x2="${w - r}" y1="${Y(q)}" y2="${Y(q)}" stroke="var(--grid)"/><text x="${w - r + 6}" y="${Y(q) + 4}">${Math.abs(q) < 1e-9 ? '0%' : pct(q)}</text>`;
    Z.forEach(z => { if (z.c !== W.L) g += `<path d="${ln(z)}" fill="none" stroke="var(--mut2)" stroke-opacity=".75" stroke-width="1.2"/>`; });
    const e = X(b) > w * 0.6; g += `<line x1="${X(b)}" x2="${X(b)}" y1="${T - 4}" y2="${B}" stroke="var(--im)" stroke-dasharray="4 4"/><text x="${X(b) + (e ? -4 : 4)}" y="12" text-anchor="${e ? 'end' : 'start'}">${L[1] == null ? '這波低點' : '龍頭起漲'} ${wDay(W, b)}</text><path d="${ln(Z.find(z => z.c === W.L))}" fill="none" stroke="var(--im)" stroke-width="2.6"/><path class="hi" fill="none" stroke="var(--fa)" stroke-width="2.6"/><line class="cx" y1="${T}" y2="${B}" stroke="var(--mut)" stroke-opacity="0"/><circle class="pt" r="4" fill="var(--fa)" fill-opacity="0"/>`;
    const k = w < 500 ? 3 : 6; for (let i = 0; i <= k; i++) { const j = Math.round(i * (n - 1) / k); g += `<text x="${X(j)}" y="${h - 5}" text-anchor="${i === 0 ? 'start' : i === k ? 'end' : 'middle'}">${wDay(W, j)}</text>`; }
    v.innerHTML = g; const out = document.getElementById('udx-wr'), nm = z => `${z.c} ${esc(nameOf(z.c))}`, from = L[1] == null ? '跟這波低點那天比' : '跟龍頭起漲那天比', base = () => { const q = [...Z].sort((x, y) => y.y[n - 1] - x.y[n - 1]), one = z => `${nm(z)} <b class="${cls(z.y[n - 1])}">${pct(z.y[n - 1])}</b>`; out.innerHTML = Z.length < 2 ? '' : `現在${from}：最多 ${one(q[0])}，最少 ${one(q[q.length - 1])}。滑過圖上的線，看是哪一檔。`; };
    const mark = (z, j) => { const hi1 = v.querySelector('.hi'), cx = v.querySelector('.cx'), pt = v.querySelector('.pt'); hi1.setAttribute('d', z ? ln(z) : ''); const on = z && j != null; cx.setAttribute('stroke-opacity', on ? 0.6 : 0); pt.setAttribute('fill-opacity', on ? 1 : 0); if (on) { cx.setAttribute('x1', X(j)); cx.setAttribute('x2', X(j)); pt.setAttribute('cx', X(j)); pt.setAttribute('cy', Y(z.y[j])); } if (!z) return base(); const i = on ? j : n - 1; out.innerHTML = `${wDay(W, i)}　<b>${nm(z)}</b> ${from} <b class="${cls(z.y[i])}">${pct(z.y[i])}</b>`; };
    base(); S.wvPick = (x, y) => { const j = Math.max(0, Math.min(n - 1, Math.round((x - l) / (w - l - r) * (n - 1)))); mark(Z.reduce((p, z) => Math.abs(Y(z.y[j]) - y) < Math.abs(Y(p.y[j]) - y) ? z : p), j); };
    S.wvRow = c => mark(c ? Z.find(z => z.c === c) : null);
  }
  const howWave = `<ul><li><b>一波</b>：這個產業的成分股平均，從低點漲 25% 起算，從高點回 15% 就算結束。</li><li><b>起漲</b>：每一檔從自己的低點算起，第一次收盤高 15% 的那天。天數是交易日。</li><li><b>龍頭</b>：起漲前成交金額最大的那檔，不一定是公司最大的。</li><li><b>這波漲幅</b>是最低到最高，事後看才知道，不是買得到的報酬。除權息已還原。</li></ul><p style="margin-top:8px"><b>這些欄位有沒有用？</b>用 2012 年底到 2026 年 9 月，每個月底看一次，比之後 60 個交易日：</p><ul><li>還在漲勢中的產業，比全部股票平均多 0.7%；不在漲勢中的少 2.0%。</li><li>最早起漲的三分之一，比同產業平均多 0.9%；<b>還沒起漲的少 2.2%</b>，所以不要因為「還沒漲」就買。</li><li>是不是龍頭、本益比、PEG、隱含成長高低，看不出之後誰漲得多。這些用來看股價先反映了多少，不是買進理由。</li></ul><p class="sm mut" style="margin-top:6px">差距都不大，沒扣約 0.6% 的交易成本；產業名單是現在整理的，過去消失的公司沒算到。</p>`;
  function paintTheme(F, t) {
    loadVal(t.t); loadWave(); const f = fundOf(t.t), Y = baseY(), mine = new Set(mineList().map(m => m[0])), yy = `${Y + 1} 本益比`, FM = firmDB(), W = S.wave && S.wave.w[t.t], WM = new Map((W ? W.m : []).map(m => [m[0], m]));
    const tell = { tail: '14 年回測裡，這種產業之後 20 天平均多 0.9%，14 年有 11 年較好。', side: '回測裡，這種產業之後的表現跟平均差不多。', head: '14 年回測裡，逆風產業每一年的平均表現都比較差，先避開。' };
    const M = TH[t.t].filter(c => F.stk[c]).map(c => ({ c, k: F.stk[c], o: scoreOf(c) })).sort((a, b) => (b.k[6] * b.k[7]) - (a.k[6] * a.k[7]));
    const { k: sk, up } = S.sort, V = TH[t.t].map(c => { const q = valView(c, FM), m = WM.get(c); if (m) { q.m = m; q.r.st = m[1]; q.r.gain = m[3]; q.r.off = m[4]; } return q; }), R = V.map(q => q.r);
    V.sort((A, B) => { const a = A.r, b = B.r, x = a[sk] == null ? null : +a[sk], y = b[sk] == null ? null : +b[sk]; return x == null && y == null ? (b.pe != null) - (a.pe != null) || a.c - b.c : x == null ? 1 : y == null ? -1 : (up ? x - y : y - x) || (b.gain || 0) - (a.gain || 0); });
    const row = q => { const r = q.r, x = q.x, m = q.m, g = m && wLag(W, m), sub = [r.s != null ? `${r.s} 分` : '', mine.has(r.c) ? '在你的清單' : ''].filter(Boolean).join('　'), none = r.pe == null && r.peg == null && r.g == null && r.gr == null;
      return `<tr class="go" data-code="${r.c}"><td class="nm"><b>${r.c} ${esc(nameOf(r.c))}</b><br><span class="sm mut">收盤 ${x.p}${sub ? `　${sub}` : ''}</span></td>${W ? `<td class="sp">${m ? wSpark(W, m) : ''}</td><td data-l="起漲先後">${m ? `<span class="${g[1]}">${g[0]}</span>${m[1] != null ? `<br><span class="sm mut">${wDay(W, m[1])}</span>` : ''}` : '—'}</td><td data-l="這波漲幅" class="${m ? cls(m[3]) : ''}">${m ? pct(m[3]) : '—'}</td><td data-l="離高點">${m && m[4] != null ? (m[4] > -0.005 ? '在高點' : pct(m[4])) : '—'}</td>` : ''}${none ? `<td class="nv" colspan="5">${r.wait ? '讀取中' : q.why || '沒有法人預估'}</td>` : `<td data-l="${yy}">${x.pe}</td><td data-l="PEG">${x.peg}</td><td data-l="隱含成長">${x.g}</td><td data-l="法人成長">${x.gr}</td><td data-l="預估日期">${x.d}</td>`}</tr>`; };
    const left = R.filter(r => r.wait).length, bad = R.filter(r => r.bad).length, hot = R.filter(r => r.hot).length, can = R.filter(r => r.gap != null).length, th = (k, l) => `<th${sk === k ? ` aria-sort="${up ? 'ascending' : 'descending'}"` : ''}><button data-sort="${k}">${l}${sk === k ? (up ? ' ▲' : ' ▼') : ''}</button></th>`;
    const P = picksOf(t.t), pk = a => `<div class="tip3">${a.map(h => `<button class="pick" data-code="${h[0]}">${h[0]} ${esc(h[1])}　<b>${h[3]} 分</b></button>`).join('')}</div>`, p7 = P.filter(h => h[3] >= BUY), p6 = P.filter(h => h[3] === 6);
    body.innerHTML = `<p style="margin-bottom:8px"><button class="ghost" data-back>← 回所有產業</button></p><div class="hd"><h1>${t.t}</h1>${wTag(t)}${f ? chip(FUND[f.k][0], FUND[f.k][1]) : ''}<span class="mut sm">${TH[t.t].length} 檔，到 ${md(F.d)} 收盤</span></div>
<p style="margin-bottom:10px">${whyWind(t)}</p>
${W ? `<div class="card" style="margin-bottom:12px"><h2 style="font-size:16px">同產業誰先漲</h2><p>${wSay(t.t, W)}</p><p class="sm mut wk"><i style="color:var(--im)"></i>龍頭（起漲前成交最大）<i style="color:var(--fa)"></i>滑到的那檔<i style="color:var(--mut2)"></i>其他同業</p><svg id="udx-wv" class="trs" height="240" role="img" aria-label="${t.t}同業股價疊圖"></svg><p class="sm" id="udx-wr" aria-live="polite" style="min-height:1.5em;margin-top:4px"></p></div>` : S.wave ? '<p class="mut sm" style="margin-bottom:10px">今天的走勢資料還沒算好，先看估值。</p>' : ''}
<div class="card" style="margin-bottom:12px"><h2 style="font-size:16px">每一檔　<span class="mut" style="font-weight:400;font-size:14px">${left ? `估值讀取中，還剩 ${left} 檔` : can ? `算得出估值的 ${can} 檔裡，${hot} 檔是 🟡` : '這個產業目前沒有可以計算的預估'}</span></h2>
<p><b>怎麼看：</b>${W ? '先看起漲先後和離高點，還沒起漲的不要急著買。再看隱含成長：' : ''}🟡 表示股價隱含的成長不低於法人預估，也就是期待已經先反映，要多查證。</p>
<p class="sm mut">點欄位名稱可以換排序，點股票看單檔判斷。　<button class="pick sm" data-sort="gap" aria-pressed="${sk === 'gap'}">隱含低於法人最多的排前面</button></p>
<div class="so"><span class="mut sm">排序</span>${COLS.filter(([k]) => W || !['st', 'gain', 'off'].includes(k)).map(([k, l]) => `<button class="pick sm" data-sort="${k}" aria-pressed="${sk === k}">${k === 'pe' ? yy : l}${sk === k ? (up ? ' ▲' : ' ▼') : ''}</button>`).join('')}</div>
<div class="tw"><table class="vt wt"><thead><tr><th>股票</th>${W ? `<th class="l">走勢</th>${th('st', '起漲先後')}${th('gain', '這波漲幅')}${th('off', '離高點')}` : ''}${th('pe', yy)}${th('peg', 'PEG')}${th('g', '隱含成長')}${th('gr', '法人成長')}${th('d2', '預估日期')}</tr></thead><tbody>${V.map(row).join('')}</tbody></table></div>
${bad ? `<p style="margin-top:8px"><button class="ghost" data-reval>重新讀取失敗的 ${bad} 檔</button></p>` : ''}
${W ? fold('wave', '起漲怎麼算，這些欄位有沒有用', howWave) : ''}${fold('how', '估值怎麼算', howVal(Y))}</div>
${fold('chip', '分數和籌碼', `<div class="card">${p7.length ? `<p class="sm mut">符合買進條件</p>${pk(p7)}` : ''}${p6.length ? `<p class="sm mut">只差一項，可以放進觀察</p>${pk(p6)}` : ''}<div class="tw"><table><thead><tr><th>股票</th><th>現價</th><th>20 日漲跌</th><th>法人買超比</th><th class="l">狀態</th><th>分數</th></tr></thead><tbody>${M.map(m => `<tr class="go" data-code="${m.c}"><td><b>${m.c} ${esc(m.k[8])}</b></td><td class="${cls(m.k[1])}">${price(m.k[0])}</td><td class="${cls(m.k[3])}">${m.k[3] == null ? '—' : pct(m.k[3] / 100)}</td><td class="${cls(m.k[6])}">${m.k[6] > 0 ? '+' : ''}${m.k[6]}%</td><td class="l"><span class="sm mut">${m.k[4] ? '月線上' : '月線下'}</span></td><td><b>${m.o == null ? '—' : m.o}</b></td></tr>`).join('')}</tbody></table></div><p style="margin-top:10px">${S.busyT ? `<span class="mut">計算中 ${S.busyT}…</span>` : `<button class="ghost" data-score>算這 ${M.length} 檔的分數</button>`}</p></div>`, p7.length ? `${p7.length} 檔 7 分以上` : '')}
${fold('ind', '產業的法人、營收數字', `<div class="card"><dl class="out" style="margin:0 0 8px;max-width:440px"><dt>股價：近半年平均</dt><dd class="${cls(t.ab)}">${sg(t.ab)}</dd><dt>強弱排名</dt><dd>${t.no ? `第 ${t.no} 名，共 ${t.of} 個` : '成交太小，不排名'}</dd><dt>法人近 5 日</dt><dd class="${cls(t.n5)}">${yi(t.n5)}</dd><dt>法人近 20 日</dt><dd class="${cls(t.n20)}">${yi(t.n20)}</dd><dt>20 日漲跌比大盤</dt><dd class="${cls(t.r20)}">${t.r20 > 0 ? '+' : ''}${t.r20}%</dd><dt>營收在加速的公司</dt><dd>${f ? `${f.acc} / ${f.n} 檔` : '—'}</dd><dt>營收年增（中間那一檔）</dt><dd class="${f ? cls(f.med) : ''}">${f ? sg(Math.round(f.med)) : '—'}</dd></dl><p class="sm mut">${tell[t.w]}${t.top > 0.6 && M.length > 1 ? `成交有 ${Math.round(t.top * 100)}% 集中在一檔，其他成分股不一定跟著動。` : ''}</p></div>`)}`;
    drawWave();
  }
  async function scoreTheme() {
    if (S.busyT || !S.theme) return; const L = TH[S.theme].filter(c => !(S.data[c] && S.data[c].f)); let i = 0;
    await pooled(L, 1, async c => { S.busyT = `${++i}/${L.length}`; if (S.open && S.tab === 'flow') paintFlow(); try { await core(c); } catch (e) { if (e.status === 403 || e.status === 429) return false; } await wait(250); });
    S.busyT = null; if (S.open && S.tab === 'flow') paintFlow();
  }

  const LINKS = [['它靠什麼賺錢', [['公司簡介', '24800'], ['供應鏈', '45286'], ['小助理', '38364'], ['產業研究包', '5G_2']]], ['獲利還會往上嗎', [['月營收', 'monthly-revenue'], ['淡旺季', '41645'], ['短期動能', '41642'], ['未來展望', '41615'], ['逐字稿', '44308']]], ['市場預期多高', [['法人預估', '32845'], ['IBES預估', '40338'], ['股票評價', 'stock-valuation'], ['折現模型', '33165']]], ['跟同業比', [['同業比較', '27004'], ['財報熱圖', '38908'], ['財務比率', '27403']]], ['誰在買賣', [['K 線圖', '24005'], ['籌碼面', 'stockbasicinfo-fundflow'], ['董監持股', '26279']]]];

  /* ---------- 單檔判斷 ---------- */
  function checks(c, o) {
    const f = o.f, x = o.x || {}, t = themeOf(c), h = isHold(c), n = holds().filter(z => z !== c).length, stop = (st.pos[c] || {}).stop, rc = x.rev && x.rev.chg, p = x.close || f.p;
    const A = [];
    if (h) {
      A.push([f.s > SELL, '分數還在 5 分以上', `現在 ${f.s} 分，掉到 4 分就該賣`]);
      A.push([!!stop && p > stop, stop ? '股價在停損之上' : '還沒設停損', stop ? `現價 ${price(p)}，停損 ${price(stop)}` : '在右邊填停損價，之後會自動提醒']);
    } else A.push([f.s >= BUY, '分數有 7 分以上', `現在 ${f.s == null ? '—' : f.s} 分`]);
    A.push([!t ? null : h ? t.w !== 'head' : t.w === 'tail', h ? '所屬產業沒有逆風' : '所屬產業順風', t ? `${t.t}${WIND[t.w][0]}：${whyWind(t)}` : S.flow ? '這檔沒有歸到任何產業' : '讀取中']);
    if (!h) { A.push([o.capV >= 30, '規模夠大，賣得掉', o.capV ? `市值 ${money(o.capV)} 億` : '沒有資料']); A.push([n < 10, '持股還沒太多', `目前勾選 ${n} 檔，建議 10 檔左右`]); }
    A.push([rc == null ? null : rc > -0.01, '法人沒有調降獲利預估', rc == null ? '沒有足夠的預估可以比' : `近 3 個月${rc > 0.01 ? '上修' : rc < -0.01 ? '下修' : '持平'} ${pct(rc, 1)}`]);
    return A;
  }
  function paintJudge() {
    const c = S.code;
    if (!c) { body.innerHTML = '<div class="card"><h2>選一檔股票開始</h2><p class="mut">在右上角輸入代號，或點上方的持股。</p></div>'; return; }
    if (S.err) { body.innerHTML = `<div class="card"><p>${esc(S.err)}</p></div>`; return; }
    const o = S.data[c]; if (!o || !o.f) { body.innerHTML = `<div class="card"><p class="mut">正在讀取 ${esc(c)} ${esc(nameOf(c))}…</p></div>`; return; }
    const keep = body.scrollTop, f = o.f, x = o.x || {}, v = verdict(c, o), cs = conds(o), t = themeOf(c), s = f.s, h = isHold(c), A = checks(c, o), pass = A.filter(a => a[0]).length;
    const p = x.close || f.p, H = history(o, 60), done = H.trades.filter(z => !z.open), win = done.filter(z => z.b.p > z.a.p).length, rv = x.rev, rc = rv && rv.chg;
    const op = cs.slice(0, 5).filter(k => k.ok).length, sp = cs.slice(5).filter(k => k.ok).length;
    body.innerHTML = `
<div class="hd"><h1>${esc(c)} ${esc(nameOf(c))}</h1><span class="px ${cls(x.chg)}">${price(p)}${x.chg != null ? `　${pct(x.chg, 2)}` : ''}</span><span class="mut sm">${x.date ? `${x.date.slice(4, 6)}/${x.date.slice(6)} 收盤` : ''}</span>${t ? `<button class="ghost sm" data-theme="${t.t}">${t.t}　${WIND[t.w][0]}</button>` : ''}
<button class="ghost" style="margin-left:auto" data-hold aria-pressed="${h}">${h ? '☑' : '☐'} 我有持有</button></div>
<div class="row r4">
<div class="card"><p class="vd v-${v.k}" style="font-size:28px">${v.t}</p><p style="font-size:16px">${v.why || esc(plain(c, o))}</p>
<div class="seg" role="img" aria-label="${s == null ? '無分數' : s + ' 分，滿分 8 分'}">${Array.from({ length: 8 }, (_, i) => `<i class="${i < (s || 0) ? 'f' : ''}"></i>`).join('')}</div><p class="sm mut">${s == null ? '—' : s} 分，滿分 8 分。公司 ${op}/5，股價 ${sp}/3。7 分買，掉到 4 分賣。</p>
${s == null ? '' : `<p style="margin-top:12px">過去同樣 ${s} 分的股票，3 個月後平均 <b class="${cls(BT.av[s])}">${BT.av[s] > 0 ? '+' : ''}${BT.av[s]}%</b>，每 100 次有 ${BT.up[s]} 次上漲、${BT.dn[s]} 次跌超過 20%。</p>`}</div>
<div class="card"><h2>${h ? '持有檢查' : '買進前檢查'}　<span class="mut" style="font-weight:400">${pass}/${A.length} 項通過</span></h2><div class="ck">${A.map(a => `<span class="dot ${a[0] ? 'y' : 'n'}" aria-label="${a[0] ? '通過' : a[0] == null ? '無資料' : '未通過'}">${a[0] ? '✓' : a[0] == null ? '' : '✕'}</span><span><span class="t">${a[1]}</span><span class="s">${a[2]}</span></span>`).join('')}</div></div>
<div class="card" id="udx-size"></div></div>
${valCard(c)}
${fold('trend', '估值趨勢圖', '<div class="card" id="udx-tr"></div>', '股價、本益比、PEG、隱含成長，和法人預估哪天出現')}
<details ${st.why ? 'open' : ''} data-keep><summary>為什麼是 ${s == null ? '—' : s} 分</summary><div class="row r2" style="grid-template-columns:minmax(0,1.9fr) minmax(280px,1fr)">
<div class="card"><h2>8 項條件　<span class="mut" style="font-weight:400">左邊看公司，右邊看股價；點任一項看原始圖表</span></h2><div class="cg">${[0, 4, 1, 5, 2, 6, 3, 7].map(i => { const k = cs[i]; return `<button class="c" data-go="${k.to}"><span class="dot ${k.ok ? 'y' : 'n'}" aria-label="${k.ok ? '符合' : '不符合'}">${k.ok ? '✓' : '✕'}</span><span><span class="t">${k.n}</span><br><span class="s">${k.v}${k.ok ? '' : `<br>${k.need}`}</span></span>${spark(k.sp)}</button>`; }).join('')}</div></div>
<div class="card">${s == null ? '' : `<h2>各分數後 3 個月，比全體多或少</h2>${bucketChart(s)}`}<h2 style="margin-top:12px">法人預估獲利</h2>${!o.x ? '<p class="mut">讀取中…</p>' : rv.list.length ? `<p class="${cls(rc)}"><b>${rc == null ? '近 3 個月沒有可比的預估' : rc > 0.01 ? `上修 ${pct(rc, 1)}` : rc < -0.01 ? `下修 ${pct(rc, 1)}` : '大致持平'}</b></p><table><thead><tr><th>年度</th><th>約 3 個月前</th><th>現在</th></tr></thead><tbody>${rv.list.map(r => `<tr><td>${r.fy}</td><td>${f1(r.old, 2)}</td><td><b>${f1(r.now, 2)}</b></td></tr>`).join('')}</tbody></table>` : '<p class="mut">沒有法人預估，等於少一層外部檢查。</p>'}</div></div></details>
<div class="card" id="udx-guide" style="margin-bottom:12px"></div>
${fold('hist', '這檔過去 5 年照規則做會怎樣', `<div class="card"><p class="sm mut"><span class="key" style="background:var(--holdbg);outline:1px solid var(--up)"></span>規則持有期間　<span class="up">▲</span> 買進　<span class="dn">▼</span> 賣出　下方長條是每月分數</p>${histChart(H, 620)}
<p class="sm" style="margin-top:6px">${done.length ? `2011 年起完成 ${done.length} 次進出，${win} 次獲利，平均每次 ${pct(avg(done.map(z => z.b.p / z.a.p - 1)), 1)}（未扣成本）。` : '2011 年起沒有完成過一次進出。'}${H.open ? `目前規則持有中，${ym(H.open.a.i).slice(0, 4)}/${ym(H.open.a.i).slice(4)} 於 ${price(H.open.a.p)} 觸發。` : '目前規則是空手。'}</p></div>`)}
${fold('links', '想再查證，照問題找圖表', `<div class="card">${LINKS.map(([q, a]) => `<div class="lk"><span>${q}</span>${a.map(l => `<button class="ghost sm" data-go="${l[1]}">${l[0]}</button>`).join('')}</div>`).join('')}<p class="sm mut">只供參考，不影響分數：優分析列的目前本益比${f.peV ? ` ${f1(f.peV)} 倍` : ''}${f.pe == null ? '，歷史資料不足' : `，高於自己 5 年來 ${Math.round(f.pe * 100)}% 的時間`}。回測裡，本益比高低對後續報酬沒有預測力，所以沒有放進分數。</p></div>`)}`;
    paintSize(); paintGuide(); if (S.fold.trend) paintTrend(); body.scrollTop = keep;
  }
  function paintGuide() {
    const el = document.getElementById('udx-guide'); if (!el) return; const g = S.guide[S.code];
    if (!g) { el.innerHTML = `<h2>優分析導航重點</h2><p class="mut">這檔的導航要先在優分析開過才讀得到。</p><button class="ghost" data-go="${LAB}">開啟 ${esc(S.code)} 的導航</button>`; return; }
    const all = g.stages.flatMap(x => x.steps), bad = /風險|變數|利空|壓力|下修|分食|供過於求|過高|轉弱|隱憂|衰退|示警/; const risk = all.filter(x => bad.test(x.name + x.description)).slice(0, 4), key = all.filter(x => !risk.includes(x)).slice(0, 4);
    const li = a => `<ul>${a.map(x => `<li><b>${esc(x.name)}</b>：${esc(x.description)}</li>`).join('')}</ul>`;
    el.innerHTML = `<h2>先看可能錯在哪</h2>${risk.length ? li(risk) : '<p class="mut">導航內容沒有提到明顯風險，不代表沒有風險。</p>'}<h2 style="margin-top:12px">再看成長理由</h2>${li(key)}<p class="sm mut">整理自優分析導航 ${all.length} 個步驟，依關鍵字分類。</p>`;
  }
  function paintSize() {
    const el = document.getElementById('udx-size'); if (!el) return; const c = S.code, o = S.data[c], x = o.x || {}, p = x.close || o.f.p, ps = st.pos[c] || {}, h = isHold(c);
    const low = x.low10 && x.low10 < p * 0.95 ? x.low10 : p * 0.92, stopD = Math.max(low, p * 0.85), round = v => +v.toFixed(v < 100 ? 2 : 1);
    const en = ps.entry || p, sp = ps.stop || round(ps.entry ? ps.entry * 0.92 : stopD);
    el.innerHTML = `<h2>${h ? '持有部位與停損' : '如果要買，買多少'}</h2><div class="fm"><label for="udx-cap">總資金（元）</label><input id="udx-cap" data-f="capital" inputmode="numeric" value="${esc(st.capital)}" placeholder="例如 1000000"><label for="udx-risk">單筆最多虧（%）</label><input id="udx-risk" data-f="risk" inputmode="decimal" value="${esc(st.risk)}"><label for="udx-en">${h ? '我的成本' : '進場價'}</label><input id="udx-en" data-f="entry" inputmode="decimal" value="${en}"><label for="udx-st">停損價</label><input id="udx-st" data-f="stop" inputmode="decimal" value="${sp}"></div><div id="udx-out"></div>`; calc();
  }
  function calc() {
    const g = id => num(String((document.getElementById(id) || {}).value || '').replace(/,/g, '')), out = document.getElementById('udx-out'); if (!out) return;
    const cap = g('udx-cap'), rk = g('udx-risk'), en = g('udx-en'), sp = g('udx-st'), o = S.data[S.code], h = isHold(S.code), p = (o.x && o.x.close) || o.f.p, D = (en - sp) / en;
    if (!en || !sp || sp >= en) { out.innerHTML = `<p class="mut">${sp >= en && sp ? '停損價高於成本，代表這筆已經鎖住獲利，不需要再算可買股數。' : '填入價格與停損價。'}</p>`; return; }
    const rows = [['停損距離', pct(-D, 1)], ['漲到這裡，停損移到成本', price(en + 2 * (en - sp))]]; let note = '';
    if (h) rows.unshift(['目前損益', `<span class="${cls(p / en - 1)}">${pct(p / en - 1, 1)}</span>`]);
    if (cap > 0 && rk > 0) { const byR = cap * rk / 100 / (en - sp), byW = cap * 0.1 / en, n = Math.floor(Math.min(byR, byW)); rows.unshift([h ? '合理股數上限' : '最多可買', `${money(n)} 股${n >= 1000 ? `（${(n / 1000).toFixed(1)} 張）` : ''}`], ['投入金額', money(n * en) + ' 元'], ['停損時虧損', money(n * (en - sp)) + ' 元']); note = byW < byR ? '已用單檔 10% 資金上限。' : `受單筆虧損 ${rk}% 限制。`; } else note = '填入總資金就會算出股數。資金只存在這個瀏覽器。';
    if (D > 0.15) note += '停損距離超過 15%，代表進場點離支撐太遠。'; if (!h && o.f.s != null && o.f.s < BUY) note += '目前不符合買進條件，這裡只是試算。';
    out.innerHTML = `<dl class="out" style="margin:0 0 8px">${rows.map(r => `<dt>${r[0]}</dt><dd>${r[1]}</dd>`).join('')}</dl><p class="sm mut">${note}</p>${h && !(st.pos[S.code] || {}).stop ? '<button class="pri" data-setstop>用這個當我的停損</button>' : ''}`;
  }

  /* ---------- 找股票 ---------- */
  async function pool() {
    if (S.pool && S.pool.day === today()) return S.pool;
    const [A, B] = await Promise.allSettled([getJ('OrderVisibilitySingleRankings'), getJ('DynamicTable2_120HighRankings')]); if (A.status !== 'fulfilled') throw A.reason;
    const hi = new Set(B.status === 'fulfilled' ? B.value.data.data.map(r => r.stock_code) : []);
    const list = A.value.data.data.filter(r => /^\d{4}$/.test(r.stock_code) && num(r.ua70030_cp) > 20 && num(r.ua70030_cp) > num(r.ua70263_cp)).map(r => ({ c: r.stock_code, n: r.stock_name, ind: r.ua80444_cp, y: num(r.ua70030_cp), w: ({ tail: 12, head: -4 }[wind(r.stock_code)] || 0) + (hi.has(r.stock_code) ? 8 : 0) + (/向上/.test(r.ua70273_cp) ? 2 : 0) + (/大幅向上/.test(r.ua70273_cp) ? 1 : 0) + (r.ua70300_cp === '向下' ? 2 : r.ua70300_cp === '持平' ? 1 : 0) }));
    list.sort((a, b) => b.w - a.w || (+a.c * 7919 % 10007) - (+b.c * 7919 % 10007));
    const M = new Map(A.value.data.data.map(r => [r.stock_code, r])), m = {};
    Object.keys(TH).forEach(t => { const a = TH[t].map(c => M.get(c)).filter(r => r && num(r.ua70030_cp) != null && num(r.ua70263_cp) != null), y = a.map(r => num(r.ua70030_cp)).sort((p, q) => p - q); if (y.length) m[t] = { n: y.length, acc: a.filter(r => num(r.ua70030_cp) > num(r.ua70263_cp)).length, med: +((y[(y.length - 1) >> 1] + y[y.length >> 1]) / 2).toFixed(1) }; });
    st.fund = { day: today(), m }; save();
    return (S.pool = { day: today(), total: A.value.data.data.length, list });
  }
  // 每天第一次打開，自動替順風產業的成分股打分數；同時開多個分頁時只讓一個跑
  async function autoScan() {
    if (S.scan || S.autoWait || S.scanErr || document.hidden) return; S.autoWait = true;
    try {
      const had = !!S.flow; await loadFlow(); let z = {}, ch = !had; try { z = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch (e) { /* 略 */ }
      if (z.scan && z.scan.day === today() && z.scan.seen && z.scan.done > ((st.scan && st.scan.day === today() && st.scan.done) || 0)) { st.scan = z.scan; Object.assign(st.last, z.last); ch = true; }
      if (!st.fund || st.fund.day !== today()) { await pool(); ch = true; }
      const seen = new Set((st.scan && st.scan.day === today() && st.scan.seen) || []), left = tails().some(t => TH[t.t].some(c => !seen.has(c)));
      if (left && Date.now() - (z.lock || 0) > 20000) scan('tail'); else if (ch && S.open && (S.tab === 'today' || S.tab === 'flow')) (S.tab === 'today' ? drawToday : paintFlow)();
    } catch (e) { S.scanErr = '讀不到資料（' + e.message + '），稍後再試。'; } finally { S.autoWait = false; }
  }
  async function scan(mode) {
    if (S.scan) return; S.scan = { stop: false, mode }; S.scanErr = null; const show = () => { if (S.open && S.tab !== 'judge' && S.tab !== 'proof') ({ today: drawToday, flow: paintFlow, find: paintFind })[S.tab](); }; show();
    let P; try { await loadFlow().catch(() => {}); P = await pool(); } catch (e) { S.scan = null; S.scanErr = '讀不到全市場清單（' + e.message + '），稍後再試。'; show(); return; }
    if (!st.scan || st.scan.day !== today() || !st.scan.seen) st.scan = { day: today(), done: 0, seen: [], hit: [] };
    const seen = new Set(st.scan.seen), list = mode === 'tail' ? tails().sort(byBest).flatMap(t => TH[t.t].map(c => ({ c, n: nameOf(c), ind: t.t }))) : P.list, todo = list.filter(q => !seen.has(q.c)).slice(0, mode === 'tail' ? 300 : 100); let bad = 0, k = 0;
    await pooled(todo, 1, async q => {
      if (S.scan.stop) return false;
      try { const o = await core(q.c), f = o.f; if (f.s >= 6) st.scan.hit.push([q.c, q.n || o.name, q.ind, f.s, f.parts.map(Number).join(''), f.p, f.y3, f.gm, f.hi - 1, o.capV]); if (!mineList().some(m => m[0] === q.c) && q.c !== S.code) delete S.data[q.c]; bad = 0; } catch (e) { if (e.status === 403 || e.status === 429 || (e.status && ++bad > 5)) { S.scanErr = '優分析暫時拒絕讀取，已停下來。過 10 分鐘再繼續。'; return false; } if (e.net) return; }
      st.scan.seen.push(q.c); st.scan.done++; if (++k % 5 === 0) { st.lock = Date.now(); save(); show(); } await wait(280);
    });
    S.scan = null; st.lock = 0; save(); show();
  }
  function paintFind() {
    const q = st.scan && st.scan.day === today() && st.scan.seen ? st.scan : null, P = S.pool, run = !!S.scan, H = q ? hits().sort((a, b) => b[3] - a[3] || b[6] - a[6]) : [], B0 = H.filter(h => h[3] >= BUY), W = H.filter(h => h[3] < BUY), TW = B0.filter(h => wind(h[0]) === 'tail'), B = B0.filter(h => !TW.includes(h));
    const tbl = a => `<div class="tw"><table><thead><tr><th>股票</th><th class="l">產業</th><th class="l">順逆風</th><th>分數</th><th class="l">8 項條件</th><th>現價</th><th>近 3 月營收年增</th><th>毛利率年增</th><th>距一年高點</th><th>市值（億）</th></tr></thead><tbody>${a.map(h => `<tr class="go" data-code="${esc(h[0])}"><td><b>${esc(h[0])} ${esc(h[1])}</b></td><td class="l mut">${T_OF[h[0]] || esc(String(h[2] || '').split('、')[0])}</td><td class="l">${windTag(h[0]) || '—'}</td><td><b>${h[3]}</b></td><td class="l">${dots({ s: h[3], parts: [...h[4]].map(Number) })}</td><td>${price(h[5])}</td><td class="${cls(h[6])}">${pct(h[6])}</td><td class="${cls(h[7])}">${h[7] == null ? '—' : (h[7] > 0 ? '+' : '−') + Math.abs(h[7]).toFixed(1)}</td><td>${pct(h[8])}</td><td>${h[9] ? money(h[9]) : '—'}${h[9] && h[9] < 30 ? '（小）' : ''}</td></tr>`).join('')}</tbody></table></div>`;
    body.innerHTML = `<div class="card" style="margin-bottom:12px"><p class="vd">${q ? `已檢查 ${q.done} 檔，${B0.length} 檔符合買進條件，${TW.length} 檔順風` : '從全市場找符合買進條件的股票'}</p><p class="mut">先用月營收年增超過 20% 且正在加速，篩出${P ? ` ${P.list.length} 檔` : '候選'}，再逐檔算 8 項條件。順風產業、創高的股票先算，所以先掃的命中率較高。</p>
<p style="display:flex;gap:10px;align-items:center;margin-top:10px">${run ? '<button class="ghost" data-stop>停止</button>' : `<button class="pri" data-scan ${q && P && q.done >= P.list.length ? 'disabled' : ''}>${q && q.done ? '再掃 100 檔' : '開始掃描 100 檔'}</button>`}<span class="mut sm">${run ? '掃描中，可以先切到其他分頁' : '100 檔約需 1 分鐘，結果保留到今天結束'}</span></p>${S.scanErr ? `<p class="dn">${esc(S.scanErr)}</p>` : ''}</div>
${TW.length ? `<div class="card" style="margin-bottom:12px"><h2>先看這裡：7 分以上，而且順風</h2>${tbl(TW)}<p class="sm mut" style="margin-top:8px">順風代表所屬產業近半年強弱排前 30%、自己也在漲，而且法人沒有持續賣。它是提示，不影響分數。</p></div>` : ''}${B.length ? fold('find7', '7 分以上，但沒有順風', `<div class="card">${tbl(B)}<p class="sm mut" style="margin-top:8px">這是候選名單，不是買進順序。單檔 3 個月上漲機率約五成，要靠分散到 10 檔以上、並在掉到 4 分時賣出。</p></div>`, `${B.length} 檔`, !TW.length) : ''}${W.length ? fold('find6', '只差一項（6 分）', `<div class="card">${tbl(W)}</div>`, `${W.length} 檔`) : ''}`;
  }

  /* ---------- 規則驗證 ---------- */
  function paintProof() {
    const G = { '7 分以上': [], '5～6 分': [], '4 分以下': [] }, now = today(); const dn = d => dayNo(String(d));
    Object.values(st.log).forEach(m => Object.entries(m).forEach(([c, [d, p, s]]) => { const l = st.last[c]; if (!l || dn(l[0]) - dn(d) < 20) return; G[s >= BUY ? '7 分以上' : s > SELL ? '5～6 分' : '4 分以下'].push(l[1] / p - 1); }));
    const has = Object.values(G).some(a => a.length), cnt = Object.values(st.log).reduce((a, m) => a + Object.keys(m).length, 0);
    body.innerHTML = `<div class="card" style="margin-bottom:12px"><p class="vd">照規則年化 14.5%，全部持有年化 7.0%</p><p>7 分買、掉到 4 分賣，每月底檢查一次。用 169 檔沒參與挑選規則的股票，測 2011 年到 2026 年 11 月，已扣每邊 0.3% 成本。</p><p class="sm mut"><span class="key" style="background:var(--brand)"></span>照規則<span class="key" style="background:var(--mut2)"></span>全部持有</p>${yearChart()}<p class="sm">16 年有 12 年賺錢；最大回落 −30%。2015、2018、2025 年輸給全部持有，所以一年不如預期是正常的，不代表規則失效。</p></div>
${fold('p1', '分數越高，後續報酬越好', `<div class="card"><div class="tw"><table><thead><tr><th>分數</th><th>3 個月平均</th><th>比全體</th><th>上漲機率</th><th>跌逾 20%</th></tr></thead><tbody>${BT.ex.map((v, s) => `<tr><td>${s}</td><td>${BT.av[s] > 0 ? '+' : ''}${BT.av[s]}%</td><td class="${cls(v)}">${v > 0 ? '+' : ''}${v}</td><td>${BT.up[s]}%</td><td>${BT.dn[s]}%</td></tr>`).join('')}</tbody></table></div></div>`)}
${fold('p2', '要買幾檔才不靠運氣', `<div class="card"><div class="tw"><table><thead><tr><th>同時持有</th><th>年化中位數</th><th>較差的一成</th><th>贏過全部持有</th><th>最大回落</th></tr></thead><tbody><tr><td>3 檔</td><td>9.8%</td><td>2.5%</td><td>71%</td><td>−52%</td></tr><tr><td>5 檔</td><td>10.5%</td><td>5.5%</td><td>82%</td><td>−40%</td></tr><tr><td>10 檔</td><td>10.8%</td><td>8.1%</td><td>96%</td><td>−33%</td></tr><tr><td>15 檔</td><td>11.9%</td><td>10.1%</td><td>100%</td><td>−29%</td></tr></tbody></table></div><p class="sm mut" style="margin-top:8px">從符合條件的股票中隨機挑選，各模擬 300 次。</p>
<h2 style="margin-top:14px">測過沒用，所以沒放進分數</h2><p class="sm">本益比在自己 5 年低檔、高檔，都沒有預測力。過去一年已漲超過一倍的，也沒有比較好。</p></div>`)}
${fold('p3', '你的實際紀錄', `<div class="card">${has ? `<table><thead><tr><th>當時分數</th><th>筆數</th><th>至今平均</th><th>上漲比例</th></tr></thead><tbody>${Object.entries(G).map(([k, a]) => `<tr><td>${k}</td><td>${a.length}</td><td class="${cls(avg(a))}">${pct(avg(a), 1)}</td><td>${a.length ? Math.round(a.filter(v => v > 0).length / a.length * 100) + '%' : '—'}</td></tr>`).join('')}</tbody></table>` : `<p>已自動記下 ${cnt} 筆當月分數與股價。滿 20 天後再看過同一檔，這裡就會開始比較高分組和低分組的實際表現。</p>`}<p class="sm mut" style="margin-top:8px">高分組若連續半年輸給低分組，就該停用這套規則重新檢討。</p></div>`)}
${fold('p4', '順風、逆風的依據', `<div class="card"><p>用 48 個產業、2013 到 2026 年測試，看之後 20 個交易日比全部產業平均多或少。</p><table><thead><tr><th>產業</th><th>多或少</th><th>表現較好的年數</th></tr></thead><tbody><tr><td><b>順風</b>：近半年前 30%、自己在漲、法人沒持續賣</td><td class="up">+0.87%</td><td>11 / 14</td></tr><tr><td>普通</td><td>+0.10%</td><td>8 / 14</td></tr><tr><td><b>逆風</b>：法人持續賣，或近半年後 30%</td><td class="dn">−0.54%</td><td>0 / 14</td></tr></tbody></table><p class="sm mut" style="margin-top:8px">順風的定義是看過結果才選的，產業名單也是用現在的股票分的，所以順風的數字會偏樂觀，只當提示、不計分。單看「法人持續買」只多 0.31%，沒有達到事先訂好的標準。也測過「多數產業在跌時減少投入」，14 年下來報酬反而更低，所以不會因為大盤弱就叫你全部賣掉。「營收領先」是跟其他產業比，屬於輔助資訊，沒有單獨回測過。</p></div>`)}
${fold('p5', '這套規則的限制', `<div class="card"><ul><li>樣本是現在還在上市櫃的股票，已下市的沒算到，實際報酬會比回測低。</li><li>股價未還原股利，兩邊都少算；單月漲跌異常大的筆數已剔除。</li><li>每月檢查一次，沒有測盤中停損。停損價是你自己的風險上限，不是回測出來的。</li><li>過去有效不保證未來有效。這是規則的計算結果，不是投資建議。</li></ul></div>`)}`;
  }

  /* ---------- 事件 ---------- */
  function go(path) {
    const c = S.code; const el = [...document.querySelectorAll('.ua-tab-title[data-laboratory-id]')].find(e => e.dataset.laboratoryId === path);
    if (path !== LAB && c === S.siteCode && el) { el.click(); toggle(false); return; }
    location.assign(`/lab/dashboard/${LAB}/${path}?stock=${encodeURIComponent(c)}`);
  }
  function onClick(e) {
    const t = e.target.closest('button,[data-code],[data-theme],input'); if (!t) { const sm = e.target.closest('summary'); if (sm) { const D = sm.parentElement; if (D.dataset.fold) { S.fold[D.dataset.fold] = !D.open; if (D.dataset.fold === 'trend' && !D.open) setTimeout(paintTrend); } else { st.why = !D.open; save(); } } return; } const d = t.dataset;
    if (t.tagName === 'INPUT') { if (d.h) { st.hold[d.h] = t.checked; save(); if (t.checked) st.guideDone = true; save(); e.stopPropagation(); drawToday(); paintPill(); } return; }
    if (d.tab) { S.tab = d.tab; if (d.tab === 'flow') S.theme = null; paint(); body.scrollTop = 0; }
    else if ('back' in d) { S.theme = null; paint(); body.scrollTop = S.outTop || 0; }
    else if (d.sort) { S.sort = { k: d.sort, up: S.sort.k === d.sort ? !S.sort.up : !['d2', 'gain', 'off'].includes(d.sort) }; paintFlow(); }
    else if ('reval' in d) { S.vfail = {}; if (S.tab === 'judge') { const o = S.data[S.code]; if (o) o.x = null; load(); } else paintFlow(); }
    else if ('close' in d) toggle(false);
    else if (d.trng) { S.trng = d.trng; paintTrend(); }
    else if (d.theme) { S.outTop = S.tab === 'flow' && !S.theme ? body.scrollTop : 0; S.theme = d.theme; S.tab = 'flow'; paint(); body.scrollTop = 0; }
    else if (d.pick) { st.hold[d.pick] = !isHold(d.pick); save(); drawToday(); paintPill(); }
    else if ('done' in d) { st.guideDone = true; save(); body.scrollTop = 0; drawToday(); }
    else if ('setstop' in d) { const P = st.pos[S.code] = st.pos[S.code] || {}; P.entry = num(document.getElementById('udx-en').value); P.stop = num(document.getElementById('udx-st').value); save(); paint(); paintPill(); }
    else if ('score' in d) scoreTheme();
    else if ('hold' in d) { st.hold[S.code] = !isHold(S.code); save(); paint(); paintPill(); }
    else if (d.go) go(d.go);
    else if ('scantail' in d) scan('tail');
    else if ('scan' in d) scan('more');
    else if ('stop' in d) { if (S.scan) S.scan.stop = true; }
    else if (d.code) { S.tab = 'judge'; body.scrollTop = 0; setCode(d.code, true); }
  }
  function onInput(e) {
    const k = e.target.dataset.f; if (!k) return; const v = e.target.value.replace(/,/g, '').trim();
    if (k === 'capital' || k === 'risk') st[k] = v; else { const p = st.pos[S.code] = st.pos[S.code] || {}; if (num(v) > 0) p[k] = num(v); else delete p[k]; }
    save(); calc(); if (k === 'stop') paintPill();
  }

  /* ---------- 啟動 ---------- */
  S.engine = { feat, history, idx, calcFlow, dayRet, TH, pickF, valOf, implied, fcst, firmsOf, valView, valAt, calcWaves, wLag };
  function start() {
    mount(); let path = '';
    const q = new URLSearchParams(location.search).get('stock'); let init = q && /^\w+$/.test(q) ? q : null;
    if (!init) { try { const r = JSON.parse(localStorage.getItem('recent_stocks_24910') || '[]')[0]; if (r && r.country === 'TW') init = r.stock_code; } catch (e) { /* 略 */ } }
    if (init && !S.code) setCode(init); else if (S.code) load();
    if (inLab() && atHome()) toggle(true);
    // 以頁首實際顯示的股票為準（網站啟動時會先在背景載入預設股票，不能當成使用者選的）
    setInterval(() => {
      if (path !== location.pathname) { path = location.pathname; paintPill(); }
      const h = document.querySelector('.stock-number'), c = h && h.textContent.trim();
      if (c && /^\w+$/.test(c) && c !== S.siteCode) { const first = S.siteCode == null; S.siteCode = c; if (!first || !q) setCode(c); }
    }, 600);
    let n = 0; const w = setInterval(() => { if (favs().length || ++n > 20) { clearInterval(w); if (S.open) paint(); } }, 800);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
