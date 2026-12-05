"""Schwab API wrapper for the live bot (schwab-py 1.x).

Every schwab-py call used here was checked against the installed
schwab-py 1.6.0 source:

* auth: ``schwab.auth.client_from_token_file``, ``client_from_login_flow``,
  ``client_from_manual_flow`` (and ``easy_client``).
* accounts: ``Client.get_account_numbers()``, ``Client.get_account(hash,
  fields=[Client.Account.Fields.POSITIONS])``,
  ``Client.get_orders_for_account(hash, from_entered_datetime=...,
  to_entered_datetime=...)``.
* market data: ``Client.get_quotes(symbols)``, ``Client.get_option_chain(...)``,
  ``Client.get_price_history_every_minute / _five_minutes / _ten_minutes /
  _fifteen_minutes / _thirty_minutes / _day(symbol, start_datetime=...,
  end_datetime=..., need_extended_hours_data=...)``,
  ``Client.get_market_hours(markets, date=...)``.
* orders: ``schwab.orders.options.option_buy_to_open_limit``,
  ``option_sell_to_close_limit``, ``option_sell_to_close_market``,
  ``OptionSymbol``; ``Client.place_order``, ``Client.get_order(order_id,
  account_hash)``, ``Client.cancel_order(order_id, account_hash)`` and
  ``schwab.utils.Utils.extract_order_id``.

Note the argument order of ``get_order`` / ``cancel_order``: order id first,
then account hash.

Parsing is done by small pure functions (``parse_*``) so the tests can feed
them recorded-shape JSON without a network connection.

Secrets: the app key, app secret and token are never printed or logged.
Account numbers are shown only as their last 3 digits, and the account hash
is never logged. The ``schwab`` and ``httpx`` loggers are held at WARNING
because at DEBUG/INFO they write full URLs (which contain the account hash)
and full responses.
"""
from __future__ import annotations

import logging
import math
import os
import re
import warnings
from dataclasses import dataclass, field
from datetime import date, datetime, time, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

import pandas as pd

# schwab-py 1.x warns about 2.0 on import; requirements.txt pins <2.0.
warnings.filterwarnings("ignore", category=FutureWarning, module="schwab")

ET = ZoneInfo("America/New_York")
BOT_DIR = Path(__file__).resolve().parent.parent
DEFAULT_CALLBACK_URL = "https://127.0.0.1:8182"
DEFAULT_TOKEN_FILE = "schwab_token.json"

log = logging.getLogger("qqq_bot.broker")

for _name in ("schwab", "httpx", "httpcore", "authlib"):
    logging.getLogger(_name).setLevel(logging.WARNING)


class BrokerError(RuntimeError):
    """A Schwab call failed (HTTP error, unexpected response)."""


class ConfigError(RuntimeError):
    """Missing / bad credentials or settings."""


# ============================================================== settings / auth


@dataclass
class SchwabSettings:
    app_key: str = field(repr=False)
    app_secret: str = field(repr=False)
    callback_url: str = DEFAULT_CALLBACK_URL
    token_path: Path = BOT_DIR / DEFAULT_TOKEN_FILE
    account_last3: str | None = None

    def __repr__(self) -> str:  # never show the key or secret
        return (f"SchwabSettings(app_key=***, app_secret=***, callback_url={self.callback_url!r}, "
                f"token_path={str(self.token_path)!r}, account_last3={self.account_last3!r})")


def load_env(env_file: str | Path | None = None) -> None:
    """Load a .env file into os.environ if python-dotenv is installed.

    Values already in the environment win. Without python-dotenv, only the
    real environment is used.
    """
    path = Path(env_file) if env_file else BOT_DIR / ".env"
    try:
        from dotenv import load_dotenv
    except ImportError:
        return
    if path.exists():
        load_dotenv(path, override=False)


