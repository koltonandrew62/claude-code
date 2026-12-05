"""0DTE option prices for the backtester.

Real historical 0DTE quotes are not free, so the backtester estimates them
with Black-Scholes. It uses the underlying price, the minutes left until the
close and an implied volatility: the prior day's VXN times a multiplier
(scenarios test 0.8x, 1.0x and 1.2x). Fills pay half the bid/ask spread plus
slippage, rounded to the cent against you, and $0.65 a contract each way.
"""
from __future__ import annotations

import math
from dataclasses import dataclass

TRADING_MINUTES_A_YEAR = 252 * 390


def _norm_cdf(x: float) -> float:
    return 0.5 * (1 + math.erf(x / math.sqrt(2)))


def bs_price(kind: str, spot: float, strike: float, minutes_left: float,
             iv: float) -> float:
    """Black-Scholes value of a call or put with `minutes_left` trading
    minutes to expiry (rates and dividends are negligible within a day)."""
    intrinsic = max(0.0, spot - strike) if kind == "call" else max(0.0, strike - spot)
    if minutes_left <= 0 or iv <= 0:
        return intrinsic
    t = minutes_left / TRADING_MINUTES_A_YEAR
    sd = iv * math.sqrt(t)
    d1 = (math.log(spot / strike) + 0.5 * sd * sd) / sd
    d2 = d1 - sd
    if kind == "call":
        value = spot * _norm_cdf(d1) - strike * _norm_cdf(d2)
    else:
        value = strike * _norm_cdf(-d2) - spot * _norm_cdf(-d1)
    return max(value, intrinsic)


def strike_for(kind: str, spot: float, steps_otm: int, width: float = 1.0) -> float:
    """Strike `steps_otm` strikes out of the money (0 = nearest the money).
    QQQ 0DTE options have $1 strikes."""
    atm = round(spot / width) * width
    if steps_otm <= 0:
        return atm
    if kind == "call":
        first = atm if atm > spot else atm + width
        return first + (steps_otm - 1) * width
    first = atm if atm < spot else atm - width
    return first - (steps_otm - 1) * width


@dataclass
class Costs:
    """Trading costs. Spread is the full bid/ask width in dollars per share:
    max(min_spread, spread_pct x mid)."""
    min_spread: float = 0.02
    spread_pct: float = 0.03
    slippage: float = 0.01
    fee: float = 0.65               # per contract, each way

    def spread(self, mid: float) -> float:
        return max(self.min_spread, self.spread_pct * mid)

    def buy_price(self, mid: float) -> float:
        return math.ceil((mid + self.spread(mid) / 2 + self.slippage) * 100 - 1e-9) / 100

    def sell_price(self, mid: float) -> float:
        px = mid - self.spread(mid) / 2 - self.slippage
        return max(0.0, math.floor(px * 100 + 1e-9) / 100)


COST_SCENARIOS = {
    "low": Costs(min_spread=0.01, spread_pct=0.01, slippage=0.0),
    "base": Costs(),
    "high": Costs(min_spread=0.04, spread_pct=0.06, slippage=0.02),
}
