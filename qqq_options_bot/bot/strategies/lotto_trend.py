"""lotto_trend: a strict "major trend" detector for cheap 0DTE QQQ lottos.

The owner asked (2026-12): "test 0DTE really cheap options and buy 30
contracts of $5 as an example trade but do whatever ... if the code thinks
there would be a major uptrend or downtrend". This module is the "major
trend" half: it says when QQQ is already in a big, one-way move that is still
holding near its extreme, late enough in the day that a ~$0.05 option is
only a few strikes out of the money. The contract (premium band, contract
count) is set by the caller: see `lotto_tier()` and
scripts/eval_lotto_variants.py.

RULEBOOK (parameter names in brackets; every value was fixed before this
module was run on any data, and none was changed after a run)
==========================================================================
1. Decision window. A bar can signal only if its close (bar start + bar
   length) is from [win_start = 180] to [win_end = 300] minutes after the
   09:30 open, i.e. 12:30 to 14:30 ET. On hourly bars these are the 11:30,
   12:30 and 13:30 bars; the engine buys at the next bar's open (12:30,
   13:30 or 14:30) and the trade is held to the flatten. Why: later in the
   day a cheap option is closer to the money, and the trend has had time to
   show itself (the "intraday momentum" idea: the day's move so far predicts
   the last part of the day).
2. Size of the move. move_z = ln(close / today's 09:30 open) divided by the
   implied standard deviation for the time elapsed since the open:
   prior-day VXN x sqrt(elapsed minutes / (390 x 252)). A call needs
   move_z >= [z_min = 1.5], a put move_z <= -1.5. Why: 1.5 implied s.d. is a
   move the options market priced as unlikely (about 13% two-sided under the
   model, fewer in practice because realized volatility usually runs below
   VXN): a "major" trend, not an ordinary drift. With VXN at 20%, that is
   about 1.4% from the open by 12:30 and 1.7% by 14:30.
3. Holding the extreme. Location of the close in today's range so far,
   (close - session low) / (session high - session low), must be at least
   [min_loc = 0.75] for a call and at most 0.25 for a put. Why: a trend day
   closes near its extreme; a move that has already given back much of its
   range is fading, not trending.
4. VWAP side. Close above today's VWAP for a call, below for a put [need_vwap].
   Why: the standard intraday trend test (buyers / sellers in control on
   average since the open).
5. Volume. Today's volume from the open through this bar, divided by the
   mean of the same quantity (same clock time) over the previous
   [vol_days = 20] sessions that had that bar (today excluded; all 20
   required), must be at least [vol_cut = 1.0]. Why: a big move on normal or
   heavier volume is real flow; 20 sessions is the usual one-month average
   and 1.0 means "at least normal", not a tuned cut.
6. One signal a day: the first bar that passes rules 1-5. Both directions
   [sides = 0; 1 calls only, -1 puts only].
7. Exits: none of its own. Held to the engine's flatten (the 15:30 bar's
   open on hourly bars); no stop (a stop on a $0.05 option sells near zero
   anyway) and no target.

No look-ahead: every quantity at row i uses bars <= i of today and earlier
sessions (prior-day VXN comes shifted from the feature builder; the volume
baseline excludes today). tests/test_lotto_trend.py regenerates the signals
from truncated data.

Status: research only; it did NOT work. scripts/eval_lotto_variants.py,
results/lotto_variants.json: 48 signals 2024-02..2026-11 (29 before
2025-09). Every $1,450 account with the $950 floor (5, 10 or 30 x $0.03-0.05,
or 3 x $0.10-0.20) reached the floor in 2024 without one winning trade, and
every fresh $1,450 account from 2025-09-02 lost money at every price
scenario. With unlimited money its per-trade result is positive at #1/#10
only because of 2025-04-09 (one call worth ~$4-7 at 15:30); after
2025-08-29 it lost at every scenario. Do not trade it live.
"""
from __future__ import annotations

import math

import numpy as np
import pandas as pd

from ..config import PremiumTier
from .base import ExitRules, Strategy

YEAR_MIN = 390.0 * 252.0  # trading minutes in a year

DEFAULTS = dict(
    win_start=180,  # 12:30 ET (bar close, minutes after 09:30)
    win_end=300,  # 14:30 ET
    z_min=1.5,
    min_loc=0.75,
    need_vwap=True,
    vol_days=20,
    vol_cut=1.0,
    sides=0,
    # the contract (used by lotto_tier() and the premium preference)
    band=(0.03, 0.05),
    contracts=5,
)


def lotto_exits() -> ExitRules:
    """Hold to the flatten: no target, no stop, no time stop."""
    return ExitRules(tp_pct=None, sl_pct=None, max_hold_min=None, use_underlying_levels=False,
                     exit_on_opposite=False)