def load_settings(env_file: str | Path | None = None) -> SchwabSettings:
    load_env(env_file)
    key = os.environ.get("SCHWAB_APP_KEY", "").strip()
    secret = os.environ.get("SCHWAB_APP_SECRET", "").strip()
    missing = [n for n, v in (("SCHWAB_APP_KEY", key), ("SCHWAB_APP_SECRET", secret)) if not v]
    if missing:
        raise ConfigError(f"Missing {', '.join(missing)}. Copy .env.example to .env and fill it in "
                          "(or set the environment variables).")
    cb = os.environ.get("SCHWAB_CALLBACK_URL", "").strip() or DEFAULT_CALLBACK_URL
    tp = os.environ.get("SCHWAB_TOKEN_PATH", "").strip() or DEFAULT_TOKEN_FILE
    tpath = Path(tp).expanduser()
    if not tpath.is_absolute():
        tpath = BOT_DIR / tpath
    last3 = os.environ.get("SCHWAB_ACCOUNT_LAST3", "").strip() or None
    if last3 is not None and not re.fullmatch(r"\d{3}", last3):
        raise ConfigError("SCHWAB_ACCOUNT_LAST3 must be exactly 3 digits")
    return SchwabSettings(key, secret, cb, tpath, last3)


def _secure_token_file(path: Path) -> None:
    try:
        os.chmod(path, 0o600)
    except OSError:
        pass


def client_from_token(settings: SchwabSettings):
    """Client from the saved token (no browser). Run scripts/schwab_login.py first."""
    from schwab import auth

    if not settings.token_path.exists():
        raise ConfigError(f"No Schwab token at {settings.token_path}. Run: python scripts/schwab_login.py")
    client = auth.client_from_token_file(str(settings.token_path), settings.app_key, settings.app_secret)
    _secure_token_file(settings.token_path)
    return client


def login(settings: SchwabSettings, manual: bool = False, interactive: bool = True):
    """Run Schwab's OAuth login and write a fresh token file.

    manual=False: schwab.auth.client_from_login_flow (opens a browser and
    catches the redirect on the callback URL's port; callback host must be
    127.0.0.1). manual=True: schwab.auth.client_from_manual_flow (you paste
    the redirected URL back in; works on headless machines).
    """
    from schwab import auth

    settings.token_path.parent.mkdir(parents=True, exist_ok=True)
    if manual:
        client = auth.client_from_manual_flow(settings.app_key, settings.app_secret, settings.callback_url,
                                              str(settings.token_path))
    else:
        client = auth.client_from_login_flow(settings.app_key, settings.app_secret, settings.callback_url,
                                             str(settings.token_path), interactive=interactive)
    _secure_token_file(settings.token_path)
    return client


def _check(resp, what: str):
    code = getattr(resp, "status_code", None)
    if code is None or code >= 400:
        body = ""
        try:
            body = (resp.text or "")[:300]
        except Exception:  # pragma: no cover
            pass
        raise BrokerError(f"{what} failed: HTTP {code} {body}")
    return resp


def _json(resp, what: str):
    _check(resp, what)
    try:
        return resp.json()
    except Exception as e:  # pragma: no cover
        raise BrokerError(f"{what}: response is not JSON ({e})") from e


def resolve_account_hash(client, last3: str | None = None) -> tuple[str, str]:
    """(account hash, last 3 digits) from Client.get_account_numbers().

    Response shape: [{"accountNumber": "12345678", "hashValue": "ABC..."}].
    With several accounts, SCHWAB_ACCOUNT_LAST3 picks one.
    """
    rows = _json(client.get_account_numbers(), "get_account_numbers")
    accts = [(str(r.get("accountNumber", "")), r.get("hashValue")) for r in rows or [] if r.get("hashValue")]
    if not accts:
        raise BrokerError("No accounts are linked to this Schwab token")
    if last3:
        match = [a for a in accts if a[0].endswith(last3)]
        if len(match) != 1:
            shown = ", ".join("..." + a[0][-3:] for a in accts)
            raise ConfigError(f"SCHWAB_ACCOUNT_LAST3={last3} matches {len(match)} accounts (linked: {shown})")
        num, h = match[0]
    elif len(accts) == 1:
        num, h = accts[0]
    else:
        shown = ", ".join("..." + a[0][-3:] for a in accts)
        raise ConfigError(f"Several accounts are linked ({shown}); set SCHWAB_ACCOUNT_LAST3 to choose one")
    return h, num[-3:]


# ================================================================ data shapes


def _f(x, default: float | None = None) -> float | None:
    try:
        v = float(x)
    except (TypeError, ValueError):
        return default
    return v if math.isfinite(v) else default


@dataclass
class OptionPosition:
    symbol: str
    underlying: str
    put_call: str  # "CALL" / "PUT"
    strike: float | None
    expiration: date | None
    quantity: float  # long minus short
    average_price: float
    market_value: float

    @property
    def cost(self) -> float:
        return abs(self.quantity) * self.average_price * 100.0


