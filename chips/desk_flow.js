#!/usr/bin/env node
/* 決策台的產業資料先算好：node chips/desk_flow.js <chips-data 資料夾>
 * 直接執行 tampermonkey/uanalyze-decision-desk.user.js 裡的 buildFlow，所以算法只有那一份，不會兩邊不一樣。
 * 輸出 desk.json：{ k: 產業名單的版本, flow: 結果 }。失敗時結束碼不是 0，由 workflow 移除舊檔。
 */
'use strict';
const fs = require('fs'), path = require('path');
const dir = process.argv[2] || 'chips-out';
const src = fs.readFileSync(path.join(__dirname, '../tampermonkey/uanalyze-decision-desk.user.js'), 'utf8');
// 假的瀏覽器環境：只夠讓程式載入，不會畫畫面、不會連網
global.window = global;
global.localStorage = { getItem: () => null, setItem() {} };
global.document = { readyState: 'loading', addEventListener() {} };
global.XMLHttpRequest = function () {};
global.fetch = () => Promise.reject(new Error('不連網'));
(0, eval)(src);
const J = async p => JSON.parse(fs.readFileSync(path.join(dir, p), 'utf8'));
(async () => {
  const S = global.__udx, rank = await J('rank.json'), flow = await S.buildFlow(J, rank);
  if (flow.d !== rank.d || flow.themes.length !== 48 || !flow.themes.some(t => t.rk) || Object.keys(flow.stk).length < 500) throw new Error('結果不完整');
  fs.writeFileSync(path.join(dir, 'desk.json'), JSON.stringify({ k: S.flowKey(), flow }));
  console.log(`決策台產業資料：${flow.d}，順風 ${flow.themes.filter(t => t.w === 'tail').length} 個`);
})().catch(e => { console.error('決策台產業資料算不出來', e); process.exit(1); });