def _interval(idx: pd.DatetimeIndex) -> int:
    d = idx.to_series().diff().dropna()
    d = d[d < pd.Timedelta(hours=2)]
    return int(d.mode().iloc[0].total_seconds() // 60) if len(d) else 60


class LottoTrend(Strategy):
    def __init__(self, params: dict | None = None):
        p = {**DEFAULTS, **(params or {})}
        bad = set(p) - set(DEFAULTS)
        if bad:
            raise ValueError(f"unknown lotto_trend params: {sorted(bad)}")
        if not (0 <= p["win_start"] <= p["win_end"] <= 390):
            raise ValueError("need 0 <= win_start <= win_end <= 390 minutes")
        if not p["z_min"] > 0:
            raise ValueError("z_min must be > 0")
        if not 0.5 <= p["min_loc"] <= 1.0:
            raise ValueError("min_loc must be 0.5-1.0")
        if p["sides"] not in (-1, 0, 1):
            raise ValueError("sides must be -1, 0 or 1")
        if not (isinstance(p["vol_days"], int) and p["vol_days"] >= 1):
            raise ValueError("vol_days must be a whole number >= 1")
        lo, hi = p["band"]
        if not 0 < lo <= hi:
            raise ValueError("band must satisfy 0 < low <= high")
        if not (isinstance(p["contracts"], int) and 1 <= p["contracts"] <= 500):
            raise ValueError("contracts must be a whole number 1-500")
        super().__init__(name="lotto_trend", params=p, exits=lotto_exits(), tier_order=("lotto",))
        self.prefer_premium = (float(lo), float(hi))
        self.prefer_otm_strikes = None
        self.prefer_strict = True  # nearest-to-the-money strike in the band, or no trade
        self.risk_overrides = {}

    def lotto_tier(self) -> PremiumTier:
        """The premium tier a BotConfig needs for this strategy's contract."""
        lo, hi = self.params["band"]
        return PremiumTier("lotto", float(lo), float(hi), int(self.params["contracts"]))

    # ------------------------------------------------------------ features
    def features(self, f: pd.DataFrame) -> pd.DataFrame:
        """move_z, range location, VWAP side and relative cumulative volume per bar."""
        p = self.params
        iv = _interval(f.index)
        date = pd.Series(np.asarray(f.index.date), index=f.index)
        close = f["close"].astype(float)
        day_open = f["open"].astype(float).groupby(date).transform("first")
        elapsed = (f["min_from_open"] + iv).astype(float)
        sd = f["vix_prev"].astype(float) * np.sqrt(elapsed.clip(lower=1.0) / YEAR_MIN)
        move_z = np.log(close / day_open) / sd.where(sd > 0)
        rng = (f["sess_high"] - f["sess_low"]).astype(float)
        loc = ((close - f["sess_low"]) / rng.where(rng > 0)).astype(float)
        cumv = f["volume"].astype(float).fillna(0.0).groupby(date).cumsum()
        tod = pd.Series(f.index.hour * 60 + f.index.minute, index=f.index)
        piv = pd.DataFrame({"d": date.to_numpy(), "t": tod.to_numpy(), "v": cumv.to_numpy()})
        piv = piv.pivot_table(index="d", columns="t", values="v", aggfunc="last")
        base = {}
        for t in piv.columns:  # previous vol_days sessions that had this bar, today excluded
            col = piv[t].dropna()
            base[t] = col.shift(1).rolling(p["vol_days"], min_periods=p["vol_days"]).mean()
        base = pd.DataFrame(base)
        keys = pd.MultiIndex.from_arrays([date.to_numpy(), tod.to_numpy()])
        stacked = base.stack()
        stacked.index = stacked.index.set_names(["d", "t"])
        bl = stacked.reindex(keys).to_numpy(float)
        relv = cumv.to_numpy(float) / np.where(bl > 0, bl, np.nan)
        return pd.DataFrame({"move_z": move_z.to_numpy(float), "loc": loc.to_numpy(float),
                             "above_vwap": (close > f["vwap"]).to_numpy(),
                             "below_vwap": (close < f["vwap"]).to_numpy(),
                             "relv": relv, "elapsed": elapsed.to_numpy(float)}, index=f.index)

    def generate(self, f: pd.DataFrame) -> pd.DataFrame:
        p = self.params
        x = self.features(f)
        inwin = (x["elapsed"] >= p["win_start"]) & (x["elapsed"] <= p["win_end"])
        vol_ok = x["relv"] >= p["vol_cut"]
        z = x["move_z"]
        up = inwin & vol_ok & (z >= p["z_min"]) & (x["loc"] >= p["min_loc"])
        dn = inwin & vol_ok & (z <= -p["z_min"]) & (x["loc"] <= 1.0 - p["min_loc"])
        if p["need_vwap"]:
            up &= x["above_vwap"]
            dn &= x["below_vwap"]
        if p["sides"] == 1:
            dn &= False
        elif p["sides"] == -1:
            up &= False
        raw = np.where(up.fillna(False), 1, np.where(dn.fillna(False), -1, 0))
        date = pd.Series(np.asarray(f.index.date), index=f.index)
        first = pd.Series(raw != 0, index=f.index).astype(int).groupby(date).cumsum()
        sig = np.where((raw != 0) & (first.to_numpy() == 1), raw, 0).astype(int)
        out = pd.DataFrame(index=f.index)
        out["signal"] = sig
        out["move_z"] = x["move_z"]
        out["relv"] = x["relv"]
        return out