@dataclass
class AccountSnapshot:
    account_type: str  # "CASH" / "MARGIN"
    equity: float  # liquidation value
    day_start_equity: float | None
    cash_available_for_trading: float | None
    cash_available_for_withdrawal: float | None
    unsettled_cash: float | None
    settled_cash: float | None  # conservative estimate, see parse_account
    option_buying_power: float | None
    round_trips: int
    is_day_trader: bool
    closing_only: bool
    positions: list[OptionPosition]
    account_last3: str = ""
    # Market value of every NON-option holding (stock, ETFs, funds, ...).
    # It is part of the liquidation value but can fall, so the live bot
    # counts it as at risk, never as a cushion above the equity floor.
    other_long_value: float = 0.0
    other_symbols: list[str] = field(default_factory=list)


@dataclass
class Quote:
    symbol: str
    bid: float | None
    ask: float | None
    last: float | None
    mark: float | None
    close: float | None


@dataclass
class OptionContract:
    symbol: str
    put_call: str
    strike: float
    expiration: date
    bid: float
    ask: float
    last: float | None
    mark: float | None
    volatility: float | None  # percent, as Schwab reports it
    delta: float | None
    dte: int | None
    non_standard: bool = False


@dataclass
class OptionChain:
    underlying: str
    underlying_price: float | None
    expiration: date | None
    calls: dict[float, OptionContract]
    puts: dict[float, OptionContract]

    @property
    def empty(self) -> bool:
        return not self.calls and not self.puts


TERMINAL = {"FILLED", "CANCELED", "REJECTED", "EXPIRED", "REPLACED"}


@dataclass
class OrderStatus:
    order_id: str
    status: str
    quantity: float
    filled_qty: float
    remaining_qty: float
    avg_price: float | None
    raw: dict = field(default_factory=dict, repr=False)

    @property
    def terminal(self) -> bool:
        return self.status in TERMINAL


# ================================================================== parsers


def parse_option_symbol(symbol: str) -> tuple[str, date | None, str | None, float | None]:
    """(underlying, expiration, 'CALL'/'PUT', strike) via schwab's OptionSymbol."""
    from schwab.orders.options import OptionSymbol

    try:
        o = OptionSymbol.parse_symbol(symbol)
    except Exception:
        return symbol[:6].strip(), None, None, None
    return o.underlying_symbol, o.expiration_date, ("CALL" if o.contract_type == "C" else "PUT"), float(o.strike_price)


def parse_positions(acct: dict) -> list[OptionPosition]:
    out = []
    for p in acct.get("positions") or []:
        ins = p.get("instrument") or {}
        if ins.get("assetType") != "OPTION":
            continue
        sym = ins.get("symbol", "")
        und, exp, pc, k = parse_option_symbol(sym)
        qty = (_f(p.get("longQuantity"), 0.0) or 0.0) - (_f(p.get("shortQuantity"), 0.0) or 0.0)
        out.append(OptionPosition(
            symbol=sym,
            underlying=ins.get("underlyingSymbol") or und,
            put_call=ins.get("putCall") or pc or "",
            strike=k,
            expiration=exp,
            quantity=qty,
            average_price=_f(p.get("averagePrice"), 0.0) or 0.0,
            market_value=_f(p.get("marketValue"), 0.0) or 0.0,
        ))
    return out


def parse_other_holdings(acct: dict) -> tuple[float, list[str]]:
    """(market value, symbols) of every position that is not an option:
    stock, ETFs, mutual / money-market funds, bonds. Absolute values, so a
    short holding counts as at risk too."""
    total, syms = 0.0, []
    for p in acct.get("positions") or []:
        ins = p.get("instrument") or {}
        if ins.get("assetType") == "OPTION":
            continue
        qty = (_f(p.get("longQuantity"), 0.0) or 0.0) + (_f(p.get("shortQuantity"), 0.0) or 0.0)
        mv = abs(_f(p.get("marketValue"), 0.0) or 0.0)
        if qty <= 0 and mv <= 0:
            continue
        total += mv
        syms.append(str(ins.get("symbol") or ins.get("assetType") or "?"))
    return total, syms


