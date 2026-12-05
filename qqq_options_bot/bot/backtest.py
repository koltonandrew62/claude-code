"""Intraday options backtester for long calls / long puts.

How a trade is simulated
------------------------
* Signals are read at the close of bar i; orders fill at the open of bar
  i+1 (no look-ahead).
* Option prices are modeled with Black-Scholes. Implied volatility is the
  prior day's close of the volatility index (VXN for QQQ) times
  `iv_multiplier`, plus optional skew. Real 0DTE prices differ from this
  model; treat results as an estimate, not a record of real fills.
* We buy at the modeled ask (mid + half spread + slippage) and sell at the
  modeled bid (mid - half spread - slippage), and pay commission + fees per
  contract on both sides.
* Within a bar we only know the high and low, not their order. If a stop
  and a target are both touched in the same bar, the stop is assumed to have
  come first (pessimistic).
* Option values at a bar's high/low are computed with the time left at the
  bar's midpoint (we don't know when in the bar the extreme happened).
* Every position is closed at the open of the first bar that runs past the
  flatten time (15:45 ET; 12:45 ET on 13:00 early-close days), or at the
  open of the day's last bar, so nothing is held into the close or overnight.
* Orders are capped at 500 contracts; past 100 contracts each further 100
  cost $0.01 a share more on the buy and on the sell (liquidity).
* The owner's equity floor, max($950, 75% of the highest equity so far by
  default, i.e. a 25% maximum drawdown):
  each order is sized so that losing all of it, plus every open option,
  would still leave equity at or above the floor (RiskConfig.equity_floor,
  floor_peak_fraction).
* If two stops trigger in the same bar (e.g. the $50 ratchet and the
  initial % stop), the higher one fills: a falling price reaches it first.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field
from datetime import datetime, time

import numpy as np
import pandas as pd

import copy
import dataclasses

from .config import BotConfig, ExecutionConfig, OVERRIDABLE, OVERRIDE_LIMITS, PremiumTier
from .data import interval_minutes
from .indicators import build_features
from .options_math import bs_price, bs_delta, years_to_expiry, iv_for_strike
from .risk import RiskManager
from .sizing import round_price, size_impact, size_order, tier_for_premium
from .strategies.base import Strategy

CLOSE_MIN = 16 * 60
EARLY_CLOSE_MIN = 13 * 60


class OptionPricer:
    def __init__(self, exe: ExecutionConfig):
        self.exe = exe

    def iv(self, atm_iv: float, S: float, K: float) -> float:
        e = self.exe
        return iv_for_strike(atm_iv * e.iv_multiplier, S, K, e.put_skew, e.call_skew)

    def mid(self, S: float, K: float, minutes_left: float, atm_iv: float, is_call: bool) -> float:
        T = years_to_expiry(minutes_left)
        return bs_price(S, K, T, self.iv(atm_iv, S, K), self.exe.risk_free_rate, is_call)

    def half_spread(self, mid: float) -> float:
        return max(self.exe.min_spread, self.exe.spread_pct * mid) / 2.0

    def ask(self, S, K, minutes_left, atm_iv, is_call) -> float:
        m = self.mid(S, K, minutes_left, atm_iv, is_call)
        return round_price(m + self.half_spread(m) + self.exe.slippage)

    def bid(self, S, K, minutes_left, atm_iv, is_call) -> float:
        m = self.mid(S, K, minutes_left, atm_iv, is_call)
        return max(round_price(m - self.half_spread(m) - self.exe.slippage), 0.0)

    def delta(self, S, K, minutes_left, atm_iv, is_call) -> float:
        T = years_to_expiry(minutes_left)
        return bs_delta(S, K, T, self.iv(atm_iv, S, K), self.exe.risk_free_rate, is_call)


@dataclass
class Position:
    direction: int
    strike: float
    contracts: int
    tier: str
    entry_time: pd.Timestamp
    entry_px: float
    cost: float
    S_entry: float
    u_target: float = float("nan")
    u_stop: float = float("nan")
    peak_bid: float = 0.0


@dataclass
class Trade:
    entry_time: pd.Timestamp
    exit_time: pd.Timestamp
    direction: int
    strike: float
    contracts: int
    tier: str
    entry_px: float
    exit_px: float
    cost: float
    proceeds: float
    pnl: float
    reason: str
    S_entry: float
    S_exit: float


@dataclass
class BacktestResult:
    trades: pd.DataFrame
    equity: pd.Series  # end-of-day equity
    metrics: dict
    config: dict = field(default_factory=dict)


def apply_overrides(cfg: BotConfig, strategy: Strategy | None) -> BotConfig:
    """Copy of cfg with the strategy's allowed, clamped RiskConfig overrides."""
    ov = getattr(strategy, "risk_overrides", None) or {}
    if not ov:
        return cfg
    cfg = copy.deepcopy(cfg)
    for k, v in ov.items():
        if k not in OVERRIDABLE:
            raise ValueError(f"risk override '{k}' is not allowed")
        if k in OVERRIDE_LIMITS:
            lo, hi = OVERRIDE_LIMITS[k]
            if v is None:  # "off" is not allowed; use the loosest allowed value
                v = hi
            v = type(getattr(cfg.risk, k) if getattr(cfg.risk, k) is not None else v)(min(max(v, lo), hi))
        if k == "last_entry_time" and v > cfg.risk.last_entry_time.__class__(15, 30):
            v = cfg.risk.last_entry_time.__class__(15, 30)
        setattr(cfg.risk, k, v)
    return cfg


