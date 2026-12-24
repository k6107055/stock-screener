"""準時接力與資料日對齊的測試：python3 -m unittest tests.test_ops"""
import datetime as dt
import sys
import unittest
from pathlib import Path

import numpy as np
import pandas as pd

R = Path(__file__).resolve().parent.parent
sys.path[:0] = [str(R / ".github" / "scripts"), str(R / "screener")]
import ontime as O  # noqa: E402
import screener as S  # noqa: E402

T = lambda s: dt.datetime.fromisoformat(s).replace(tzinfo=O.TW)  # noqa: E731


def run(at, conclusion="success", status="completed"):
    return {"createdAt": T(at).astimezone(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), "status": status, "conclusion": conclusion}


class Ontime(unittest.TestCase):
    def need(self, now, day, runs=()):
        return O.daily_need(T(now), day, list(runs))[0]

    def test_daily(self):
        self.assertTrue(self.need("2026-12-24T19:23", "2026-12-23"))                 # 晚上該跑
        self.assertFalse(self.need("2026-12-24T18:23", "2026-12-23"))                # 還沒到時間
        self.assertFalse(self.need("2026-12-24T20:23", "2026-12-24"))                # 做好了
        self.assertTrue(self.need("2026-12-24T20:23", "2026-12-23", [run("2026-12-24T19:23", "failure")]))   # 失敗重試
        self.assertFalse(self.need("2026-12-24T19:53", "2026-12-23", [run("2026-12-24T19:23", "", "in_progress")]))
        self.assertFalse(self.need("2026-12-24T23:23", "2026-12-23", [run(f"2026-12-24T{h}:23", "failure") for h in (19, 20, 21, 22)]))
        self.assertFalse(self.need("2026-12-25T02:23", "2026-12-23"))                # 半夜不跑
        self.assertTrue(self.need("2026-12-25T09:23", "2026-12-23", [run(f"2026-12-24T{h}:23", "failure") for h in (19, 20, 21, 22)]))
        self.assertTrue(self.need("2026-12-24T21:23", "2026-12-23", [run("2026-12-24T19:23"), run("2026-12-24T20:23")]))   # Yahoo 還沒更新
        self.assertTrue(self.need("2026-12-25T09:23", "2026-12-23", [run(f"2026-12-24T{h}:23") for h in (19, 20, 21, 22)]))
        self.assertFalse(self.need("2026-12-25T10:23", "2026-12-23", [run("2026-12-24T22:23"), run("2026-12-25T09:23")]))  # 休市日
        self.assertFalse(self.need("2026-12-25T11:23", "2026-12-23", [run("2026-12-25T09:23", "failure"), run("2026-12-25T10:23", "failure")]))
        self.assertFalse(self.need("2026-12-27T19:23", "2026-12-25"))                # 週日不缺週五
        self.assertTrue(self.need("2026-12-26T10:23", "2026-12-24"))                 # 週六補週五

    def test_sig(self):
        f = lambda now, runs=(): O.sig_need(T(now), list(runs))[0]  # noqa: E731
        self.assertTrue(f("2026-12-27T18:23"))
        self.assertFalse(f("2026-12-27T17:23"))
        self.assertFalse(f("2026-12-28T18:23"))
        self.assertFalse(f("2026-12-27T19:23", [run("2026-12-27T18:23")]))
        self.assertTrue(f("2026-12-27T19:23", [run("2026-12-27T18:23", "failure")]))
        self.assertTrue(f("2026-12-27T18:23", [run("2026-12-27T10:00")]))            # 早上手動診斷不算


def frame(days, tz=None):
    i = pd.DatetimeIndex(pd.to_datetime(days), tz=tz)
    c = np.linspace(100, 120, len(i))
    return pd.DataFrame({"Open": c, "High": c, "Low": c, "Close": c, "Volume": 1000.0}, index=i)


class Align(unittest.TestCase):
    D = [d.date().isoformat() for d in pd.bdate_range("2026-12-01", "2026-12-23")]

    def go(self, stock_days, idx_days, cutoff="2026-12-23", fetch=lambda s: []):
        p, i = S.align({f"{k}.TW": frame(v) for k, v in enumerate(stock_days)}, frame(idx_days, "Asia/Taipei"),
                       dt.date.fromisoformat(cutoff), fetch)
        self.assertTrue(all(d.index[-1].date() <= i.index[-1].date() for d in p.values()))
        return i.index[-1].date().isoformat()

    def test_index_lags_then_filled(self):      # 12/23 實際故障：個股到 12/23、大盤只到 12/22
        row = [{"date": "2026-12-23", "open": 1, "max": 1, "min": 1, "close": 28000, "Trading_Volume": 5}]
        self.assertEqual(self.go([self.D] * 10, self.D[:-1], fetch=lambda s: row), "2026-12-23")

    def test_index_lags_no_source(self):        # 補不到就退到兩邊都有的前一天，不再整個失敗
        def boom(_):
            raise RuntimeError("x")
        self.assertEqual(self.go([self.D] * 10, self.D[:-1], fetch=boom), "2026-12-22")

    def test_stocks_partly_updated(self):       # 11/27 實際故障：只有 1 檔更新到最新一天
        self.assertEqual(self.go([self.D] + [self.D[:-1]] * 9, self.D), "2026-12-22")

    def test_intraday(self):                    # 盤中的半天資料不能用
        self.assertEqual(self.go([self.D] * 10, self.D, cutoff="2026-12-22"), "2026-12-22")
        self.assertEqual(S.day_cutoff(T("2026-12-24T13:04")).isoformat(), "2026-12-23")
        self.assertEqual(S.day_cutoff(T("2026-12-24T19:23")).isoformat(), "2026-12-24")

    def test_no_overlap(self):
        with self.assertRaises(RuntimeError):
            self.go([self.D[-1:]] * 10, self.D[:3], fetch=lambda s: [])


if __name__ == "__main__":
    unittest.main()
