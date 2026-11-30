#!/usr/bin/env python3
"""Atlas 完工檢查（Claude Code 的 Stop hook 會自動執行）

Claude 每次要說「做完了」之前會跑這支程式：
  - 沒有改任何檔案 → 直接放行
  - 有改 → 依序檢查；任何一項沒過就擋下來（exit 2），把缺漏丟回給 Claude 補完

檢查項目
  一定會跑（小改也跑）：
    1. 安全：新增的內容不能有金鑰、token、Apps Script 網址、持股成本資料（repo 是公開的）
    2. 程式不壞：JS／HTML 內嵌程式／Python／JSON／Apps Script 都要能解析
    3. 改了 Atlas 畫面 → sw.js 的版本號一定要跟著改（不然手機不會換新版）
  正常改動才跑（超過 SMALL_LINES 行）：
    4. 需求清單 .claude/TASK.md：每一條都打勾、每一條都寫「→ 證據」
    5. 頁籤順序：自選→庫存→資訊→記帳→選股→資產
    6. 台股顏色：--up 是紅、--down 是綠
    7. 畫面實測：手機 390px、電腦 1440px 各點一遍每個頁籤，沒有程式錯誤、沒有空白、手機沒有左右超出，截圖存 .claude/checks/shots/
    8. 改了 Cloudflare 中繼站 → TASK.md 要寫部署了沒

手動執行：python3 .claude/checks/done_check.py --manual
"""
import hashlib, json, os, re, subprocess, sys, tempfile, threading, time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
STATE_DIR = ROOT / '.claude' / '.state'
STATE = STATE_DIR / 'done_check.json'
TASK = ROOT / '.claude' / 'TASK.md'
SHOTS = ROOT / '.claude' / 'checks' / 'shots'
ATLAS = 'docs/atlas/index.html'
SW = 'docs/atlas/sw.js'
TAB_ORDER = ['自選', '庫存', '資訊', '記帳', '選股', '資產']
SMALL_LINES = 10      # 新增＋刪除合計 ≤ 這個行數＝小改，只跑 1～3
MAX_BLOCKS = 3        # 連續擋超過這個次數就放行（避免卡死），並提醒使用者

SECRET_PATTERNS = [
    (r'AIza[0-9A-Za-z_\-]{35}', 'Google／Gemini API 金鑰'),
    (r'eyJ[A-Za-z0-9_\-]{20,}\.[A-Za-z0-9_\-]{20,}\.[A-Za-z0-9_\-]{10,}', 'JWT token（FinMind 之類）'),
    (r'\b\d{8,10}:[A-Za-z0-9_\-]{35}\b', 'Telegram bot token'),
    (r'script\.google\.com/macros/s/[A-Za-z0-9_\-]{30,}', 'Apps Script 完整網址（配對用，不能公開）'),
    (r'(?<![0-9a-fA-F])[0-9a-f]{32,}(?![0-9a-fA-F])', '32 碼以上的金鑰（GAS_KEY／配對金鑰）'),
    (r'[A-Za-z0-9+/]{150,}={0,2}', 'LINE channel token 之類的長字串'),
    (r'(?i)(api[_-]?key|token|secret|password)\s*[:=]\s*["\'][^"\'\s]{12,}["\']', '寫死在程式裡的金鑰／密碼'),
]
HOLDING_KEYS = r'(?i)["\'](avgCost|avg_cost|costBasis|成本價|持有股數|持股成本|holdings?)["\']\s*:\s*[\[\{0-9"]'
HOLDING_FILE = r'(?i)(hold|ledger|portfolio|持股|庫存|記帳|asset)[^/]*\.(json|csv)$'
SECRET_SKIP = re.compile(r'(\.png|\.jpg|\.jpeg|\.gif|\.ico|\.woff2?|lwc-[\d.]+\.js|docs/data/)')


def sh(*args, check=False):
    r = subprocess.run(args, cwd=ROOT, capture_output=True, text=True)
    if check and r.returncode:
        raise RuntimeError(r.stderr)
    return r.stdout


def sha(p):
    try:
        return hashlib.sha1((ROOT / p).read_bytes()).hexdigest()
    except FileNotFoundError:
        return 'deleted'


def load_state():
    try:
        return json.loads(STATE.read_text())
    except Exception:
        return {}


def save_state(s):
    STATE_DIR.mkdir(parents=True, exist_ok=True)
    STATE.write_text(json.dumps(s, ensure_ascii=False, indent=1))


def head():
    return sh('git', 'rev-parse', 'HEAD').strip()


