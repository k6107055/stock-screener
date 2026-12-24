// ==UserScript==
// @name         優分析決策台
// @namespace    uanalyze-decision-desk
// @version      1.0.0
// @description  把優分析約 60 個模組收斂成一個判斷區：8 項經回測的條件、持股體檢、全市場找股票、部位試算
// @match        https://pro.uanalyze.com.tw/lab/dashboard/*
// @run-at       document-start
// @grant        none
// @noframes
// @updateURL    https://raw.githubusercontent.com/k6107055/stock-screener/main/tampermonkey/uanalyze-decision-desk.user.js
// @downloadURL  https://raw.githubusercontent.com/k6107055/stock-screener/main/tampermonkey/uanalyze-decision-desk.user.js
// ==/UserScript==
(function () {
  'use strict';
  if (window.__udx) return;
  const LAB = 'lynch-tengrower';
  const API = 'https://cronjob.uanalyze.com.tw/data_fetch/api/';
  const S = { code: null, siteCode: null, open: false, tab: 'judge', info: {}, guide: {}, data: {}, token: 0, scan: null };
  window.__udx = S;

  /* ---------- 儲存（只存在這台電腦的這個瀏覽器） ---------- */
  const KEY = 'udx_v1';
  let st = {};
  try { st = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch (e) { st = {}; }
  st = Object.assign({ hold: {}, extra: [], pos: {}, capital: '', risk: 1, auto: true, log: {}, last: {}, scan: null }, st);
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
      }
    } catch (e) { /* 格式不同就略過 */ }
  };
  const xo = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (m, u) {
    const url = String(u);
    if (/WebStockInfo\/|\/api\/guides\//.test(url)) this.addEventListener('load', () => {
      if (this.status === 200) seen(url, typeof this.response === 'string' ? this.response : JSON.stringify(this.response));
    });
    return xo.apply(this, arguments);
  };
  const fo = window.fetch;
  window.fetch = function (a) {
    const p = fo.apply(this, arguments);
    const url = String((a && a.url) || a);
    if (/WebStockInfo\/|\/api\/guides\//.test(url)) p.then(r => { if (r.ok) r.clone().text().then(b => seen(url, b)).catch(() => {}); }).catch(() => {});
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

  /* ---------- 抓資料 ---------- */
  const MAP = { px: 'ua70001_cp', rev: 'raw70004', opm: 'ua60026_cp', gm: 'ua60089_cp', inv: 'ua60161_cp', pe: 'ua70002_cp', cap: 'ua70161_cp' };
  async function getJ(path) { const r = await fo.call(window, API + path); if (!r.ok) { const e = new Error('HTTP ' + r.status); e.status = r.status; throw e; } return r.json(); }
  async function core(code) {
    const c = S.data[code]; if (c && c.day === today()) return c;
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
    const [F, K, C] = await Promise.allSettled([getJ('HustoricalForecastEPS_Value_Yearly/' + code), getJ('KLine_Daily_Weekly_Monthly/' + code), getJ('FundFlow_InstitutionalInvestors/' + code)]);
    const x = {};
    try { const m = {}; Object.values(F.value.data.data).forEach(v => { if (v && v.Data) m[v.ChineseAccount] = v.Data; }); x.rev = revise(m); } catch (e) { x.rev = { list: [], chg: null }; }
    try { const D = K.value.data.data.Daily, ks = Object.keys(D.DailyClose).sort(); x.date = ks[ks.length - 1]; x.close = num(D.DailyClose[x.date]); const pv = num(D.DailyClose[ks[ks.length - 2]]); x.chg = pv ? x.close / pv - 1 : null; x.low10 = Math.min(...Object.values(D.DailyLow).map(num).filter(v => v)); } catch (e) { /* 無日線 */ }
    try { const d = C.value.data.data; x.f20 = num(d.Big3TradingNetshares_Cumulative_20D_AsofTotalShares_latestonly); x.f60 = num(d.Big3TradingNetshares_Cumulative_60D_AsofTotalShares_latestonly); } catch (e) { /* 無籌碼 */ }
    o.x = x; return x;
  }

  /* ---------- 判決 ---------- */
  const favs = () => [...document.querySelectorAll('.my-fav-content li .stock')].map(e => { const t = e.textContent.trim().match(/(\d{4,6}[A-Z]?)\s*(.*)/); return t ? [t[1], t[2].trim()] : null; }).filter(Boolean);
  const isHold = c => st.hold[c] != null ? st.hold[c] : false;
  const nameOf = c => (S.info[c] && S.info[c].name) || (S.data[c] && S.data[c].name) || (favs().find(x => x[0] === c) || [])[1] || (st.last[c] || [])[3] || '';
  function verdict(c, o) {
    const s = o.f.s, h = isHold(c), p = (o.x && o.x.close) || o.f.p, stop = (st.pos[c] || {}).stop;
    if (s == null) return { k: 'na', t: '資料不足，不判斷', d: '缺少營收、財報或 12 個月股價，8 項條件無法完整計算。' };
    if (h && stop && p <= stop) return { k: 'sell', t: '已跌破你的停損價', d: `現價 ${price(p)} 低於停損 ${price(stop)}。價格停損優先於分數。` };
    if (h) return s <= SELL ? { k: 'sell', t: '符合賣出條件', d: `分數 ${s}，已掉到 ${SELL} 分以下。` } : { k: 'keep', t: '續抱', d: `分數 ${s}，高於賣出線 ${SELL} 分。` };
    if (s >= BUY) return { k: 'buy', t: '符合買進條件', d: `分數 ${s}，達到買進線 ${BUY} 分。` };
    if (s > SELL) return { k: 'wait', t: '等待，還差 ' + (BUY - s) + ' 項', d: `分數 ${s}，要到 ${BUY} 分才符合買進。` };
    return { k: 'no', t: '不符合買進條件', d: `分數 ${s}，離買進線 ${BUY} 分還差 ${BUY - s} 項。` };
  }

  /* ---------- 8 項條件的說明 ---------- */
  function conds(o) {
    const f = o.f, d = o; const R = (a, n) => { const e = idx(f.revM), z = []; for (let k = n - 1; k >= 0; k--) z.push(num(a[ym(e - k)])); return z; };
    const Q = a => { const y = +f.q.slice(0, 4), q = +f.q.slice(5), z = []; for (let k = 11; k >= 0; k--) z.push(num(a[qKey(y, q, k)])); return z; };
    const e = o.end, px = []; for (let k = 23; k >= 0; k--) px.push(num(d.px[ym(e - k)]));
    const y3 = []; for (let k = 23; k >= 0; k--) { const l = idx(f.revM) - k; let a = 0, b = 0, ok = 1; for (let j = 0; j < 3; j++) { const u = num(d.rev[ym(l - j)]), v = num(d.rev[ym(l - 12 - j)]); if (u == null || v == null) ok = 0; a += u; b += v; } y3.push(ok && b > 0 ? a / b - 1 : null); }
    const gap = v => v == null ? '' : pct(v / f.p - 1);
    return [
      { g: '營運', n: '營收加速', v: `近 3 月年增 ${pct(f.y3)}，近 12 月 ${pct(f.y12)}`, need: '近 3 月年增要高於近 12 月', sp: y3, to: 'monthly-revenue' },
      { g: '營運', n: '營收強勢', v: f.revhi ? `${+f.revM.slice(4)} 月營收創 24 個月新高` : `近 3 月年增 ${pct(f.y3)}，未創 24 月新高`, need: '近 3 月年增超過 20%，或單月創 24 個月新高', sp: R(d.rev, 24), to: 'monthly-revenue' },
      { g: '營運', n: '毛利率年增', v: `${f.q} ${f1(f.gmV)}%，去年同季 ${f1(f.gmY)}%`, need: '毛利率要高於去年同季', sp: Q(d.gm), to: '27403' },
      { g: '營運', n: '營益率年增', v: `${f.q} ${f1(f.opV)}%，去年同季 ${f1(f.opY)}%`, need: '營益率要高於去年同季', sp: Q(d.opm), to: '27403' },
      { g: '營運', n: '存銷比年降', v: `${f1(f.invV, 2)}，去年同季 ${f1(f.invY, 2)}`, need: '存貨營收比要低於去年同季', sp: Q(d.inv), to: '41642' },
      { g: '股價', n: '站上 10 月均線', v: `現價 ${price(f.p)}，均線 ${price(f.maV)}`, need: f.maNeed ? `要站上 ${price(f.maNeed)}（${gap(f.maNeed)}）` : '', sp: px, to: '24005' },
      { g: '股價', n: '離一年高點 15% 內', v: `距高點 ${pct(f.hi == null ? null : f.hi - 1)}`, need: f.hiV ? `要站上 ${price(f.hiV * 0.85)}（${gap(f.hiV * 0.85)}）` : '', sp: px, to: '24005' },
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

  /* ---------- 樣式 ---------- */
  const CSS = `
#udx{--bg:#f3f3f4;--card:#fff;--ink:#1d1d20;--mut:#66666e;--mut2:#a3a3ab;--line:#cfcfd5;--grid:#e6e6ea;--up:#cf2f35;--dn:#137a4b;--brand:#c47600;--brandbg:#ffa500;--holdbg:rgba(207,47,53,.10);--chip:#ececef;
position:fixed;top:48px;right:0;bottom:0;left:194px;z-index:40;background:var(--bg);color:var(--ink);font:14px/1.5 "Noto Sans TC","Microsoft JhengHei",sans-serif;letter-spacing:0;display:none;flex-direction:column}
body.dark #udx{--bg:#1d1d1f;--card:#29292c;--ink:#f1f1f3;--mut:#b0b0b8;--mut2:#7d7d86;--line:#4c4c53;--grid:#38383d;--up:#ff7276;--dn:#45cf90;--brand:#ffa500;--holdbg:rgba(255,114,118,.13);--chip:#38383d}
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
#udx .row{display:grid;gap:12px;margin-bottom:12px}#udx .r1{grid-template-columns:minmax(250px,1fr) minmax(430px,1.9fr) minmax(240px,1fr)}#udx .r2{grid-template-columns:minmax(0,1.9fr) minmax(290px,1fr)}#udx .r3{grid-template-columns:1fr 1fr}
@media(max-width:1240px){#udx .r1{grid-template-columns:1fr 1.6fr}#udx .r1>:last-child{grid-column:1/-1}}@media(max-width:900px){#udx{left:0}#udx .r1,#udx .r2,#udx .r3{grid-template-columns:minmax(0,1fr)}#udx .r1>*{grid-column:auto}#udx .cg{grid-template-columns:1fr!important}#udx .bar{overflow-x:auto}}
#udx .card{background:var(--card);border-radius:10px;padding:14px 16px;min-width:0}#udx h2{font-size:14px;font-weight:700;margin:0 0 8px;color:var(--ink);line-height:1.4}#udx p{margin:0 0 6px}
#udx p,#udx td,#udx li,#udx dd,#udx label,#udx .c,#udx .c .t,#udx .chip,#udx .ghost,#udx input{color:var(--ink)}#udx .mut,#udx p.mut,#udx td.mut{color:var(--mut)}#udx .sm{font-size:13px}#udx .up,#udx p.up,#udx td.up{color:var(--up)}#udx .dn,#udx p.dn,#udx td.dn{color:var(--dn)}#udx b{font-weight:700}
#udx .vd{font-size:23px;font-weight:700;line-height:1.3;margin:0 0 2px}#udx .v-buy.v-buy,#udx .v-keep.v-keep{color:var(--up)}#udx .v-sell.v-sell,#udx .v-no.v-no{color:var(--dn)}#udx .v-wait.v-wait{color:var(--brand)}#udx .v-na.v-na{color:var(--mut)}
#udx .seg{display:grid;grid-template-columns:repeat(8,1fr);gap:3px;margin:10px 0 2px}#udx .seg i{height:9px;border-radius:2px;background:var(--grid)}#udx .seg i.f{background:var(--brandbg)}
#udx .cg{display:grid;grid-template-columns:1fr 1fr;gap:0 18px}#udx .c{display:grid;grid-template-columns:18px 1fr 64px;gap:8px;align-items:center;text-align:left;width:100%;padding:6px 4px!important;border-top:1px solid var(--grid)!important;border-radius:0}#udx .c:hover{background:var(--chip)}
#udx .c .t{font-weight:700;line-height:1.35}#udx .c .s{font-size:12.5px;color:var(--mut);line-height:1.4}#udx .dot{width:16px;height:16px;border-radius:50%;display:grid;place-items:center;font-size:11px;font-weight:700;line-height:1}#udx .dot.y{background:var(--up);color:var(--card)}#udx .dot.n{border:1.5px solid var(--mut2);color:var(--mut)}
#udx .ch{display:block;overflow:visible}#udx .ch text{fill:var(--mut);font-size:11px}#udx .ch text.b{fill:var(--ink);font-weight:700}
#udx table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}#udx th,#udx td{padding:7px 8px;text-align:right;border-bottom:1px solid var(--grid);white-space:nowrap}#udx th{color:var(--mut);font-weight:500;font-size:13px}#udx th:first-child,#udx td:first-child,#udx .l{text-align:left}#udx tbody tr.go{cursor:pointer}#udx tbody tr.go:hover{background:var(--chip)}#udx .tw{overflow-x:auto}
#udx .fm{display:grid;grid-template-columns:auto 1fr;gap:6px 10px;align-items:center;margin-bottom:10px}#udx .fm input{width:100%;padding:5px 9px;border:1px solid var(--line);border-radius:6px;background:var(--bg);text-align:right}
#udx .out{display:grid;grid-template-columns:auto auto;gap:3px 10px;font-variant-numeric:tabular-nums}#udx .out dd{margin:0;text-align:right;font-weight:700}#udx .out dt{font-weight:400;color:var(--mut)}
#udx .lk{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:9px;align-items:center}#udx .lk span{flex:0 0 118px;color:var(--mut);font-size:13px}
#udx .ds{display:inline-flex;gap:3px;vertical-align:middle}#udx .ds i{width:8px;height:8px;border-radius:50%;border:1px solid var(--mut2)}#udx .ds i.f{background:var(--up);border-color:var(--up)}
#udx ul{margin:0;padding-left:18px;list-style:disc}#udx li{margin-bottom:5px}#udx .key{display:inline-block;width:10px;height:10px;border-radius:2px;margin:0 5px 0 12px}#udx .key:first-child{margin-left:0}
#udx-tip{position:fixed;z-index:60;pointer-events:none;background:#111;color:#fff;padding:5px 9px;border-radius:5px;font:12.5px/1.4 "Noto Sans TC","Microsoft JhengHei",sans-serif;display:none;max-width:320px}
#udx-pill{position:fixed;top:9px;left:860px;z-index:39;padding:5px 13px;border-radius:6px;background:#ffa500;color:#1d1400;font:700 13px/1.5 "Noto Sans TC","Microsoft JhengHei",sans-serif;letter-spacing:0;border:0;cursor:pointer;white-space:nowrap}
@media(max-width:900px){#udx-pill{top:auto;bottom:54px;left:12px!important}}`;

  /* ---------- 骨架 ---------- */
  let root, body, pill, tip;
  const TABS = [['judge', '單檔判斷'], ['mine', '持股體檢'], ['find', '找股票'], ['proof', '規則驗證']];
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
    root.querySelector('#udx-q').addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter') { const v = e.target.value.trim(); if (/^\d{4,6}[A-Za-z]?$/.test(v)) { e.target.value = ''; S.tab = 'judge'; setCode(v.toUpperCase(), true); } else { e.target.select(); } } });
    // 在決策台輸入時，不觸發網站快捷鍵
    ['keydown', 'keyup', 'keypress'].forEach(t => root.addEventListener(t, e => { if (e.target.tagName === 'INPUT') e.stopPropagation(); }));
    document.addEventListener('keydown', e => { if (e.altKey && e.code === 'KeyJ') { e.preventDefault(); toggle(!S.open); } });
    document.addEventListener('mousemove', e => { const t = e.target.closest && e.target.closest('#udx [data-t]'); if (!t) { tip.style.display = 'none'; return; } tip.textContent = t.dataset.t; tip.style.display = 'block'; tip.style.left = Math.min(innerWidth - tip.offsetWidth - 8, e.clientX + 12) + 'px'; tip.style.top = Math.max(4, e.clientY - 34) + 'px'; });
    // 點側欄模組就讓出畫面；點「自動導航」則打開決策台
    document.addEventListener('click', e => { const li = e.target.closest && e.target.closest('li.ua-tab-item'); if (!li) return; toggle(/自動導航/.test(li.textContent)); }, true);
    let lw = 0; const place = () => { const s = document.querySelector('#dashboard-tab-container'); const b = s && s.getBoundingClientRect(); const l = innerWidth <= 900 ? 0 : b && b.width > 20 ? Math.round(b.right) : 56; if (l !== lw) { lw = l; root.style.left = l + 'px'; }
      const cp = document.querySelector('.copy-link-btn'), cb = cp && cp.getBoundingClientRect(); const px = (cb && cb.width ? Math.round(cb.right) : 830) + 16; if (pill.style.left !== px + 'px') pill.style.left = px + 'px'; };
    place(); setInterval(place, 700); addEventListener('resize', () => { place(); if (S.open && S.tab === 'judge') paint(); });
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
    ({ judge: paintJudge, mine: paintMine, find: paintFind, proof: paintProof })[S.tab]();
  }
  const mineList = () => { const m = new Map(favs()); st.extra.forEach(c => { if (!m.has(c)) m.set(c, nameOf(c)); }); Object.keys(st.hold).forEach(c => { if (st.hold[c] && !m.has(c)) m.set(c, nameOf(c)); }); return [...m]; };

  const LINKS = [['它靠什麼賺錢', [['公司簡介', '24800'], ['供應鏈', '45286'], ['小助理', '38364'], ['產業研究包', '5G_2']]], ['獲利還會往上嗎', [['月營收', 'monthly-revenue'], ['淡旺季', '41645'], ['短期動能', '41642'], ['未來展望', '41615'], ['逐字稿', '44308']]], ['市場預期多高', [['法人預估', '32845'], ['IBES預估', '40338'], ['股票評價', 'stock-valuation'], ['折現模型', '33165']]], ['跟同業比', [['同業比較', '27004'], ['財報熱圖', '38908'], ['財務比率', '27403']]], ['誰在買賣', [['K 線圖', '24005'], ['籌碼面', 'stockbasicinfo-fundflow'], ['董監持股', '26279']]]];

  function paintJudge() {
    const c = S.code;
    if (!c) { body.innerHTML = '<div class="card"><h2>選一檔股票開始</h2><p class="mut">在右上角輸入代號，或點上方的持股。</p></div>'; return; }
    if (S.err) { body.innerHTML = `<div class="card"><p>${esc(S.err)}</p></div>`; return; }
    const o = S.data[c]; if (!o) { body.innerHTML = `<div class="card"><p class="mut">正在讀取 ${esc(c)} ${esc(nameOf(c))}…</p></div>`; return; }
    const keep = body.scrollTop, f = o.f, x = o.x || {}, v = verdict(c, o), cs = conds(o), inf = S.info[c] || {}, miss = cs.filter(k => !k.ok);
    const p = x.close || f.p, H = history(o, 60), done = H.trades.filter(t => !t.open), win = done.filter(t => t.b.p > t.a.p).length;
    const rv = x.rev, rc = rv && rv.chg, s = f.s;
    const op = cs.slice(0, 5).filter(k => k.ok).length, sp = cs.slice(5).filter(k => k.ok).length;
    const read = s == null ? '' : op >= 4 && sp === 0 ? '營運面強、股價面弱：基本面還好，但市場已經先賣。先查市場在怕什麼。' : op <= 1 && sp >= 2 ? '股價面強、營運面弱：漲勢還沒有營收與獲利支撐。' : op >= 4 && sp >= 2 ? '營運與股價同向，是歷史上報酬最好的組合。' : `營運面 ${op}/5，股價面 ${sp}/3。`;
    body.innerHTML = `
<div class="hd"><h1>${esc(c)} ${esc(nameOf(c))}</h1><span class="px ${cls(x.chg)}">${price(p)}${x.chg != null ? `　${pct(x.chg, 2)}` : ''}</span><span class="mut sm">${x.date ? `${x.date.slice(4, 6)}/${x.date.slice(6)} 收盤` : ''}　營收到 ${f.revM.slice(0, 4)}/${f.revM.slice(4)}　財報到 ${f.q}${inf.tags && inf.tags.length ? '　' + esc(inf.tags.slice(0, 3).join('、')) : ''}</span>
<button class="ghost" style="margin-left:auto" data-hold aria-pressed="${isHold(c)}">${isHold(c) ? '☑' : '☐'} 我有持有</button></div>
<div class="row r1">
<div class="card"><p class="vd v-${v.k}">${v.t}</p><p>${v.d}</p>
<div class="seg" role="img" aria-label="${s == null ? '無分數' : s + ' 分，滿分 8 分'}">${Array.from({ length: 8 }, (_, i) => `<i class="${i < (s || 0) ? 'f' : ''}"></i>`).join('')}</div><p class="sm mut" style="margin-bottom:10px">${read}</p>
${s == null ? '' : `<h2>同樣 ${s} 分的股票，之後 3 個月</h2>${bucketChart(s)}<p class="sm mut" style="margin-top:6px">平均 ${BT.av[s] > 0 ? '+' : ''}${BT.av[s]}%，上漲機率 ${BT.up[s]}%，跌超過 20% 的機率 ${BT.dn[s]}%。</p>`}</div>
<div class="card"><h2>8 項條件　<span class="mut" style="font-weight:400">點任一項看原始圖表</span></h2><div class="cg">${[0, 4, 1, 5, 2, 6, 3, 7].map(i => { const k = cs[i]; return `<button class="c" data-go="${k.to}"><span class="dot ${k.ok ? 'y' : 'n'}" aria-label="${k.ok ? '符合' : '不符合'}">${k.ok ? '✓' : ''}</span><span><span class="t">${k.n}</span><br><span class="s">${k.v}${k.ok ? '' : `<br>${k.need}`}</span></span>${spark(k.sp)}</button>`; }).join('')}</div></div>
<div class="card"><h2>法人預估往哪走</h2>${!o.x ? '<p class="mut">讀取中…</p>' : rv.list.length ? `<p style="font-size:18px;font-weight:700" class="${cls(rc)}">${rc == null ? '近 3 個月沒有可比的預估' : rc > 0.01 ? `上修 ${pct(rc, 1)}` : rc < -0.01 ? `下修 ${pct(rc, 1)}` : '大致持平'}</p><table><thead><tr><th>年度</th><th>約 3 個月前</th><th>現在</th><th>本益比</th></tr></thead><tbody>${rv.list.map(r => `<tr><td>${r.fy}</td><td>${f1(r.old, 2)}</td><td><b>${f1(r.now, 2)}</b></td><td>${r.now > 0 ? (p / r.now).toFixed(1) : '—'}</td></tr>`).join('')}</tbody></table><p class="sm mut" style="margin-top:8px">小樣本顯示上修組贏、下修組輸約 3 個百分點，但只有 33 個月資料，所以不計入分數。</p>` : '<p class="mut">沒有法人預估，等於少一層外部檢查。</p>'}</div>
</div>
<div class="row r2">
<div class="card"><h2>這檔過去 5 年照規則做會怎樣</h2><p class="sm mut"><span class="key" style="background:var(--holdbg);outline:1px solid var(--up)"></span>規則持有期間　<span class="up">▲</span> 買進　<span class="dn">▼</span> 賣出　下方長條是每月分數</p>${histChart(H, 760)}
<p class="sm" style="margin-top:6px">${done.length ? `2011 年起完成 ${done.length} 次進出，${win} 次獲利，平均每次 ${pct(avg(done.map(t => t.b.p / t.a.p - 1)), 1)}（未扣成本）。` : '2011 年起沒有完成過一次進出。'}${H.open ? `目前規則持有中，${ym(H.open.a.i).slice(0, 4)}/${ym(H.open.a.i).slice(4)} 於 ${price(H.open.a.p)} 觸發。` : '目前規則是空手。'}</p></div>
<div class="card" id="udx-size"></div></div>
<div class="row r3"><div class="card"><h2>想再查證，照問題找圖表</h2>${LINKS.map(([q, a]) => `<div class="lk"><span>${q}</span>${a.map(l => `<button class="ghost sm" data-go="${l[1]}">${l[0]}</button>`).join('')}</div>`).join('')}
<h2 style="margin-top:14px">只供參考，不影響分數</h2><table><tbody><tr><td>本益比在自己 5 年的位置</td><td>${f.peV ? `${f1(f.peV)} 倍，` : ''}${f.pe == null ? '資料不足' : `高於 ${Math.round(f.pe * 100)}% 的時間`}</td></tr><tr><td>三大法人近 20 日</td><td class="${cls(x.f20)}">${x.f20 == null ? '—' : `${x.f20 > 0 ? '買超' : '賣超'}股本 ${Math.abs(x.f20)}%`}</td></tr><tr><td>總市值</td><td>${o.capV ? money(o.capV) + ' 億元' + (o.capV < 30 ? '，規模小、進出要留意' : '') : '—'}</td></tr></tbody></table><p class="sm mut" style="margin-top:8px">回測裡「本益比落在自己 5 年低檔」對後續報酬沒有預測力，所以便宜不是買進理由。法人買賣超沒有測過。</p></div>
<div class="card" id="udx-guide"></div></div>`;
    paintSize(); paintGuide(); body.scrollTop = keep;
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
    out.innerHTML = `<dl class="out" style="margin:0 0 8px">${rows.map(r => `<dt>${r[0]}</dt><dd>${r[1]}</dd>`).join('')}</dl><p class="sm mut">${note}</p>`;
  }

  /* ---------- 持股體檢 ---------- */
  const dots = f => `<span class="ds" aria-label="${f.s} 分">${f.parts.map(p => `<i class="${p ? 'f' : ''}"></i>`).join('')}</span>`;
  const RANK = { sell: 0, buy: 1, keep: 2, wait: 3, no: 4, na: 5 };
  async function paintMine() {
    const L = mineList();
    if (!L.length) { body.innerHTML = '<div class="card"><h2>還沒有清單</h2><p class="mut">把股票加到優分析右側的「持股」，或在單檔判斷勾選「我有持有」，就會出現在這裡。</p></div>'; return; }
    drawMine(L); if (S.busyMine) return; S.busyMine = true;
    for (const [c] of L) { if (S.data[c] && S.data[c].x) continue; try { const had = !!S.data[c]; await core(c); await extra(c); if (!had) await wait(250); } catch (e) { S.data[c] = S.data[c] || { fail: 1 }; if (e.status === 403 || e.status === 429) break; } if (S.open && S.tab === 'mine') drawMine(L); }
    S.busyMine = false; if (S.open && S.tab === 'mine') drawMine(L);
  }
  function drawMine(L) {
    const R = L.map(([c, n]) => { const o = S.data[c]; return { c, n, o: o && o.f ? o : null, fail: o && o.fail, v: o && o.f ? verdict(c, o) : null }; });
    R.sort((a, b) => (a.v ? RANK[a.v.k] : 9) - (b.v ? RANK[b.v.k] : 9) || ((b.o && b.o.f.s) || 0) - ((a.o && a.o.f.s) || 0));
    const ok = R.filter(r => r.v), sell = ok.filter(r => r.v.k === 'sell'), buy = ok.filter(r => r.v.k === 'buy'), nm = a => a.map(r => `${esc(r.c)} ${esc(r.n)}`).join('、'), nh = ok.filter(r => isHold(r.c)).length;
    const top = ok.length < R.length && S.busyMine ? `正在檢查 ${ok.length}/${R.length} 檔…` : sell.length ? `先處理這 ${sell.length} 檔：${nm(sell)}` : nh ? '持有的股票沒有任何一檔符合賣出條件' : '勾選「持有」後，才會判斷要不要賣';
    body.innerHTML = `<div class="card"><p class="vd ${sell.length ? 'v-sell' : ''}">${top}</p><p class="mut">${buy.length ? `沒持有但符合買進條件：${nm(buy)}。` : ''}清單來自優分析右側「持股」。那份清單可能包含只是觀察的股票，所以請勾選真正持有的。</p>
<div class="tw"><table><thead><tr><th>股票</th><th class="l">判斷</th><th>分數</th><th class="l">8 項條件</th><th>現價</th><th>近 3 月營收年增</th><th>毛利率年增</th><th>距一年高點</th><th>法人預估 3 個月變化</th><th>持有</th></tr></thead><tbody>${R.map(r => { if (!r.o) return `<tr><td>${esc(r.c)} ${esc(r.n)}</td><td class="l mut" colspan="9">${r.fail ? '讀不到資料' : '讀取中…'}</td></tr>`; const f = r.o.f, x = r.o.x || {}, e = x.rev && x.rev.chg; return `<tr class="go" data-code="${esc(r.c)}"><td><b>${esc(r.c)} ${esc(r.n)}</b></td><td class="l v-${r.v.k}"><b>${r.v.t}</b></td><td><b>${f.s == null ? '—' : f.s}</b></td><td class="l">${dots(f)}</td><td class="${cls(x.chg)}">${price(x.close || f.p)}</td><td class="${cls(f.y3)}">${pct(f.y3)}</td><td class="${cls(f.gm)}">${f.gm == null ? '—' : (f.gm > 0 ? '+' : '−') + Math.abs(f.gm).toFixed(1)}</td><td>${pct(f.hi == null ? null : f.hi - 1)}</td><td class="${cls(e)}">${pct(e, 1)}</td><td><input type="checkbox" data-h="${esc(r.c)}" ${isHold(r.c) ? 'checked' : ''} aria-label="持有 ${esc(r.c)}"></td></tr>`; }).join('')}</tbody></table></div><p class="sm mut" style="margin-top:8px">條件順序：營收加速、營收強勢、毛利率、營益率、存銷比、10 月均線、離高點 15% 內、創新高。毛利率年增單位為百分點。</p></div>`;
  }

  /* ---------- 找股票 ---------- */
  async function pool() {
    if (S.pool && S.pool.day === today()) return S.pool;
    const [A, B] = await Promise.allSettled([getJ('OrderVisibilitySingleRankings'), getJ('DynamicTable2_120HighRankings')]); if (A.status !== 'fulfilled') throw A.reason;
    const hi = new Set(B.status === 'fulfilled' ? B.value.data.data.map(r => r.stock_code) : []);
    const list = A.value.data.data.filter(r => /^\d{4}$/.test(r.stock_code) && num(r.ua70030_cp) > 20 && num(r.ua70030_cp) > num(r.ua70263_cp)).map(r => ({ c: r.stock_code, n: r.stock_name, ind: r.ua80444_cp, y: num(r.ua70030_cp), w: (hi.has(r.stock_code) ? 8 : 0) + (/向上/.test(r.ua70273_cp) ? 2 : 0) + (/大幅向上/.test(r.ua70273_cp) ? 1 : 0) + (r.ua70300_cp === '向下' ? 2 : r.ua70300_cp === '持平' ? 1 : 0) }));
    list.sort((a, b) => b.w - a.w || (+a.c * 7919 % 10007) - (+b.c * 7919 % 10007));
    return (S.pool = { day: today(), total: A.value.data.data.length, list });
  }
  async function scan(n) {
    if (S.scan) return; S.scan = { stop: false }; let P; try { P = await pool(); } catch (e) { S.scan = null; S.scanErr = '讀不到全市場清單（' + e.message + '），稍後再試。'; paint(); return; }
    S.scanErr = null; if (!st.scan || st.scan.day !== today()) st.scan = { day: today(), done: 0, hit: [] };
    const end = Math.min(P.list.length, st.scan.done + n); let bad = 0;
    while (st.scan.done < end && !S.scan.stop) {
      const q = P.list[st.scan.done];
      try { const o = await core(q.c), f = o.f; if (f.s >= 6) st.scan.hit.push([q.c, q.n, q.ind, f.s, f.parts.map(Number).join(''), f.p, f.y3, f.gm, f.hi - 1, o.capV]); if (!mineList().some(m => m[0] === q.c) && q.c !== S.code) delete S.data[q.c]; bad = 0; } catch (e) { if (e.status === 403 || e.status === 429 || ++bad > 5) { S.scanErr = '優分析暫時拒絕讀取，已停下來。過幾分鐘再繼續。'; break; } }
      st.scan.done++; if (st.scan.done % 5 === 0) { save(); if (S.open && S.tab === 'find') paintFind(); } await wait(280);
    }
    S.scan = null; save(); if (S.open && S.tab === 'find') paintFind();
  }
  function paintFind() {
    const q = st.scan && st.scan.day === today() ? st.scan : null, P = S.pool, run = !!S.scan, H = q ? [...q.hit].sort((a, b) => b[3] - a[3] || b[6] - a[6]) : [], B = H.filter(h => h[3] >= BUY), W = H.filter(h => h[3] < BUY);
    const tbl = a => `<div class="tw"><table><thead><tr><th>股票</th><th class="l">產業</th><th>分數</th><th class="l">8 項條件</th><th>現價</th><th>近 3 月營收年增</th><th>毛利率年增</th><th>距一年高點</th><th>市值（億）</th></tr></thead><tbody>${a.map(h => `<tr class="go" data-code="${esc(h[0])}"><td><b>${esc(h[0])} ${esc(h[1])}</b></td><td class="l mut">${esc(String(h[2] || '').split('、')[0])}</td><td><b>${h[3]}</b></td><td class="l">${dots({ s: h[3], parts: [...h[4]].map(Number) })}</td><td>${price(h[5])}</td><td class="${cls(h[6])}">${pct(h[6])}</td><td class="${cls(h[7])}">${h[7] == null ? '—' : (h[7] > 0 ? '+' : '−') + Math.abs(h[7]).toFixed(1)}</td><td>${pct(h[8])}</td><td>${h[9] ? money(h[9]) : '—'}${h[9] && h[9] < 30 ? '（小）' : ''}</td></tr>`).join('')}</tbody></table></div>`;
    body.innerHTML = `<div class="card" style="margin-bottom:12px"><p class="vd">${q ? `已檢查 ${q.done} 檔，${B.length} 檔符合買進條件` : '從全市場找符合買進條件的股票'}</p><p class="mut">先用月營收年增超過 20% 且正在加速，篩出${P ? ` ${P.list.length} 檔` : '候選'}，再逐檔算 8 項條件。創高和營收趨勢向上的排在前面，所以先掃的命中率較高。</p>
<p style="display:flex;gap:10px;align-items:center;margin-top:10px">${run ? '<button class="ghost" data-stop>停止</button>' : `<button class="pri" data-scan ${q && P && q.done >= P.list.length ? 'disabled' : ''}>${q && q.done ? '再掃 100 檔' : '開始掃描 100 檔'}</button>`}<span class="mut sm">${run ? '掃描中，可以先切到其他分頁' : '100 檔約需 1 分鐘，結果保留到今天結束'}</span></p>${S.scanErr ? `<p class="dn">${esc(S.scanErr)}</p>` : ''}</div>
${B.length ? `<div class="card" style="margin-bottom:12px"><h2>符合買進條件（7 分以上）</h2>${tbl(B)}<p class="sm mut" style="margin-top:8px">這是候選名單，不是買進順序。單檔 3 個月上漲機率約五成，要靠分散到 10 檔以上、並在掉到 4 分時賣出。</p></div>` : ''}${W.length ? `<div class="card"><h2>只差一項（6 分）</h2>${tbl(W)}</div>` : ''}`;
  }

  /* ---------- 規則驗證 ---------- */
  function paintProof() {
    const G = { '7 分以上': [], '5～6 分': [], '4 分以下': [] }, now = today(); const dn = d => dayNo(String(d));
    Object.values(st.log).forEach(m => Object.entries(m).forEach(([c, [d, p, s]]) => { const l = st.last[c]; if (!l || dn(l[0]) - dn(d) < 20) return; G[s >= BUY ? '7 分以上' : s > SELL ? '5～6 分' : '4 分以下'].push(l[1] / p - 1); }));
    const has = Object.values(G).some(a => a.length), cnt = Object.values(st.log).reduce((a, m) => a + Object.keys(m).length, 0);
    body.innerHTML = `<div class="card" style="margin-bottom:12px"><p class="vd">照規則年化 14.5%，全部持有年化 7.0%</p><p>7 分買、掉到 4 分賣，每月底檢查一次。用 169 檔沒參與挑選規則的股票，測 2011 年到 2026 年 11 月，已扣每邊 0.3% 成本。</p><p class="sm mut"><span class="key" style="background:var(--brand)"></span>照規則<span class="key" style="background:var(--mut2)"></span>全部持有</p>${yearChart()}<p class="sm">16 年有 12 年賺錢；最大回落 −30%。2015、2018、2025 年輸給全部持有，所以一年不如預期是正常的，不代表規則失效。</p></div>
<div class="row r3"><div class="card"><h2>分數越高，後續報酬越好</h2><div class="tw"><table><thead><tr><th>分數</th><th>3 個月平均</th><th>比全體</th><th>上漲機率</th><th>跌逾 20%</th></tr></thead><tbody>${BT.ex.map((v, s) => `<tr><td>${s}</td><td>${BT.av[s] > 0 ? '+' : ''}${BT.av[s]}%</td><td class="${cls(v)}">${v > 0 ? '+' : ''}${v}</td><td>${BT.up[s]}%</td><td>${BT.dn[s]}%</td></tr>`).join('')}</tbody></table></div></div>
<div class="card"><h2>要買幾檔才不靠運氣</h2><div class="tw"><table><thead><tr><th>同時持有</th><th>年化中位數</th><th>較差的一成</th><th>贏過全部持有</th><th>最大回落</th></tr></thead><tbody><tr><td>3 檔</td><td>9.8%</td><td>2.5%</td><td>71%</td><td>−52%</td></tr><tr><td>5 檔</td><td>10.5%</td><td>5.5%</td><td>82%</td><td>−40%</td></tr><tr><td>10 檔</td><td>10.8%</td><td>8.1%</td><td>96%</td><td>−33%</td></tr><tr><td>15 檔</td><td>11.9%</td><td>10.1%</td><td>100%</td><td>−29%</td></tr></tbody></table></div><p class="sm mut" style="margin-top:8px">從符合條件的股票中隨機挑選，各模擬 300 次。</p>
<h2 style="margin-top:14px">測過沒用，所以沒放進分數</h2><p class="sm">本益比在自己 5 年低檔、高檔，都沒有預測力。過去一年已漲超過一倍的，也沒有比較好。</p></div></div>
<div class="row r3"><div class="card"><h2>你的實際紀錄</h2>${has ? `<table><thead><tr><th>當時分數</th><th>筆數</th><th>至今平均</th><th>上漲比例</th></tr></thead><tbody>${Object.entries(G).map(([k, a]) => `<tr><td>${k}</td><td>${a.length}</td><td class="${cls(avg(a))}">${pct(avg(a), 1)}</td><td>${a.length ? Math.round(a.filter(v => v > 0).length / a.length * 100) + '%' : '—'}</td></tr>`).join('')}</tbody></table>` : `<p>已自動記下 ${cnt} 筆當月分數與股價。滿 20 天後再看過同一檔，這裡就會開始比較高分組和低分組的實際表現。</p>`}<p class="sm mut" style="margin-top:8px">高分組若連續半年輸給低分組，就該停用這套規則重新檢討。</p></div>
<div class="card"><h2>這套規則的限制</h2><ul><li>樣本是現在還在上市櫃的股票，已下市的沒算到，實際報酬會比回測低。</li><li>股價未還原股利，兩邊都少算；單月漲跌異常大的筆數已剔除。</li><li>每月檢查一次，沒有測盤中停損。停損價是你自己的風險上限，不是回測出來的。</li><li>過去有效不保證未來有效。這是規則的計算結果，不是投資建議。</li></ul></div></div>`;
  }

  /* ---------- 事件 ---------- */
  function go(path) {
    const c = S.code; const el = [...document.querySelectorAll('.ua-tab-title[data-laboratory-id]')].find(e => e.dataset.laboratoryId === path);
    if (path !== LAB && c === S.siteCode && el) { el.click(); toggle(false); return; }
    location.assign(`/lab/dashboard/${LAB}/${path}?stock=${encodeURIComponent(c)}`);
  }
  function onClick(e) {
    const t = e.target.closest('button,[data-code],input'); if (!t) return; const d = t.dataset;
    if (t.tagName === 'INPUT') { if (d.h) { st.hold[d.h] = t.checked; save(); e.stopPropagation(); drawMine(mineList()); paintPill(); } return; }
    if (d.tab) { S.tab = d.tab; paint(); body.scrollTop = 0; }
    else if ('close' in d) toggle(false);
    else if ('hold' in d) { st.hold[S.code] = !isHold(S.code); save(); paint(); paintPill(); }
    else if (d.go) go(d.go);
    else if ('scan' in d) { scan(100); paintFind(); }
    else if ('stop' in d) { if (S.scan) S.scan.stop = true; }
    else if (d.code) { S.tab = 'judge'; body.scrollTop = 0; setCode(d.code, true); }
  }
  function onInput(e) {
    const k = e.target.dataset.f; if (!k) return; const v = e.target.value.replace(/,/g, '').trim();
    if (k === 'capital' || k === 'risk') st[k] = v; else { const p = st.pos[S.code] = st.pos[S.code] || {}; if (num(v) > 0) p[k] = num(v); else delete p[k]; }
    save(); calc(); if (k === 'stop') paintPill();
  }

  /* ---------- 啟動 ---------- */
  S.engine = { feat, history, idx };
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
