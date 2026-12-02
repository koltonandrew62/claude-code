# The NewsWire (Chrome extension)

A live news wire for traders that runs inside Google Chrome. It pulls stories from about 115 news sources
(stock market, earnings, analyst calls, company press releases, the Fed and the economy, politics, world
news, tech, crypto, energy) and shows **one new story on screen every 3 seconds**. Breaking stories and
stories about your watchlist go to the front of the line.

Nothing else to install: no Node, no terminal, no accounts, no API keys.

![screenshot](screenshot.png)

## Install it in Chrome (about 1 minute)

1. Download **`newswire-chrome.zip`** and unzip it. You'll get a folder called `news-wire` with a
   `manifest.json` file inside.
2. In Chrome, go to **`chrome://extensions`** (type it in the address bar).
3. Turn on **Developer mode** (the switch in the top-right corner).
4. Click **Load unpacked** and choose the unzipped `news-wire` folder.
5. The NewsWire opens in a new tab right away.

To open it later, click the puzzle-piece icon in Chrome's toolbar, then the pin next to **The NewsWire**.
After that, the **N** button opens it.

**Tips**
- It collects news **while its tab is open**. Right-click the tab and choose **Pin** to keep it handy.
- Turn on **Pop-ups** to get a desktop alert when a watchlist story breaks, even while you're in thinkorswim.
- Chrome may say "Disable developer mode extensions" when it starts. Click the **×** to keep it. That
  message appears for any extension you load yourself.
- Don't move or delete the unzipped folder. Chrome runs the extension from it.
- Works the same in Microsoft Edge, Brave and other Chrome-based browsers (`edge://extensions`, and so on).

## What's on the screen

| Feature | What it does |
|---|---|
| **One story every 3s** | The newest story in the queue drops in at the top. Change the speed (1, 2, 3, 5 or 10 seconds) or press **Space** to pause. |
| **Sections** | All, Stocks & Markets, Politics, Economy & Fed, World, Tech, Crypto, Energy & Commodities. The numbers show stories from the last hour. |
| **Ticker tags** | Every story is tagged with the stocks it mentions (`$NVDA`, `$AAPL`…). Index moves are tagged as the ETF: Nasdaq → `$QQQ`, S&P 500 → `$SPY`, Dow → `$DIA`, Russell 2000 → `$IWM`. Click a tag to see only that stock. |
| **Watchlist** | Starts as QQQ plus its biggest holdings. Add or remove any ticker. Each one gets its own feeds (checked every minute), and its stories are highlighted and jump the queue. |
| **Beep / Pop-ups** | A beep and/or a desktop pop-up when a watchlist story comes in. |
| **Most mentioned** | The most-mentioned stocks of the last 2 hours. |
| **▲ bullish / ▼ bearish** | A quick keyword read of the headline ("beats", "upgrade" vs "plunges", "downgrade"). A rough guide, not analysis. |
| **Search** | Type words, a source name, or `$TICKER`. Press **/** to jump to the search box. |
| **Times** | Story times and the clock are Eastern Time. The market session label doesn't know about holidays. |

## Where the news comes from

All the sources are in `lib/feeds.js`.

- **Google News**: about 30 searches covering markets, earnings, upgrades and downgrades, IPOs and M&A, the
  Fed, inflation, tariffs, Congress, the White House, courts, elections, crypto, oil, gold, AI and chips, plus
  Reuters, AP, Bloomberg, WSJ, Barron's and Benzinga headlines.
- **Direct feeds**: CNBC, MarketWatch, WSJ, Yahoo Finance, Seeking Alpha, Investing.com, Nasdaq, Fox Business,
  NYT, BBC, the Federal Reserve, Politico, The Hill, NPR, Washington Post, Fox News, ABC, CBS, Al Jazeera,
  The Guardian, TechCrunch, The Verge, Ars Technica, CoinDesk, Cointelegraph and Decrypt.
- **Company press releases**: PR Newswire, GlobeNewswire and Business Wire. This is where earnings, deals and
  FDA news come out first, and the releases carry tags like "(NASDAQ: XYZ)", so any listed company gets tagged.
- **Stock sweep**: about 230 of the most-traded US stocks and ETFs are checked continuously through Yahoo
  Finance's per-ticker news feeds, plus your watchlist on a faster schedule.

Open **Source list** in the sidebar to see which feeds are working. Sites sometimes change or block feeds. A
failing feed is retried less and less often and never stops the others.

To add a source, add a line to `lib/feeds.js` and the site's address to `host_permissions` in
`manifest.json`, then click the reload arrow on The NewsWire's card at `chrome://extensions`.

**Privacy:** the extension only downloads the news feeds listed above. It never sends your cookies to
those sites, has no server of its own, and your watchlist and settings stay in your browser.

**Limits:** no free tool gets literally every story on every stock. Paid terminals buy direct wire access
for that. This covers the major outlets, company press releases and the most-traded stocks, plus anything you
put on your watchlist. Google News and RSS feeds usually run a few minutes behind the paid wires. The Google
News feeds are for personal use only.

## Files

```
manifest.json     tells Chrome what the extension is and which news sites it may read
background.js     the toolbar button: opens The NewsWire tab
newswire.html     the page
app.js            the page's behavior: one story every N seconds, sections, watchlist, alerts
engine.js         checks every source on a schedule, removes duplicates, tags stories
style.css         the newspaper look
lib/feeds.js      the list of news sources and the stock universe
lib/classify.js   sections, ticker detection, bullish/bearish keywords
lib/rss.js        RSS/Atom reader
icons/            toolbar icons
```