def parse_account(data: dict) -> AccountSnapshot:
    """Parse Client.get_account(hash, fields=[POSITIONS]).json().

    Shape: {"securitiesAccount": {"type": "CASH"|"MARGIN", "accountNumber",
    "roundTrips", "isDayTrader", "isClosingOnlyRestricted", "positions": [...],
    "initialBalances": {...}, "currentBalances": {...}, "projectedBalances":
    {...}}, "aggregatedBalance": {"currentLiquidationValue", "liquidationValue"}}

    Settled cash (cash accounts) is estimated conservatively as the smaller
    of currentBalances.cashAvailableForTrading and
    cashAvailableForWithdrawal: withdrawable cash is settled cash, so this
    never counts unsettled sale proceeds as spendable.
    """
    sa = data.get("securitiesAccount") or {}
    cur = sa.get("currentBalances") or {}
    ini = sa.get("initialBalances") or {}
    agg = data.get("aggregatedBalance") or {}
    acct_type = str(sa.get("type") or "").upper() or "UNKNOWN"

    equity = None
    for src, k in ((cur, "liquidationValue"), (agg, "currentLiquidationValue"), (agg, "liquidationValue"),
                   (cur, "equity"), (ini, "liquidationValue"), (ini, "accountValue")):
        equity = _f(src.get(k))
        if equity is not None:
            break
    if equity is None:
        raise BrokerError("account response has no liquidation value")
    day_start = _f(ini.get("liquidationValue"), _f(ini.get("accountValue")))

    cft = _f(cur.get("cashAvailableForTrading"))
    cfw = _f(cur.get("cashAvailableForWithdrawal"))
    unsettled = _f(cur.get("unsettledCash"))
    if cft is not None and cfw is not None:
        settled = min(cft, cfw)
    elif cft is not None:
        settled = cft - (unsettled or 0.0)
    elif cfw is not None:
        settled = cfw
    else:
        tc = _f(cur.get("totalCash"), _f(cur.get("cashBalance")))
        settled = None if tc is None else tc - (unsettled or 0.0)

    obp = None
    for k in ("optionBuyingPower", "buyingPowerNonMarginableTrade", "availableFundsNonMarginableTrade",
              "availableFunds"):
        obp = _f(cur.get(k))
        if obp is not None:
            break

    num = str(sa.get("accountNumber") or "")
    other_value, other_syms = parse_other_holdings(sa)
    return AccountSnapshot(
        account_type=acct_type,
        equity=equity,
        day_start_equity=day_start,
        cash_available_for_trading=cft,
        cash_available_for_withdrawal=cfw,
        unsettled_cash=unsettled,
        settled_cash=None if settled is None else max(settled, 0.0),
        option_buying_power=obp,
        round_trips=int(_f(sa.get("roundTrips"), 0) or 0),
        is_day_trader=bool(sa.get("isDayTrader", False)),
        closing_only=bool(sa.get("isClosingOnlyRestricted", False)),
        positions=parse_positions(sa),
        account_last3=num[-3:],
        other_long_value=other_value,
        other_symbols=other_syms,
    )


def parse_quotes(data: dict) -> dict[str, Quote]:
    """Parse Client.get_quotes(...).json(): {symbol: {"quote": {"bidPrice",
    "askPrice", "lastPrice", "mark", "closePrice", ...}, ...}}."""
    out = {}
    for sym, d in (data or {}).items():
        if not isinstance(d, dict) or sym == "errors":
            continue
        q = d.get("quote") or {}
        s = d.get("symbol", sym)
        out[s] = Quote(s, _f(q.get("bidPrice")), _f(q.get("askPrice")), _f(q.get("lastPrice")), _f(q.get("mark")),
                       _f(q.get("closePrice")))
        if s != sym:
            out[sym] = out[s]
    return out


def _exp_key_date(key: str) -> date | None:
    # keys look like "2026-12-02:0" (date:daysToExpiration)
    try:
        return date.fromisoformat(key.split(":")[0])
    except ValueError:
        return None


