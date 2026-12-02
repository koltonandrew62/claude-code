"""Option pricing and probability helpers (Black-Scholes, barrier odds)."""
from __future__ import annotations

import math

from scipy.optimize import brentq

_SQRT2 = math.sqrt(2.0)


def _ncdf(x: float) -> float:
    return 0.5 * (1.0 + math.erf(x / _SQRT2))

MINUTES_PER_SESSION = 390.0
TRADING_DAYS = 252.0


def years_to_expiry(minutes_left: float) -> float:
    """Trading-time year fraction: 1 session = 1/252 of a year."""
    return max(minutes_left, 0.0) / (MINUTES_PER_SESSION * TRADING_DAYS)


def bs_price(S: float, K: float, T: float, sigma: float, r: float, is_call: bool) -> float:
    if T <= 0 or sigma <= 0:
        return max(S - K, 0.0) if is_call else max(K - S, 0.0)
    sq = sigma * math.sqrt(T)
    d1 = (math.log(S / K) + (r + 0.5 * sigma * sigma) * T) / sq
    d2 = d1 - sq
    if is_call:
        return S * _ncdf(d1) - K * math.exp(-r * T) * _ncdf(d2)
    return K * math.exp(-r * T) * _ncdf(-d2) - S * _ncdf(-d1)


def bs_delta(S: float, K: float, T: float, sigma: float, r: float, is_call: bool) -> float:
    if T <= 0 or sigma <= 0:
        if is_call:
            return 1.0 if S > K else 0.0
        return -1.0 if S < K else 0.0
    d1 = (math.log(S / K) + (r + 0.5 * sigma * sigma) * T) / (sigma * math.sqrt(T))
    return _ncdf(d1) if is_call else _ncdf(d1) - 1.0


def prob_itm(S: float, K: float, T: float, sigma: float, r: float, is_call: bool) -> float:
    """Risk-neutral probability the option finishes in the money (N(d2))."""
    if T <= 0 or sigma <= 0:
        return float((S > K) if is_call else (S < K))
    d2 = (math.log(S / K) + (r - 0.5 * sigma * sigma) * T) / (sigma * math.sqrt(T))
    return _ncdf(d2) if is_call else _ncdf(-d2)


def implied_vol(price: float, S: float, K: float, T: float, r: float, is_call: bool) -> float | None:
    intrinsic = max(S - K, 0.0) if is_call else max(K - S, 0.0)
    if T <= 0 or price <= intrinsic + 1e-6:
        return None
    try:
        return brentq(lambda v: bs_price(S, K, T, v, r, is_call) - price, 1e-4, 5.0, maxiter=100)
    except ValueError:
        return None


def prob_hit_upper_first(S: float, upper: float, lower: float, mu: float, sigma_abs: float) -> float:
    """P(price touches `upper` before `lower`) for Brownian motion with drift.

    mu: drift in price units per unit time; sigma_abs: volatility in price
    units per sqrt(unit time). Units only need to agree with each other.
    """
    if not (lower < S < upper):
        return 1.0 if S >= upper else 0.0
    a, b = S - lower, upper - lower
    if sigma_abs <= 0:
        return 0.5
    k = 2.0 * mu / (sigma_abs * sigma_abs)
    if abs(k * b) < 1e-8:
        return a / b
    # Guard exp overflow for strong drift.
    if k * b > 700:
        return 1.0
    if k * b < -700:
        return 0.0
    return (1.0 - math.exp(-k * a)) / (1.0 - math.exp(-k * b))


def iv_for_strike(atm_iv: float, S: float, K: float, put_skew: float, call_skew: float) -> float:
    """ATM IV plus a simple linear skew in log-moneyness."""
    m = math.log(K / S)
    if m < 0:
        return max(atm_iv + put_skew * (-m) * 10.0, 0.01)
    return max(atm_iv - call_skew * m * 10.0, 0.01)