STRIKE_K_MIN, STRIKE_K_MAX = -25, 79


def _finite(x) -> float | None:
    try:
        v = float(x)
    except (TypeError, ValueError):
        return None
    return v if math.isfinite(v) else None


def risk_for_signal(cfg: BotConfig, size_frac=None):
    """RiskConfig for one entry. A signal's `size_frac` (fraction sizing only)
    can bet LESS than the strategy's risk_fraction, never more; 0 skips."""
    f = _finite(size_frac)
    if f is None or cfg.risk.sizing_mode != "fraction":
        return cfg.risk
    return dataclasses.replace(cfg.risk, risk_fraction=min(max(f, 0.0), cfg.risk.risk_fraction))


def pick_contract(direction, S, minutes_left, atm_iv, pricer, cfg: BotConfig, tier_order, risk: RiskManager,
                  strategy: Strategy | None = None, size_frac=None, strike_k=None):
    """Find a strike whose ask lands in a premium tier and that fits the caps.

    Optional per-signal choices:
    * size_frac: bet this fraction of equity instead of risk_fraction (it is
      capped at risk_fraction; fraction sizing only).
    * strike_k: buy exactly this strike, counted like the search below:
      0 = the first strike at or in the money (floor(S) for calls, ceil(S)
      for puts), -1 = one more strike in the money, +1 = one out of the money.
      Allowed range -25..79. No other strike is tried.
    """
    is_call = direction > 0
    rc = risk_for_signal(cfg, size_frac)
    tiers = cfg.tiers
    if cfg.risk.sizing_mode == "fraction":
        tiers = (PremiumTier("fraction", cfg.risk.fraction_min_premium, cfg.risk.fraction_max_premium, 1),)
        tier_order = ("fraction",)
    inc = cfg.execution.strike_increment
    base = math.floor(S / inc) * inc if is_call else math.ceil(S / inc) * inc
    s = risk.s
    room = risk.floor_room()  # equity floor: most this order may lose
    k_req = _finite(strike_k)
    if k_req is not None:
        k = int(min(max(round(k_req), STRIKE_K_MIN), STRIKE_K_MAX))
        K = base + k * inc if is_call else base - k * inc
        a = pricer.ask(S, K, minutes_left, atm_iv, is_call)
        if not math.isfinite(a) or a <= 0:
            return None
        d = size_order(a, s.equity, s.capital_in_use, cfg.tiers, rc, cfg.execution, risk.buying_power(), room,
                       size_mult=risk.size_mult())
        return (K, a, d) if d.contracts >= 1 else None
    if is_call:
        strikes = [base + k * inc for k in range(-3, 80)]
    else:
        strikes = [base - k * inc for k in range(-3, 80)]
    by_tier: dict[str, list[tuple[float, float]]] = {}
    preferred: list[tuple[float, float]] = []
    pp = strategy.prefer_premium if strategy is not None else None
    po = strategy.prefer_otm_strikes if strategy is not None else None
    for K in strikes:
        a = pricer.ask(S, K, minutes_left, atm_iv, is_call)
        if a < min(t.min_premium for t in tiers) * 0.5:
            break  # further OTM only gets cheaper
        t = tier_for_premium(a, tiers)
        if t is not None:
            by_tier.setdefault(t.name, []).append((K, a))
            if pp is not None or po is not None:
                # strikes out of the money: 1 = first strike past spot
                otm = math.ceil(((K - S) if is_call else (S - K)) / inc - 1e-9)
                ok_p = pp is None or (pp[0] <= a <= pp[1])
                ok_o = po is None or (po[0] <= otm <= po[1])
                if ok_p and ok_o:
                    preferred.append((K, a))
    if pp is not None or po is not None:
        # nearest-to-the-money preferred strike first
        for K, a in sorted(preferred, key=lambda x: abs(x[0] - S)):
            d = size_order(a, s.equity, s.capital_in_use, cfg.tiers, rc, cfg.execution, risk.buying_power(), room,
                       size_mult=risk.size_mult())
            if d.contracts >= 1:
                return K, a, d
        if strategy.prefer_strict:
            return None
    for name in tier_order:
        for K, a in sorted(by_tier.get(name, []), key=lambda x: abs(x[0] - S)):
            d = size_order(a, s.equity, s.capital_in_use, cfg.tiers, rc, cfg.execution, risk.buying_power(), room,
                       size_mult=risk.size_mult())
            if d.contracts >= 1:
                return K, a, d
    return None


