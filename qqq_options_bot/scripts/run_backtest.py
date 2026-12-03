"""Run one strategy over the cached data and print the metrics.

    python -m scripts.run_backtest --strategy sr_trend --interval 1h --account cash
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from bot.backtest import run_backtest  # noqa: E402
from bot.config import BotConfig  # noqa: E402
from bot.data import load_daily, load_intraday, load_vol_index  # noqa: E402
from bot.strategies import REGISTRY  # noqa: E402
from bot.strategies.growth_fixed import GrowthFixed  # noqa: E402


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--strategy", default="sr_trend", choices=sorted(REGISTRY))
    ap.add_argument("--interval", default="1h")
    ap.add_argument("--account", default="cash", choices=["cash", "margin", "none"])
    ap.add_argument("--start")
    ap.add_argument("--end")
    ap.add_argument("--equity", type=float, default=1500.0)
    ap.add_argument("--trades-out", help="write the trade list to this CSV")
    a = ap.parse_args()

    cfg = BotConfig()
    cfg.risk.account_type = a.account
    cfg.risk.starting_equity = a.equity
    bars = load_intraday("QQQ", a.interval)
    cls = REGISTRY[a.strategy]
    strat = cls()
    if isinstance(cls, type) and (issubclass(cls, GrowthFixed) or "account_start" in (getattr(strat, "params", None) or {})):
        # strategies with their own paper account (growth, cheap_*): it must
        # start where the engine starts, with the run's equity (signals are
        # generated on the full history and trimmed to --start afterwards)
        strat = cls({"account_start": a.start}, config=cfg)
    res = run_backtest(bars, load_daily("QQQ"), load_vol_index("VXN"), strat, cfg, a.start, a.end)
    print(json.dumps(res.metrics, indent=2, default=str))
    if a.trades_out:
        res.trades.to_csv(a.trades_out, index=False)


if __name__ == "__main__":
    main()