# ---------------------------------------------------------------- 找出這次改了哪些檔
def changed_files(st):
    base = st.get('base') or head()
    files = set(f for f in sh('git', 'diff', '--name-only', base).split('\n') if f)
    files |= set(f for f in sh('git', 'ls-files', '--others', '--exclude-standard').split('\n') if f)
    passed = st.get('passed', {})
    return base, sorted(f for f in files if passed.get(f) != sha(f))


def added_lines(base, f):
    """這個檔新增的每一行（新檔＝整個檔）"""
    diff = sh('git', 'diff', '-U0', base, '--', f)
    if diff:
        return [l[1:] for l in diff.split('\n') if l.startswith('+') and not l.startswith('+++')]
    p = ROOT / f
    if p.exists():
        try:
            return p.read_text(errors='ignore').split('\n')
        except Exception:
            return []
    return []


def count_lines(base, files):
    n = 0
    for line in sh('git', 'diff', '--numstat', base, '--', *files).split('\n') if files else []:
        a = line.split('\t')
        if len(a) >= 2 and a[0].isdigit():
            n += int(a[0]) + int(a[1])
    for f in sh('git', 'ls-files', '--others', '--exclude-standard').split('\n'):
        if f in files and (ROOT / f).is_file():
            try:
                n += len((ROOT / f).read_text(errors='ignore').split('\n'))
            except Exception:
                n += 999
    return n


# ---------------------------------------------------------------- 1. 安全
def check_secrets(base, files):
    errs = []
    for f in files:
        if re.search(HOLDING_FILE, f) and (ROOT / f).exists():
            errs.append(f'{f}：檔名看起來是持股／記帳資料，不能放進公開 repo（持股只能存在 Google 那邊）')
        if SECRET_SKIP.search(f):
            continue
        for i, line in enumerate(added_lines(base, f)):
            if 'done-check: ignore' in line:
                continue
            for pat, name in SECRET_PATTERNS:
                if re.search(pat, line):
                    errs.append(f'{f}：疑似 {name} → 「{line.strip()[:80]}」')
                    break
            if re.search(HOLDING_KEYS, line) and f.endswith(('.json', '.csv')):
                errs.append(f'{f}：疑似持股成本資料 → 「{line.strip()[:80]}」')
    return errs


# ---------------------------------------------------------------- 2. 程式不壞
def node_check(code, label):
    with tempfile.NamedTemporaryFile('w', suffix='.js', delete=False) as t:
        t.write(code)
        tp = t.name
    try:
        r = subprocess.run(['node', '--check', tp], capture_output=True, text=True)
    except FileNotFoundError:
        return None   # 沒裝 node 就略過
    finally:
        os.unlink(tp)
    if r.returncode:
        msg = [l.replace(tp, label) for l in r.stderr.split('\n') if l.strip()]
        return f'{label}：JavaScript 語法錯誤 → {" / ".join(msg[:4])[:300]}'
    return None


def check_syntax(files):
    errs, warn = [], []
    for f in files:
        p = ROOT / f
        if not p.is_file():
            continue
        text = p.read_text(errors='ignore')
        e = None
        if f.endswith(('.js', '.gs')) and 'lwc-' not in f:
            e = node_check(text, f)
        elif f.endswith('.html'):
            for n, m in enumerate(re.finditer(r'<script(?![^>]*\bsrc=)([^>]*)>(.*?)</script>', text, re.S)):
                attrs = m.group(1)
                if 'json' in attrs or 'template' in attrs:
                    continue
                e = node_check(m.group(2), f'{f} 第 {n + 1} 段 <script>')
                if e:
                    break
        elif f.endswith('.py'):
            r = subprocess.run([sys.executable, '-m', 'py_compile', str(p)], capture_output=True, text=True)
            if r.returncode:
                e = f'{f}：Python 語法錯誤 → {r.stderr.strip()[-300:]}'
        elif f.endswith('.json'):
            try:
                json.loads(text)
            except Exception as ex:
                e = f'{f}：JSON 格式壞了 → {ex}'
        elif f.endswith(('.yml', '.yaml')):
            try:
                import yaml
                yaml.safe_load(text)
            except ImportError:
                pass
            except Exception as ex:
                e = f'{f}：YAML 格式壞了 → {str(ex)[:200]}'
        if e:
            errs.append(e)
    return errs


# ---------------------------------------------------------------- 3. sw.js 版本號
def sw_ver(text):
    m = re.search(r"const V = '([^']+)'", text or '')
    return m.group(1) if m else None


def check_sw(base, files, st):
    if ATLAS not in files:
        return []
    old = st.get('sw_v') or sw_ver(sh('git', 'show', f'{base}:{SW}'))   # 上次通過時的版本（同一次對話改兩次也要各升一次）
    new = sw_ver((ROOT / SW).read_text())
    if old and new and old == new:
        return [f'改了 Atlas 畫面，但 {SW} 的版本號還是 {new} → 要改成下一號，不然手機會一直用舊版']
    return []


