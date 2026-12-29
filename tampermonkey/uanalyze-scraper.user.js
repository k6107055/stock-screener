// ==UserScript==
// @name         優分析小助理抓取器（股票檔案小幫手）
// @namespace    stock-file-helper
// @version      1.13.0
// @description  v1.13 只有公司電腦會抓報告；家裡和手機只用來看，不會被定時擠掉。公司只在「有報告要抓」或「你在公司打開優分析」時才自動登入。新裝的電腦預設「只抓報告」：LINE 傳「報告 3167」才抓那一檔，其他時間不讀優分析；原本就裝好的電腦維持完整功能。① LINE 傳「報告 3167」時抓小助理 20 個分類（v1.9 配合優分析改版：POST＋lab/affiliated/single）② 每 10 分鐘收集「小助理更新重點」交給 Apps Script（追蹤推播、雷達、歷史紀錄）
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

  // ================= v1.13 角色：主力／只看 =================
  // main（主力，公司電腦）：唯一會領報告、會自動登入的電腦。view（只看，家裡電腦）：這支腳本完全不動作，不抓、不登入、不連小幫手。
  // 哪一台是主力由小幫手（Apps Script）認編號 PC_ID；不是主力的電腦來問，會被告知 notMain，之後就自動變成「只看」。
  const VER = '1.13.0';
  const PC_ID = (() => { let v = GM_getValue('uaPcId', ''); if (!v) { v = Math.random().toString(36).slice(2, 10); GM_setValue('uaPcId', v); } return v; })();
  const ROLE = (() => {
    let r = GM_getValue('uaRole', '');
    if (r === 'backup') r = 'view';                                  // v1.12 的備援 → 只看
    if (r !== 'main' && r !== 'view') r = REPORT_ONLY ? 'view' : 'main';
    GM_setValue('uaRole', r);
    return r;
  })();
  const ID_QS = '&role=' + ROLE + '&pc=' + PC_ID + '&v=' + VER;
  // 右下角小標籤（也把版本、角色、編號寫在上面，方便檢查）
  const badge = document.createElement('div');
  badge.style.cssText = 'position:fixed;right:10px;bottom:10px;z-index:2147483647;padding:4px 10px;' +
    'border-radius:12px;font:12px/1.6 sans-serif;color:#fff;background:#555;opacity:.85;pointer-events:none';
  badge.id = 'ua-scraper-badge';
  Object.assign(badge.dataset, { v: VER, role: ROLE, pc: PC_ID });
  function status(msg, color) {
    badge.textContent = '📡 抓取器：' + msg;
    badge.style.background = color || '#555';
    if (!badge.isConnected && document.body) document.body.appendChild(badge);
  }
  if (ROLE === 'view') {
    GM_registerMenuCommand('把這台設成抓報告的主力電腦', () => {
      if (!confirm('把這台設成主力？之後報告都由這台抓，原本那台會停止。家裡或只用來看的電腦請不要按。')) return;
      GM_setValue('uaRole', 'main'); GM_setValue('uaClaimMain', 1); location.reload();
    });
    if (location.hostname === 'pro.uanalyze.com.tw') { status('這台只用來看（不抓報告、不自動登入）', '#6e7781'); setTimeout(() => badge.remove(), 8000); }
    return;
  }
  const REST_MS = 60 * 60 * 1000;
  const restLeft = () => Math.max(0, (+GM_getValue('uaRestAt', 0) || 0) + REST_MS - Date.now());
  const dayKey = () => { const d = new Date(); return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate(); };
  const dayCap = () => Math.max(1, +GM_getValue('uaDayCap', 5) || 5);
  const usedToday = () => { try { const u = JSON.parse(GM_getValue('uaUse', '{}')); return u.d === dayKey() ? u.n : 0; } catch (e) { return 0; } };

  // ================= v1.4 自動重新登入 =================
  // v1.13 規則（只有主力電腦）：① 有「報告」在等 → 登入去抓  ② 你在這台打開或切到優分析、而且真的動了滑鼠 → 登入
  //       其他時間一律不登入（沒有半夜登入、沒有定時登入），所以你在手機或家裡看的時候不會被擠掉。
  // 帳號密碼：Chrome 右上角竄改猴圖示 → 這個腳本底下「設定優分析自動登入」，只存在這台電腦的竄改猴裡。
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
    GM_setValue('uaLoginTries3', '[]');
    alert('已儲存。之後只在「有報告要抓」或「你在這台打開優分析」時自動登入。');
  });
  // 這支腳本自己換頁或重新整理時先記一下，才分得出「你打開的」和「程式自己開的」
  const selfNav = () => GM_setValue('uaSelfNav', Date.now());
  const openedBySelf = Date.now() - (+GM_getValue('uaSelfNav', 0) || 0) < 30 * 1000;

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
      if (GM_getValue('uaAlSent', 0) === GM_getValue(AL_KEY, 0)) return true;   // 每次登入只送一次密碼，密碼錯了不會一直試
      GM_setValue('uaAlSent', GM_getValue(AL_KEY, 0));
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

  // 有報告在等 → 登入。自己要的報告馬上登入；別人要的先 LINE 通知你，3 分鐘後才登入（小幫手回 wait 秒數）。
  // ask(q)＝問 Apps Script，go()＝開始登入。每一輪都重新確認還有沒有報告在等，別的分頁已經接走就取消。
  const pendJob = () => { try { const p = JSON.parse(GM_getValue('uaPendingJob', 'null')); return p && Date.now() - (p.at || 0) < 20 * 60 * 1000 ? p : null; } catch (e) { return null; } };
  const loginTries = () => { try { return JSON.parse(GM_getValue('uaLoginTries3', '[]')).filter(t => Date.now() - t < 6 * 3600 * 1000); } catch (e) { return []; } };
  const canAutoLogin = () => { const m = GM_getValue('uaLoginMode', '1'); return (m === '2' || !!GM_getValue('uaLoginPw', '')) && m !== '0' && loginTries().length < 3; };   // 連續失敗 3 次就停 6 小時；成功會歸零
  let loginBusy = false;
  async function reportLogin(ask, go) {
    if (loginBusy) return;
    loginBusy = true;
    try { return await reportLoginStep(ask, go); } finally { loginBusy = false; }
  }
  async function reportLoginStep(ask, go) {
    const clear = () => { GM_setValue('uaWaitSince', 0); GM_setValue('uaWarnAt', 0); };
    const can = canAutoLogin() && !restLeft() && !(REPORT_ONLY && !pendJob() && usedToday() >= dayCap());
    const p = pendJob();
    const r = await ask('action=hasJob&can=' + (can ? 1 : 0));         // 不能登入也要報到，看門狗才知道這台還活著
    if (r && r.notMain) return 'notMain';
    if (!can) return;
    let wait = p ? +p.job.wait || 0 : +(r && r.wait) || 0;
    if (!p) {
      if (!(r && r.jobs > 0)) return clear();
      const since = +GM_getValue('uaWaitSince', 0) || 0;
      if (!since || Date.now() - since > 30 * 60 * 1000) { GM_setValue('uaWaitSince', Date.now()); return; }
      if (Date.now() - since < 15 * 1000) return;                      // 先等一下：如果別的分頁已經登入，報告會被接走
    }
    if (wait > 0) {
      const warned = +GM_getValue('uaWarnAt', 0) || 0;
      if (!warned || Date.now() - warned > 30 * 60 * 1000) { GM_setValue('uaWarnAt', Date.now()); ask('action=uaAlert&what=relogin'); return; }
      if (Date.now() - warned < wait * 1000) return;
    }
    clear();
    startLogin('report', go);
  }
  function startLogin(why, go) {
    GM_setValue('uaLoginTries3', JSON.stringify(loginTries().concat(Date.now())));
    GM_setValue('uaLoginWhy', why);
    GM_setValue(AL_KEY, Date.now());
    selfNav();
    go();
  }
  // 你在這台打開（或切到）優分析，而且 1 分鐘內真的動了滑鼠 → 登入。只是分頁開著、程式自己重新整理，都不算。
  function openLogin(go) {
    let until = openedBySelf ? 0 : Date.now() + 60 * 1000, done = false;
    const arm = () => { until = Date.now() + 60 * 1000; };
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') arm(); });
    window.addEventListener('focus', arm);
    const on = e => {
      if (done || !e.isTrusted || document.visibilityState !== 'visible' || Date.now() > until || !canAutoLogin()) return;
      if (location.hostname === 'pro.uanalyze.com.tw' && cookies().access_token) return;
      done = true;
      setTimeout(() => startLogin('open', go), 600);
    };
    ['pointermove', 'pointerdown', 'wheel'].forEach(k => window.addEventListener(k, on, { passive: true }));
  }
  // 登入狀態有變才記一筆（LINE 傳「進度」看得到）
  function noteState(ask, st) {
    if (GM_getValue('uaState', '') === st) return;
    GM_setValue('uaState', st);
    const auto = Date.now() - (+GM_getValue('uaLoginOkAt', 0) || 0) < 10 * 60 * 1000;
    ask('action=uaLog&what=' + (st === 'in' ? 'login_' + (auto ? GM_getValue('uaLoginWhy', '') : 'manual') : 'logout'));
  }
  // 已經決定要登入、但帳密還沒送出（正在等網站把畫面帶到登入頁）
  const loggingIn = () => alRecent() && GM_getValue('uaAlSent', 0) !== GM_getValue(AL_KEY, 0);
  function cookies() {
    const o = {};
    document.cookie.split(';').forEach(c => {
      const i = c.indexOf('=');
      if (i > 0) o[c.slice(0, i).trim()] = decodeURIComponent(c.slice(i + 1));
    });
    return o;
  }

  // v1.8 優分析改版：被登出時 pro 會被導到 store.uanalyze.com.tw（首頁或 /login）。
  // 在 store 上也照規則判斷要不要自動登入，並直接打開登入頁，不再靠點「登入 / 註冊」按鈕。
  const LOGIN_URL = 'https://store.uanalyze.com.tw/login?redirect_uri=' + encodeURIComponent('https://pro.uanalyze.com.tw/lab/dashboard');
  if (location.hostname === 'store.uanalyze.com.tw') {
    const url = GM_getValue('cfgUrl', ''), key = GM_getValue('cfgKey', '');
    const ask = (q) => new Promise(res => GM_xmlhttpRequest({ method: 'GET', url: url + '?' + q + '&key=' + encodeURIComponent(key) + ID_QS, anonymous: true, timeout: 30000,
      onload: r => { try { res(JSON.parse(r.responseText)); } catch (e) { res({}); } }, onerror: () => res({}), ontimeout: () => res({}) }));
    // 抓到一半被登出、又沒辦法自動登入：馬上回報，那份報告改由雲端寫，不會卡住
    const failPend = why => {
      const p = pendJob(); if (!p || !url) return;
      GM_setValue('uaPendingJob', 'null');
      GM_xmlhttpRequest({ method: 'POST', url: url + '?action=submitJob&key=' + encodeURIComponent(key) + ID_QS, data: JSON.stringify({ jobId: p.job.id, error: why, toCloud: true }), headers: { 'Content-Type': 'text/plain;charset=utf-8' }, anonymous: true, timeout: 60000, onload: () => {}, onerror: () => {}, ontimeout: () => {} });
    };
    let filling = false;
    const fill = () => {
      filling = true;
      let n = 0; const step = () => { if (!loginStep() && ++n <= 20) setTimeout(step, 1500); };
      setTimeout(step, 1200);
      setTimeout(() => {   // 2 分半後還停在登入頁＝沒登入成功（分頁在背景時計時器會變慢，不能抓太緊）
        filling = false;
        if (url) ask('action=uaLog&what=login_fail');
        failPend('自動登入優分析沒有成功，請在公司電腦的 Chrome 自己登入一次，並檢查選單裡存的帳密');
      }, 150 * 1000);
    };
    const go = () => { if (location.pathname === '/login') return fill(); GM_setValue(RET_KEY, 'https://pro.uanalyze.com.tw/lab/dashboard'); location.href = LOGIN_URL; };
    let off = false;
    async function storeTick() {
      if (off || !url || filling) return;
      noteState(ask, 'out');
      if (pendJob() && !canAutoLogin()) failPend('優分析被登出了，請在公司電腦的 Chrome 重新登入優分析');
      if (await reportLogin(ask, go) === 'notMain') { off = true; GM_setValue('uaRole', 'view'); }
    }
    if (loggingIn()) go(); else openLogin(go);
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
    if (!confirm(REPORT_ONLY ? '改成「完整」？會每 10 分鐘收集小助理更新，第一次還會往回翻約一個月，讀取量大很多。' : '改成「只抓報告」？會停止收集小助理更新。')) return;
    GM_setValue('uaMode', REPORT_ONLY ? 'full' : 'report'); location.reload();
  });
  GM_registerMenuCommand('改成只用來看（這台不再抓報告）', () => {
    if (!confirm('這台改成只用來看？之後報告不會由這台抓。')) return;
    GM_setValue('uaRole', 'view'); location.reload();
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

  let busy = false, off = false;   // off：小幫手說這台不是主力 → 停止動作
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

  // ---------- 和 Apps Script 溝通 ----------
  function gas(method, params, body) {
    const qs = Object.keys(params).map(k => k + '=' + encodeURIComponent(params[k])).join('&');
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method: method,
        url: WEBAPP_URL + '?' + qs + ID_QS,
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
    if (busy || feedBusy || off) return;
    if (/貼上/.test(WEBAPP_URL) || /貼上/.test(KEY)) { status('還沒連到 LINE 小幫手：竄改猴圖示 → 設定 Apps Script 網址與 KEY', '#b62324'); return; }
    if (!amLeader()) { status('待機（另一個優分析分頁負責中，這頁可以關掉）', '#6e7781'); return; }
    if (loggingIn()) { status('自動登入中…', '#8250df'); return; }
    if (!cookies().access_token) {   // 被登出是正常的：可能你正在手機或家裡看
      noteState(askPro, 'out');
      status(canAutoLogin() ? '已登出（你可能在手機或家裡看）。有報告會自己登入；要在這台看，動一下滑鼠就會登入' : '已登出，而且沒存帳密，沒辦法自動登入 → 竄改猴選單「設定優分析自動登入」', canAutoLogin() ? '#6e7781' : '#b62324');
      if (pendJob() && !canAutoLogin()) await proFail('優分析被登出了，請在公司電腦的 Chrome 重新登入優分析');
      try { if (await proLogin() === 'notMain') stopHere(); } catch (e) {}
      return;
    }
    noteState(askPro, 'in');
    if (restLeft()) { status('優分析剛才沒有回應，休息中，還有 ' + Math.ceil(restLeft() / 60000) + ' 分鐘', '#6e7781'); return; }   // 不領工作 → Apps Script 自動改由雲端寫
    busy = true;
    try {
      // v1.9.3 自我修復：上次因登入過期暫停的報告，重新登入回來後先接著做
      let pend = null;
      try { pend = JSON.parse(GM_getValue('uaPendingJob', 'null')); } catch (e) {}
      if (pend && Date.now() - (pend.at || 0) > 20 * 60 * 1000) { GM_setValue('uaPendingJob', 'null'); pend = null; }   // 超過 20 分鐘就放棄，交給 Apps Script 逾時重派
      if (REPORT_ONLY && !pend && usedToday() >= dayCap()) { status('今天已抓 ' + usedToday() + ' 檔，到上限了，報告改由雲端寫', '#6e7781'); return; }
      const res = pend ? { ok: true, job: pend.job } : await gas('GET', { action: 'nextJob', key: KEY });
      if (!res.ok) { status('KEY 不對（' + res.error + '）', '#b62324'); return; }
      if (res.notMain) { stopHere(); return; }
      if (!res.job) {
        status((REPORT_ONLY ? '待命中（只抓報告，今天 ' + usedToday() + '/' + dayCap() + ' 檔）' : '待命中 ') + new Date().toLocaleTimeString('zh-TW', { hour12: false }), '#2da44e');
        // 閒置夠久就在「同一分頁」重新整理保持登入；未登入時不重新整理，避免被導去登入頁多開分頁
        if (!REPORT_ONLY && Date.now() - startedAt > RELOAD_MS && cookies().access_token && !feedBusy) { selfNav(); location.reload(); }
        return;
      }
      if (!pend) GM_setValue('uaUse', JSON.stringify({ d: dayKey(), n: usedToday() + 1 }));
      let result = await runJob(res.job);
      if (pend) GM_setValue('uaPendingJob', 'null');
      if (result.error === 'AUTH') {
        // 憑證還在但已經失效＝你在別的地方登入過。先記住這份，重新整理讓網站確認；真的被登出就照規則登入，回來接著做。
        if (!pend && canAutoLogin()) {
          GM_setValue('uaPendingJob', JSON.stringify({ job: res.job, at: Date.now() }));
          status(res.job.code + ' 已被登出，重新登入後繼續…', '#8250df');
          noteState(askPro, 'out');
          setTimeout(() => startLogin('report', goPro), Math.max(1500, (+res.job.wait || 0) * 1000));
          if (+res.job.wait) gas('GET', { action: 'uaAlert', key: KEY, what: 'relogin' }).catch(() => {});
          off = true;                                                // 等換頁，這段時間不要再領工作
          return;
        }
        result = { jobId: res.job.id, error: canAutoLogin() ? '優分析登入過期，自動登入後還是讀不到' : '優分析被登出，而且公司電腦還沒存自動登入的帳密（竄改猴圖示 →「設定優分析自動登入」）', toCloud: true };
      }
      status(res.job.code + ' 交件中…', '#1f6feb');
      await gas('POST', { action: 'submitJob', key: KEY }, result);
      status(result.error ? res.job.code + ' 沒抓到：' + result.error : res.job.code + ' 完成 ' + result.okCount + '/' + result.total,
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

  // ---- 自動登入 ----
  // 分辨登入憑證有沒有換新，只存一個算出來的數字，不存憑證本身
  function tokenTag() { let h = 5381; for (const c of String(cookies().access_token || '')) h = (h * 33 + c.charCodeAt(0)) >>> 0; return 't' + h; }
  const askPro = q => gas('GET', Object.assign({ key: KEY }, Object.fromEntries(new URLSearchParams(q)))).catch(() => ({}));
  const goPro = () => { GM_setValue(RET_KEY, location.href); GM_setValue('uaTagBefore', cookies().access_token ? tokenTag() : ''); status('自動登入中…', '#8250df'); location.reload(); };   // 重新整理後網站會自己帶到它的登入頁
  const proLogin = () => reportLogin(askPro, goPro);
  function stopHere() { off = true; GM_setValue('uaRole', 'view'); status('報告由公司電腦抓，這台只用來看', '#6e7781'); setTimeout(() => badge.remove(), 8000); }
  // 抓到一半的那份報告做不下去 → 馬上回報，不要卡住
  async function proFail(why) {
    const p = pendJob(); GM_setValue('uaPendingJob', 'null');
    if (p) await gas('POST', { action: 'submitJob', key: KEY }, { jobId: p.job.id, error: why, toCloud: true }).catch(() => {});
  }
  // 登入完回來：憑證有換新才算成功
  (function () {
    const ret = GM_getValue(RET_KEY, '');
    if (loggingIn() && (!cookies().access_token || GM_getValue('uaTagBefore', '') === tokenTag())) {   // 網站沒把畫面帶到登入頁 → 15 秒後自己過去
      setTimeout(() => { selfNav(); location.href = LOGIN_URL; }, 15 * 1000);
      return;
    }
    if (!alRecent() || !cookies().access_token) return;
    GM_setValue(RET_KEY, '');
    if (GM_getValue('uaTagBefore', '') === tokenTag()) {             // 登入頁直接跳回來、憑證沒換新＝其實沒登入成功
      GM_setValue(AL_KEY, 0); askPro('action=uaLog&what=login_fail');
      proFail('自動登入優分析沒有成功，請在公司電腦的 Chrome 自己登入一次');
      return;
    }
    GM_setValue('uaLoginOkAt', Date.now()); GM_setValue(AL_KEY, 0); GM_setValue('uaLoginTries3', '[]'); GM_setValue('uaTagBefore', '');
    if (ret && location.href !== ret) { selfNav(); location.href = ret; }
  })();
  if (GM_getValue('uaClaimMain', 0)) { GM_setValue('uaClaimMain', 0); askPro('action=setMain'); }
  openLogin(goPro);

  status('啟動中…');
  setTimeout(tick, 3000);
  setInterval(tick, POLL_MS);
  if (!REPORT_ONLY) {
    setTimeout(() => feedTick(false), 15000);
    setInterval(() => feedTick(false), 60 * 1000);
  }
})();
