"""Controls for the famous-strategy scorecard (scripts/eval_famous.py).

Not strategies anyone should trade: they show what a 0DTE option costs when
the direction carries no information.

* AlwaysCall: buy a call at 10:30 every day (signal at the 09:30 bar's close),
  hold to the flatten (15:30 open on hourly bars). No stop, no target.
* AlwaysPut: the same with a put.
* CoinFlip: call or put by the parity of the day of the year (direction with
  no information, but not always the same side).
"""
from __future__ import annotations

import numpy as np
import pandas as pd

from .base import ExitRules, Strategy

_HOLD = ExitRules(tp_pct=None, sl_pct=None, max_hold_min=None, use_underlying_levels=False, exit_on_opposite=False)


class _Daily(Strategy):
    def _dir(self, f: pd.DataFrame) -> np.ndarray:  # pragma: no cover
        raise NotImplementedError

    def generate(self, f: pd.DataFrame) -> pd.DataFrame:
        idx = f.index
        first = (idx.hour == 9) & (idx.minute == 30)
        sig = np.where(first, self._dir(f), 0).astype(int)
        return pd.DataFrame({"signal": sig}, index=idx)


class AlwaysCall(_Daily):
    def __init__(self, params: dict | None = None):
        super().__init__(name="control_always_call", params=dict(params or {}), exits=_HOLD)

    def _dir(self, f):
        return np.ones(len(f), int)


class AlwaysPut(_Daily):
    def __init__(self, params: dict | None = None):
        super().__init__(name="control_always_put", params=dict(params or {}), exits=_HOLD)

    def _dir(self, f):
        return -np.ones(len(f), int)


class CoinFlip(_Daily):
    def __init__(self, params: dict | None = None):
        super().__init__(name="control_coin_flip", params=dict(params or {}), exits=_HOLD)

    def _dir(self, f):
        return np.where(f.index.dayofyear % 2 == 0, 1, -1)
