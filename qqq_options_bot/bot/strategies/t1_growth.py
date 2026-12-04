"""t1_growth: volume-confirmed late-day momentum, deep in the money, held to
the flatten with a structural stop and an opposite-impulse exit, sized for
compounding.

WARNING (RESULTS.md rounds 6-7): its settings were chosen by looking at the
whole history, test period included. Its $1.5M (50% bets, -69% drawdown)
is in-sample. Rebuilt without hindsight (t1_walkforward.py, t1_apriori.py)
the edge is small before 2025-08-29 and negative after. Research only.

Round 1 of the $20M loop (lens: compounding and convexity). Starts from
q1_quant, the best compounder so far, and keeps its trade (deep ITM, impulse
stop, hold to the flatten). New: a volume confirmation with a walk-forward
cut, an exit when an opposite impulse prints, the 11:30 bar and the logistic
gate removed, and the size raised to the 50% cap.

What the measurements said (1h bars, whole period, engine pricing)
-----------------------------------------------------------------
* Where q1_quant made and lost money: at expensive prices (IV 1.0 x VXN) its
  book peaked in 2025-05 and gave most of it back; the losers are deep ITM
  options held to the flatten after the impulse stalled. Its lunch-hour
  impulses (11:30 bar, entry 12:30) lost money on average in every year
  (about -15% per trade at IV 1.0), and its logistic gate did not separate
  winners from losers better than the plain TA rules (a walk-forward
  logistic with volume added did worse than fixed rules too: ~100 trades
  are too few for a model to learn faster than the noise).
* Late-day momentum is the only edge found that survives the options' time
  value: a 12:30 or 13:30 hourly bar that moves >= 1 implied s.d. (or a 10:30
  bar that moves >= 1.5 s.d.) keeps going into the close. The rest-of-day
  move correlates with the impulse by only ~0.1 overall; the edge lives in
  these tails. Lower thresholds, 2-bar windows and trend-day rules added
  trades with zero or negative value.
* Volume separates real impulses from thin-liquidity moves. Among those
  impulses, the ones printed on below-normal volume for their hour lost
  money (mean ROI -2% at IV 1.0, 31% winners); those on 1.4-2x normal volume
  made +17%, on >= 2x +30% (71% winners). It holds in 2024 and in 2025
  separately (in 2026 almost every impulse had above-normal volume). Market
  reason: heavy volume on the impulse bar means institutions are moving
  size, the flow that keeps pushing into the close; a big bar on light
  volume is an air pocket that tends to fill.
* Rest-of-day realized volatility stays ~0.5-0.6x implied even in the most
  volatile quartile of days, so there is no cheap volatility to buy: time
  value is a pure cost and deep ITM (3 strikes, the deepest the engine scans)
  pays the least of it per unit of delta. Nearer-the-money strikes win big
  when options are cheap (IV 0.7 x VXN) and lose most of the account when
  they are expensive (IV 1.0). The engine's strike preference is one static
  setting for all trades, so per-setup strikes are not possible; deep ITM is
  the robust choice. A forward-looking cost gate (option payoff priced from
  a walk-forward drift and vol ratio) had no predictive power (corr -0.02).
* Structural decay: "3 strikes ITM" was 1.6 hourly s.d. deep in 2024 but only
  0.8 in 2026 (QQQ ~$450 -> ~$670, VXN 20% -> 27%), so the same contract
  carries far more time value now; together with a weaker edge this makes
  2025-H2 and 2026 flat to negative at expensive prices.
* The stop at the impulse bar's open adds growth even when its fill is
  valued with the least time value left in the bar (bar end, not the
  engine's midpoint), so the gain is the market's (a fully retraced impulse
  is a failed thesis), not the simulator's intrabar valuation. Option-%
  stops, tighter QQQ stops (25% / 50% retrace) and exits on small adverse
  closes all lowered growth.
* An opposite impulse is different: across all candidate trades still open
  when a later afternoon bar moved >= 0.75 s.d. against them, holding to the
  close averaged -64% and exiting at the next open -36% (14 cases). So a
  bar that closes >= `exit_z` (1.0, the entry impulse size) s.d. against the
  position ends the trade at the next bar's open (no intrabar valuation),
  and a volume-confirmed opposite impulse also reverses it (the engine lets
  a new signal enter at the same open).
* No positive autocorrelation in this setup's results (the mean of the
  previous 10-30 trades does not predict the next), so pausing or cutting
  size after losses does not raise expected growth; it only skips
  positive-EV trades. The engine sizes every trade with one static fraction
  and holds one position at a time, so drawdown-aware sizing and two
  concurrent slots are not available anyway; the levers against drawdowns
  are trade quality (volume) and the exit, not a drawdown switch.

Layers
------
1) TECHNICAL ANALYSIS proposes a trade at the close of an impulse bar (entry
   at the next bar's open, 11:30 .. 14:30):
   * afternoon: the 12:30 or 13:30 bar moves >= `z_late` (1.0) implied bar
     s.d. (prior-day VXN scaled to one hour), open to close;
   * morning: the 10:30 bar moves >= `z_early` (1.5) implied bar s.d.;
   direction = the bar's direction.
2) VOLUME CONFIRMATION, walk-forward: relative volume = the impulse bar's
   volume / the mean volume of the same clock hour over the previous
   `vol_days` (20) sessions. The bar must trade at least its normal volume;
   how much more is chosen for each trading day D from `vol_grid` (1.0 /
   1.25 / 1.5 x normal) as the cut that would have grown the account most
   (sum of log(1 + risk_fraction x ROI)) over all candidates dated before D
   (1.0 until `min_hist` candidates are labelled). Labels are engine-exact
   simulations of the very trade the bot makes (deep ITM ask at the next
   open, the stop, the opposite-impulse exit, the flatten bid,
   $0.68/contract/side; checked equal to the engine's own trade P&L) at
   `label_iv_mult` x VXN and `label_slippage`, the expensive end of the test
   range. Labels need the rest of the day, so they only serve later days.
   In the run the cut was 1.0 most of the time (briefly 1.5 in 2025-Q1)
   and 1.25 from late 2025 on.
3) TRADE: 3 strikes in the money (strict: if it does not fit, no trade); QQQ
   stop at the impulse bar's open (u_stop); exit at the next open after a
   bar closes >= `exit_z` s.d. against the position; otherwise held to the
   engine's flatten. At most `max_entries_per_day` (2) entries.
4) SIZE: static `risk_fraction` 0.5 of equity per trade (the hard cap). The
   in-sample Kelly fraction of the volume-confirmed trades is ~0.5 at IV 1.0
   and higher at cheaper prices. At $1,500 the first trade buys two contracts
   (~$735); the 500-contract cap binds from roughly $0.4-0.5M of equity, after
   which growth is linear.

Target gauntlet (scripts/target_gauntlet.py, all 20 scenarios)
---------------------------------------------------------------
0 / 20 reach $20M. Final equity: scenario 1 $2,582,100, scenario 10
$1,747,379, scenario 20 $176,834 (median of the 20: $1,701,950); 80 trades,
61-64% winners, worst drawdown -78%. q1_quant: $183,585 / $60,239 / $15,284.
Most of the growth is before 2025-08-29 (the period earlier rounds were tuned
on); at IV 1.0 the book was $233k then and $177k at the end. Across volume
windows of 10-60 sessions every variant beat q1_quant in every scenario
(scenario 20: $110k worst, $216k geometric mean).

Hand-set constants (each with a market reason; the round report says how
many were picked by looking at backtest results): z_late 1.0 and z_early 1.5
(earlier rounds' research), dropping the 11:30 bar, vol_days 20 (the usual
20-day volume average), the normal-volume floor and vol_grid, strike depth 3
ITM, the impulse-open stop, exit_z = the entry impulse size, risk_fraction
0.5, label pricing at the expensive end (1.0 x VXN, $0.03; chosen before
looking), min_hist 15 (no effect).

No look-ahead: every feature at row i uses bars <= i (the volume baseline is
shifted one session); the cut for day D uses labels of candidates dated
before D only; the engine fills at the next bar's open. Regenerating the
signals from data truncated at 42 points (mid-day included) left every
earlier signal and stop unchanged.
"""
from __future__ import annotations