def _stop_reason(pos: "Position", ex) -> str:
    """Label for a stop exit (the ratchet/trail label means it was armed)."""
    if ex.ratchet_step_usd and (pos.peak_bid - pos.entry_px) * 100 * pos.contracts >= ex.ratchet_step_usd:
        return "ratchet"
    if ex.trail_activate_pct is not None and pos.peak_bid >= pos.entry_px * (1 + ex.trail_activate_pct):
        return "trail"
    return "stop"


def _fees(n: int, exe: ExecutionConfig) -> float:
    return n * (exe.commission_per_contract + exe.fees_per_contract)


def run_backtest(
    bars: pd.DataFrame,
    daily: pd.DataFrame,
    vol: pd.Series,
    strategy: Strategy,
    cfg: BotConfig | None = None,
    start: str | None = None,
    end: str | None = None,
    features: pd.DataFrame | None = None,
) -> BacktestResult:
    cfg = apply_overrides(cfg or BotConfig(), strategy)
    interval = interval_minutes(bars)
    f = features if features is not None else build_features(bars, daily, vol, interval)
    sig = strategy.generate(f)
    if start is not None:
        keep = f.index >= pd.Timestamp(start, tz=f.index.tz)
        f, sig = f[keep], sig[keep]
    if end is not None:
        keep = f.index < pd.Timestamp(end, tz=f.index.tz) + pd.Timedelta(days=1)
        f, sig = f[keep], sig[keep]

    exe, rc, ex = cfg.execution, cfg.risk, strategy.exits
    pricer = OptionPricer(exe)
    risk = RiskManager(rc)

    idx = f.index
    o, h, l, c = (f[k].to_numpy(dtype=float) for k in ("open", "high", "low", "close"))
    ivs = f["vix_prev"].to_numpy(dtype=float)
    mod = (idx.hour * 60 + idx.minute).to_numpy()
    dates = np.array(idx.date)
    s_sig = sig["signal"].fillna(0).astype(int).to_numpy()
    s_tgt = sig["u_target"].to_numpy(dtype=float) if "u_target" in sig else np.full(len(f), np.nan)
    s_stp = sig["u_stop"].to_numpy(dtype=float) if "u_stop" in sig else np.full(len(f), np.nan)
    def _flag(col):
        return sig[col].fillna(False).astype(bool).to_numpy() if col in sig else np.zeros(len(f), bool)

    s_ex, s_exc, s_exp = _flag("exit_signal"), _flag("exit_call"), _flag("exit_put")
    # Optional per-signal bet size and strike (see pick_contract).
    s_frac = sig["size_frac"].to_numpy(dtype=float) if "size_frac" in sig else np.full(len(f), np.nan)
    s_k = sig["strike_k"].to_numpy(dtype=float) if "strike_k" in sig else np.full(len(f), np.nan)

    flat_min = rc.flatten_time.hour * 60 + rc.flatten_time.minute
    extra = 0.0  # 0DTE only: every option expires at today's close
    # Early-close sessions (exchange half days, 13:00 ET) are known in advance
    # from the calendar; the data shows them as days whose last bar starts
    # before 15:00.
    last_bar = pd.Series(mod, index=dates).groupby(level=0).max()
    day_close = {d: (EARLY_CLOSE_MIN if m < 15 * 60 else CLOSE_MIN) for d, m in last_bar.items()}
    flat_lead = CLOSE_MIN - flat_min  # minutes before the close to be flat

    trades: list[Trade] = []
    eq_by_day: dict = {}
    pos: Position | None = None
    pending_entry = 0
    pend_tgt = pend_stp = pend_frac = pend_k = float("nan")
    pending_exit: str | None = None
    cur_day = None

    def close(i_time, px, S_now, reason):
        nonlocal pos
        # Selling size pushes the bid down (see ExecutionConfig liquidity).
        px = max(round_price(px - size_impact(pos.contracts, exe)), 0.0)
        proceeds = px * 100 * pos.contracts - _fees(pos.contracts, exe)
        trades.append(
            Trade(pos.entry_time, i_time, pos.direction, pos.strike, pos.contracts, pos.tier, pos.entry_px, px,
                  pos.cost, proceeds, proceeds - pos.cost, reason, pos.S_entry, S_now)
        )
        risk.on_close(pos.cost, proceeds, i_time.date(), _fees(pos.contracts, exe))
        pos = None

    for i in range(len(f)):
        ts = idx[i]
        d = dates[i]
        if d != cur_day:
            if pos is not None:  # safety net; flatten rule should prevent this
                j = i - 1
                px = pricer.bid(c[j], pos.strike, max(day_close[dates[j]] - mod[j] - interval, 0) + extra, ivs[j], pos.direction > 0)
                close(idx[j], px, c[j], "eod_force")
            if cur_day is not None:
                eq_by_day[cur_day] = risk.s.equity
            risk.start_day(d)
            cur_day = d
            pending_entry, pending_exit = 0, None

        cmin = day_close[d]
        m_open = max(cmin - mod[i], 0) + extra
        m_end = max(cmin - (mod[i] + interval), 0) + extra
        m_mid = (m_open + m_end) / 2.0
        iv = ivs[i]
        last_of_day = (i + 1 == len(f)) or (dates[i + 1] != d)
        flatten_bar = (mod[i] + interval) > (cmin - flat_lead) or last_of_day

        # 1) exits at this bar's open
        if pos is not None and (pending_exit or flatten_bar):
            px = pricer.bid(o[i], pos.strike, m_open, iv, pos.direction > 0)
            close(ts, px, o[i], pending_exit or "flatten")
        pending_exit = None

        # 2) entries at this bar's open
        if pending_entry and pos is None and not flatten_bar and not math.isnan(iv):
            ok, _ = risk.can_open(ts.to_pydatetime())
            if ok:
                pick = pick_contract(pending_entry, o[i], m_open, iv, pricer, cfg, strategy.tier_order, risk, strategy,
                                     size_frac=pend_frac, strike_k=pend_k)
                if pick is not None:
                    K, a, dsz = pick
                    a = dsz.premium if dsz.premium is not None else a
                    pos = Position(pending_entry, K, dsz.contracts, dsz.tier.name, ts, a, dsz.cost, o[i], pend_tgt, pend_stp)
                    risk.on_open(dsz.cost, _fees(dsz.contracts, exe))
        pending_entry = 0

        # 3) stops / targets inside the bar
        if pos is not None:
            is_call = pos.direction > 0
            fav_S, adv_S = (h[i], l[i]) if is_call else (l[i], h[i])
            bid_open = pricer.bid(o[i], pos.strike, m_open, iv, is_call)
            bid_adv = pricer.bid(adv_S, pos.strike, m_mid, iv, is_call)
            stop_fills = []
            if ex.sl_pct is not None:
                lvl = round_price(pos.entry_px * (1 - ex.sl_pct))
                if bid_adv <= lvl:
                    stop_fills.append(min(lvl, bid_open) if ts != pos.entry_time else lvl)
            if ex.trail_activate_pct is not None and ex.trail_giveback_pct is not None:
                # Peak is the best bid through the previous bar (we can't know
                # whether this bar's high came before or after its low).
                if pos.peak_bid >= pos.entry_px * (1 + ex.trail_activate_pct):
                    lvl = round_price(pos.peak_bid * (1 - ex.trail_giveback_pct))
                    if bid_adv <= lvl:
                        stop_fills.append(min(lvl, bid_open))
            if ex.ratchet_step_usd:
                step = ex.ratchet_step_usd
                peak_profit = (pos.peak_bid - pos.entry_px) * 100 * pos.contracts
                if peak_profit >= step:
                    locked = (math.floor(peak_profit / step + 1e-9) - 1) * step
                    lvl = round_price(pos.entry_px + locked / (100 * pos.contracts))
                    if bid_adv <= lvl:
                        stop_fills.append(min(lvl, bid_open))
            if ex.use_underlying_levels and not math.isnan(pos.u_stop):
                if (is_call and adv_S <= pos.u_stop) or (not is_call and adv_S >= pos.u_stop):
                    S_hit = min(pos.u_stop, o[i]) if is_call else max(pos.u_stop, o[i])
                    stop_fills.append(pricer.bid(S_hit, pos.strike, m_mid, iv, is_call))
            if stop_fills:
                # A falling bid reaches the highest stop level first (each fill
                # is already capped at the bar-open bid for gaps).
                close(ts, max(max(stop_fills), 0.0), adv_S, _stop_reason(pos, ex))
            else:
                bid_fav = pricer.bid(fav_S, pos.strike, m_mid, iv, is_call)
                tgt_fills = []
                if ex.tp_pct is not None:
                    lvl = round_price(pos.entry_px * (1 + ex.tp_pct))
                    if bid_fav >= lvl:
                        tgt_fills.append(max(lvl, bid_open) if ts != pos.entry_time else lvl)
                if ex.use_underlying_levels and not math.isnan(pos.u_target):
                    if (is_call and fav_S >= pos.u_target) or (not is_call and fav_S <= pos.u_target):
                        tgt_fills.append(pricer.bid(pos.u_target, pos.strike, m_mid, iv, is_call))
                if tgt_fills:
                    close(ts, min(tgt_fills), fav_S, "target")
                else:
                    pos.peak_bid = max(pos.peak_bid, bid_fav)

        # 4) decisions at this bar's close (act next bar)
        if pos is not None:
            held = (mod[i] + interval) - (pos.entry_time.hour * 60 + pos.entry_time.minute)
            if ex.max_hold_min is not None and held >= ex.max_hold_min:
                pending_exit = "time"
            if ex.exit_on_opposite and s_sig[i] == -pos.direction:
                pending_exit = "opposite"
            if s_ex[i] or (s_exc[i] and pos.direction > 0) or (s_exp[i] and pos.direction < 0):
                pending_exit = "exit_signal"
        if s_sig[i] != 0 and (pos is None or pending_exit):
            pending_entry = int(s_sig[i])
            pend_tgt, pend_stp = s_tgt[i], s_stp[i]
            pend_frac, pend_k = s_frac[i], s_k[i]

    if pos is not None:
        j = len(f) - 1
        px = pricer.bid(c[j], pos.strike, max(day_close[dates[j]] - mod[j] - interval, 0) + extra, ivs[j], pos.direction > 0)
        close(idx[j], px, c[j], "eod_force")
    if cur_day is not None:
        eq_by_day[cur_day] = risk.s.equity

    tdf = pd.DataFrame([t.__dict__ for t in trades])
    eq = pd.Series(eq_by_day, name="equity")
    eq.index = pd.DatetimeIndex(eq.index)
    return BacktestResult(tdf, eq, compute_metrics(eq, tdf, rc.starting_equity), cfg.to_dict())