# ---------------------------------------------------------------- 4. 需求清單
def check_task(files):
    if not TASK.exists():
        return ['還沒有需求清單 .claude/TASK.md → 把使用者這次交代的每一件事（含「其他地方同類問題也要改」）逐條寫成 - [ ]，'
                '做完一條改 - [x] 並在後面寫「→ 改了哪個檔的哪一段／怎麼確認的」']
    t = TASK.read_text()
    items = [l for l in t.split('\n') if re.match(r'\s*- \[[ xX]\]', l)]
    errs = []
    if not items:
        errs.append('.claude/TASK.md 裡沒有任何「- [ ]」項目')
    for l in items:
        if re.match(r'\s*- \[ \]', l):
            errs.append(f'需求沒做完：{l.strip()}')
        elif '→' not in l or len(l.split('→', 1)[1].strip()) < 4:
            errs.append(f'打勾了但沒寫證據（→ 改了哪裡／怎麼確認）：{l.strip()}')
    if 'cloudflare/worker.js' in files and '部署' not in t:
        errs.append('改了 cloudflare/worker.js，但 TASK.md 沒寫部署狀態 → Cloudflare 不會自動更新，要寫「已部署」或「請使用者部署（附步驟）」')
    return errs


# ---------------------------------------------------------------- 5、6. 頁籤順序、顏色
def check_static(files):
    if ATLAS not in files:
        return []
    html = (ROOT / ATLAS).read_text()
    errs = []
    nav = re.search(r'<nav id="nav">(.*?)</nav>', html, re.S)
    tabs = re.findall(r'</i>([^<]+)</button>', nav.group(1)) if nav else []
    if [t.strip() for t in tabs] != TAB_ORDER:
        errs.append(f'頁籤順序變了：現在是 {"→".join(tabs)}，應該是 {"→".join(TAB_ORDER)}')

    def rgb(c):
        c = c.strip().lstrip('#')
        if len(c) == 3:
            c = ''.join(ch * 2 for ch in c)
        return tuple(int(c[i:i + 2], 16) for i in (0, 2, 4)) if re.fullmatch(r'[0-9a-fA-F]{6}', c) else None
    for k, want in (('up', 0), ('down', 1)):
        for v in re.findall(r'--' + k + r':\s*(#[0-9a-fA-F]{3,6})', html):
            c = rgb(v)
            if c and max(range(3), key=lambda i: c[i]) != want:
                errs.append(f'台股顏色不對：--{k} 是 {v}，{"漲要紅" if k == "up" else "跌要綠"}')
    return errs


# ---------------------------------------------------------------- 7. 畫面實測
def check_screens(files):
    if not any(f.startswith('docs/atlas/') for f in files):
        return [], []
    try:
        from playwright.sync_api import sync_playwright
    except ImportError:
        return [], ['沒安裝 playwright，畫面實測略過（安裝：pip install playwright && python3 -m playwright install chromium）']
    import http.server, socketserver, functools
    class Quiet(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *a):
            pass
    handler = functools.partial(Quiet, directory=str(ROOT / 'docs'))
    srv = socketserver.TCPServer(('127.0.0.1', 0), handler)
    port = srv.server_address[1]
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    SHOTS.mkdir(parents=True, exist_ok=True)
    for old in SHOTS.glob('*.png'):
        old.unlink()
    pair = os.environ.get('ATLAS_PAIR', '')      # 有給真的配對連結就用真資料測；沒有就用「後端離線」模式
    errs, warn = [], []
    try:
        with sync_playwright() as p:
            browser = None
            for opt in ({}, {'channel': 'chrome'}):
                try:
                    browser = p.chromium.launch(**opt)
                    break
                except Exception:
                    continue
            if not browser:
                return [], ['找不到可用的瀏覽器，畫面實測略過（執行：python3 -m playwright install chromium）']
            for label, w, h, mobile in (('手機', 390, 844, True), ('電腦', 1440, 900, False)):
                ctx = browser.new_context(viewport={'width': w, 'height': h}, is_mobile=mobile, has_touch=mobile,
                                          device_scale_factor=2 if mobile else 1, locale='zh-TW')
                page = ctx.new_page()
                bad = []
                page.on('pageerror', lambda e: bad.append(f'程式錯誤：{str(e)[:200]}'))
                page.on('console', lambda m: bad.append(f'console 錯誤：{m.text[:200]}')
                        if m.type == 'error' and 'Failed to load resource' not in m.text and 'net::' not in m.text else None)
                if not pair:
                    page.route(re.compile(r'^(?!http://127\.0\.0\.1).*'), lambda r: r.abort())
                    page.add_init_script("window.__testApi = () => new Promise((_, rej) => setTimeout(() => rej(new Error('測試模式：後端離線')), 50));")
                url = f'http://127.0.0.1:{port}/atlas/index.html' + (pair[pair.index('#'):] if '#' in pair else '')
                page.goto(url, wait_until='domcontentloaded')
                page.wait_for_timeout(1500)
                for tab in TAB_ORDER:
                    btn = page.locator('#nav button', has_text=tab)
                    if not btn.count():
                        errs.append(f'{label}：找不到「{tab}」頁籤')
                        continue
                    btn.first.click()
                    page.wait_for_timeout(2500 if pair else 1200)
                    txt = page.evaluate("() => (document.querySelector('#main')||{}).innerText || ''").strip()
                    if not txt:
                        errs.append(f'{label}「{tab}」整頁空白')
                    elif not pair and page.locator('#main .spin').count():
                        warn.append(f'{label}「{tab}」後端失敗時還在轉圈（錯誤沒顯示在畫面上）')
                    if mobile:
                        over = page.evaluate("() => document.documentElement.scrollWidth - window.innerWidth")
                        if over > 2:
                            errs.append(f'手機「{tab}」畫面左右超出 {over}px（會可以左右滑動、跑版）')
                    page.screenshot(path=str(SHOTS / f'{"phone" if mobile else "desktop"}_{TAB_ORDER.index(tab) + 1}_{tab}.png'))
                    for b in bad:
                        errs.append(f'{label}「{tab}」{b}')
                    bad.clear()
                ctx.close()
            browser.close()
    finally:
        srv.shutdown()
    if not pair:
        warn.append('畫面實測用「後端離線」模式（只驗證畫面不壞、錯誤有處理好）；要用真資料測，設環境變數 ATLAS_PAIR=配對連結')
    return errs, warn