import math

import numpy as np
import pandas as pd

from ..config import ExecutionConfig
from .base import ExitRules, Strategy

YEAR_MIN = 390.0 * 252.0

DEFAULTS = dict(
    # --- TA candidates: impulse bars, |open->close| in implied bar s.d.
    z_late=1.0,  # 12:30 / 13:30 bars (entries 13:30, 14:30)
    z_early=1.5,  # 10:30 bar (entry 11:30)
    late_starts=(180, 240),  # bar start, minutes after 09:30
    early_starts=(60,),
    max_entries_per_day=2,
    # --- volume confirmation (walk-forward cut)
    vol_days=20,  # sessions in the same-hour volume baseline
    vol_grid=(1.0, 1.25, 1.5),  # candidate cuts: normal, +25%, +50% volume for the hour
    min_hist=15,  # labelled candidates needed before the cut can move off "normal"
    # --- trade
    strike_k=-3,  # 3 strikes in the money (deepest the engine scans)
    impulse_stop=True,  # u_stop on QQQ at the impulse bar's open
    # close-based exit: an open call is sold at the next bar's open after any
    # bar closes >= exit_z implied bar s.d. down (puts: up); None disables
    exit_z=1.0,
    # --- labels (engine-exact single-contract trades)
    label_iv_mult=1.0,
    label_slippage=0.03,
    # --- size
    risk_fraction=0.5,
)


