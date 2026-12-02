"""One-time Schwab login: creates the token file the bot uses.

    python scripts/schwab_login.py            # opens a browser (callback must be https://127.0.0.1:<port>)
    python scripts/schwab_login.py --manual   # copy/paste flow (headless machines)
    python scripts/schwab_login.py --check    # test the saved token, list accounts

Reads SCHWAB_APP_KEY, SCHWAB_APP_SECRET, SCHWAB_CALLBACK_URL and
SCHWAB_TOKEN_PATH from .env (python-dotenv) or the environment. The key,
secret and token are never printed. Accounts are shown by their last 3
digits only; put the right one in SCHWAB_ACCOUNT_LAST3 if you have several.

Schwab refresh tokens expire after 7 days: log in again at least weekly
(run_live.py refuses a token older than that).
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from bot.broker_schwab import (  # noqa: E402
    BrokerError,
    ConfigError,
    SchwabBroker,
    _json,
    client_from_token,
    load_settings,
    login,
    resolve_account_hash,
)


def _show_accounts(client, last3: str | None) -> None:
    rows = _json(client.get_account_numbers(), "get_account_numbers")
    print(f"Linked accounts: {', '.join('...' + str(r.get('accountNumber', ''))[-3:] for r in rows)}")
    h, l3 = resolve_account_hash(client, last3)
    snap = SchwabBroker(client, h, l3).account()
    print(f"Bot account ...{l3}: type {snap.account_type}, equity ${snap.equity:,.2f}, "
          f"settled cash {'$%.2f' % snap.settled_cash if snap.settled_cash is not None else 'unknown'}, "
          f"roundTrips {snap.round_trips}, day-trader flag {snap.is_day_trader}, "
          f"open option positions {sum(1 for p in snap.positions if p.quantity)}")


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--manual", action="store_true", help="copy/paste login instead of the browser flow")
    ap.add_argument("--check", action="store_true", help="only test the existing token")
    ap.add_argument("--env", help="path to a .env file (default: .env in the bot folder)")
    ap.add_argument("--no-prompt", action="store_true", help="open the browser without waiting for ENTER")
    a = ap.parse_args()
    try:
        s = load_settings(a.env)
        if a.check:
            client = client_from_token(s)
        else:
            print(f"Token will be written to {s.token_path} (keep it private; it is in .gitignore).")
            client = login(s, manual=a.manual, interactive=not a.no_prompt)
            print("Login OK, token saved.")
        age_h = client.token_age() / 3600.0
        print(f"Token age: {age_h:.1f} hours (Schwab refresh tokens last 7 days).")
        _show_accounts(client, s.account_last3)
    except (ConfigError, BrokerError) as e:
        print(f"ERROR: {e}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
