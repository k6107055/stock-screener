// ==UserScript==
// @name         優分析小助理抓取器（股票檔案小幫手）
// @namespace    stock-file-helper
// @version      1.12.0
// @description  v1.12 可以兩台都裝：公司電腦為主，家裡電腦當備援（公司停超過 5 分鐘才接手）。新裝的電腦預設「只抓報告」：LINE 傳「報告 3167」才抓那一檔，其他時間不讀優分析；原本就裝好的電腦維持完整功能。① LINE 傳「報告 3167」時抓小助理 20 個分類（v1.9 配合優分析改版：POST＋lab/affiliated/single）② 每 10 分鐘收集「小助理更新重點」交給 Apps Script（追蹤推播、雷達、歷史紀錄）
// @match        https://pro.uanalyze.com.tw/*
// @match        https://*.uanalyze.com.tw/*
// @match        https://store.uanalyze.com.tw/*
// @match        https://accounts.google.com/*
// @match        https://access.line.me/*
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @connect      script.google.com
// @connect      script.googleusercontent.com
// @run-at       document-idle
// @noframes
// @updateURL    https://raw.githubusercontent.com/k6107055/stock-screener/main/tampermonkey/uanalyze-scraper.user.js
// @downloadURL  https://raw.githubusercontent.com/k6107055/stock-screener/main/tampermonkey/uanalyze-scraper.user.js
// ==/UserScript==

