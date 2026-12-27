// Atlas：畫面檔存在手機 → 打開瞬間出現；新版在背景更新
// v47：「今天決定」加盤中監看：即時價、暫定分數、離停損多遠、順風產業今天漲跌；停損價可以記住。
// v46：分數只是初步篩選：「可以買」改「值得研究」，加「往下研究 4 件事」和「等到什麼時候」。
// v45：「先研究」加入普通產業、避開逆風；7 分以上但逆風改成先不動（13 年回測）。
// v43：產業的「勝率」改標「贏過平均」，同業比較改標「贏過同業」。
// v42：選股第一頁改成「今天決定」（結論＋3 個理由、附回測勝率），同產業誰先漲、估值。
const V = 'atlas-shell-v47';
const SHELL = ['./icon-180.png', './icon-192.png', './icon-512.png', './manifest.webmanifest', './lwc-4.1.3.js'];
self.addEventListener('install', e => {
  e.waitUntil(caches.open(V).then(async c => {
    // 主畫面加版本參數，繞過 GitHub CDN 的 10 分鐘舊快取，確保裝到的是新版
    const r = await fetch('./index.html?v=' + V, { cache: 'reload' });
    if (!r.ok) throw new Error('Atlas 外殼下載失敗');
    await c.put('./', r);
    await c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' })));
  }).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== V && k.startsWith('atlas-shell')).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const u = new URL(req.url);
  const base = new URL('./', self.registration.scope).pathname;
  const mine = u.origin === location.origin && u.pathname.startsWith(base);
  if (!mine) return;
  const page = u.pathname === base || u.pathname === base + 'index.html';
  const key = page ? './' : './' + u.pathname.slice(base.length);
  if (!page && !SHELL.includes(key)) return;
  // 僅共用已知靜態檔，其他請求及其查詢參數均交給網路。
  const cache = caches.open(V).catch(() => null);
  const cached = cache.then(c => c && c.match(key)).catch(() => null);
  const net = fetch(page ? './index.html?v=' + V : req, {cache: 'no-cache'})
    .catch(() => new Response('離線中，請連線後重試', {
      status: 503, headers: {'Content-Type': 'text/plain; charset=utf-8'}
    }));
  // 先複製回應再交給頁面，讓背景寫入也受事件生命週期保護。
  const update = net.then(async r => {
    if (!r.ok) return;
    const copy = r.clone(), c = await cache;
    if (c) await c.put(key, copy);
  });
  e.waitUntil(update.catch(() => {}));
  e.respondWith(cached.then(hit => hit || net));
});