def compute_metrics(eq: pd.Series, trades: pd.DataFrame, start_equity: float) -> dict:
    out: dict = {"start_equity": start_equity}
    if len(eq) == 0:
        return out
    final = float(eq.iloc[-1])
    days = (eq.index[-1] - eq.index[0]).days + 1
    years = days / 365.25
    out["final_equity"] = round(final, 2)
    out["total_return_pct"] = round((final / start_equity - 1) * 100, 1)
    out["cagr_pct"] = round(((final / start_equity) ** (1 / years) - 1) * 100, 1) if final > 0 and years > 0.2 else None
    yearly = {}
    prev = start_equity
    for y, s in eq.groupby(eq.index.year):
        end_v = float(s.iloc[-1])
        partial = s.index[0].month > 1 or s.index[0].day > 7 or s.index[-1].month < 12 or s.index[-1].day < 24
        yearly[str(y) + (" (partial)" if partial else "")] = round((end_v / prev - 1) * 100, 1) if prev > 0 else None
        prev = end_v
    out["yearly_return_pct"] = yearly
    # Only full calendar years: a partial year's raw return is not a yearly return.
    vals = [v for k, v in yearly.items() if v is not None and not k.endswith("(partial)")]
    out["avg_yearly_return_pct"] = round(float(np.mean(vals)), 1) if vals else None
    # Include the starting equity so a loss before the first new high counts.
    curve = pd.concat([pd.Series([float(start_equity)], index=[eq.index[0] - pd.Timedelta(days=1)]), eq])
    peak = curve.cummax()
    out["max_drawdown_pct"] = round(float(((curve / peak) - 1).min()) * 100, 1)
    r = curve.pct_change().dropna()
    out["sharpe"] = round(float(r.mean() / r.std() * math.sqrt(252)), 2) if len(r) > 2 and r.std() > 0 else None
    out["trading_days"] = int(len(eq))
    if len(trades):
        pnl = trades["pnl"]
        out["trades"] = int(len(trades))
        out["win_rate_pct"] = round(float((pnl > 0).mean()) * 100, 1)
        gw, gl = pnl[pnl > 0].sum(), -pnl[pnl < 0].sum()
        out["profit_factor"] = round(float(gw / gl), 2) if gl > 0 else None
        out["avg_win"] = round(float(pnl[pnl > 0].mean()), 2) if (pnl > 0).any() else 0.0
        out["avg_loss"] = round(float(pnl[pnl < 0].mean()), 2) if (pnl < 0).any() else 0.0
        per_day = trades.groupby(pd.DatetimeIndex(trades["entry_time"]).date).size()
        out["avg_trades_per_active_day"] = round(float(per_day.mean()), 2)
        out["max_trades_in_a_day"] = int(per_day.max())
        # Drawdown of realized equity after every trade (daily closes miss intraday dips).
        teq = pd.concat([pd.Series([float(start_equity)]), start_equity + pnl[trades["exit_time"].argsort().to_numpy()].cumsum()])
        out["max_drawdown_trades_pct"] = round(float((teq / teq.cummax() - 1).min()) * 100, 1)
        out["exit_reasons"] = trades["reason"].value_counts().to_dict()
        out["tiers_used"] = trades["tier"].value_counts().to_dict()
    else:
        out["trades"] = 0
    return out
