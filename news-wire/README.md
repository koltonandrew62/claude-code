# NewsWire

A live news wire for traders. It pulls stories from about 115 news sources (stock market, earnings, analyst
calls, company press releases, the Fed and the economy, politics, world news, tech, crypto, energy) and shows **one new story on screen
every 3 seconds**. Breaking stories and stories about your watchlist go to the front of the line.

![screenshot](screenshot.png)

## Run it (about 2 minutes)

1. Install **Node.js** (the LTS version) from https://nodejs.org if you don't have it.
2. Download this folder (`news-wire/`).
3. Start it:
   - **Windows:** double-click `start-windows.bat`
   - **Mac / Linux:** run `./start-mac-linux.sh`, or `node server.js`
4. Your browser opens **http://localhost:3000**. Leave the window open.

No API keys, no accounts, nothing to install with npm.

## What's on the screen

| Feature | What it does |
|---|---|
| **One story every 3s** | The newest story in the queue drops in at the top. Change the speed (1s, 2s, 3s, 5s, 10s) or press **Space** to pause. |
| **Category tabs** | All, Stocks & Markets, Politics, Economy & Fed, World, Tech, Crypto, Energy & Commodities. The numbers show stories from the last hour. |
| **Ticker tags** | Every story is tagged with the stocks it mentions (`$NVDA`, `$AAPL`…). Index moves are tagged as the ETF: Nasdaq → `$QQQ`, S&P 500 → `$SPY`, Dow → `$DIA`, Russell 2000 → `$IWM`. Click a tag to see only that stock. |
| **Watchlist** | Starts as QQQ plus its biggest holdings. Add or remove any ticker. Each one gets its own dedicated feeds (checked every minute), its stories are highlighted in gold and jump the queue. |
| **Sound / Alerts** | A beep and/or a desktop notification when a watchlist story comes in. |
| **Trending tickers** | The most-mentioned stocks of the last 2 hours. |
| **▲ bullish / ▼ bearish** | A quick keyword read of the headline (e.g. "beats", "upgrade" vs "plunges", "downgrade"). It is a rough guide, not analysis. |
| **Search** | Type words, a source name, or `$TICKER`. Press **/** to jump to the search box. |
| **Times** | Story times and the clock are Eastern Time. |
| **Market clock** | Market session (pre-market, open, after hours, closed). It doesn't know about market holidays. |

## Where the news comes from

All the sources are in `lib/feeds.js`. Add or remove lines there.

- **Google News**: 30 searches covering markets, earnings, upgrades and downgrades, IPOs and M&A, the Fed,
  inflation, tariffs, Congress, the White House, courts, elections, crypto, oil, gold, AI and chips, plus
  Reuters, AP, Bloomberg, WSJ, Barron's and Benzinga headlines.
- **Direct feeds**: CNBC, MarketWatch, WSJ, Yahoo Finance, Seeking Alpha, Investing.com, Nasdaq, Fox Business,
  NYT, BBC, the Federal Reserve, Politico, The Hill, NPR, Washington Post, Fox News, ABC, CBS, Al Jazeera,
  The Guardian, TechCrunch, The Verge, Ars Technica, CoinDesk, Cointelegraph and Decrypt.
- **Company press releases**: PR Newswire, GlobeNewswire and Business Wire. This is where earnings, deals and
  FDA news come out first, and the releases carry tags like "(NASDAQ: XYZ)", so any listed company gets tagged.
- **Stock sweep**: about 230 of the most-traded US stocks and ETFs are checked continuously through Yahoo
  Finance's per-ticker news feeds, plus your watchlist on a faster schedule.
- **SEC 8-K filings** (optional): set `SEC_USER_AGENT="Your Name you@example.com"` before starting to add the
  live feed of material company filings. The SEC requires a contact in the request.

Open **Sources** in the sidebar to see which feeds are working. Sites sometimes change or block feeds. A
failing feed is retried less and less often and never stops the others.

**Limits:** no free tool gets literally every story on every stock. Paid terminals buy direct wire access
for that. This covers the major outlets and the most-traded stocks, plus anything you put on your watchlist.
The Google News feeds are for personal use only.

## Settings (optional)

Set these before running `node server.js`:

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `3000` | Web page port |
| `HOST` | `127.0.0.1` | Use `0.0.0.0` to open it from your phone on the same Wi-Fi |
| `MAX_AGE_HOURS` | `12` | Ignore stories older than this |
| `WATCHLIST` | `QQQ` | Tickers to watch before the page connects (the page's own watchlist replaces it) |
| `SEC_USER_AGENT` | (off) | Turns on SEC 8-K filings (see above) |

Windows example: `set PORT=8080 && node server.js`. Mac/Linux example: `PORT=8080 node server.js`.

## Files

```
server.js         polls every source, removes duplicates, tags stories, streams them to the page
lib/feeds.js      the list of news sources and the stock universe
lib/classify.js   categories, ticker detection, bullish/bearish keywords
lib/rss.js        RSS/Atom reader (no dependencies)
public/           the web page (index.html, app.js, style.css)
```