def parse_chain(data: dict, today: date) -> OptionChain:
    """Keep only contracts that expire `today` (0DTE).

    Shape: {"symbol", "status", "underlyingPrice", "underlying": {...},
    "callExpDateMap": {"YYYY-MM-DD:dte": {"500.0": [contract, ...]}},
    "putExpDateMap": {...}}; contract fields used: putCall, symbol, bid, ask,
    last, mark, volatility, delta, strikePrice, daysToExpiration,
    nonStandard.
    """
    calls: dict[float, OptionContract] = {}
    puts: dict[float, OptionContract] = {}
    for map_key, book in (("callExpDateMap", calls), ("putExpDateMap", puts)):
        for exp_key, strikes in (data.get(map_key) or {}).items():
            if _exp_key_date(exp_key) != today:
                continue
            for _, contracts in (strikes or {}).items():
                for c in contracts or []:
                    sym = c.get("symbol", "")
                    _, exp, pc, k = parse_option_symbol(sym)
                    strike = _f(c.get("strikePrice"), k)
                    if strike is None or (exp is not None and exp != today):
                        continue
                    oc = OptionContract(
                        symbol=sym,
                        put_call=(c.get("putCall") or pc or "").upper(),
                        strike=strike,
                        expiration=exp or today,
                        bid=_f(c.get("bid"), 0.0) or 0.0,
                        ask=_f(c.get("ask"), 0.0) or 0.0,
                        last=_f(c.get("last")),
                        mark=_f(c.get("mark")),
                        volatility=_f(c.get("volatility")),
                        delta=_f(c.get("delta")),
                        dte=int(_f(c.get("daysToExpiration"), 0) or 0),
                        non_standard=bool(c.get("nonStandard", False)),
                    )
                    if oc.non_standard:
                        continue
                    book[round(strike, 2)] = oc
    und = data.get("underlying") or {}
    S = _f(data.get("underlyingPrice"), _f(und.get("last"), _f(und.get("mark"))))
    return OptionChain(str(data.get("symbol", "")), S, today if (calls or puts) else None, calls, puts)


def parse_candles(data: dict) -> pd.DataFrame:
    """Parse price history: {"candles": [{"open","high","low","close","volume",
    "datetime": epoch_ms}], "symbol", "empty"} -> ET-indexed OHLCV frame
    (index = bar start)."""
    rows = (data or {}).get("candles") or []
    cols = ["open", "high", "low", "close", "volume"]
    if not rows:
        return pd.DataFrame(columns=cols, index=pd.DatetimeIndex([], tz=ET, name="ts"), dtype=float)
    df = pd.DataFrame(rows)
    idx = pd.to_datetime(df["datetime"].astype("int64"), unit="ms", utc=True).dt.tz_convert(ET)
    out = df[cols].astype(float)
    out.index = pd.DatetimeIndex(idx, name="ts")
    out = out[~out.index.duplicated(keep="last")].sort_index()
    return out


def parse_daily(data: dict) -> pd.DataFrame:
    """Daily candles -> frame indexed by (naive) date like bot.data.load_daily."""
    df = parse_candles(data)
    if df.empty:
        df.index = pd.DatetimeIndex([], name="date")
        return df
    # Daily candle stamps are midnight Eastern/Central (04:00-06:00 UTC); the
    # UTC calendar date is the trading date either way.
    d = df.index.tz_convert("UTC").date
    df.index = pd.DatetimeIndex(pd.to_datetime(d), name="date")
    return df[~df.index.duplicated(keep="last")]


def parse_order(data: dict, order_id: str | int) -> OrderStatus:
    """Parse Client.get_order(...).json(): {"status", "quantity",
    "filledQuantity", "remainingQuantity", "price", "orderActivityCollection":
    [{"activityType": "EXECUTION", "executionLegs": [{"quantity", "price"}]}]}."""
    qty = _f(data.get("quantity"), 0.0) or 0.0
    filled = _f(data.get("filledQuantity"), 0.0) or 0.0
    rem = _f(data.get("remainingQuantity"), max(qty - filled, 0.0))
    n = px = 0.0
    for act in data.get("orderActivityCollection") or []:
        if act.get("activityType", "EXECUTION") != "EXECUTION":
            continue
        for leg in act.get("executionLegs") or []:
            q, p = _f(leg.get("quantity"), 0.0) or 0.0, _f(leg.get("price"))
            if p is not None and q > 0:
                n += q
                px += q * p
    avg = px / n if n > 0 else None
    if avg is None and filled > 0 and data.get("orderType") == "LIMIT":
        avg = _f(data.get("price"))  # filled at (or better than) the limit
    if n > filled:
        filled = n
    return OrderStatus(str(order_id), str(data.get("status", "UNKNOWN")), qty, filled, rem or 0.0, avg, data)