# ---------------------------------------------------------------- 主程式
def main():
    args = sys.argv[1:]
    st = load_state()
    if '--start' in args:
        save_state({'base': head(), 'passed': {}, 'blocks': 0})
        return 0
    hook_in = {}
    if '--manual' not in args:
        try:
            hook_in = json.loads(sys.stdin.read() or '{}')
        except Exception:
            pass
    if not st.get('base'):
        st = {'base': head(), 'passed': {}, 'blocks': 0}
    base, files = changed_files(st)
    if not files:
        return 0
    small = count_lines(base, files) <= SMALL_LINES
    errs = check_secrets(base, files) + check_syntax(files) + check_sw(base, files, st)
    warn = []
    if not small:
        errs += check_task(files) + check_static(files)
        if not errs:   # 前面都過了才跑比較慢的畫面實測
            e, w = check_screens(files)
            errs += e
            warn += w

    if errs:
        st['blocks'] = st.get('blocks', 0) + 1
        save_state(st)
        if st['blocks'] > MAX_BLOCKS:
            print(json.dumps({'systemMessage': f'⚠️ 完工檢查連續 {MAX_BLOCKS} 次沒過，先放行。還沒解決：' + '；'.join(errs[:5])}, ensure_ascii=False))
            st['blocks'] = 0
            save_state(st)
            return 0
        print('【完工檢查沒過，還不能收工】請先處理下面每一項，處理完再結束：\n' + '\n'.join(f'  ✗ {e}' for e in errs)
              + ('\n' + '\n'.join(f'  ⚠ {w}' for w in warn) if warn else '')
              + f'\n（{"小改：只檢查安全、語法、版本號" if small else "完整檢查"}；改動檔案：{", ".join(files[:10])}）', file=sys.stderr)
        return 2

    # 通過：記下這批檔案的狀態，需求清單封存（下一個任務要重寫）
    for f in files:
        st.setdefault('passed', {})[f] = sha(f)
    st['blocks'] = 0
    if ATLAS in files:
        st['sw_v'] = sw_ver((ROOT / SW).read_text())
    save_state(st)
    if TASK.exists() and not small:
        TASK.replace(TASK.with_name('TASK.done.md'))
    msg = f'✅ 完工檢查通過（{"小改" if small else "完整"}，{len(files)} 個檔）' + (f'；截圖在 .claude/checks/shots/' if SHOTS.exists() and any(SHOTS.glob('*.png')) and not small else '')
    if warn:
        msg += '\n' + '\n'.join('⚠ ' + w for w in warn)
    if '--manual' in args:
        print(msg)
    else:
        print(json.dumps({'systemMessage': msg}, ensure_ascii=False))
    return 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except Exception as ex:   # 檢查程式自己壞掉不能卡住工作
        print(json.dumps({'systemMessage': f'⚠️ 完工檢查程式出錯，已略過：{ex}'}, ensure_ascii=False))
        sys.exit(0)