(function () {
  'use strict';

  // ================= v1.10 兩種用法 =================
  // report（只抓報告）：LINE 有「報告」工作才抓那一檔。不收集小助理更新、不往回翻，每天有檔數上限。被登出時，有報告在等才自動登入（要先在選單存帳密）。新安裝的電腦預設用這個。
  // full（完整）：原本的全部功能。已經設定過小幫手網址的電腦自動沿用，行為不變。
  // 兩種用法都一樣：優分析拒絕（403／429）或連續沒有回應，就整個停 1 小時，不重試。
  const MODE = (() => {
    let m = GM_getValue('uaMode', '');
    if (m !== 'report' && m !== 'full') { m = GM_getValue('cfgUrl', '') ? 'full' : 'report'; GM_setValue('uaMode', m); }
    return m;
  })();
  const REPORT_ONLY = MODE === 'report';

  // ================= v1.12 雙開：主要／備援 =================
  // main（主要，公司電腦）：照常領工作。backup（備援，家裡電腦）：公司有在跑就完全不動，公司停超過 5 分鐘才接手抓報告。
  // 「只抓報告」的電腦預設備援、「完整」的預設主要；選單「切換角色」可以改。誰能領工作由小幫手（Apps Script）決定。
  const ROLE = (() => {
    let r = GM_getValue('uaRole', '');
    if (r !== 'main' && r !== 'backup') { r = REPORT_ONLY ? 'backup' : 'main'; GM_setValue('uaRole', r); }
    return r;
  })();
  const BACKUP = ROLE === 'backup';
  const ROLE_QS = BACKUP ? '&role=backup' : '';
  const REST_MS = 60 * 60 * 1000;
  const restLeft = () => Math.max(0, (+GM_getValue('uaRestAt', 0) || 0) + REST_MS - Date.now());
  const dayKey = () => { const d = new Date(); return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate(); };
  const dayCap = () => Math.max(1, +GM_getValue('uaDayCap', 5) || 5);
  const usedToday = () => { try { const u = JSON.parse(GM_getValue('uaUse', '{}')); return u.d === dayKey() ? u.n : 0; } catch (e) { return 0; } };

  // ================= v1.4 自動重新登入 =================
  // 規則：① 半夜 00:30～07:30 被登出 → 自動登入（補收前一天的更新）
  //       ② 白天有「報告」工作在等 → 先 LINE 通知，3 分鐘後登入（你其他裝置會被登出）
  //       ③ 其他時間不自動登入，只 LINE 提醒
  // 帳號密碼：Edge 右上角竄改猴圖示 → 這個腳本底下「設定優分析自動登入」，只存在這台電腦的竄改猴裡。
  const AL_KEY = 'uaAutoLoginAt', RET_KEY = 'uaReturnUrl';
  const alRecent = () => Date.now() - (+GM_getValue(AL_KEY, 0)) < 5 * 60 * 1000;
  GM_registerMenuCommand('設定優分析自動登入', () => {
    const mode = prompt('登入方式：輸入 1＝帳號密碼、2＝Google 登入、3＝LINE 登入、0＝不要自動登入', GM_getValue('uaLoginMode', '1'));
    if (mode === null) return;
    GM_setValue('uaLoginMode', mode.trim());
    if (mode.trim() === '1') {
      const id = prompt('優分析帳號（Email 或手機）', GM_getValue('uaLoginId', ''));
      if (id === null) return;
      const pw = prompt('優分析密碼（只存在這台電腦的竄改猴）', '');
      if (pw === null) return;
      GM_setValue('uaLoginId', id.trim()); GM_setValue('uaLoginPw', pw);
    }
    alert(REPORT_ONLY ? '已儲存。被登出而且有報告在等的時候，會先用 LINE 通知，3 分鐘後才自動登入。' : '已儲存。被登出時會照規則自動登入。');
  });
  if (!REPORT_ONLY) GM_registerMenuCommand('立刻測試自動登入', () => { GM_setValue(AL_KEY, Date.now()); GM_setValue(RET_KEY, location.href); location.reload(); });

  const textOf = e => (e.innerText || e.value || e.getAttribute('aria-label') || '').trim();
  const clickable = () => [...document.querySelectorAll('button, a, [role=button], input[type=submit], input[type=button], div, span')].filter(e => e.offsetParent !== null);
  function setVal(el, v) {      // 讓 React / Vue 也收得到輸入
    const proto = Object.getPrototypeOf(el);
    const setter = Object.getOwnPropertyDescriptor(proto, 'value') && Object.getOwnPropertyDescriptor(proto, 'value').set;
    if (setter) setter.call(el, v); else el.value = v;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  // 在登入相關頁面上執行（優分析登入頁、Google 帳號選擇、LINE 登入）
  function loginStep() {
    if (!alRecent()) return false;
    const host = location.hostname, mode = GM_getValue('uaLoginMode', '1');
    if (host === 'accounts.google.com') {
      const acc = document.querySelector('[data-identifier], [data-email]');
      if (acc) { acc.click(); return true; }
      return false;
    }
    if (host === 'access.line.me') {
      const b = clickable().find(e => /^(登入|Log in|以此帳號登入|繼續)$/i.test(textOf(e)) && e.childElementCount === 0);
      if (b) { b.click(); return true; }
      return false;
    }
    const pw = document.querySelector('input[type=password]');
    if (pw && GM_getValue('uaLoginPw', '') && (mode === '1' || mode === '3')) {   // v1.8 新登入頁沒有 LINE 登入 → 有帳密就用帳密
      const id = GM_getValue('uaLoginId', ''), pass = GM_getValue('uaLoginPw', '');
      if (!id || !pass) return false;
      if (REPORT_ONLY) {   // v1.11 每次登入只送一次密碼，密碼錯了不會一直試
        if (GM_getValue('uaAlSent', 0) === GM_getValue(AL_KEY, 0)) return true;
        GM_setValue('uaAlSent', GM_getValue(AL_KEY, 0));
      }
      const user = [...document.querySelectorAll('input')].filter(i => i !== pw && i.offsetParent !== null && /text|email|tel/.test(i.type || 'text'))[0];
      if (user) setVal(user, id);
      setVal(pw, pass);
      setTimeout(() => {
        const form = pw.closest('form');
        const btn = (form && form.querySelector('button[type=submit], input[type=submit]')) ||
          clickable().filter(e => /^(登入|會員登入|登 入|Login|Sign in)$/i.test(textOf(e))).pop();
        if (btn) btn.click(); else if (form) form.submit();
      }, 400);
      return true;
    }
    if (mode === '2' || mode === '3') {
      const re = mode === '2' ? /google/i : /line/i;
      const b = clickable().find(e => re.test(textOf(e)) && /登入|login|sign|繼續|continue/i.test(textOf(e)) && e.childElementCount <= 2);
      if (b) { b.click(); return true; }
    }
    // 還沒看到登入表單 → 找「登入」按鈕點進去
    const entry = clickable().find(e => /^(登入|會員登入|登入\s*[／\/]\s*註冊|Login|Sign in)$/i.test(textOf(e).replace(/\s+/g, ' ')) && e.childElementCount <= 1);
    if (entry) { entry.click(); return true; }
    return false;
  }

  // v1.11 只抓報告：被登出而且有報告在等 → 先 LINE 通知，3 分鐘後才登入。半夜、沒報告、休息中、今天到上限都不登入。
  // ask(q)＝問 Apps Script，go()＝開始登入。每一輪都重新確認還有沒有報告在等，別的分頁已經接走就取消。
  const pendJob = () => { try { const p = JSON.parse(GM_getValue('uaPendingJob', 'null')); return p && Date.now() - (p.at || 0) < 20 * 60 * 1000 ? p : null; } catch (e) { return null; } };
  const loginTries = () => { try { return JSON.parse(GM_getValue('uaLoginTries3', '[]')).filter(t => Date.now() - t < 6 * 3600 * 1000); } catch (e) { return []; } };
  const canAutoLogin = () => { const m = GM_getValue('uaLoginMode', '1'); return (m === '2' || !!GM_getValue('uaLoginPw', '')) && m !== '0' && loginTries().length < 2; };   // 6 小時內最多試 2 次
  let loginBusy = false;
  async function reportLogin(ask, go, back) {
    if (loginBusy) return;
    loginBusy = true;
    try { await reportLoginStep(ask, go, back); } finally { loginBusy = false; }
  }
  async function reportLoginStep(ask, go, back) {
    if (!canAutoLogin() || restLeft()) return;
    const clear = () => { GM_setValue('uaWaitSince', 0); GM_setValue('uaWarnAt', 0); };
    if (BACKUP && pendJob()) {   // v1.12 備援抓到一半被登出，而公司電腦已經回來了 → 把那份交回去給公司抓，不要再登入把公司踢掉
      const r = await ask('action=hasJob');
      if (r && r.mainUp) { clear(); if (back) await back('公司電腦已經恢復，交回公司抓'); return; }
    }
    if (!pendJob()) {
      if (usedToday() >= dayCap()) return clear();
      const r = await ask('action=hasJob');
      if (!(r && r.jobs > 0)) return clear();
      const since = +GM_getValue('uaWaitSince', 0) || 0;
      if (!since || Date.now() - since > 30 * 60 * 1000) { GM_setValue('uaWaitSince', Date.now()); return; }
      if (Date.now() - since < 40 * 1000) return;                      // 先等 40 秒：如果別的分頁已經登入，報告會被接走
    }
    const warned = +GM_getValue('uaWarnAt', 0) || 0;
    if (!warned || Date.now() - warned > 30 * 60 * 1000) { GM_setValue('uaWarnAt', Date.now()); ask('action=uaAlert&what=relogin'); return; }
    if (Date.now() - warned < 3 * 60 * 1000) return;
    clear();
    GM_setValue('uaLoginTries3', JSON.stringify(loginTries().concat(Date.now())));
    GM_setValue(AL_KEY, Date.now());
    go();
  }

  // v1.8 優分析改版：被登出時 pro 會被導到 store.uanalyze.com.tw（首頁或 /login）。
  // 在 store 上也照規則判斷要不要自動登入，並直接打開登入頁，不再靠點「登入 / 註冊」按鈕。
  const LOGIN_URL = 'https://store.uanalyze.com.tw/login?redirect_uri=' + encodeURIComponent('https://pro.uanalyze.com.tw/lab/dashboard');
  if (location.hostname === 'store.uanalyze.com.tw') {
    const goLogin = () => { if (!GM_getValue(RET_KEY, '')) GM_setValue(RET_KEY, 'https://pro.uanalyze.com.tw/lab/dashboard'); if (location.pathname !== '/login') location.href = LOGIN_URL; };
    const url = GM_getValue('cfgUrl', ''), key = GM_getValue('cfgKey', '');
    // v1.11 抓到一半被登出、又沒辦法自動登入：馬上回報，不要讓那份報告卡住
    const failPend = why => {
      const p = pendJob(); if (!p || !url) return;
      GM_setValue('uaPendingJob', 'null'); GM_setValue('uaNeedLogin', '');
      GM_xmlhttpRequest({ method: 'POST', url: url + '?action=submitJob&key=' + encodeURIComponent(key) + ROLE_QS, data: JSON.stringify({ jobId: p.job.id, error: why }), headers: { 'Content-Type': 'text/plain;charset=utf-8' }, anonymous: true, timeout: 60000, onload: () => {}, onerror: () => {}, ontimeout: () => {} });
    };
    if (alRecent()) {
      goLogin();
      let n = 0; const iv = setInterval(() => { n++; if (loginStep() || n > 20) clearInterval(iv); }, 1500);
      if (REPORT_ONLY) setTimeout(() => failPend('自動登入優分析沒有成功，請在裝抓取器的電腦（Chrome）自己登入一次，並檢查選單裡存的帳密'), 60 * 1000);
      return;
    }
    const ask = (q) => new Promise(res => GM_xmlhttpRequest({ method: 'GET', url: url + '?' + q + '&key=' + encodeURIComponent(key) + ROLE_QS, anonymous: true, timeout: 30000,
      onload: r => { try { res(JSON.parse(r.responseText)); } catch (e) { res({}); } }, onerror: () => res({}), ontimeout: () => res({}) }));
    async function storeTick() {
      const mode = GM_getValue('uaLoginMode', '1');
      if (REPORT_ONLY) {
        if (!url) return;
        if (!canAutoLogin()) { failPend('優分析被登出了，請在裝抓取器的電腦（Chrome）重新登入優分析'); return; }
        await reportLogin(ask, () => { GM_setValue('uaTagBefore', ''); goLogin(); if (location.pathname === '/login') { let n = 0; const iv = setInterval(() => { n++; if (loginStep() || n > 20) clearInterval(iv); }, 1500); setTimeout(() => failPend('自動登入優分析沒有成功，請自己登入一次，並檢查選單裡存的帳密'), 60 * 1000); } }, async why => failPend(why));
        return;
      }
      if (!url || mode === '0' || !GM_getValue('uaLoginPw', '') && mode === '1') return;
      const tries = JSON.parse(GM_getValue('uaLoginTries2', '[]')).filter(t => Date.now() - t < 3600 * 1000);
      if (tries.length >= 3) return;                                   // 1 小時內最多試 3 次
      const d = new Date(), m = d.getHours() * 60 + d.getMinutes();
      let go = m >= 30 && m <= 450;                                     // 半夜 00:30～07:30 直接登入
      if (!go) {
        const r = await ask('action=hasJob');
        if (!(r && r.jobs > 0)) return;
        const warned = +GM_getValue('uaReloginWarn2', 0);
        if (!warned || Date.now() - warned > 30 * 60 * 1000) { GM_setValue('uaReloginWarn2', Date.now()); ask('action=uaAlert&what=relogin'); return; }
        go = Date.now() - warned > 3 * 60 * 1000;
      }
      if (!go) return;
      tries.push(Date.now()); GM_setValue('uaLoginTries2', JSON.stringify(tries));
      GM_setValue(AL_KEY, Date.now());
      goLogin();
      if (location.pathname === '/login') { let n = 0; const iv = setInterval(() => { n++; if (loginStep() || n > 20) clearInterval(iv); }, 1500); }
    }
    setTimeout(storeTick, 5000);
    setInterval(storeTick, 60 * 1000);
    return;
  }

  if (location.hostname !== 'pro.uanalyze.com.tw') {
    // 不是主頁面：只負責登入步驟，登入完回到原本的頁面
    let n = 0;
    const iv = setInterval(() => { n++; if (loginStep() || n > 20) clearInterval(iv); }, 1500);
    return;
  }

  // ====== 只要改這兩行 ======
  // v1.5 網址和 KEY 存在這台電腦的竄改猴裡（GitHub 上的版本不含 KEY），之後可以自動更新腳本
  const DEF_URL = '貼上 Apps Script 網頁應用程式網址（https://script.google.com/macros/s/.../exec）';
  const DEF_KEY = '貼上 setupTriggers 執行紀錄裡的 KEY';
  if (!/貼上/.test(DEF_URL) && !GM_getValue('cfgUrl')) GM_setValue('cfgUrl', DEF_URL);
  if (!/貼上/.test(DEF_KEY) && !GM_getValue('cfgKey')) GM_setValue('cfgKey', DEF_KEY);
  const WEBAPP_URL = GM_getValue('cfgUrl', DEF_URL);
  const KEY = GM_getValue('cfgKey', DEF_KEY);
  // 從 LINE「連結 Atlas」回的那一串取出網址和 KEY；不是那種格式就回 null
  function parseBotLink(t) {
    const g = k => { const m = new RegExp('[#&?]' + k + '=([^&\\s]+)').exec(String(t || '')); try { return m ? decodeURIComponent(m[1]) : ''; } catch (e) { return ''; } };
    const u = g('bot'), k = g('bk');
    return /^https:\/\/script\.google\.com\/.+\/exec$/.test(u) && k ? { u, k } : null;
  }
  GM_registerMenuCommand('設定 Apps Script 網址與 KEY', () => {
    const u = prompt('貼上 LINE「連結 Atlas」回的那一整串（或 Apps Script 網頁應用程式網址，結尾 /exec）', GM_getValue('cfgUrl', ''));
    if (u === null) return;
    const link = parseBotLink(u);
    if (link) {
      GM_setValue('cfgUrl', link.u); GM_setValue('cfgKey', link.k);
      alert('已連到 LINE 小幫手，按確定後生效。'); location.reload(); return;
    }
    const k = prompt('KEY', GM_getValue('cfgKey', ''));
    if (k === null) return;
    GM_setValue('cfgUrl', u.trim()); GM_setValue('cfgKey', k.trim());
    alert('已儲存，重新整理頁面後生效。'); location.reload();
  });
  if (REPORT_ONLY) GM_registerMenuCommand('每天最多抓幾檔（現在 ' + dayCap() + ' 檔）', () => {
    const n = prompt('每天最多抓幾檔報告？一檔會讀優分析 20 次。', String(dayCap()));
    if (n === null) return;
    if (!(+n >= 1)) { alert('請輸入 1 以上的數字。'); return; }
    GM_setValue('uaDayCap', Math.floor(+n)); location.reload();
  });
  GM_registerMenuCommand('切換用法（現在：' + (REPORT_ONLY ? '只抓報告' : '完整') + '）', () => {
    if (!confirm(REPORT_ONLY ? '改成「完整」？會每 10 分鐘收集小助理更新，第一次還會往回翻約一個月，讀取量大很多。' : '改成「只抓報告」？會停止收集小助理更新，也不再自動登入。')) return;
    GM_setValue('uaMode', REPORT_ONLY ? 'full' : 'report'); location.reload();
  });
  GM_registerMenuCommand('切換角色（現在：' + (BACKUP ? '備援' : '主要') + '）', () => {
    if (!confirm(BACKUP ? '改成「主要」？這台會搶著領工作。另一台請先改成備援，不然兩台會互相登出。' : '改成「備援」？主要那台停超過 5 分鐘，這台才會接手。')) return;
    GM_setValue('uaRole', BACKUP ? 'main' : 'backup'); location.reload();
  });
  // ==========================

  const POLL_MS = 20 * 1000;          // 每 20 秒問一次有沒有新工作
  const RELOAD_MS = 30 * 60 * 1000;   // 閒置時每 30 分鐘重新整理，保持登入（只抓報告時不重新整理，免得打斷你看盤）
  const PROMPT_TIMEOUT_MS = 90 * 1000;
  const GAP_MS = REPORT_ONLY ? 3000 : 1200;   // 每個分類之間停一下，減少優分析的負擔
  const API = 'https://data.uanalyze.com.tw/completions';
  // v1.9 優分析 2026-12 改版：completions 改成 POST，並要求 lab、affiliated、single 三個數字參數。
  // 這三個值是從網頁「優分析產業資料庫 > 小助理」(/lab/dashboard/lynch-tengrower/38364) 實際送出的請求抄來的：
  // lab＝24910（產業資料庫）、affiliated＝38364（網址最後的數字）、single＝產品編號 907。若再改版，到該頁按一個分類按鈕、看送出的請求就能更新。
  const UA_LAB = '24910', UA_AFFILIATED = '38364';

  let busy = false, standbyUntil = 0;   // standbyUntil：備援待命時 1 分鐘問一次就好
  const startedAt = Date.now();

  // ---------- 多個分頁時只讓一個分頁負責（v1.2） ----------
  const TAB_ID = Math.random().toString(36).slice(2);
  const LEADER_KEY = 'uaScraperLeader';
  const LEADER_TTL = 60 * 1000;
  function readLeader() { try { return JSON.parse(localStorage.getItem(LEADER_KEY) || 'null'); } catch (e) { return null; } }
  function amLeader() {
    const l = readLeader();
    if (!l || l.id === TAB_ID || Date.now() - l.ts > LEADER_TTL) {
      try { localStorage.setItem(LEADER_KEY, JSON.stringify({ id: TAB_ID, ts: Date.now() })); } catch (e) {}
      return true;
    }
    return false;
  }
  setInterval(() => { const l = readLeader(); if (l && l.id === TAB_ID) amLeader(); }, 15 * 1000); // 負責中持續報到（抓取時也會）
  window.addEventListener('beforeunload', () => { const l = readLeader(); if (l && l.id === TAB_ID) localStorage.removeItem(LEADER_KEY); });

  // ---------- 右下角狀態小標籤 ----------
  const badge = document.createElement('div');
  badge.style.cssText = 'position:fixed;right:10px;bottom:10px;z-index:2147483647;padding:4px 10px;' +
    'border-radius:12px;font:12px/1.6 sans-serif;color:#fff;background:#555;opacity:.85;pointer-events:none';
  function status(msg, color) {
    badge.textContent = '📡 抓取器：' + msg;
    badge.style.background = color || '#555';
    if (!badge.isConnected && document.body) document.body.appendChild(badge);
  }

  // ---------- 和 Apps Script 溝通 ----------
  function gas(method, params, body) {
    const qs = Object.keys(params).map(k => k + '=' + encodeURIComponent(params[k])).join('&');
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method: method,
        url: WEBAPP_URL + '?' + qs + ROLE_QS,
        data: body ? JSON.stringify(body) : undefined,
        headers: body ? { 'Content-Type': 'text/plain;charset=utf-8' } : undefined,
        anonymous: true, // 不帶 Google 登入 cookie，避免 Edge 登入多個 Google 帳號時出現「無法開啟這個檔案」
        timeout: 60000,
        onload: r => { try { resolve(JSON.parse(r.responseText)); } catch (e) { reject(new Error('Apps Script 回應不是 JSON：' + r.responseText.slice(0, 120))); } },
        onerror: () => reject(new Error('連不到 Apps Script')),
        ontimeout: () => reject(new Error('Apps Script 逾時')),
      });
    });
  }

  // ---------- 優分析 ----------
  function cookies() {
    const o = {};
    document.cookie.split(';').forEach(c => {
      const i = c.indexOf('=');
      if (i > 0) o[c.slice(0, i).trim()] = decodeURIComponent(c.slice(i + 1));
    });
    return o;
  }

  async function fetchPrompt(prompt, code, productId) {
    const ck = cookies();
    if (!ck.access_token) throw new Error('AUTH');
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), PROMPT_TIMEOUT_MS);
    try {
      const url = API + '?prompt=' + encodeURIComponent(prompt) + '&stock=' + encodeURIComponent(code) + '&product_id=' + productId +
        '&lab=' + UA_LAB + '&affiliated=' + UA_AFFILIATED + '&single=' + productId;
      const r = await fetch(url, { method: 'POST', headers: { Authorization: (ck.token_type || 'Bearer') + ' ' + ck.access_token }, signal: ctrl.signal });
      if (r.status === 401) throw new Error('AUTH');   // 登入失效（實測：token 無效回 401「Invalid token」）；403 是沒權限／參數不對，不是被登出
      if (!r.ok) {
        // 把優分析回的訊息一起帶出去，失敗時才看得出是介面改版、沒權限還是別的原因
        let msg = '';
        try { const b = await r.text(); try { const jj = JSON.parse(b); msg = (jj.message || jj.error || b); } catch (e) { msg = b; } } catch (e) {}
        msg = String(msg).replace(/\s+/g, ' ').slice(0, 80);
        throw new Error('HTTP ' + r.status + (msg ? '：' + msg : ''));
      }
      const j = await r.json();
      const t = j && j.data && j.data.text;
      if (!t || /^目前尚無法取得資訊/.test(t.trim())) throw new Error('EMPTY');
      return t;
    } finally {
      clearTimeout(timer);
    }
  }

  // 保留原文紅字 [[…]]、綠字 <<…>> 標記，交給 Apps Script 轉成 🔴/🟢＋真正的紅字綠字
  function convertMarks(t) {
    return t.replace(/<\/?key>/g, '');
  }

  const sleep = ms => new Promise(r => setTimeout(r, ms));

  async function runJob(job) {
    const prompts = job.prompts || [];
    const sections = [];
    const failed = [];
    const reasons = {};            // v1.9 失敗原因統計：{ 'HTTP 400：…': 20 }
    let authError = false, refused = '', dead = 0;   // refused：優分析拒絕或沒回應的原因；dead：連續幾類沒回應

    for (let i = 0; i < prompts.length; i++) {
      const p = prompts[i];
      status(job.code + ' ' + (i + 1) + '/' + prompts.length + ' ' + p, '#1f6feb');
      let text = null, hadAnswer = false;   // hadAnswer：優分析有正常回應，只是這一類沒資料或參數不對
      for (let attempt = 1; attempt <= 2 && text === null; attempt++) {
        try {
          text = await fetchPrompt(p, job.code, job.productId || '907');
        } catch (e) {
          if (e.message === 'AUTH') { authError = true; break; }
          if (/^HTTP (403|429)/.test(e.message)) { refused = String(e.message).slice(0, 100); break; }   // v1.10 被拒絕就不再試
          if (e.message === 'EMPTY' || /^HTTP 4/.test(e.message)) hadAnswer = true;
          if (e.message === 'EMPTY') { reasons['優分析回「尚無資料」'] = (reasons['優分析回「尚無資料」'] || 0) + 1; break; }   // 這一類本來就沒資料，不重試
          if (attempt === 2 || /^HTTP 4/.test(e.message)) {            // 最後一次還失敗才記；4xx 是請求本身有問題，重試也沒用
            const k = e.name === 'AbortError' ? '逾時' : String(e.message).slice(0, 100);
            reasons[k] = (reasons[k] || 0) + 1;
            if (/^HTTP 4/.test(e.message)) break;
          }
          if (attempt < 2) await sleep(3000);
        }
      }
      if (authError) break;
      if (text !== null || hadAnswer) dead = 0; else if (!refused && ++dead >= 2) refused = '連續 ' + dead + ' 類沒有回應';
      if (refused) break;
      if (text === null) failed.push(p.replace('❤️', ''));
      else sections.push('## ' + (i + 1) + '. ' + p.replace('❤️', '') + '\n\n' + convertMarks(text.trim()));
      await sleep(GAP_MS);
    }

    if (authError) return { jobId: job.id, error: 'AUTH' };
    if (refused) {
      GM_setValue('uaRestAt', Date.now());
      return { jobId: job.id, error: '優分析拒絕或沒有回應（' + refused + '），抓取器先停 1 小時。這段時間再傳「報告」會改由雲端寫' };
    }
    if (!sections.length) {
      const why = Object.keys(reasons).sort((a, b) => reasons[b] - reasons[a]).map(k => k + ' ×' + reasons[k]).join('；');
      return { jobId: job.id, error: prompts.length + ' 個分類都沒有抓到內容' + (why ? '（' + why + '）' : '') };
    }

    const stamp = new Date().toLocaleString('zh-TW', { hour12: false });
    const header = [
      '# ' + job.code + ' ' + (job.name || '') + '｜優分析產業情報小助理',
      '抓取時間：' + stamp,
      '來源：優分析付費資料庫（非公開資料），由竄改猴腳本自動抓取',
      '標示：🔴紅字＝原文紅字（偏正面重點）、🟢綠字＝原文綠字（偏風險／負面重點）',
    ];
    if (failed.length) header.push('沒有內容的分類：' + failed.join('、'));
    header.push('', '---', '');

    return {
      jobId: job.id,
      markdown: header.join('\n') + sections.join('\n\n---\n\n'),
      okCount: sections.length,
      total: prompts.length,
      failed: failed,
    };
  }

  // ---------- 主迴圈 ----------
  async function tick() {
    if (busy || feedBusy) return;
    if (/貼上/.test(WEBAPP_URL) || /貼上/.test(KEY)) { status('還沒連到 LINE 小幫手：竄改猴圖示 → 設定 Apps Script 網址與 KEY', '#b62324'); return; }
    if (!amLeader()) { status('待機（另一個優分析分頁負責中，這頁可以關掉）', '#6e7781'); return; }
    if (!cookies().access_token) {
      status('優分析未登入，請重新登入', '#b62324');
      if (REPORT_ONLY) {
        if (pendJob() && !canAutoLogin()) await proFail('優分析被登出了，請在裝抓取器的電腦（Chrome）重新登入優分析');
        else try { await proLogin(); } catch (e) {}
        return;
      }
      try { await maybeAutoLogin(); } catch (e) {}
      // v1.3.1 被登出時通知 LINE（每 6 小時最多一次）
      try {
        const last = +localStorage.getItem('uaLogoutAlert') || 0;
        if (Date.now() - last > 6 * 3600 * 1000) { localStorage.setItem('uaLogoutAlert', String(Date.now())); gas('GET', { action: 'uaAlert', key: KEY, what: 'logout' }).catch(() => {}); }
      } catch (e) {}
      return;
    }
    // v1.11 登入憑證失效、已經在等自動登入：不再讀優分析；如果你自己登入了（憑證換新）就取消，直接接著做
    if (REPORT_ONLY && GM_getValue('uaNeedLogin', '')) {
      if (!pendJob() || GM_getValue('uaNeedLogin', '') !== tokenTag()) { GM_setValue('uaNeedLogin', ''); GM_setValue('uaWarnAt', 0); }
      else { status('優分析被登出，有報告在等，3 分鐘後自動登入', '#8250df'); try { await proLogin(); } catch (e) {} return; }
    }
    if (restLeft()) { status('優分析剛才沒有回應，休息中，還有 ' + Math.ceil(restLeft() / 60000) + ' 分鐘', '#6e7781'); return; }   // 不領工作 → Apps Script 自動改由雲端寫
    busy = true;
    try {
      // v1.9.3 自我修復：上次因登入過期暫停的報告，重新登入回來後先接著做
      let pend = null;
      try { pend = JSON.parse(GM_getValue('uaPendingJob', 'null')); } catch (e) {}
      if (pend && Date.now() - (pend.at || 0) > 20 * 60 * 1000) { GM_setValue('uaPendingJob', 'null'); pend = null; }   // 超過 20 分鐘就放棄，交給 Apps Script 逾時重派
      if (REPORT_ONLY && !pend && usedToday() >= dayCap()) { status('今天已抓 ' + usedToday() + ' 檔，到上限了，報告改由雲端寫', '#6e7781'); return; }
      if (BACKUP && !pend && Date.now() < standbyUntil) return;
      const res = pend ? { ok: true, job: pend.job } : await gas('GET', { action: 'nextJob', key: KEY });
      if (!res.ok) { status('KEY 不對（' + res.error + '）', '#b62324'); return; }
      if (res.standby) { standbyUntil = Date.now() + 55 * 1000; status('備援待命（公司電腦在跑，這台不動作）', '#6e7781'); return; }
      if (!res.job) {
        status((REPORT_ONLY ? (BACKUP ? '備援接手中' : '待命中') + '（只抓報告，今天 ' + usedToday() + '/' + dayCap() + ' 檔）' : '待命中 ') + new Date().toLocaleTimeString('zh-TW', { hour12: false }), '#2da44e');
        // 閒置夠久就在「同一分頁」重新整理保持登入；未登入時不重新整理，避免被導去登入頁多開分頁
        if (!REPORT_ONLY && Date.now() - startedAt > RELOAD_MS && cookies().access_token && !feedBusy) location.reload();
        return;
      }
      if (!pend) GM_setValue('uaUse', JSON.stringify({ d: dayKey(), n: usedToday() + 1 }));
      let result = await runJob(res.job);
      if (pend) GM_setValue('uaPendingJob', 'null');
      if (result.error === 'AUTH' && REPORT_ONLY) {
        // v1.10 只抓報告：先重新整理一次讓網站自己更新登入，回來接著做；還是不行才請使用者登入
        if (!pend) {
          GM_setValue('uaPendingJob', JSON.stringify({ job: res.job, at: Date.now() }));
          status(res.job.code + ' 登入過期，重新整理後繼續…', '#8250df');
          setTimeout(() => location.reload(), 1500);
          return;
        }
        if (canAutoLogin()) {   // 重新整理也沒用＝真的被登出 → 通知後自動登入，回來接著做
          GM_setValue('uaPendingJob', JSON.stringify(pend)); GM_setValue('uaNeedLogin', tokenTag());
          await proLogin(); return;
        }
        result = { jobId: res.job.id, error: '優分析登入過期，請在裝抓取器的電腦（Chrome）重新登入優分析' };
      } else if (result.error === 'AUTH') {
        // v1.9.3：登入過期（token 失效但 cookie 還在）不要直接判失敗 → 先自動重新登入，回來再接著做這份報告
        const mode = GM_getValue('uaLoginMode', '1');
        const canLogin = mode !== '0' && !(mode === '1' && !GM_getValue('uaLoginPw', ''));
        const tries = JSON.parse(localStorage.getItem('uaLoginTries') || '[]').filter(t => Date.now() - t < 6 * 3600 * 1000);
        if (canLogin && !pend && tries.length < 3) {
          GM_setValue('uaPendingJob', JSON.stringify({ job: res.job, at: Date.now() }));
          tries.push(Date.now()); localStorage.setItem('uaLoginTries', JSON.stringify(tries));
          gas('GET', { action: 'uaAlert', key: KEY, what: 'relogin' }).catch(() => {});
          GM_setValue(AL_KEY, Date.now());
          GM_setValue(RET_KEY, location.href);
          status(res.job.code + ' 登入過期 → 自動重新登入後繼續…', '#8250df');
          setTimeout(() => { location.href = LOGIN_URL; }, 1500);
          return;
        }
        if (!canLogin) result = { jobId: res.job.id, error: '優分析登入過期，而且公司電腦 Chrome 的竄改猴還沒設定自動登入帳密（竄改猴圖示 → 這個腳本 →「設定優分析自動登入」設定一次就會自動修復）' };
      }
      status(res.job.code + ' 交件中…', '#1f6feb');
      await gas('POST', { action: 'submitJob', key: KEY }, result);
      status(result.error ? res.job.code + ' 失敗：' + result.error : res.job.code + ' 完成 ' + result.okCount + '/' + result.total,
        result.error ? '#b62324' : '#2da44e');
    } catch (e) {
      status('錯誤：' + e.message, '#b62324');
    } finally {
      busy = false;
    }
  }

  // ================= v1.3「小助理更新重點」收集 =================
  const FEED_MS = 10 * 60 * 1000;        // 每 10 分鐘看一次有沒有新的更新
  const BACKFILL_DAYS = 31;              // 第一次往回收集約一個月
  const PAGE_WAIT_MS = 1500;
  const SEEN_KEY = 'uaFeedSeen', DONE_KEY = 'uaFeedBackfillDone', LAST_KEY = 'uaFeedLast';
  const lsGet = (k, d) => { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} };

  function feedBox() {
    const heads = [...document.querySelectorAll('div,span,h1,h2,h3,h4,p')].filter(e => e.childElementCount === 0 && e.textContent.trim() === '小助理更新重點');
    for (const h of heads) {
      let box = h.parentElement;
      for (let i = 0; i < 6 && box; i++, box = box.parentElement) {
        if (/\d{2}-\d{2}\s+\d{2}:\d{2}/.test(box.innerText) && box.querySelectorAll('*').length > 30) return box;
      }
    }
    return null;
  }

  function inferYear(mm) {
    const now = new Date();
    return (+mm > now.getMonth() + 2) ? now.getFullYear() - 1 : now.getFullYear();
  }

  // 讀目前這一頁的每一列：漲跌%、代號、名稱、摘要、日期
  function readRows(box) {
    const out = [];
    const cands = [...box.querySelectorAll('tr, [role=row], li, div')].filter(el => {
      const t = el.innerText || '';
      if (!/\d{2}-\d{2}\s+\d{2}:\d{2}/.test(t) || !/(^|\s)\d{4,6}[A-Z]?(\s|$)/.test(t)) return false;
      return (t.match(/\d{2}-\d{2}\s+\d{2}:\d{2}/g) || []).length === 1;   // 一列只有一個時間＝最小的列
    });
    const rows = cands.filter(el => !cands.some(o => o !== el && el.contains(o)));
    for (const el of rows) {
      // 用最底層的文字格當欄位（不管是表格還是手機版卡片都適用），拿不到才用換行切
      let parts = [...el.querySelectorAll('*')].filter(e => e.childElementCount === 0).map(e => (e.textContent || '').trim()).filter(Boolean);
      if (!parts.some(x => /^\d{4,6}[A-Z]?$/.test(x))) parts = (el.innerText || '').split(/\n|\t/).map(x => x.trim()).filter(Boolean);
      const dm = (el.innerText.match(/(\d{2})-(\d{2})\s+(\d{2}):(\d{2})/) || []);
      const ci = parts.findIndex(x => /^\d{4,6}[A-Z]?$/.test(x));
      if (ci < 0 || !dm.length) continue;
      const pcts = (el.innerText.match(/[+-]\d+(?:\.\d+)?%/g) || []).map(x => parseFloat(x));
      const rest = parts.filter((x, i) => i !== ci && !/^[+-]?\d+(?:\.\d+)?%$/.test(x) && !/^\d{2}-\d{2}\s+\d{2}:\d{2}$/.test(x));
      const name = parts[ci + 1] && !/\d{2}-\d{2}\s+\d{2}:\d{2}/.test(parts[ci + 1]) ? parts[ci + 1] : '';
      const text = rest.filter(x => x !== name).sort((a, b) => b.length - a.length)[0] || '';
      if (!text) continue;
      const d = inferYear(dm[1]) + '-' + dm[1] + '-' + dm[2] + ' ' + dm[3] + ':' + dm[4];
      out.push({ d, code: parts[ci], name, text: text.replace(/\s+/g, ' ').slice(0, 300), p10: pcts[0] ?? null, p1m: pcts[1] ?? null });
    }
    return out;
  }

  function nextBtn(box) {
    const btns = [...box.querySelectorAll('button, a, li, span, div')].filter(e => e.childElementCount === 0 && e.textContent.trim() === '>');
    const b = btns[0];
    if (!b) return null;
    const cls = (b.className || '') + ' ' + ((b.parentElement && b.parentElement.className) || '');
    if (/disabled/i.test(cls) || b.disabled || b.getAttribute('aria-disabled') === 'true') return null;
    return b;
  }

  const sleep2 = ms => new Promise(r => setTimeout(r, ms));
  async function waitChange(box, before) {
    for (let i = 0; i < 20; i++) {
      await sleep2(250);
      const now = readRows(box).map(r => r.d + r.code).join('|');
      if (now && now !== before) return true;
    }
    return false;
  }

  function rowKey(r) { return r.d + '|' + r.code + '|' + r.text.slice(0, 20); }

  let feedBusy = false;
  async function feedTick(force) {
    if (feedBusy || busy || REPORT_ONLY || restLeft()) return;
    if (/貼上/.test(WEBAPP_URL) || !amLeader()) return;
    if (!force && Date.now() - lsGet(LAST_KEY, 0) < FEED_MS) return;
    const box = feedBox();
    if (!box) return;                               // 這個頁面沒有「小助理更新重點」
    feedBusy = true;
    try {
      const seen = new Set(lsGet(SEEN_KEY, []));
      const backfill = !lsGet(DONE_KEY, false);
      const oldest = Date.now() - BACKFILL_DAYS * 86400000;
      const fresh = [];
      let pages = 0, stop = false;
      // 如果不在第 1 頁，先點「|<」回第 1 頁
      const first = [...box.querySelectorAll('button, a, li, span, div')].find(e => e.childElementCount === 0 && e.textContent.trim() === '|<');
      if (first) { const before = readRows(box).map(r => r.d + r.code).join('|'); first.click(); await waitChange(box, before); }
      while (!stop && pages < 800) {
        if (busy) break;                            // 有報告工作進來，先讓報告
        const rows = readRows(box);
        pages++;
        status('收集小助理更新 第 ' + pages + ' 頁', '#8250df');
        let newOnPage = 0;
        for (const r of rows) {
          const k = rowKey(r);
          if (seen.has(k)) continue;
          seen.add(k); fresh.push(r); newOnPage++;
        }
        const last = rows[rows.length - 1];
        if (!rows.length) break;
        if (last && new Date(last.d.replace(' ', 'T') + ':00+08:00').getTime() < oldest) stop = true;   // 超過一個月
        if (!backfill && newOnPage === 0) stop = true;                         // 平常：遇到看過的就停
        if (fresh.length >= 200) { await sendFeed(fresh.splice(0)); }
        if (stop) break;
        const nb = nextBtn(box);
        if (!nb) { stop = true; break; }
        const before = rows.map(r => r.d + r.code).join('|');
        nb.click();
        await sleep2(PAGE_WAIT_MS);
        if (!(await waitChange(box, before))) break;
      }
      if (fresh.length) await sendFeed(fresh);
      if (backfill && stop) lsSet(DONE_KEY, true);
      lsSet(SEEN_KEY, [...seen].slice(-6000));
      lsSet(LAST_KEY, Date.now());
      status('小助理更新已收集（' + pages + ' 頁）' + new Date().toLocaleTimeString('zh-TW', { hour12: false }), '#2da44e');
      if (first) first.click();
    } catch (e) {
      status('收集更新失敗：' + e.message, '#b62324');
    } finally {
      feedBusy = false;
    }
  }

  async function sendFeed(items) {
    if (!items.length) return;
    const res = await gas('POST', { action: 'feed', key: KEY }, { items });
    if (!res.ok) throw new Error(res.error || '交件失敗');
  }

  // ---- 自動登入的判斷（在主頁面、而且偵測到未登入時呼叫）----
  function inNight() { const d = new Date(), m = d.getHours() * 60 + d.getMinutes(); return m >= 30 && m <= 450; }
  // 分辨登入憑證有沒有換新，只存一個算出來的數字，不存憑證本身
  function tokenTag() { let h = 5381; for (const c of String(cookies().access_token || '')) h = (h * 33 + c.charCodeAt(0)) >>> 0; return 't' + h; }
  function proLogin() {
    return reportLogin(q => gas('GET', Object.assign({ key: KEY }, Object.fromEntries(new URLSearchParams(q)))).catch(() => ({})),
      () => { GM_setValue(RET_KEY, location.href); GM_setValue('uaTagBefore', cookies().access_token ? tokenTag() : ''); status('自動登入中…', '#8250df'); location.href = LOGIN_URL; }, proFail);
  }
  // 抓到一半的那份報告做不下去 → 馬上回報，不要卡住
  async function proFail(why) {
    const p = pendJob(); GM_setValue('uaPendingJob', 'null'); GM_setValue('uaNeedLogin', '');
    if (p) await gas('POST', { action: 'submitJob', key: KEY }, { jobId: p.job.id, error: why }).catch(() => {});
  }
  async function maybeAutoLogin() {
    if (REPORT_ONLY) return;
    const mode = GM_getValue('uaLoginMode', '1');
    if (mode === '0' || (mode === '1' && !GM_getValue('uaLoginPw', ''))) return;
    const tries = JSON.parse(localStorage.getItem('uaLoginTries') || '[]').filter(t => Date.now() - t < 6 * 3600 * 1000);
    if (tries.length >= 3) return;                              // 6 小時內最多試 3 次，避免一直失敗
    let go = inNight();
    if (!go) {
      const res = await gas('GET', { action: 'hasJob', key: KEY }).catch(() => ({}));
      if (res && res.jobs > 0) {
        const warned = +localStorage.getItem('uaReloginWarn') || 0;
        if (!warned || Date.now() - warned > 30 * 60 * 1000) {    // 先通知，3 分鐘後才登入
          localStorage.setItem('uaReloginWarn', String(Date.now()));
          gas('GET', { action: 'uaAlert', key: KEY, what: 'relogin' }).catch(() => {});
          return;
        }
        go = Date.now() - warned > 3 * 60 * 1000;
      }
    }
    if (!go) return;
    tries.push(Date.now()); localStorage.setItem('uaLoginTries', JSON.stringify(tries));
    GM_setValue(AL_KEY, Date.now());
    GM_setValue(RET_KEY, location.href);
    status('自動登入中…', '#8250df');
    if (!loginStep()) setTimeout(() => { location.href = LOGIN_URL; }, 1500);   // v1.8 直接開登入頁
  }
  // 登入後回到原本的頁面
  (function () {
    const ret = GM_getValue(RET_KEY, '');
    // v1.11 登入頁直接跳回來、憑證沒換新＝其實沒登入成功，不能當成功（不然會一直重來）
    if (REPORT_ONLY && ret && cookies().access_token && alRecent() && GM_getValue('uaTagBefore', '') === tokenTag()) {
      GM_setValue(RET_KEY, ''); GM_setValue(AL_KEY, 0);
      proFail('自動登入優分析沒有成功，請在裝抓取器的電腦（Chrome）自己登入一次');
    } else if (ret && cookies().access_token && alRecent()) { GM_setValue(RET_KEY, ''); GM_setValue(AL_KEY, 0); localStorage.removeItem('uaLoginTries'); GM_setValue('uaLoginTries3', '[]'); GM_setValue('uaNeedLogin', '');
      gas('GET', { action: 'uaAlert', key: KEY, what: 'loggedin' }).catch(() => {});
      if (location.href !== ret) location.href = ret; }
    else if (!cookies().access_token && alRecent()) { let n = 0; const iv = setInterval(() => { n++; if (loginStep() || n > 15) clearInterval(iv); }, 1500); }
  })();

  status('啟動中…');
  setTimeout(tick, 3000);
  setInterval(tick, POLL_MS);
  if (!REPORT_ONLY) {
    setTimeout(() => feedTick(false), 15000);
    setInterval(() => feedTick(false), 60 * 1000);
  }
})();