def parse_market_hours(data: dict, prefer: str = "EQO") -> tuple[bool, datetime | None, datetime | None]:
    """Parse Client.get_market_hours(...).json().

    Shape: {"option": {"EQO": {"isOpen": true, "sessionHours":
    {"regularMarket": [{"start": "...-05:00", "end": "...-05:00"}]}}, ...}}.
    Closed days: {"option": {"option": {"isOpen": false, ...}}}.
    """
    found = []
    for _, products in (data or {}).items():
        if isinstance(products, dict):
            for prod, info in products.items():
                if isinstance(info, dict) and "isOpen" in info:
                    found.append((prod, info))
    if not found:
        raise BrokerError("market hours response has no isOpen field")
    found.sort(key=lambda x: 0 if x[0] == prefer else 1)
    prod, info = found[0]
    if not info.get("isOpen"):
        return False, None, None
    reg = ((info.get("sessionHours") or {}).get("regularMarket") or [{}])[0]
    try:
        start = datetime.fromisoformat(reg["start"]).astimezone(ET)
        end = datetime.fromisoformat(reg["end"]).astimezone(ET)
    except (KeyError, ValueError, TypeError):
        return True, None, None
    return True, start, end


# ======================================================== bar helpers (pure)

_HISTORY_METHODS = {
    1: "get_price_history_every_minute",
    5: "get_price_history_every_five_minutes",
    10: "get_price_history_every_ten_minutes",
    15: "get_price_history_every_fifteen_minutes",
    30: "get_price_history_every_thirty_minutes",
}


def base_frequency(interval_min: int) -> int:
    """Largest Schwab minute frequency that divides the bar interval."""
    for b in (30, 15, 10, 5, 1):
        if interval_min % b == 0:
            return b
    raise ValueError(f"bar interval {interval_min} min is not a multiple of a Schwab frequency")


def regular_session(df: pd.DataFrame) -> pd.DataFrame:
    t = df.index.time
    return df[(t >= time(9, 30)) & (t < time(16, 0))]


def resample_bars(df: pd.DataFrame, minutes: int) -> pd.DataFrame:
    """Aggregate to `minutes` bars aligned to 09:30 ET each day (the last bar of
    a session may be shorter, as in the backtest's hourly data)."""
    if df.empty:
        return df
    agg = {"open": "first", "high": "max", "low": "min", "close": "last", "volume": "sum"}
    parts = []
    for d, g in df.groupby(df.index.date):
        origin = pd.Timestamp(datetime.combine(d, time(9, 30)), tz=ET)
        r = g.resample(f"{minutes}min", origin=origin, label="left", closed="left").agg(agg)
        parts.append(r.dropna(subset=["open"]))
    out = pd.concat(parts)
    out.index.name = "ts"
    return out


# ==================================================================== broker