class _Pricer:
    """The engine's own OptionPricer, imported lazily (backtest imports strategies)."""

    def __init__(self, exe: ExecutionConfig):
        from ..backtest import OptionPricer

        self.p = OptionPricer(exe)

    def ask(self, *a):
        return self.p.ask(*a)

    def bid(self, *a):
        return self.p.bid(*a)


class T1Growth(Strategy):
    def __init__(self, params: dict | None = None):
        p = {**DEFAULTS, **(params or {})}
        super().__init__(
            name="t1_growth",
            params=p,
            exits=ExitRules(
                tp_pct=None,
                sl_pct=None,
                max_hold_min=None,
                use_underlying_levels=bool(p["impulse_stop"]),
                exit_on_opposite=True,
                trail_activate_pct=None,
                trail_giveback_pct=None,
                ratchet_step_usd=None,
            ),
            tier_order=("fraction",),
        )
        k = int(p["strike_k"])
        self.prefer_otm_strikes = (k, k)
        self.prefer_premium = None
        self.prefer_strict = True  # deep ITM or no trade
        self.risk_overrides = {
            "sizing_mode": "fraction",
            "risk_fraction": float(p["risk_fraction"]),
            "max_capital_pct": float(p["risk_fraction"]),
            "fraction_min_premium": 0.05,
            "fraction_max_premium": 20.0,
            "daily_max_loss_pct": 0.60,
        }
        self.table: pd.DataFrame | None = None  # candidates, labels, cuts (for reports)

    # ------------------------------------------------------------ helpers
    @staticmethod
    def _interval(f: pd.DataFrame) -> int:
        d = pd.Series(f.index).diff().dropna()
        d = d[d < pd.Timedelta(hours=2)]
        return int(d.dt.total_seconds().mode().iloc[0] // 60)

    def _relvol(self, f: pd.DataFrame) -> np.ndarray:
        """Bar volume / mean volume of the same clock bar over the previous
        `vol_days` sessions (the current session excluded)."""
        n = int(self.params["vol_days"])
        v = f["volume"].astype(float)
        slot = f["min_from_open"]
        base = v.groupby(slot).transform(lambda s: s.shift(1).rolling(n, min_periods=5).mean())
        with np.errstate(divide="ignore", invalid="ignore"):
            r = (v / base).to_numpy(float)
        return np.where(np.isfinite(r), r, np.nan)

    @staticmethod
    def _z(f: pd.DataFrame, interval: int) -> np.ndarray:
        """Each bar's open->close log move in implied bar s.d. (prior-day VXN
        scaled to one bar); 0 where undefined."""
        o, c = f["open"].to_numpy(float), f["close"].to_numpy(float)
        sd_bar = f["vix_prev"].to_numpy(float) * math.sqrt(interval / YEAR_MIN)
        with np.errstate(divide="ignore", invalid="ignore"):
            z = np.log(c / o) / sd_bar
        return np.where(np.isfinite(z), z, 0.0)

    def _candidates(self, f: pd.DataFrame, interval: int) -> pd.DataFrame:
        p = self.params
        iv = f["vix_prev"].to_numpy(float)
        z = self._z(f, interval)
        start = f["min_from_open"].to_numpy()
        late = np.isin(start, p["late_starts"])
        early = np.isin(start, p["early_starts"])
        thr = np.where(late, p["z_late"], np.where(early, p["z_early"], np.inf))
        ok = (np.abs(z) >= thr) & np.isfinite(iv) & (z != 0)
        idx = np.flatnonzero(ok)
        rel = self._relvol(f)
        return pd.DataFrame({
            "i": idx,
            "date": pd.DatetimeIndex(f["date"].to_numpy()[idx]),
            "dir": np.sign(z[idx]).astype(int),
            "z": z[idx],
            "late": late[idx].astype(int),
            "relv": rel[idx],
        })

    # -------------------------------------------------------------- labels
    def _label(self, f: pd.DataFrame, cand: pd.DataFrame, interval: int) -> np.ndarray:
        """ROI of the exact trade the bot makes for each candidate (1 contract,
        engine rules) at the label pricing. NaN if no trade is possible or the
        data end before the trade closes."""
        p = self.params
        exe = ExecutionConfig()
        exe.iv_multiplier = p["label_iv_mult"]
        exe.slippage = p["label_slippage"]
        pr = _Pricer(exe)
        fee = exe.commission_per_contract + exe.fees_per_contract
        o, h, l, c = (f[k].to_numpy(float) for k in ("open", "high", "low", "close"))
        iv = f["vix_prev"].to_numpy(float)
        mod = (f.index.hour * 60 + f.index.minute).to_numpy()
        dates = np.array(f.index.date)
        n = len(f)
        last_bar = pd.Series(mod, index=dates).groupby(level=0).max()
        # 13:00 early-close sessions, as the engine reads them; the final date in
        # the data may be a session in progress: treat it as a regular day.
        cmin_of = {d: (780 if m < 900 else 960) for d, m in last_bar.items()}
        if n:
            cmin_of[dates[-1]] = 960
        last = np.r_[dates[1:] != dates[:-1], False]
        k = int(p["strike_k"])
        zb = self._z(f, interval)
        ex_z = p["exit_z"]
        out = np.full(len(cand), np.nan)
        for r, (i, d) in enumerate(zip(cand["i"].to_numpy(), cand["dir"].to_numpy())):
            e = i + 1
            if e >= n or dates[e] != dates[i] or not np.isfinite(iv[e]):
                continue
            cmin = cmin_of[dates[e]]

            def flat(j):
                return (mod[j] + interval) > (cmin - 15) or last[j]

            if flat(e) or not (585 <= mod[e] <= 915):  # engine entry window 09:45..15:15
                continue
            call = d > 0
            S0 = o[e]
            K = math.floor(S0 + k + 1e-9) if call else math.ceil(S0 - k - 1e-9)
            ask = pr.ask(S0, K, max(cmin - mod[e], 0), iv[e], call)
            cost = ask * 100 + fee
            u_s = o[i] if p["impulse_stop"] else np.nan
            j, px, pend = e, None, False
            while px is None:
                m_open = max(cmin - mod[j], 0)
                m_mid = (m_open + max(cmin - mod[j] - interval, 0)) / 2
                if j != e and (flat(j) or pend):
                    px = pr.bid(o[j], K, m_open, iv[j], call)
                    break
                adv = l[j] if call else h[j]
                if np.isfinite(u_s) and ((call and adv <= u_s) or (not call and adv >= u_s)):
                    s_hit = min(u_s, o[j]) if call else max(u_s, o[j])
                    px = max(pr.bid(s_hit, K, m_mid, iv[j], call), 0.0)
                    break
                if ex_z is not None and d * zb[j] <= -ex_z:
                    pend = True  # decided at bar j's close, filled at the next open
                j += 1
                if j >= n:  # data end mid-trade: outcome not known yet
                    px = float("nan")
                    break
                if dates[j] != dates[e]:  # engine safety net (the flatten prevents it)
                    jj = j - 1
                    px = pr.bid(c[jj], K, max(cmin - mod[jj] - interval, 0), iv[jj], call)
            if np.isfinite(px):
                out[r] = (px * 100 - fee - cost) / cost
        return out

    # ------------------------------------------------------- volume cut
    def _cuts(self, cand: pd.DataFrame) -> np.ndarray:
        """Walk-forward relative-volume cut for each candidate: the grid value
        that maximised sum(log(1 + rf x ROI)) over candidates dated before the
        candidate's day."""
        p = self.params
        grid = np.asarray(p["vol_grid"], float)
        rf = float(p["risk_fraction"])
        dates = cand["date"].to_numpy()
        rel = np.nan_to_num(cand["relv"].to_numpy(float), nan=0.0)
        roi = cand["roi"].to_numpy(float)
        cut = np.full(len(cand), grid[0])
        for day in np.unique(dates):
            past = (dates < day) & np.isfinite(roi)
            if past.sum() < p["min_hist"]:
                continue
            g = np.log1p(np.maximum(rf * roi[past], -0.999))
            score = [g[rel[past] >= t].sum() for t in grid]
            cut[dates == day] = grid[int(np.argmax(score))]
        return cut

    # ------------------------------------------------------------ generate
    def generate(self, f: pd.DataFrame) -> pd.DataFrame:
        p = self.params
        interval = self._interval(f)
        out = pd.DataFrame(index=f.index)
        out["signal"] = 0
        out["u_target"] = np.nan
        out["u_stop"] = np.nan
        out["exit_call"] = False
        out["exit_put"] = False
        cand = self._candidates(f, interval)
        if cand.empty:
            return out
        cand["roi"] = self._label(f, cand, interval)
        cand["cut"] = self._cuts(cand)
        go = np.nan_to_num(cand["relv"].to_numpy(float), nan=0.0) >= cand["cut"].to_numpy()
        sig = np.zeros(len(f), dtype=int)
        rows = cand["i"].to_numpy()[go]
        sig[rows] = cand["dir"].to_numpy()[go]
        s = pd.Series(sig, index=f.index)
        nth = (s != 0).astype(int).groupby(f["date"]).cumsum()
        s = s.where(nth <= p["max_entries_per_day"], 0)
        cand["traded"] = go
        self.table = cand
        out["signal"] = s.astype(int).to_numpy()
        out["exit_call"] = False
        out["exit_put"] = False
        if p["exit_z"] is not None:
            z = self._z(f, interval)
            out["exit_call"] = z <= -p["exit_z"]
            out["exit_put"] = z >= p["exit_z"]
        if p["impulse_stop"]:
            out["u_stop"] = np.where(out["signal"].to_numpy() != 0, f["open"].to_numpy(float), np.nan)
        return out
