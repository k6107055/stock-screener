# -*- coding: utf-8 -*-
"""
優分析爬蟲看門狗（公司電腦）
- 由 Windows 工作排程器每 5 分鐘在背景執行一次（pythonw，不會跳視窗）
- 問 Apps Script：爬蟲（Chrome 上的竄改猴）最近有沒有報到
- 超過 10 分鐘沒報到 → 把優分析頁面在 Chrome 開回來（你在用電腦時先不動，等你離開 3 分鐘或已經斷超過 45 分鐘才動）
- 1 小時最多重開 3 次、一天最多 8 次；再不行就交給雲端 LINE 通知你
- 不會幫你登入優分析，也不會關掉你的任何分頁

設定檔、紀錄都在 %LOCALAPPDATA%\\ua_watchdog\\
  python ua_watchdog.py --setup   第一次設定 Apps Script 網址和 KEY
  python ua_watchdog.py --status  看目前狀況（不會重開）
只用 Python 內建模組。
"""
import ctypes
import json
import os
import subprocess
import sys
import time
import urllib.parse
import urllib.request

HOME = os.path.join(os.environ.get('LOCALAPPDATA') or os.path.expanduser('~'), 'ua_watchdog')
CONFIG = os.path.join(HOME, 'config.json')
STATE = os.path.join(HOME, 'state.json')
LOG = os.path.join(HOME, 'log.txt')

UA_URL = 'https://pro.uanalyze.com.tw/lab/dashboard'
DOWN_MIN = 10          # 爬蟲超過幾分鐘沒報到算掛掉
IDLE_MIN = 3           # 你離開電腦幾分鐘後才動手
FORCE_MIN = 45         # 斷超過幾分鐘就算你在用電腦也動手（開在背景、最小化）
WAIT_AFTER_MIN = 8     # 重開後等幾分鐘讓頁面載入
MAX_PER_HOUR = 3
MAX_PER_DAY = 8


def log(msg):
    os.makedirs(HOME, exist_ok=True)
    try:
        if os.path.exists(LOG) and os.path.getsize(LOG) > 300 * 1024:
            os.replace(LOG, LOG + '.old')
    except OSError:
        pass
    with open(LOG, 'a', encoding='utf-8') as f:
        f.write(time.strftime('%Y-%m-%d %H:%M:%S ') + msg + '\n')


def load(path, default):
    try:
        with open(path, encoding='utf-8') as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


def save(path, data):
    os.makedirs(HOME, exist_ok=True)
    tmp = path + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, indent=1)
    os.replace(tmp, path)


def health(cfg, restart=False):
    q = {'action': 'health', 'key': cfg['key']}
    if restart:
        q['restart'] = '1'
    url = cfg['url'] + ('&' if '?' in cfg['url'] else '?') + urllib.parse.urlencode(q)
    with urllib.request.urlopen(url, timeout=45) as r:
        return json.loads(r.read().decode('utf-8'))


def idle_minutes():
    """你多久沒碰鍵盤滑鼠（螢幕鎖住時也會一直累加）。"""
    class LASTINPUTINFO(ctypes.Structure):
        _fields_ = [('cbSize', ctypes.c_uint), ('dwTime', ctypes.c_uint)]
    try:
        li = LASTINPUTINFO()
        li.cbSize = ctypes.sizeof(li)
        if not ctypes.windll.user32.GetLastInputInfo(ctypes.byref(li)):
            return 999
        tick = ctypes.windll.kernel32.GetTickCount() & 0xFFFFFFFF
        return ((tick - li.dwTime) & 0xFFFFFFFF) / 60000.0
    except Exception:
        return 999


def find_chrome():
    cands = []
    for base in (os.environ.get('PROGRAMFILES'), os.environ.get('PROGRAMFILES(X86)'), os.environ.get('LOCALAPPDATA')):
        if base:
            cands.append(os.path.join(base, 'Google', 'Chrome', 'Application', 'chrome.exe'))
    for c in cands:
        if os.path.exists(c):
            return c
    return None


def open_uanalyze():
    chrome = find_chrome()
    if not chrome:
        raise RuntimeError('找不到 chrome.exe')
    si = subprocess.STARTUPINFO()
    si.dwFlags |= subprocess.STARTF_USESHOWWINDOW
    si.wShowWindow = 7     # SW_SHOWMINNOACTIVE：最小化、不搶焦點
    subprocess.Popen([chrome, UA_URL], startupinfo=si, close_fds=True)


