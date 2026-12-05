"""Start the QQQ 0DTE bot for today's session.

    python scripts/run_live.py --strategy sr_trend                 # DRY RUN (default): logs orders, sends nothing
    python scripts/run_live.py --strategy sr_trend --interval 60   # run on hourly bars like the research
    python scripts/run_live.py --strategy sr_trend --live          # real orders, after you type the confirmation
    python scripts/run_live.py --strategy qqq_15min_0dte           # 15-minute bars (its preferred_interval)

Without --interval the bot uses the strategy's preferred_interval if it has
one, else 5-minute bars.

Run it before 09:30 ET (or any time during the session); it trades one day
and exits after everything is sold at 15:45 ET. Stop it any time with a file
named STOP in the bot folder or Ctrl-C: both sell any open position first.

Log in once a week first: python scripts/schwab_login.py
Every decision is written to logs/trades.csv and logs/bot.log.
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from bot.broker_schwab import (  # noqa: E402
    BrokerError,
    ConfigError,
    SchwabBroker,
    client_from_token,
    load_settings,
    resolve_account_hash,
)
from bot.config import BotConfig  # noqa: E402
from bot.live import (  # noqa: E402
    INTERVALS, LiveBot, LiveConfig, confirm_live, describe_limits, effective_config, initial_peak, resolve_interval,
    resolve_strategy, setup_logging,
)

MAX_TOKEN_AGE_S = 7 * 24 * 3600


def build_parser() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--strategy", required=True, help="name in bot.strategies.REGISTRY")
    ap.add_argument("--params", help="JSON dict of strategy parameters, e.g. '{\"min_prob\": 0.5}'")
    ap.add_argument("--interval", type=int, default=None, choices=list(INTERVALS),
                    help="bar size in minutes (default: the strategy's preferred_interval, else 5)")
    ap.add_argument("--live", action="store_true", help="send real orders (asks for a typed confirmation)")
    ap.add_argument("--account-type", default="auto", choices=["auto", "cash", "margin"],
                    help="which broker rules to apply (auto = what Schwab reports)")
    ap.add_argument("--max-capital-pct", type=float,
                    help="capital cap as a fraction of equity (default 0.20 from bot/config.py; at most 0.50)")
    ap.add_argument("--apply-strategy-overrides", action="store_true",
                    help="use the strategy's risk_overrides like the backtest does (clamped to the hard limits)")
    ap.add_argument("--equity-floor", type=float, default=None,
                    help="never let the account fall below this many dollars (default $950)")
    ap.add_argument("--floor-peak-fraction", type=float, default=None,
                    help="the floor also rises to this fraction of the account's highest value "
                         "(default 0.75 = losses can never take it more than 25%% below its high; 0 = fixed floor)")
    ap.add_argument("--equity-peak", type=float, default=None,
                    help="set the remembered account high (default: logs/equity_peak.json, else today's value)")
    ap.add_argument("--entry-offset", type=float, default=0.0, help="buy limit = ask + this (dollars)")
    ap.add_argument("--entry-timeout", type=float, default=15.0, help="cancel an unfilled entry after N seconds")
    ap.add_argument("--exit-offset", type=float, default=0.0, help="sell limit = bid - this (dollars)")
    ap.add_argument("--poll", type=float, default=5.0, help="seconds between exit / kill-switch checks")
    ap.add_argument("--vxn-symbol", default="$VXN", help="volatility index symbol ('' = use the chain's ATM IV)")
    ap.add_argument("--history-days", type=int, help="days of intraday bars to load (default 5 for 1m, else 30)")
    ap.add_argument("--no-merge-history", action="store_true",
                    help="use only the bars Schwab returns (default: prepend data/QQQ_*.csv.gz and VXN_1d.csv.gz "
                         "so the strategy sees the backtest's history; a gap blocks new entries)")
    ap.add_argument("--env", help="path to a .env file (default: .env in the bot folder)")
    ap.add_argument("--verbose", action="store_true")
    return ap


def main(argv: list[str] | None = None) -> int:
    a = build_parser().parse_args(argv)

    try:
        params = json.loads(a.params) if a.params else None
        if params is not None and not isinstance(params, dict):
            raise ValueError("--params must be a JSON object")
        strategy = resolve_strategy(a.strategy, params)
        interval, interval_src = resolve_interval(a.interval, strategy)
    except (ValueError, json.JSONDecodeError) as e:
        print(f"ERROR: {e}", file=sys.stderr)
        return 2

    live_cfg = LiveConfig(
        interval_min=interval, poll_seconds=a.poll, entry_offset=a.entry_offset, entry_timeout_s=a.entry_timeout,
        exit_offset=a.exit_offset, vxn_symbol=a.vxn_symbol, account_type=a.account_type,
        max_capital_pct=a.max_capital_pct, apply_strategy_overrides=a.apply_strategy_overrides,
        history_days=a.history_days, equity_floor=a.equity_floor,
        floor_peak_fraction=a.floor_peak_fraction, equity_peak=a.equity_peak,
        merge_history=not a.no_merge_history,
    )
    log = setup_logging(live_cfg.log_dir, a.verbose)
    log.info("strategy %s on %d-minute bars (%s)%s", a.strategy, interval, interval_src,
             "; needs premarket high/low (fetched after 09:30 ET)" if getattr(strategy, "needs_premarket", False) else "")
    if live_cfg.stop_file.exists():
        print(f"ERROR: {live_cfg.stop_file} exists (kill switch). Delete it to start the bot.", file=sys.stderr)
        return 1
    if getattr(strategy, "risk_overrides", None) and not a.apply_strategy_overrides:
        log.warning("strategy %s has risk_overrides %s that are NOT applied (pass --apply-strategy-overrides "
                    "to trade the way the backtest sized it)", a.strategy, strategy.risk_overrides)

    try:
        s = load_settings(a.env)
        client = client_from_token(s)
        age = client.token_age()
        if age >= MAX_TOKEN_AGE_S:
            raise ConfigError("Schwab token is older than 7 days. Run: python scripts/schwab_login.py")
        if age >= MAX_TOKEN_AGE_S - 24 * 3600:
            log.warning("Schwab token expires within a day; run scripts/schwab_login.py soon")
        h, last3 = resolve_account_hash(client, s.account_last3)
        broker = SchwabBroker(client, h, last3)

        cfg = BotConfig()
        cfg.dry_run = True
        if a.live:
            snap = broker.account()
            eff = effective_config(cfg, strategy, live_cfg)
            acct = a.account_type if a.account_type != "auto" else {"CASH": "cash"}.get(snap.account_type, "margin")
            lines = [f"Strategy {a.strategy} on {interval}-minute bars ({interval_src}), symbol {cfg.symbol}, 0DTE only"]
            lines += describe_limits(eff, snap, acct, initial_peak(live_cfg, snap))
            if not confirm_live(lines):
                print("Not confirmed; nothing was sent. (Run without --live for a dry run.)")
                return 1
            cfg.dry_run = False
            log.warning("LIVE TRADING CONFIRMED for account ...%s", last3)
        else:
            log.info("DRY RUN on %d-minute bars: orders are logged, never sent. Add --live to trade for real.", interval)

        bot = LiveBot(broker, strategy, cfg, live_cfg, logger=log)
        bot.run()
    except (ConfigError, BrokerError, ValueError) as e:  # ValueError: e.g. a bad premarket_start in --params
        print(f"ERROR: {e}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