class SchwabBroker:
    """Thin, parsed view of one Schwab account through a schwab-py client."""

    def __init__(self, client, account_hash: str, account_last3: str = ""):
        self.client = client
        self.account_hash = account_hash
        self.account_last3 = account_last3
        self._pm_logged_day: date | None = None  # first premarket bar time is logged once per day

    @classmethod
    def from_env(cls, env_file: str | Path | None = None) -> "SchwabBroker":
        s = load_settings(env_file)
        client = client_from_token(s)
        h, last3 = resolve_account_hash(client, s.account_last3)
        return cls(client, h, last3)

    def __repr__(self) -> str:
        return f"SchwabBroker(account=...{self.account_last3})"

    @property
    def _C(self):
        from schwab.client import Client

        return Client

    # ---------------------------------------------------------- account
    def account(self) -> AccountSnapshot:
        C = self._C
        data = _json(self.client.get_account(self.account_hash, fields=[C.Account.Fields.POSITIONS]), "get_account")
        snap = parse_account(data)
        snap.account_last3 = snap.account_last3 or self.account_last3
        return snap

    def equity(self) -> float:
        return self.account().equity

    def option_positions(self) -> list[OptionPosition]:
        return self.account().positions

    def orders_today(self, now: datetime) -> list[dict]:
        """Orders entered since midnight ET today. schwab-py formats these
        datetimes with a literal 'Z', so they are passed in UTC."""
        start = datetime.combine(now.astimezone(ET).date(), time(0, 0), tzinfo=ET).astimezone(timezone.utc)
        end = now.astimezone(timezone.utc) + timedelta(minutes=1)
        data = _json(self.client.get_orders_for_account(self.account_hash, from_entered_datetime=start,
                                                        to_entered_datetime=end), "get_orders_for_account")
        return data if isinstance(data, list) else []

    def filled_entries_today(self, now: datetime, underlying: str) -> int:
        n = 0
        for o in self.orders_today(now):
            if (_f(o.get("filledQuantity"), 0.0) or 0.0) <= 0:
                continue
            for leg in o.get("orderLegCollection") or []:
                sym = (leg.get("instrument") or {}).get("symbol", "")
                und = (leg.get("instrument") or {}).get("underlyingSymbol") or sym[:6].strip()
                if leg.get("instruction") == "BUY_TO_OPEN" and und == underlying:
                    n += 1
                    break
        return n

    # ------------------------------------------------------ market data
    def quotes(self, symbols: list[str]) -> dict[str, Quote]:
        return parse_quotes(_json(self.client.get_quotes(list(symbols)), "get_quotes"))

    def quote(self, symbol: str) -> Quote | None:
        return self.quotes([symbol]).get(symbol)

    def price_history(self, symbol: str, base_min: int, start: datetime, end: datetime) -> pd.DataFrame:
        method = getattr(self.client, _HISTORY_METHODS[base_min])
        data = _json(method(symbol, start_datetime=start, end_datetime=end, need_extended_hours_data=False),
                     f"price history ({base_min}m)")
        return regular_session(parse_candles(data))

    def premarket_bars(self, symbol: str, now: datetime, base_min: int = 1) -> pd.DataFrame:
        """Today's extended-hours bars from 04:00 to 09:30 ET (ET index = bar
        start), for the premarket high / low (bot.premarket.premarket_levels).

        Asks with need_extended_hours_data=True and does NOT filter to the
        regular session; only bars starting in [04:00, 09:30) ET of `now`'s
        date are kept (bot.premarket also drops a bar that would end after
        09:30). The window is built in ET and sent in UTC, so it is right on
        both sides of a daylight-saving change.

        NOTE: Schwab's extended-hours history (like thinkorswim's extended
        session) may start at 07:00 ET rather than 04:00, while the backtest's
        Yahoo data starts at 04:00. Live PMH / PML can therefore differ from
        the backtest's on days when 04:00-07:00 traded beyond the 07:00-09:30
        range. The first premarket bar's time is logged once per day so this
        can be checked."""
        if base_min not in _HISTORY_METHODS:
            raise ValueError(f"premarket base frequency {base_min} min is not a Schwab frequency")
        day = now.astimezone(ET).date()
        start = datetime.combine(day, time(4, 0), tzinfo=ET)
        end = datetime.combine(day, time(9, 30), tzinfo=ET)
        method = getattr(self.client, _HISTORY_METHODS[base_min])
        data = _json(method(symbol, start_datetime=start.astimezone(timezone.utc),
                            end_datetime=end.astimezone(timezone.utc), need_extended_hours_data=True),
                     f"premarket price history ({base_min}m)")
        df = parse_candles(data)
        df = df[(df.index >= pd.Timestamp(start)) & (df.index < pd.Timestamp(end))]
        if df.empty:
            log.debug("premarket %s %s: no extended-hours bars between 04:00 and 09:30 ET", symbol, day)
        elif self._pm_logged_day != day:
            self._pm_logged_day = day
            log.info("premarket %s %s: first bar %s ET, last %s ET, %d %d-minute bars (Schwab may start at "
                     "07:00 ET; the backtest's premarket starts at 04:00)", symbol, day,
                     f"{df.index[0]:%H:%M}", f"{df.index[-1]:%H:%M}", len(df), base_min)
        return df

    def intraday_bars(self, symbol: str, interval_min: int, now: datetime, days: int) -> tuple[pd.DataFrame, int]:
        """Regular-session bars at the Schwab base frequency for `interval_min`
        (caller resamples). Returns (bars, base_minutes)."""
        base = base_frequency(interval_min)
        start = (now - timedelta(days=days)).astimezone(timezone.utc)
        end = now.astimezone(timezone.utc) + timedelta(minutes=1)
        return self.price_history(symbol, base, start, end), base

    def daily_bars(self, symbol: str, now: datetime, days: int = 400) -> pd.DataFrame:
        start = (now - timedelta(days=days)).astimezone(timezone.utc)
        end = now.astimezone(timezone.utc) + timedelta(days=1)
        data = _json(self.client.get_price_history_every_day(symbol, start_datetime=start, end_datetime=end),
                     "daily price history")
        return parse_daily(data)

    def vol_index_daily(self, symbol: str, now: datetime, days: int = 30) -> pd.Series | None:
        """Daily closes of a volatility index (e.g. $VXN), percent. None if unavailable."""
        try:
            df = self.daily_bars(symbol, now, days)
        except BrokerError as e:
            log.warning("no daily history for %s: %s", symbol, e)
            df = pd.DataFrame()
        if not df.empty:
            return df["close"].rename(symbol)
        try:
            q = self.quote(symbol)
        except BrokerError as e:
            log.warning("no quote for %s: %s", symbol, e)
            return None
        if q is None or not q.close:
            return None
        today = now.astimezone(ET).date()
        prev = (pd.Timestamp(today) - pd.offsets.BDay()).normalize()
        return pd.Series([q.close], index=pd.DatetimeIndex([prev], name="date"), name=symbol)

    def option_chain_0dte(self, symbol: str, today: date, strike_count: int = 60) -> OptionChain:
        C = self._C
        data = _json(self.client.get_option_chain(
            symbol,
            contract_type=C.Options.ContractType.ALL,
            strike_count=strike_count,
            include_underlying_quote=True,
            strategy=C.Options.Strategy.SINGLE,
            from_date=today,
            to_date=today,
        ), "get_option_chain")
        return parse_chain(data, today)

    def market_hours(self, day: date) -> tuple[bool, datetime | None, datetime | None]:
        C = self._C
        data = _json(self.client.get_market_hours([C.MarketHours.Market.OPTION], date=day), "get_market_hours")
        return parse_market_hours(data)

    # ----------------------------------------------------------- orders
    def _place(self, builder, what: str) -> str:
        from schwab.utils import Utils

        resp = _check(self.client.place_order(self.account_hash, builder), what)
        oid = None
        try:
            oid = Utils(self.client, self.account_hash).extract_order_id(resp)
        except Exception as e:  # hash mismatch etc.
            log.warning("could not read order id via Utils: %s", type(e).__name__)
        if oid is None:
            m = re.search(r"/orders/(\d+)", (getattr(resp, "headers", {}) or {}).get("Location", ""))
            oid = m.group(1) if m else None
        if oid is None:
            raise BrokerError(f"{what}: order accepted but no order id in the response")
        return str(oid)

    @staticmethod
    def _px(price: float) -> str:
        # schwab-py deprecates float prices; QQQ options trade in pennies.
        return f"{round(price + 1e-9, 2):.2f}"

    def buy_to_open_limit(self, option_symbol: str, quantity: int, price: float) -> str:
        from schwab.orders.options import option_buy_to_open_limit

        if quantity < 1:
            raise ValueError("quantity must be >= 1")
        return self._place(option_buy_to_open_limit(option_symbol, int(quantity), self._px(price)), "buy to open")

    def sell_to_close_limit(self, option_symbol: str, quantity: int, price: float) -> str:
        from schwab.orders.options import option_sell_to_close_limit

        return self._place(option_sell_to_close_limit(option_symbol, int(quantity), self._px(price)), "sell to close")

    def sell_to_close_market(self, option_symbol: str, quantity: int) -> str:
        from schwab.orders.options import option_sell_to_close_market

        return self._place(option_sell_to_close_market(option_symbol, int(quantity)), "sell to close (market)")

    def cancel(self, order_id: str) -> bool:
        resp = self.client.cancel_order(order_id, self.account_hash)
        code = getattr(resp, "status_code", 0)
        if code >= 400:
            log.warning("cancel %s: HTTP %s (already filled or canceled?)", order_id, code)
            return False
        return True

    def order_status(self, order_id: str) -> OrderStatus:
        return parse_order(_json(self.client.get_order(order_id, self.account_hash), "get_order"), order_id)

    def wait_for_order(self, order_id: str, timeout_s: float, poll_s: float, clock, sleep) -> OrderStatus:
        """Poll until the order is terminal or `timeout_s` passes."""
        deadline = clock() + timedelta(seconds=timeout_s)
        st = self.order_status(order_id)
        while not st.terminal and clock() < deadline:
            sleep(poll_s)
            st = self.order_status(order_id)
        return st