def setup():
    cfg = load(CONFIG, {})
    print('優分析爬蟲看門狗：第一次設定')
    print('網址和 KEY 跟竄改猴裡的一樣：Chrome 右上角竄改猴圖示 → 優分析小助理抓取器 → 「設定 Apps Script 網址與 KEY」，會顯示目前的值。')
    u = input('Apps Script 網址（結尾 /exec）' + ('［直接按 Enter 沿用目前的］' if cfg.get('url') else '') + '：').strip() or cfg.get('url', '')
    k = input('KEY' + ('［直接按 Enter 沿用目前的］' if cfg.get('key') else '') + '：').strip() or cfg.get('key', '')
    if not u.startswith('https://script.google.com/') or not k:
        print('網址或 KEY 不對，沒有存。')
        return 1
    cfg = {'url': u, 'key': k}
    try:
        h = health(cfg)
    except Exception as e:
        print('連不到 Apps Script：', e)
        return 1
    if not h.get('ok'):
        print('Apps Script 回應：', h, '（KEY 不對，或小幫手還不是 v2.27）')
        return 1
    save(CONFIG, cfg)
    print('已儲存，連線正常。')
    status(cfg, h)
    return 0


def status(cfg, h=None):
    h = h or health(cfg)
    now = h['now']
    def ago(ms):
        return '從未' if not ms else '%d 分鐘前' % ((now - ms) // 60000)
    print('爬蟲最後報到：', ago(h.get('lastSeen')))
    print('優分析最後有登入的報到：', ago(h.get('lastPoll')))
    print('記錄檔：', LOG)
    return 0


def check():
    cfg = load(CONFIG, None)
    if not cfg:
        log('還沒設定：請執行 ua_watchdog.py --setup')
        return
    st = load(STATE, {'restarts': [], 'down': False})
    try:
        h = health(cfg)
    except Exception as e:
        log('連不到 Apps Script（%s），這次先跳過' % e)
        return
    if not h.get('ok'):
        log('Apps Script 回應錯誤：%s' % h.get('error'))
        return
    down_min = (h['now'] - (h.get('lastSeen') or 0)) / 60000.0
    if down_min < DOWN_MIN:
        if st.get('down'):
            log('爬蟲恢復報到')
        st['down'] = False
        save(STATE, st)
        return

    now = time.time()
    st['restarts'] = [t for t in st.get('restarts', []) if now - t < 86400]
    if not st.get('down'):
        log('爬蟲 %.0f 分鐘沒報到' % down_min)
    st['down'] = True
    last = max(st['restarts']) if st['restarts'] else 0
    hour = [t for t in st['restarts'] if now - t < 3600]
    idle = idle_minutes()
    why = None
    if len(st['restarts']) >= MAX_PER_DAY:
        why = '今天已重開 %d 次，交給雲端通知' % MAX_PER_DAY
    elif len(hour) >= MAX_PER_HOUR:
        why = '這 1 小時已重開 %d 次' % MAX_PER_HOUR
    elif now - last < WAIT_AFTER_MIN * 60:
        why = '剛重開過，等頁面載入'
    elif idle < IDLE_MIN and down_min < FORCE_MIN:
        why = '你正在用電腦，先不動'
    if why:
        save(STATE, st)
        log('不重開：%s' % why)
        return
    try:
        open_uanalyze()
        st['restarts'].append(now)
        save(STATE, st)
        log('已在 Chrome 開回優分析（斷 %.0f 分鐘，閒置 %.0f 分鐘）' % (down_min, idle))
        try:
            health(cfg, restart=True)
        except Exception:
            pass
    except Exception as e:
        save(STATE, st)
        log('重開失敗：%s' % e)


def main():
    args = sys.argv[1:]
    if '--setup' in args:
        return setup()
    if '--status' in args:
        cfg = load(CONFIG, None)
        if not cfg:
            print('還沒設定，請先執行：python ua_watchdog.py --setup')
            return 1
        return status(cfg)
    try:
        check()
    except Exception as e:
        log('看門狗本身出錯：%r' % e)
    return 0


if __name__ == '__main__':
    sys.exit(main())
