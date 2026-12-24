"""準時接力：GitHub 自己的排程常晚 6～18 小時，這支程式改由「每小時準時被叫起來的影音解析」順便檢查，
該跑的工作還沒跑（或失敗了）就補叫一次。只用 Python 和 gh，不用任何 AI 額度。

檢查兩件事
  每日選股（daily.yml）：網站上的資料日比「最近一個該有資料的交易日」舊 → 叫它跑，失敗自動重試
  論點訊號週檢查（sig.yml）：週日 18 點後還沒成功 → 叫它跑，趕在 19:31 的 Claude 備援之前做完
"""
import datetime as dt
import json
import subprocess
import sys
from pathlib import Path

TW = dt.timezone(dt.timedelta(hours=8))
READY_HOUR = 19         # 每日選股：台灣時間 19 點後才有當天完整資料
MAX_EVENING, MAX_NEXT = 4, 2  # 當晚最多叫 4 次；隔天 9 點後最多再叫 2 次
SIG_FROM, SIG_TO, SIG_MAX = 18, 22, 3


def target_day(now: dt.datetime) -> dt.date:
    """最近一個應該已經有資料的交易日（平日；國定假日由「隔天再成功跑一次還是沒有新資料」判斷）"""
    d = now.date() if now.hour >= READY_HOUR else now.date() - dt.timedelta(days=1)
    while d.weekday() >= 5:
        d -= dt.timedelta(days=1)
    return d


def _since(runs: list, start: dt.datetime) -> list:
    return [r for r in runs if dt.datetime.fromisoformat(r["createdAt"].replace("Z", "+00:00")) >= start]


def daily_need(now: dt.datetime, data_day: str, runs: list) -> tuple[bool, str]:
    day = target_day(now)
    if data_day >= day.isoformat():
        return False, f"網站已經是 {data_day}，不用跑"
    if now.hour < 9:
        return False, "半夜到早上 9 點 Yahoo 資料常不完整，先不跑"
    rs = _since(runs, dt.datetime.combine(day, dt.time(READY_HOUR), TW))
    if any(r["status"] != "completed" for r in rs):
        return False, "正在跑，等它做完"
    if now.date() == day:
        if len(rs) >= MAX_EVENING:
            return False, f"今晚已經試了 {len(rs)} 次，明天早上 9 點後再試"
    else:
        late = _since(rs, dt.datetime.combine(day + dt.timedelta(days=1), dt.time(9), TW))
        if any(r["conclusion"] == "success" for r in late):
            return False, f"隔天也成功跑過了，還是沒有 {day} 的資料，當作休市日"
        if len(late) >= MAX_NEXT:
            return False, f"隔天也試了 {len(late)} 次，先停"
    return True, f"網站停在 {data_day}，缺 {day}，第 {len(rs) + 1} 次叫它跑"


def sig_need(now: dt.datetime, runs: list) -> tuple[bool, str]:
    if now.weekday() != 6 or not SIG_FROM <= now.hour <= SIG_TO:
        return False, "不是週日 18～22 點"
    rs = _since(runs, dt.datetime.combine(now.date(), dt.time(SIG_FROM), TW))
    if any(r["status"] != "completed" for r in rs):
        return False, "正在跑，等它做完"
    if any(r["conclusion"] == "success" for r in rs):
        return False, "今天已經做好了"
    if len(rs) >= SIG_MAX:
        return False, f"已經試了 {len(rs)} 次，交給 Claude 備援"
    return True, f"今天還沒做，第 {len(rs) + 1} 次叫它跑"


def gh(*a: str) -> str:
    return subprocess.run(["gh", *a], check=True, capture_output=True, text=True).stdout


def runs_of(wf: str) -> list:
    return json.loads(gh("run", "list", "-w", wf, "-L", "20", "--json", "createdAt,status,conclusion"))


def main() -> int:
    now = dt.datetime.now(TW)
    data_day = json.loads(Path("docs/data/latest.json").read_text(encoding="utf-8"))["date"]
    bad = 0
    for wf, name, (need, why) in (
        ("daily.yml", "每日選股", daily_need(now, data_day, runs_of("daily.yml"))),
        ("sig.yml", "論點訊號週檢查", sig_need(now, runs_of("sig.yml"))),
    ):
        print(f"{now:%m/%d %H:%M} {name}：{why}")
        if need:
            try:
                gh("workflow", "run", wf, "--ref", "main")
                print(f"  → 已叫 {name} 開始跑")
            except subprocess.CalledProcessError as e:
                bad = 1
                print(f"  ✗ 叫不動 {name}：{e.stderr[:300]}")
    return bad


if __name__ == "__main__":
    sys.exit(main())
